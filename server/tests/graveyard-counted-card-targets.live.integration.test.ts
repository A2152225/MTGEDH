import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createGameIfNotExists, deleteGame, initDb } from '../src/db/index.js';
import { ensureGame } from '../src/socket/util.js';
import '../src/state/modules/priority.js';
import { registerGameActions } from '../src/socket/game-actions.js';
import { registerInteractionHandlers } from '../src/socket/interaction.js';
import { initializePriorityResolutionHandler, registerResolutionHandlers } from '../src/socket/resolution.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';
import { ResolutionStepType } from '../src/state/resolution/types.js';
import { games } from '../src/socket/socket.js';

// CR 115.1 / 601.2c: "Return two target cards from your graveyard to your hand" (Restock) and "Exile two target cards
// from an opponent's graveyard" (Deadeye Tracker) choose exactly two cards. The graveyard clause parser read the type
// words and scope only, so players were asked for a single card.

type GameKey = Parameters<typeof games.delete>[0];
const io: any = { to: () => ({ emit: () => {} }), emit: () => {}, sockets: { sockets: new Map() } };

function mockSocket(playerId: string, gameId: string, emitted: Array<{ event: string; payload: any }>) {
  const handlers: Record<string, Function> = {};
  const socket = { data: { playerId, spectator: false, gameId }, rooms: new Set<string>([gameId]),
    on: (ev: string, fn: Function) => { handlers[ev] = fn; }, emit: (event: string, payload: any) => { emitted.push({ event, payload }); } } as any;
  return { socket, handlers };
}

function pendingTargetStep(gameId: string): any {
  return ((ResolutionQueueManager.getQueue(gameId)?.steps || []) as any[])
    .find((s: any) => !(s.completed || s.resolved) && s.type === ResolutionStepType.TARGET_SELECTION);
}

const gyCard = (id: string, owner: string) => ({ id, name: 'Grizzly Bears', type_line: 'Creature \u2014 Bear', oracle_text: '', owner, zone: 'graveyard' });

describe.each([['legacy', '0'], ['IR primary', '1']] as const)('counted graveyard card targets (live, %s)', (_m, primary) => {
  const gameId = `test_gy_counted_targets_${primary}`;
  async function reset() {
    ResolutionQueueManager.removeQueue(gameId); games.delete(gameId as GameKey); await deleteGame(gameId);
  }
  beforeAll(async () => { await initDb(); initializePriorityResolutionHandler(io); });
  beforeEach(async () => {
    process.env.ORACLE_IR_SPELL_PRIMARY = primary; process.env.ORACLE_IR_TRIGGER_PRIMARY = primary;
    await reset();
  });

  function seed(battlefield: any[], hand: any[]) {
    createGameIfNotExists(gameId, 'commander', 40, undefined, 'p1');
    const g: any = ensureGame(gameId); g.gameId = gameId; games.set(gameId as GameKey, g);
    g.state.players = [
      { id: 'p1', name: 'P1', spectator: false, life: 40 },
      { id: 'p2', name: 'P2', spectator: false, life: 40 },
    ];
    g.state.life = { p1: 40, p2: 40 };
    g.state.turnPlayer = 'p1'; g.state.priority = 'p1'; g.state.phase = 'precombatMain'; g.state.step = 'MAIN1'; g.state.stack = [];
    g.state.battlefield = battlefield;
    g.state.manaPool = { p1: { white: 0, blue: 0, black: 9, red: 0, green: 9, colorless: 9 } };
    g.state.zones = {
      p1: { hand, handCount: hand.length, library: [], libraryCount: 0, exile: [], graveyardCount: 3,
        graveyard: [gyCard('p1_gy1', 'p1'), gyCard('p1_gy2', 'p1'), gyCard('p1_gy3', 'p1')] },
      p2: { hand: [], handCount: 0, library: [], libraryCount: 0, exile: [], graveyardCount: 3,
        graveyard: [gyCard('p2_gy1', 'p2'), gyCard('p2_gy2', 'p2'), gyCard('p2_gy3', 'p2')] },
    };
    return g;
  }

  it('Restock asks for exactly two cards from your graveyard', async () => {
    seed([], [{ id: 'restock', name: 'Restock', type_line: 'Sorcery', mana_cost: '{3}{G}{G}', cmc: 5, colors: ['G'],
      oracle_text: 'Return two target cards from your graveyard to your hand. Exile Restock.' }]);
    const emitted: Array<{ event: string; payload: any }> = [];
    const { socket, handlers } = mockSocket('p1', gameId, emitted);
    registerGameActions(io, socket);
    await handlers['requestCastSpell']({ gameId, cardId: 'restock' });
    const errors = emitted.filter((e) => e.event === 'error').map((e) => e.payload);
    expect(errors, JSON.stringify(errors)).toEqual([]);
    const step = pendingTargetStep(gameId);
    expect(step, 'target step').toBeTruthy();
    expect(step.minTargets).toBe(2);
    expect(step.maxTargets).toBe(2);
    const ids = (step.validTargets || []).map((t: any) => String(t.id)).sort();
    expect(ids).toEqual(['p1_gy1', 'p1_gy2', 'p1_gy3']);
  });

  it('Sinister Waltz cannot be cast with fewer than three creature cards in your graveyard', async () => {
    const g = seed([], [{ id: 'waltz', name: 'Sinister Waltz', type_line: 'Sorcery', mana_cost: '{3}{B}{R}', cmc: 5, colors: ['B', 'R'],
      oracle_text: 'Choose three target creature cards in your graveyard. Return two of them at random to the battlefield and put the other on the bottom of your library.' }]);
    g.state.manaPool = { p1: { white: 0, blue: 0, black: 9, red: 9, green: 0, colorless: 9 } };
    g.state.zones.p1.graveyard = [gyCard('p1_gy1', 'p1'), gyCard('p1_gy2', 'p1')]; g.state.zones.p1.graveyardCount = 2;
    const emitted: Array<{ event: string; payload: any }> = [];
    const { socket, handlers } = mockSocket('p1', gameId, emitted);
    registerGameActions(io, socket);
    await handlers['requestCastSpell']({ gameId, cardId: 'waltz' });
    const codes = emitted.filter((e) => e.event === 'error').map((e) => e.payload?.code);
    expect(codes).toContain('NO_VALID_TARGETS');
    expect(pendingTargetStep(gameId)).toBeFalsy();
  });

  it("Deadeye Tracker asks for exactly two cards from an opponent's graveyard", async () => {
    seed([{ id: 'tracker', controller: 'p1', owner: 'p1', tapped: false, counters: {}, summoningSickness: false,
      card: { id: 'tracker_card', name: 'Deadeye Tracker', type_line: 'Creature \u2014 Human Pirate', power: '1', toughness: '1',
        oracle_text: "{1}{B}, {T}: Exile two target cards from an opponent's graveyard. Deadeye Tracker explores." } }], []);
    const emitted: Array<{ event: string; payload: any }> = [];
    const { socket, handlers } = mockSocket('p1', gameId, emitted);
    registerInteractionHandlers(io, socket); registerResolutionHandlers(io, socket);
    await handlers['activateBattlefieldAbility']({ gameId, permanentId: 'tracker', abilityId: 'tracker_card-ability-0' });
    const errors = emitted.filter((e) => e.event === 'error').map((e) => e.payload);
    expect(errors, JSON.stringify(errors)).toEqual([]);
    const step = pendingTargetStep(gameId);
    expect(step, 'target step').toBeTruthy();
    expect(step.minTargets).toBe(2);
    expect(step.maxTargets).toBe(2);
    const ids = (step.validTargets || []).map((t: any) => String(t.id)).sort();
    expect(ids).toEqual(['p2_gy1', 'p2_gy2', 'p2_gy3']);
  });
});
