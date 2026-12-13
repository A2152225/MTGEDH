import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createGameIfNotExists, deleteGame, getEvents, initDb } from '../src/db/index.js';
import { ensureGame } from '../src/socket/util.js';
import '../src/state/modules/priority.js';
import { registerInteractionHandlers } from '../src/socket/interaction.js';
import { initializePriorityResolutionHandler, registerResolutionHandlers } from '../src/socket/resolution.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';
import { games } from '../src/socket/socket.js';
import { createInitialGameState } from '../src/state/gameState.js';

// CR 602.2 / 728.1: the exile-from-graveyard cost path exiles the chosen cards first, then pays mana, life and {T},
// then the source-only parts, possibly after a target prompt. When a later part can't be paid, or the target prompt is
// cancelled, the activation is rewound: the exiled cards return to the graveyard and mana, life and {T} come back.

type GameKey = Parameters<typeof games.delete>[0];
const io: any = { to: () => ({ emit: () => {} }), emit: () => {}, sockets: { sockets: new Map<string, any>() } };
const gyCard = (id: string) => ({ id, name: 'Card ' + id, type_line: 'Creature \u2014 Bear', oracle_text: '', mana_cost: '{1}{G}', owner: 'p1', zone: 'graveyard' });
const pool = (m: Record<string, number> = {}) => ({ white: 0, blue: 0, black: 0, red: 0, green: 0, colorless: 0, ...m });

describe.each([['legacy', '0'], ['IR primary', '1']] as const)('graveyard-exile activation cost refunds (live, %s)', (_m, primary) => {
  const gameId = `test_am22_gy_cost_refund_${primary}`;
  let emitted: Array<{ event: string; payload: any }> = [];
  let handlers: Record<string, Function> = {};
  beforeAll(async () => { await initDb(); initializePriorityResolutionHandler(io); });
  beforeEach(async () => {
    process.env.ORACLE_IR_SPELL_PRIMARY = primary; process.env.ORACLE_IR_TRIGGER_PRIMARY = primary;
    ResolutionQueueManager.removeQueue(gameId); games.delete(gameId as GameKey); await deleteGame(gameId);
  });

  function seed(oracle: string, counters: Record<string, number> = {}) {
    createGameIfNotExists(gameId, 'commander', 40, undefined, 'p1');
    const g: any = ensureGame(gameId); g.gameId = gameId; games.set(gameId as GameKey, g);
    const s = g.state;
    s.players = [{ id: 'p1', name: 'P1', spectator: false, life: 40 }, { id: 'p2', name: 'P2', spectator: false, life: 40 }];
    s.life = { p1: 40, p2: 40 };
    s.turnPlayer = 'p1'; s.priority = 'p1'; s.phase = 'precombatMain'; s.step = 'MAIN1'; s.stack = [];
    s.battlefield = [
      { id: 'src', controller: 'p1', owner: 'p1', tapped: false, summoningSickness: false, counters: { ...counters },
        card: { id: 'src_card', name: 'Cost Engine', type_line: 'Creature \u2014 Horror', power: '2', toughness: '2', oracle_text: oracle } },
      { id: 'victim', controller: 'p2', owner: 'p2', tapped: false, counters: {}, card: { id: 'victim_card', name: 'Grizzly Bears', type_line: 'Creature \u2014 Bear', power: '2', toughness: '2', oracle_text: '' } },
    ];
    s.manaPool = { p1: pool({ colorless: 3 }), p2: pool() };
    s.zones = {
      p1: { hand: [], handCount: 0, library: [], libraryCount: 0, exile: [], graveyard: [gyCard('gy1'), gyCard('gy2'), gyCard('gy3')], graveyardCount: 3 },
      p2: { hand: [], handCount: 0, library: [], libraryCount: 0, exile: [], graveyard: [], graveyardCount: 0 },
    };
    emitted = []; handlers = {};
    const socket: any = { data: { playerId: 'p1', spectator: false, gameId }, rooms: new Set([gameId]),
      on: (ev: string, fn: Function) => { handlers[ev] = fn; }, emit: (event: string, payload: any) => emitted.push({ event, payload }) };
    socket.id = 'p1_socket'; io.sockets.sockets = new Map([[socket.id, socket]]);
    registerInteractionHandlers(io, socket); registerResolutionHandlers(io, socket);
    return g;
  }
  const errorCodes = () => emitted.filter((e) => e.event === 'error').map((e) => String(e.payload?.code || ''));
  const pending = () => ((ResolutionQueueManager.getQueue(gameId)?.steps || []) as any[]).filter((st: any) => !(st.completed || st.resolved) && st.status !== 'cancelled');
  const gyIds = (g: any) => g.state.zones.p1.graveyard.map((c: any) => c.id).sort();
  const src = (g: any) => g.state.battlefield.find((p: any) => p.id === 'src');
  async function activateAndExile(g: any) {
    await handlers['activateBattlefieldAbility']({ gameId, permanentId: 'src', abilityId: 'src_card-ability-0' });
    expect(errorCodes()).toEqual([]);
    const gyStep = pending().find((st: any) => st.type === 'graveyard_selection');
    expect(gyStep, 'graveyard step').toBeTruthy();
    return gyStep;
  }
  function expectRewound(g: any) {
    expect(gyIds(g)).toEqual(['gy1', 'gy2', 'gy3']);
    expect(g.state.zones.p1.exile).toEqual([]);
    expect(g.state.manaPool.p1).toEqual(pool({ colorless: 3 }));
    expect(g.state.life.p1).toBe(40);
    expect(src(g)?.tapped).toBe(false);
    expect(g.state.stack.length).toBe(0);
  }

  const TARGETED = '{1}, {T}, Pay 2 life, Exile two cards from your graveyard, Remove two +1/+1 counters from this creature: Destroy target creature.';

  it('a source-only part that fails after the target prompt rewinds the exile, mana, life and {T}', async () => {
    const g = seed(TARGETED, { '+1/+1': 2 });
    const gyStep = await activateAndExile(g);
    await handlers['submitResolutionResponse']({ gameId, stepId: gyStep.id, selections: ['gy1', 'gy2'] });
    expect(errorCodes()).toEqual([]);
    const targetStep = pending().find((st: any) => st.type === 'target_selection');
    expect(targetStep, 'target step').toBeTruthy();
    expect(g.state.zones.p1.exile.map((c: any) => c.id).sort()).toEqual(['gy1', 'gy2']);
    expect(src(g).tapped).toBe(true);
    // The counters leave the source while the target prompt is open, so that part of the cost can no longer be paid.
    src(g).counters = {};
    await handlers['submitResolutionResponse']({ gameId, stepId: targetStep.id, selections: ['victim'] });
    expect(errorCodes()).toContain('INSUFFICIENT_COUNTERS');
    expectRewound(g);
    expect(g.state.battlefield.some((p: any) => p.id === 'victim')).toBe(true);
    const refundEvent = getEvents(gameId).map((e: any) => ({ type: e.type, ...(e.payload || {}) })).reverse().find((e: any) => e.type === 'playerInitiatedStepCancel');
    expect(refundEvent?.activationCostRefund?.exiledFromGraveyard).toEqual(['gy1', 'gy2']);
  });

  it('cancelling the target prompt rewinds the exile, mana, life and {T}', async () => {
    const g = seed(TARGETED, { '+1/+1': 2 });
    const gyStep = await activateAndExile(g);
    await handlers['submitResolutionResponse']({ gameId, stepId: gyStep.id, selections: ['gy1', 'gy2'] });
    const targetStep = pending().find((st: any) => st.type === 'target_selection');
    expect(targetStep, 'target step').toBeTruthy();
    await handlers['submitResolutionResponse']({ gameId, stepId: targetStep.id, selections: [], cancelled: true });
    expectRewound(g);
    expect(src(g).counters['+1/+1']).toBe(2);
  });

  it('life that can no longer be paid after the exile returns the exiled cards and the mana', async () => {
    const g = seed('{1}, {T}, Pay 2 life, Exile two cards from your graveyard, Sacrifice this creature: You gain 3 life.');
    const gyStep = await activateAndExile(g);
    g.state.life.p1 = 1;
    await handlers['submitResolutionResponse']({ gameId, stepId: gyStep.id, selections: ['gy1', 'gy2'] });
    expect(errorCodes()).toContain('INSUFFICIENT_LIFE');
    expect(g.state.manaPool.p1).toEqual(pool({ colorless: 3 }));
    expect(g.state.life.p1).toBe(1);
    expect(g.state.battlefield.some((p: any) => p.id === 'src')).toBe(true);
    expect(gyIds(g)).toEqual(['gy1', 'gy2', 'gy3']);
    expect(g.state.zones.p1.exile).toEqual([]);
    expect(src(g)?.tapped).toBe(false);
    expect(g.state.stack.length).toBe(0);
  });

  it('replaying the persisted rewind returns the cards and restores mana and life', async () => {
    const replay = createInitialGameState(gameId + '_replay') as any;
    const s = replay.state;
    s.players = [{ id: 'p1', name: 'P1', spectator: false, life: 38 }];
    s.life = { p1: 38 };
    s.manaPool = { p1: pool({ colorless: 0 }) };
    s.battlefield = [{ id: 'src', controller: 'p1', owner: 'p1', tapped: true, counters: {}, card: { id: 'src_card', name: 'Cost Engine', type_line: 'Creature' } }];
    s.zones = { p1: { hand: [], graveyard: [gyCard('gy3')], graveyardCount: 1, exile: [{ ...gyCard('gy1'), zone: 'exile' }, { ...gyCard('gy2'), zone: 'exile' }], library: [] } };
    replay.replay([{ type: 'playerInitiatedStepCancel', playerId: 'p1', cancelledStepIds: [],
      activationCostRefund: { playerId: 'p1', permanentId: 'src', pool: pool({ colorless: 3 }), life: 40, sourceTapped: false, sourceCounters: { '+1/+1': 2 }, exiledFromGraveyard: ['gy1', 'gy2'] } }]);
    expect(s.zones.p1.graveyard.map((c: any) => c.id).sort()).toEqual(['gy1', 'gy2', 'gy3']);
    expect(s.zones.p1.exile).toEqual([]);
    expect(s.manaPool.p1.colorless).toBe(3);
    expect(s.life.p1).toBe(40);
    expect(s.battlefield[0].tapped).toBe(false);
    expect(s.battlefield[0].counters['+1/+1']).toBe(2);
  });
});
