import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createGameIfNotExists, deleteGame, initDb } from '../src/db/index.js';
import { registerGameActions } from '../src/socket/game-actions.js';
import { registerInteractionHandlers } from '../src/socket/interaction.js';
import { initializeAIResolutionHandler, initializePriorityResolutionHandler, registerResolutionHandlers } from '../src/socket/resolution.js';
import { ensureGame } from '../src/socket/util.js';
import { games } from '../src/socket/socket.js';
import { ResolutionQueueManager, ResolutionStepType } from '../src/state/resolution/index.js';
import '../src/state/modules/priority.js';

// Sacrifice costs that list several requirements or alternatives were refused as unsupported:
// "Sacrifice a green creature, a white creature, and a blue creature" (Angel's Herald) and
// "Sacrifice another creature or an enchantment" only accepted the first type. The existing
// sacrifice prompt now takes the whole list and checks that each requirement gets its own permanent.

type Emitted = Array<{ room?: string; event: string; payload: any }>;
const HERALD = "{2}{W}, {T}, Sacrifice a green creature, a white creature, and a blue creature: Search your library for a card named Empyrial Archangel, put it onto the battlefield, then shuffle.";
const PRIEST = 'Whenever you sacrifice a permanent, this creature gets +2/+0 until end of turn.\n{2}, Sacrifice another creature or an enchantment: This creature gains first strike until end of turn.';
const FREYALISE = "{T}, Sacrifice a red or white creature: This creature deals damage to any target equal to half the sacrificed creature's power, rounded down.";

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

describe.each(['0', '1'])('Sacrifice costs with several requirements or alternatives (IR primary=%s)', (mode) => {
  const gameId = 'am22_sacrifice_requirement_lists_' + mode;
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
  const heraldBoard = (extra: any[] = []) => [
    perm('herald', 'p1', "Angel's Herald", 'Creature — Human Cleric', { oracle_text: HERALD, colors: ['W'], power: '1', toughness: '1' }),
    creature('green', ['G']), creature('white', ['W']), creature('white2', ['W']), creature('blue', ['U']),
    perm('forest', 'p1', 'Forest', 'Basic Land — Forest'), ...extra,
  ];

  it("Angel's Herald needs one green, one white and one blue creature; a wrong set is refused, the right one is paid", async () => {
    await begin();
    const { st, emitted, sockets } = setup(gameId, heraldBoard(), { white: 1, colorless: 2 });
    await sockets.p1.activateBattlefieldAbility({ gameId, permanentId: 'herald', abilityId: 'herald_card-ability-0' });
    expect(errors(emitted)).toEqual([]);
    const step = sacStep(gameId);
    expect(step?.minTargets).toBe(3);
    expect(step.validTargets.map((t: any) => t.id).sort()).toEqual(['blue', 'green', 'herald', 'white', 'white2']);
    await sockets.p1.submitResolutionResponse({ gameId, stepId: String(step.id), selections: ['white', 'white2', 'blue'] });
    expect(errors(emitted)).toContain('INVALID_SELECTION');
    expect(onField(st)).toEqual(['blue', 'forest', 'green', 'herald', 'white', 'white2']);
    expect(st.manaPool.p1.white).toBe(1);
    emitted.length = 0;
    const retry = sacStep(gameId) ?? (await sockets.p1.activateBattlefieldAbility({ gameId, permanentId: 'herald', abilityId: 'herald_card-ability-0' }), sacStep(gameId));
    await sockets.p1.submitResolutionResponse({ gameId, stepId: String(retry.id), selections: ['white', 'green', 'blue'] });
    expect(errors(emitted)).toEqual([]);
    expect(onField(st)).toEqual(['forest', 'herald', 'white2']);
    expect(st.manaPool.p1).toMatchObject({ white: 0, colorless: 0 });
    expect((st.battlefield as any[]).find((p) => p.id === 'herald').tapped).toBe(true);
    expect(st.stack.length).toBe(1);
  });

  it("Angel's Herald without a blue creature is refused before anything is paid", async () => {
    await begin();
    const board = heraldBoard().filter((p) => p.id !== 'blue');
    const { st, emitted, sockets } = setup(gameId, board, { white: 1, colorless: 2 });
    await sockets.p1.activateBattlefieldAbility({ gameId, permanentId: 'herald', abilityId: 'herald_card-ability-0' });
    expect(errors(emitted)).toContain('INSUFFICIENT_SACRIFICE_TARGETS');
    expect(sacStep(gameId)).toBeUndefined();
    expect(st.manaPool.p1.white).toBe(1);
  });

  it('Slaughter-Priest of Mogis can sacrifice an enchantment, but not itself', async () => {
    await begin();
    const { st, emitted, sockets } = setup(gameId, [
      perm('priest', 'p1', 'Slaughter-Priest of Mogis', 'Creature — Minotaur Shaman', { oracle_text: PRIEST, colors: ['B', 'R'], power: '2', toughness: '2' }),
      perm('ench', 'p1', 'Pacifism Copy', 'Enchantment'),
    ], { colorless: 2 });
    await sockets.p1.activateBattlefieldAbility({ gameId, permanentId: 'priest', abilityId: 'priest_card-ability-0' });
    expect(errors(emitted)).toEqual([]);
    const step = sacStep(gameId);
    expect(step.validTargets.map((t: any) => t.id)).toEqual(['ench']);
    await sockets.p1.submitResolutionResponse({ gameId, stepId: String(step.id), selections: ['ench'] });
    expect(errors(emitted)).toEqual([]);
    expect(onField(st)).toEqual(['priest']);
    expect(st.stack.length).toBe(1);
  });

  it('Freyalise Supplicant offers red or white creatures; cancelling pays nothing', async () => {
    await begin();
    const { st, emitted, sockets } = setup(gameId, [
      perm('frey', 'p1', 'Freyalise Supplicant', 'Creature — Human Cleric', { oracle_text: FREYALISE, colors: ['G'], power: '1', toughness: '1' }),
      creature('red', ['R']), creature('white', ['W']), creature('green', ['G']),
    ], {});
    await sockets.p1.activateBattlefieldAbility({ gameId, permanentId: 'frey', abilityId: 'frey_card-ability-0' });
    expect(errors(emitted)).toEqual([]);
    // "any target" is chosen before the cost (CR 601.2c, 601.2h).
    const targetStep = ResolutionQueueManager.getQueue(gameId).steps
      .find((s: any) => s.status === 'pending' && s.type === ResolutionStepType.TARGET_SELECTION && !s.sacrificeAbilityAsCost) as any;
    if (targetStep) await sockets.p1.submitResolutionResponse({ gameId, stepId: String(targetStep.id), selections: ['p2'] });
    expect(errors(emitted)).toEqual([]);
    const step = sacStep(gameId);
    expect(step.validTargets.map((t: any) => t.id).sort()).toEqual(['red', 'white']);
    await sockets.p1.submitResolutionResponse({ gameId, stepId: String(step.id), selections: [], cancelled: true });
    expect(onField(st)).toEqual(['frey', 'green', 'red', 'white']);
    expect((st.battlefield as any[]).find((p) => p.id === 'frey').tapped).toBe(false);
    expect(st.stack.length).toBe(0);
  });

  it('Greater Gargadon on the battlefield is not suspended, so its sacrifice ability cannot be activated', async () => {
    await begin();
    const GARGADON = 'Suspend 10—{R}\nSacrifice an artifact, creature, or land: Remove a time counter from this card. Activate only if this card is suspended.';
    const { st, emitted, sockets } = setup(gameId, [
      perm('garg', 'p1', 'Greater Gargadon', 'Creature — Beast', { oracle_text: GARGADON, colors: ['R'], power: '9', toughness: '7' }),
      perm('forest', 'p1', 'Forest', 'Basic Land — Forest'),
    ], {});
    await sockets.p1.activateBattlefieldAbility({ gameId, permanentId: 'garg', abilityId: 'garg_card-ability-0' });
    expect(errors(emitted)).toContain('ACTIVATION_CONDITION_NOT_MET');
    expect(sacStep(gameId)).toBeUndefined();
    expect(onField(st)).toEqual(['forest', 'garg']);
  });
});
