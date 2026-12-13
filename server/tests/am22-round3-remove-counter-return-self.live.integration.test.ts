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


type Emitted = Array<{ room?: string; event: string; payload: any }>;

function perm(id: string, controller: string, name: string, typeLine: string, extra: Record<string, any> = {}) {
  return { id, controller, owner: controller, tapped: false, summoningSickness: false, counters: {}, damage: 0,
    card: { id: id + '_card', name, type_line: typeLine, oracle_text: '', zone: 'battlefield', ...extra } };
}
const creature = (id: string, colors: string[]) => perm(id, 'p1', id, 'Creature — Bear', { colors, power: '2', toughness: '2' });

function setup(gameId: string, battlefield: any[], pool: Record<string, number>) {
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
  st.manaPool = { p1: { white: 0, blue: 0, black: 0, red: 0, green: 0, colorless: 0, ...pool }, p2: { white: 0, blue: 0, black: 0, red: 0, green: 0, colorless: 0 } };
  st.zones = Object.fromEntries(players.map((id) => [id, { hand: [], handCount: 0, graveyard: [], graveyardCount: 0,
    library: [], libraryCount: 0, exile: [], exileCount: 0 }]));
  game.libraries = new Map([['p1', []], ['p2', []]]);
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

const sacStep = (gameId: string) => ResolutionQueueManager.getQueue(gameId).steps
  .find((s: any) => s.status === 'pending' && s.type === ResolutionStepType.TARGET_SELECTION && s.sacrificeAbilityAsCost === true) as any;
const errors = (emitted: Emitted) => emitted.filter((e) => e.event === 'error').map((e) => e.payload?.code);
const onField = (st: any) => (st.battlefield as any[]).map((p) => p.id).sort();


// "{T}, Remove an eon counter from this land and return it to its owner's hand: Take an extra turn after this one."
// (Magosi, the Waterveil) was refused after the remove-counter clause learned to stop at "and"; the
// return-to-hand part is a source-only cost paid together with the counter removal.
const MAGOSI = "This land enters tapped.\n{T}: Add {U}.\n{U}, {T}: Put an eon counter on this land. Skip your next turn.\n{T}, Remove an eon counter from this land and return it to its owner's hand: Take an extra turn after this one.";

describe.each(['0', '1'])('Remove a counter and return the source to hand (IR primary=%s)', (mode) => {
  const gameId = 'am22_remove_counter_return_self_' + mode;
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

  it('Magosi removes its eon counter, returns to its owner\'s hand and puts the extra turn on the stack', async () => {
    await begin();
    const { st, emitted, sockets } = setup(gameId, [perm('magosi', 'p1', 'Magosi, the Waterveil', 'Land', { oracle_text: MAGOSI })], {});
    (st.battlefield[0] as any).counters = { eon: 1 };
    await sockets.p1.activateBattlefieldAbility({ gameId, permanentId: 'magosi', abilityId: 'magosi_card-ability-2' });
    expect(errors(emitted)).toEqual([]);
    expect(onField(st)).toEqual([]);
    expect((st.zones.p1.hand as any[]).map((c) => c.name)).toContain('Magosi, the Waterveil');
    expect(st.stack.length).toBe(1);
  });

  it('Magosi without an eon counter is refused and stays on the battlefield', async () => {
    await begin();
    const { st, emitted, sockets } = setup(gameId, [perm('magosi', 'p1', 'Magosi, the Waterveil', 'Land', { oracle_text: MAGOSI })], {});
    await sockets.p1.activateBattlefieldAbility({ gameId, permanentId: 'magosi', abilityId: 'magosi_card-ability-2' });
    expect(errors(emitted)).toContain('INSUFFICIENT_COUNTERS');
    expect(onField(st)).toEqual(['magosi']);
    expect(st.stack.length).toBe(0);
  });
  it('the replayed activation records and replays returning Magosi to its owner\'s hand', async () => {
    await begin();
    const { st, sockets } = setup(gameId, [perm('magosi', 'p1', 'Magosi, the Waterveil', 'Land', { oracle_text: MAGOSI })], {});
    (st.battlefield[0] as any).counters = { eon: 1 };
    await sockets.p1.activateBattlefieldAbility({ gameId, permanentId: 'magosi', abilityId: 'magosi_card-ability-2' });
    const events = getEvents(gameId).map((e: any) => ({ type: e.type, ...(e.payload || {}) }));
    const activation = events.find((e: any) => e.type === 'activateBattlefieldAbility') as any;
    expect(activation?.returnedPermanentsToHandForCost).toEqual(['magosi']);
    const replay = createInitialGameState(gameId + '_replay') as any;
    replay.state.players = st.players;
    replay.state.zones = { p1: { hand: [], handCount: 0, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0, libraryCount: 0 } };
    replay.state.battlefield = [{ ...perm('magosi', 'p1', 'Magosi, the Waterveil', 'Land', { oracle_text: MAGOSI }), counters: { eon: 1 } }];
    replay.replay([activation]);
    expect(replay.state.battlefield.map((p: any) => p.id)).toEqual([]);
    expect((replay.state.zones.p1.hand as any[]).map((c: any) => c.name)).toContain('Magosi, the Waterveil');
  });
});
