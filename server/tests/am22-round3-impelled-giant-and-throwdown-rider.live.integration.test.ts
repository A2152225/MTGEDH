import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createGameIfNotExists, deleteGame, initDb } from '../src/db/index.js';
import { registerGameActions } from '../src/socket/game-actions.js';
import { registerInteractionHandlers } from '../src/socket/interaction.js';
import { initializeAIResolutionHandler, initializePriorityResolutionHandler, registerResolutionHandlers } from '../src/socket/resolution.js';
import { ensureGame, getEffectivePower } from '../src/socket/util.js';
import { games } from '../src/socket/socket.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';
import '../src/state/modules/priority.js';

// Impelled Giant: "Tap an untapped red creature you control other than this creature" was refused as an
// unsupported cost. Lethal Throwdown: "If the modified creature was sacrificed, draw a card" never drew,
// because the cost snapshot did not say whether the sacrificed creature was modified (CR 700.9).

type Emitted = Array<{ room?: string; event: string; payload: any }>;
function perm(id: string, controller: string, name: string, typeLine: string, extra: Record<string, any> = {}, permExtra: Record<string, any> = {}) {
  return { id, controller, owner: controller, tapped: false, summoningSickness: false, counters: {}, damage: 0, ...permExtra,
    card: { id: id + '_card', name, type_line: typeLine, oracle_text: '', colors: [], zone: 'battlefield', ...extra } };
}
function setup(gameId: string, battlefield: any[], hand: any[] = []) {
  createGameIfNotExists(gameId, 'commander', 40);
  const game = ensureGame(gameId) as any;
  game.gameId = gameId;
  const st = game.state as any;
  const players = ['p1', 'p2'];
  st.players = players.map((id) => ({ id, name: id.toUpperCase(), spectator: false, life: 40 }));
  st.life = { p1: 40, p2: 40 };
  st.turnPlayer = 'p1'; st.priority = 'p1'; st.phase = 'precombatMain'; st.step = 'MAIN1'; st.stack = [];
  st.manaPool = Object.fromEntries(players.map((id) => [id, { white: 0, blue: 0, black: 0, red: 0, green: 0, colorless: 0 }]));
  const library = Array.from({ length: 4 }, (_, i) => ({ id: 'lib_' + i, name: 'Library Card ' + i, type_line: 'Instant', zone: 'library' }));
  st.zones = Object.fromEntries(players.map((id) => [id, { hand: id === 'p1' ? hand.map((c) => ({ ...c, zone: 'hand' })) : [], handCount: id === 'p1' ? hand.length : 0,
    graveyard: [], graveyardCount: 0, library: id === 'p1' ? library.slice() : [], libraryCount: id === 'p1' ? 4 : 0, exile: [], exileCount: 0 }]));
  game.libraries = new Map([['p1', library.slice()], ['p2', []]]);
  st.battlefield = battlefield;
  const emitted: Emitted = [];
  const io = { to: (room: string) => ({ emit: (event: string, payload: any) => emitted.push({ room, event, payload }) }),
    emit: (event: string, payload: any) => emitted.push({ event, payload }), sockets: { sockets: new Map() } } as any;
  const handlers: Record<string, Function> = {};
  const socket = { id: 'p1', data: { playerId: 'p1', spectator: false, gameId }, rooms: new Set<string>([gameId]),
    on: (event: string, handler: Function) => { handlers[event] = handler; }, emit: (event: string, payload: any) => emitted.push({ event, payload }) } as any;
  io.sockets.sockets.set('p1', socket);
  registerGameActions(io, socket); registerInteractionHandlers(io, socket); registerResolutionHandlers(io, socket);
  return { game, st, emitted, handlers };
}
const pending = (gameId: string, type: string) => ResolutionQueueManager.getQueue(gameId).steps.find((s: any) => s.status === 'pending' && s.type === type) as any;
const errors = (emitted: Emitted) => emitted.filter((e) => e.event === 'error').map((e) => e.payload?.code + ':' + e.payload?.message);
const THROWDOWN = { id: 'throwdown', name: 'Lethal Throwdown', mana_cost: '{0}', manaCost: '{0}', type_line: 'Sorcery', colors: ['B'],
  oracle_text: 'As an additional cost to cast this spell, sacrifice a creature or sacrifice a modified creature. (Equipment, Auras you control, and counters are modifications.)\nDestroy target creature or planeswalker. If the modified creature was sacrificed, draw a card.' };

describe.each(['0', '1'])('Impelled Giant other-than-this tap cost and Lethal Throwdown modified rider (IR primary=%s)', (mode) => {
  const gameId = 'am22_round3_misc_' + mode;
  const saved = { s: process.env.ORACLE_IR_SPELL_PRIMARY, t: process.env.ORACLE_IR_TRIGGER_PRIMARY };
  const reset = async () => { ResolutionQueueManager.removeQueue(gameId); games.delete(gameId as any); try { await deleteGame(gameId); } catch { /* fresh */ } };
  beforeAll(async () => {
    await initDb();
    initializePriorityResolutionHandler({ to: () => ({ emit() {} }), emit() {}, sockets: { sockets: new Map() } } as any);
    initializeAIResolutionHandler({ to: () => ({ emit() {} }), emit() {}, sockets: { sockets: new Map() } } as any);
  });
  afterEach(async () => { process.env.ORACLE_IR_SPELL_PRIMARY = saved.s; process.env.ORACLE_IR_TRIGGER_PRIMARY = saved.t; await reset(); });
  const begin = async () => { process.env.ORACLE_IR_SPELL_PRIMARY = mode; process.env.ORACLE_IR_TRIGGER_PRIMARY = mode; await reset(); };

  it('Impelled Giant taps another red creature, not itself, and gets +X/+0 equal to its power', async () => {
    await begin();
    const { game, st, emitted, handlers } = setup(gameId, [
      perm('giant', 'p1', 'Impelled Giant', 'Creature — Giant Warrior', { colors: ['R'], power: '3', toughness: '3', oracle_text: 'Trample\nTap an untapped red creature you control other than this creature: This creature gets +X/+0 until end of turn, where X is the power of the creature tapped this way.' }),
      perm('ogre', 'p1', 'Red Ogre', 'Creature — Ogre', { colors: ['R'], power: '4', toughness: '4' }),
      perm('elf', 'p1', 'Green Elf', 'Creature — Elf', { colors: ['G'], power: '1', toughness: '1' }),
    ]);
    await handlers.activateBattlefieldAbility({ gameId, permanentId: 'giant', abilityId: 'giant_card-ability-0' });
    expect(errors(emitted)).toEqual([]);
    const step = pending(gameId, 'tap_untap_target');
    expect(step?.targetFilter?.excludeSource).toBe(true);
    await handlers.submitResolutionResponse({ gameId, stepId: step.id, selections: { targetIds: ['giant'], action: 'tap' } });
    expect(st.battlefield.find((p: any) => p.id === 'giant').tapped).toBe(false);
    emitted.length = 0;
    const again = pending(gameId, 'tap_untap_target') || step;
    await handlers.submitResolutionResponse({ gameId, stepId: again.id, selections: { targetIds: ['ogre'], action: 'tap' } });
    expect(errors(emitted)).toEqual([]);
    expect(st.battlefield.find((p: any) => p.id === 'ogre').tapped).toBe(true);
    while (st.stack.length > 0) game.resolveTopOfStack();
    expect(getEffectivePower(st.battlefield.find((p: any) => p.id === 'giant'), st)).toBe(7);
  });

  it.each([[true, 1], [false, 0]])('Lethal Throwdown sacrificing a creature (modified=%s) draws %i card(s)', async (modified, draws) => {
    await begin();
    const { game, st, emitted, handlers } = setup(gameId, [
      perm('mine', 'p1', 'Runeclaw Bear', 'Creature — Bear', { power: '2', toughness: '2' }, modified ? { counters: { '+1/+1': 1 } } : {}),
      perm('theirs', 'p2', 'Grizzly Bears', 'Creature — Bear', { power: '2', toughness: '2' }),
    ], [THROWDOWN]);
    await handlers.requestCastSpell({ gameId, cardId: 'throwdown' });
    const ts = pending(gameId, 'target_selection');
    await handlers.submitResolutionResponse({ gameId, stepId: String(ts.id), selections: ['theirs'] });
    const cost = pending(gameId, 'additional_cost_payment');
    await handlers.submitResolutionResponse({ gameId, stepId: String(cost.id), selections: ['mine'] });
    const pay = pending(gameId, 'mana_payment_choice');
    if (pay) await handlers.submitResolutionResponse({ gameId, stepId: String(pay.id), selections: { payment: [] } });
    expect(errors(emitted)).toEqual([]);
    const handBefore = st.zones.p1.hand.length;
    game.resolveTopOfStack();
    expect(st.battlefield.some((p: any) => p.id === 'theirs')).toBe(false);
    expect(st.zones.p1.hand.length - handBefore).toBe(draws);
  });
});
