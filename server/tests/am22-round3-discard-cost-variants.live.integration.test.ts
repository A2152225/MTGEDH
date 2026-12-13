import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createGameIfNotExists, deleteGame, initDb } from '../src/db/index.js';
import { registerGameActions } from '../src/socket/game-actions.js';
import { registerInteractionHandlers } from '../src/socket/interaction.js';
import { initializeAIResolutionHandler, initializePriorityResolutionHandler, registerResolutionHandlers } from '../src/socket/resolution.js';
import { ensureGame } from '../src/socket/util.js';
import { games } from '../src/socket/socket.js';
import { ResolutionQueueManager, ResolutionStepType } from '../src/state/resolution/index.js';
import '../src/state/modules/priority.js';

// Discard costs with alternatives ("Discard a land card or Shrine card") or a name constraint
// ("three cards with different names", "two nonland cards with the same name") were refused as
// unsupported. The discard prompt now offers only qualifying cards and checks the name rule.

type Emitted = Array<{ room?: string; event: string; payload: any }>;
const SANCTUM = '{1}, Discard a land card or Shrine card: Sanctum of Shattered Heights deals X damage to target creature or planeswalker, where X is the number of Shrines you control.';
const ORMOS = 'Flying\nIf you would draw a card while your library has no cards in it, instead put five +1/+1 counters on Ormos.\n{1}{U}{U}, Discard three cards with different names: Draw five cards.';
const CHIMES = 'Flying\nDiscard two nonland cards with the same name: Draw four cards.';

function perm(id: string, controller: string, name: string, typeLine: string, extra: Record<string, any> = {}) {
  return { id, controller, owner: controller, tapped: false, summoningSickness: false, counters: {}, damage: 0,
    card: { id: id + '_card', name, type_line: typeLine, oracle_text: '', zone: 'battlefield', ...extra } };
}
const card = (id: string, name: string, type_line: string) => ({ id, name, type_line, zone: 'hand', oracle_text: '' });

function setup(gameId: string, battlefield: any[], hand: any[], pool: Record<string, number>) {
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
  const library = Array.from({ length: 8 }, (_, i) => ({ id: 'lib_' + i, name: 'Library Card ' + i, type_line: 'Instant', zone: 'library' }));
  st.zones = Object.fromEntries(players.map((id) => [id, { hand: id === 'p1' ? hand : [], handCount: id === 'p1' ? hand.length : 0, graveyard: [], graveyardCount: 0,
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

const pendingOf = (gameId: string, type: string) => ResolutionQueueManager.getQueue(gameId).steps
  .find((s: any) => s.status === 'pending' && s.type === type) as any;
const errors = (emitted: Emitted) => emitted.filter((e) => e.event === 'error').map((e) => e.payload?.code);
const handIds = (st: any) => (st.zones.p1.hand as any[]).map((c) => c.id).sort();

describe.each(['0', '1'])('Discard cost variants (IR primary=%s)', (mode) => {
  const gameId = 'am22_discard_cost_variants_' + mode;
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

  it('Sanctum of Shattered Heights offers land and Shrine cards only and is paid by discarding one', async () => {
    await begin();
    const { st, emitted, sockets } = setup(gameId, [
      perm('sanctum', 'p1', 'Sanctum of Shattered Heights', 'Legendary Enchantment — Shrine', { oracle_text: SANCTUM }),
      perm('bear', 'p2', 'Grizzly Bears', 'Creature — Bear', { power: '2', toughness: '2' }),
    ], [card('h_land', 'Forest', 'Basic Land — Forest'), card('h_shrine', 'Sanctum of Stone Fangs', 'Legendary Enchantment — Shrine'), card('h_bolt', 'Lightning Bolt', 'Instant')], { colorless: 1 });
    await sockets.p1.activateBattlefieldAbility({ gameId, permanentId: 'sanctum', abilityId: 'sanctum_card-ability-0' });
    expect(errors(emitted)).toEqual([]);
    const target = ResolutionQueueManager.getQueue(gameId).steps
      .find((s: any) => s.status === 'pending' && s.type === ResolutionStepType.TARGET_SELECTION) as any;
    if (target) await sockets.p1.submitResolutionResponse({ gameId, stepId: String(target.id), selections: ['bear'] });
    expect(errors(emitted)).toEqual([]);
    const step = pendingOf(gameId, ResolutionStepType.DISCARD_SELECTION);
    expect(step.hand.map((c: any) => c.id).sort()).toEqual(['h_land', 'h_shrine']);
    await sockets.p1.submitResolutionResponse({ gameId, stepId: String(step.id), selections: ['h_shrine'] });
    expect(errors(emitted)).toEqual([]);
    expect(handIds(st)).toEqual(['h_bolt', 'h_land']);
    const lateTarget = ResolutionQueueManager.getQueue(gameId).steps
      .find((s: any) => s.status === 'pending' && s.type === ResolutionStepType.TARGET_SELECTION) as any;
    if (lateTarget) await sockets.p1.submitResolutionResponse({ gameId, stepId: String(lateTarget.id), selections: ['bear'] });
    expect(errors(emitted)).toEqual([]);
    expect(st.manaPool.p1.colorless).toBe(0);
    expect(st.stack.length).toBe(1);
  });

  it('Ormos refuses three cards when two share a name and accepts three different names', async () => {
    await begin();
    const { st, emitted, sockets } = setup(gameId, [perm('ormos', 'p1', 'Ormos, Archive Keeper', 'Legendary Creature — Sphinx', { oracle_text: ORMOS, power: '5', toughness: '5' })],
      [card('a1', 'Opt', 'Instant'), card('a2', 'Opt', 'Instant'), card('b', 'Shock', 'Instant'), card('c', 'Island', 'Basic Land — Island')], { blue: 2, colorless: 1 });
    await sockets.p1.activateBattlefieldAbility({ gameId, permanentId: 'ormos', abilityId: 'ormos_card-ability-0' });
    expect(errors(emitted)).toEqual([]);
    const step = pendingOf(gameId, ResolutionStepType.DISCARD_SELECTION);
    expect(step?.discardCount).toBe(3);
    await sockets.p1.submitResolutionResponse({ gameId, stepId: String(step.id), selections: ['a1', 'a2', 'b'] });
    expect(errors(emitted)).toContain('INVALID_SELECTION');
    expect(handIds(st)).toEqual(['a1', 'a2', 'b', 'c']);
    emitted.length = 0;
    // The refused answer ends that prompt, as for any invalid discard answer; activate again.
    const again = pendingOf(gameId, ResolutionStepType.DISCARD_SELECTION)
      ?? (await sockets.p1.activateBattlefieldAbility({ gameId, permanentId: 'ormos', abilityId: 'ormos_card-ability-0' }), pendingOf(gameId, ResolutionStepType.DISCARD_SELECTION));
    await sockets.p1.submitResolutionResponse({ gameId, stepId: String(again.id), selections: ['a1', 'b', 'c'] });
    expect(errors(emitted)).toEqual([]);
    expect(handIds(st)).toEqual(['a2']);
    expect(st.stack.length).toBe(1);
  });

  it('Sphinx of the Chimes needs two nonland cards with the same name', async () => {
    await begin();
    const { st, emitted, sockets } = setup(gameId, [perm('chimes', 'p1', 'Sphinx of the Chimes', 'Creature — Sphinx', { oracle_text: CHIMES, power: '5', toughness: '6' })],
      [card('o1', 'Opt', 'Instant'), card('o2', 'Opt', 'Instant'), card('s', 'Shock', 'Instant'), card('i1', 'Island', 'Basic Land — Island'), card('i2', 'Island', 'Basic Land — Island')], {});
    await sockets.p1.activateBattlefieldAbility({ gameId, permanentId: 'chimes', abilityId: 'chimes_card-ability-0' });
    expect(errors(emitted)).toEqual([]);
    const step = pendingOf(gameId, ResolutionStepType.DISCARD_SELECTION);
    expect(step.hand.map((c: any) => c.id).sort()).toEqual(['o1', 'o2', 's']);
    await sockets.p1.submitResolutionResponse({ gameId, stepId: String(step.id), selections: ['o1', 's'] });
    expect(errors(emitted)).toContain('INVALID_SELECTION');
    emitted.length = 0;
    const again = pendingOf(gameId, ResolutionStepType.DISCARD_SELECTION)
      ?? (await sockets.p1.activateBattlefieldAbility({ gameId, permanentId: 'chimes', abilityId: 'chimes_card-ability-0' }), pendingOf(gameId, ResolutionStepType.DISCARD_SELECTION));
    await sockets.p1.submitResolutionResponse({ gameId, stepId: String(again.id), selections: ['o1', 'o2'] });
    expect(errors(emitted)).toEqual([]);
    expect(handIds(st)).toEqual(['i1', 'i2', 's']);
    expect(st.stack.length).toBe(1);
  });

  it('Sphinx of the Chimes without a nonland pair is refused before anything is paid', async () => {
    await begin();
    const { emitted, sockets } = setup(gameId, [perm('chimes', 'p1', 'Sphinx of the Chimes', 'Creature — Sphinx', { oracle_text: CHIMES })],
      [card('o1', 'Opt', 'Instant'), card('s', 'Shock', 'Instant'), card('i1', 'Island', 'Basic Land — Island'), card('i2', 'Island', 'Basic Land — Island')], {});
    await sockets.p1.activateBattlefieldAbility({ gameId, permanentId: 'chimes', abilityId: 'chimes_card-ability-0' });
    expect(errors(emitted)).toContain('INSUFFICIENT_CARDS');
    expect(pendingOf(gameId, ResolutionStepType.DISCARD_SELECTION)).toBeUndefined();
  });

  it('Axiom Engraver removes an oil counter, taps and discards together, and draws', async () => {
    await begin();
    const AXIOM = 'This creature enters with two oil counters on it.\n{T}, Remove an oil counter from this creature, Discard a card: Draw a card.';
    const { game, st, emitted, sockets } = setup(gameId, [perm('axiom', 'p1', 'Axiom Engraver', 'Creature — Phyrexian Wizard', { oracle_text: AXIOM, power: '2', toughness: '2' })],
      [card('x', 'Shock', 'Instant'), card('y', 'Opt', 'Instant')], {});
    (st.battlefield[0] as any).counters = { oil: 2 };
    await sockets.p1.activateBattlefieldAbility({ gameId, permanentId: 'axiom', abilityId: 'axiom_card-ability-0' });
    expect(errors(emitted)).toEqual([]);
    const step = pendingOf(gameId, ResolutionStepType.DISCARD_SELECTION);
    expect(step?.discardCount).toBe(1);
    expect((st.battlefield[0] as any).counters.oil).toBe(2);
    await sockets.p1.submitResolutionResponse({ gameId, stepId: String(step.id), selections: ['x'] });
    expect(errors(emitted)).toEqual([]);
    expect((st.battlefield[0] as any).counters.oil).toBe(1);
    expect((st.battlefield[0] as any).tapped).toBe(true);
    expect(st.stack.length).toBe(1);
    game.resolveTopOfStack();
    expect(handIds(st)).toEqual(['lib_0', 'y'].sort());
  });

  it('Axiom Engraver without an oil counter is refused, and cancelling the discard removes nothing', async () => {
    await begin();
    const AXIOM = 'This creature enters with two oil counters on it.\n{T}, Remove an oil counter from this creature, Discard a card: Draw a card.';
    const { st, emitted, sockets } = setup(gameId, [perm('axiom', 'p1', 'Axiom Engraver', 'Creature — Phyrexian Wizard', { oracle_text: AXIOM })], [card('x', 'Shock', 'Instant')], {});
    await sockets.p1.activateBattlefieldAbility({ gameId, permanentId: 'axiom', abilityId: 'axiom_card-ability-0' });
    expect(errors(emitted)).toContain('INSUFFICIENT_COUNTERS');
    expect(pendingOf(gameId, ResolutionStepType.DISCARD_SELECTION)).toBeUndefined();
    emitted.length = 0;
    (st.battlefield[0] as any).counters = { oil: 1 };
    await sockets.p1.activateBattlefieldAbility({ gameId, permanentId: 'axiom', abilityId: 'axiom_card-ability-0' });
    const step = pendingOf(gameId, ResolutionStepType.DISCARD_SELECTION);
    await sockets.p1.submitResolutionResponse({ gameId, stepId: String(step.id), selections: [], cancelled: true });
    expect((st.battlefield[0] as any).counters.oil).toBe(1);
    expect((st.battlefield[0] as any).tapped).toBe(false);
    expect(handIds(st)).toEqual(['x']);
  });
});
