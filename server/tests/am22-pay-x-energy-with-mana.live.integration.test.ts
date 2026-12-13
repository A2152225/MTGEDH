import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createGameIfNotExists, deleteGame, getEvents, initDb } from '../src/db/index.js';
import { registerGameActions } from '../src/socket/game-actions.js';
import { registerInteractionHandlers } from '../src/socket/interaction.js';
import { initializeAIResolutionHandler, initializePriorityResolutionHandler, registerResolutionHandlers } from '../src/socket/resolution.js';
import { ensureGame } from '../src/socket/util.js';
import { games } from '../src/socket/socket.js';
import { ResolutionQueueManager, ResolutionStepType } from '../src/state/resolution/index.js';
import { createInitialGameState } from '../src/state/gameState.js';
import '../src/state/modules/priority.js';

// "{W}{U}{U}, {T}, Pay X {E}: Draw X cards." (Sphinx of the Revelation) and "{3}, {T}, Pay X {E},
// Sacrifice this land: ..." (HELIOS One) were refused as unsupported. X is announced first, then the
// mana, {T}, energy and self-sacrifice are paid together; the mana and tap are persisted for replay.

type Emitted = Array<{ room?: string; event: string; payload: any }>;
const SPHINX = 'Flying, lifelink\nWhenever you gain life, you get that many {E} (energy counters).\n{W}{U}{U}, {T}, Pay X {E}: Draw X cards.';
const HELIOS = '{T}: Add {C}.\n{1}, {T}: You get {E} (an energy counter).\n{3}, {T}, Pay X {E}, Sacrifice this land: Destroy target nonland permanent with mana value X. Activate only as a sorcery.';

function perm(id: string, controller: string, name: string, typeLine: string, extra: Record<string, any> = {}) {
  return { id, controller, owner: controller, tapped: false, summoningSickness: false, counters: {}, damage: 0,
    card: { id: id + '_card', name, type_line: typeLine, oracle_text: '', zone: 'battlefield', ...extra } };
}

function setup(gameId: string, battlefield: any[], pool: Record<string, number>, energy: number) {
  createGameIfNotExists(gameId, 'commander', 40);
  const game = ensureGame(gameId) as any;
  const players = ['p1', 'p2'];
  game.gameId = gameId;
  const st = game.state as any;
  st.players = players.map((id) => ({ id, name: id.toUpperCase(), spectator: false, life: 40 }));
  st.life = { p1: 40, p2: 40 };
  st.turnPlayer = 'p1';
  st.priority = 'p1';
  st.phase = 'main1';
  st.step = 'MAIN1';
  st.stack = [];
  st.energy = { p1: energy, p2: 0 };
  st.manaPool = { p1: { white: 0, blue: 0, black: 0, red: 0, green: 0, colorless: 0, ...pool }, p2: { white: 0, blue: 0, black: 0, red: 0, green: 0, colorless: 0 } };
  const library = Array.from({ length: 6 }, (_, i) => ({ id: 'lib_' + i, name: 'Library Card ' + i, type_line: 'Instant', zone: 'library' }));
  st.zones = Object.fromEntries(players.map((id) => [id, { hand: [], handCount: 0, graveyard: [], graveyardCount: 0,
    library: id === 'p1' ? library.slice() : [], libraryCount: id === 'p1' ? library.length : 0, exile: [], exileCount: 0 }]));
  game.libraries = new Map([['p1', library.slice()], ['p2', []]]);
  st.battlefield = battlefield;
  const emitted: Emitted = [];
  const io = {
    to: (room: string) => ({ emit: (event: string, payload: any) => emitted.push({ room, event, payload }) }),
    emit: (event: string, payload: any) => emitted.push({ event, payload }),
    sockets: { sockets: new Map() },
  } as any;
  const sockets: Record<string, Record<string, Function>> = {};
  for (const id of players) {
    const handlers: Record<string, Function> = {};
    const socket = { id, data: { playerId: id, spectator: false, gameId }, rooms: new Set<string>([gameId]),
      on: (event: string, handler: Function) => { handlers[event] = handler; },
      emit: (event: string, payload: any) => emitted.push({ event, payload }) } as any;
    io.sockets.sockets.set(id, socket);
    registerGameActions(io, socket);
    registerInteractionHandlers(io, socket);
    registerResolutionHandlers(io, socket);
    sockets[id] = handlers;
  }
  return { game, st, emitted, sockets };
}

const pending = (gameId: string, type: string) => ResolutionQueueManager.getQueue(gameId).steps
  .filter((s: any) => s.status === 'pending' && s.type === type) as any[];
const errors = (emitted: Emitted) => emitted.filter((e) => e.event === 'error').map((e) => e.payload?.code);
const byId = (st: any, id: string) => (st.battlefield as any[]).find((p) => p.id === id);

describe.each(['0', '1'])('Pay X {E} together with mana and {T} (IR primary=%s)', (mode) => {
  const gameId = 'am22_pay_x_energy_mana_' + mode;
  const saved = { s: process.env.ORACLE_IR_SPELL_PRIMARY, t: process.env.ORACLE_IR_TRIGGER_PRIMARY };
  const reset = async () => { ResolutionQueueManager.removeQueue(gameId); games.delete(gameId as any); try { await deleteGame(gameId); } catch { /* fresh */ } };
  beforeAll(async () => {
    await initDb();
    initializePriorityResolutionHandler({ to: () => ({ emit() {} }), emit() {}, sockets: { sockets: new Map() } } as any);
    initializeAIResolutionHandler({ to: () => ({ emit() {} }), emit() {}, sockets: { sockets: new Map() } } as any);
  });
  afterEach(async () => {
    process.env.ORACLE_IR_SPELL_PRIMARY = saved.s;
    process.env.ORACLE_IR_TRIGGER_PRIMARY = saved.t;
    await reset();
  });
  const begin = async () => { process.env.ORACLE_IR_SPELL_PRIMARY = mode; process.env.ORACLE_IR_TRIGGER_PRIMARY = mode; await reset(); };

  it('Sphinx of the Revelation: announce X, then pay {W}{U}{U}, tap and X energy, and draw X', async () => {
    await begin();
    const { game, st, emitted, sockets } = setup(gameId, [perm('sphinx', 'p1', 'Sphinx of the Revelation', 'Creature — Sphinx', { oracle_text: SPHINX, power: '3', toughness: '6' })],
      { white: 1, blue: 2, black: 1 }, 5);
    await sockets.p1.activateBattlefieldAbility({ gameId, permanentId: 'sphinx', abilityId: 'sphinx_card-ability-0' });
    expect(errors(emitted)).toEqual([]);
    const xStep = pending(gameId, ResolutionStepType.X_VALUE_SELECTION)[0];
    expect(xStep?.maxValue).toBe(5);
    expect(st.manaPool.p1.blue).toBe(2);
    await sockets.p1.submitResolutionResponse({ gameId, stepId: String(xStep.id), selections: 3 });
    expect(errors(emitted)).toEqual([]);
    expect(st.energy.p1).toBe(2);
    expect(st.manaPool.p1).toMatchObject({ white: 0, blue: 0, black: 1 });
    expect(byId(st, 'sphinx').tapped).toBe(true);
    expect(st.stack.length).toBe(1);
    game.resolveTopOfStack();
    expect(st.zones.p1.hand.length).toBe(3);
    const events = getEvents(gameId).map((e: any) => ({ type: e.type, ...(e.payload || {}) }));
    const removed = events.filter((e: any) => e.type === 'removeManaFromPool').reduce((n: number, e: any) => n + Number(e.amount || 0), 0);
    expect(removed).toBe(3);
    expect(events.some((e: any) => e.type === 'permanent_tapped' && (e.permanentIds || []).includes('sphinx'))).toBe(true);

    const replay = createInitialGameState(gameId + '_replay') as any;
    replay.state.players = st.players;
    replay.state.battlefield = [perm('sphinx', 'p1', 'Sphinx of the Revelation', 'Creature — Sphinx', { oracle_text: SPHINX })];
    replay.state.manaPool = { p1: { white: 1, blue: 2, black: 1, red: 0, green: 0, colorless: 0 } };
    replay.replay(events.filter((e: any) => e.type === 'removeManaFromPool' || e.type === 'permanent_tapped'));
    expect(replay.state.manaPool.p1).toMatchObject({ white: 0, blue: 0, black: 1 });
    expect(replay.state.battlefield[0].tapped).toBe(true);
  });

  it('Sphinx of the Revelation without the mana is refused after X and nothing is paid', async () => {
    await begin();
    const { st, emitted, sockets } = setup(gameId, [perm('sphinx', 'p1', 'Sphinx of the Revelation', 'Creature — Sphinx', { oracle_text: SPHINX })], { white: 1 }, 5);
    await sockets.p1.activateBattlefieldAbility({ gameId, permanentId: 'sphinx', abilityId: 'sphinx_card-ability-0' });
    const xStep = pending(gameId, ResolutionStepType.X_VALUE_SELECTION)[0];
    expect(xStep).toBeDefined();
    await sockets.p1.submitResolutionResponse({ gameId, stepId: String(xStep.id), selections: 2 });
    expect(errors(emitted)).toContain('INSUFFICIENT_MANA');
    expect(st.energy.p1).toBe(5);
    expect(st.manaPool.p1.white).toBe(1);
    expect(byId(st, 'sphinx').tapped).toBe(false);
    expect(st.stack.length).toBe(0);
  });

  it('HELIOS One: X picks a mana-value-X target, then {3}, {T}, X energy and the land itself are paid', async () => {
    await begin();
    const { game, st, emitted, sockets } = setup(gameId, [
      perm('helios', 'p1', 'HELIOS One', 'Land', { oracle_text: HELIOS }),
      perm('two', 'p2', 'Two Drop', 'Artifact', { mana_cost: '{2}', cmc: 2 }),
      perm('three', 'p2', 'Three Drop', 'Artifact', { mana_cost: '{3}', cmc: 3 }),
    ], { colorless: 3 }, 2);
    await sockets.p1.activateBattlefieldAbility({ gameId, permanentId: 'helios', abilityId: 'helios_card-ability-2' });
    expect(errors(emitted)).toEqual([]);
    const xStep = pending(gameId, ResolutionStepType.X_VALUE_SELECTION)[0];
    await sockets.p1.submitResolutionResponse({ gameId, stepId: String(xStep.id), selections: 2 });
    const target = pending(gameId, ResolutionStepType.TARGET_SELECTION)[0];
    expect(target.validTargets.map((t: any) => t.id)).toEqual(['two']);
    expect(st.manaPool.p1.colorless).toBe(3);
    await sockets.p1.submitResolutionResponse({ gameId, stepId: String(target.id), selections: ['two'] });
    expect(errors(emitted)).toEqual([]);
    expect(st.energy.p1).toBe(0);
    expect(st.manaPool.p1.colorless).toBe(0);
    expect(byId(st, 'helios')).toBeUndefined();
    expect(st.zones.p1.graveyard.map((c: any) => c.id)).toContain('helios_card');
    game.resolveTopOfStack();
    expect(byId(st, 'two')).toBeUndefined();
    expect(byId(st, 'three')).toBeDefined();
  });
});
