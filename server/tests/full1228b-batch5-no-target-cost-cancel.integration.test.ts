/**
 * Live socket path: a no-target spell with "sacrifice any number of creatures" (Corpse Cobble) asks
 * for the sacrifice before mana. Cancelling that prompt must roll the cast back like the targeted
 * path (Vicious Betrayal) does: card back in hand, nothing sacrificed, no pending cast or step.
 */
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createGameIfNotExists, deleteGame, initDb } from '../src/db/index.js';
import { registerGameActions } from '../src/socket/game-actions.js';
import { registerResolutionHandlers } from '../src/socket/resolution.js';
import { games } from '../src/socket/socket.js';
import { ensureGame } from '../src/socket/util.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';
import '../src/state/modules/priority.js';

const gameId = 'test_am84c_no_target_any_number_cancel';

const creature = (id: string, controller: string, name: string, power = '2') => ({
  id, controller, owner: controller, tapped: false, summoningSickness: false, counters: {},
  card: { id: `${id}_card`, name, type_line: 'Creature — Bear', power, toughness: '2', oracle_text: '' },
});
const emptyZones = () => ({ hand: [] as any[], handCount: 0, graveyard: [] as any[], graveyardCount: 0, library: [] as any[], libraryCount: 0, exile: [] as any[], exileCount: 0 });
const pool = (mana: Record<string, number> = {}) => ({ white: 0, blue: 0, black: 0, red: 0, green: 0, colorless: 0, ...mana });

const CORPSE_COBBLE = { id: 'cc', name: 'Corpse Cobble', mana_cost: '{U}{B}', type_line: 'Instant', cmc: 2, oracle_text: 'As an additional cost to cast this spell, sacrifice any number of creatures.\\nCreate an X/X blue and black Zombie creature token with menace, where X is the total power of the sacrificed creatures.' };
const CATHARTIC_REUNION = { id: 'cr', name: 'Sketch of a Cost', mana_cost: '{R}', type_line: 'Sorcery', cmc: 1, oracle_text: 'As an additional cost to cast this spell, discard a card.\nDraw two cards.' };
const VICIOUS_BETRAYAL = { id: 'vb', name: 'Vicious Betrayal', mana_cost: '{3}{B}{B}', type_line: 'Sorcery', cmc: 5, oracle_text: 'As an additional cost to cast this spell, sacrifice any number of creatures.\\nTarget creature gets +2/+2 until end of turn for each creature sacrificed this way.' };

function setup(hand: any[], mana: Record<string, number>) {
  ResolutionQueueManager.removeQueue(gameId);
  games.delete(gameId as any);
  createGameIfNotExists(gameId, 'commander', 40, undefined, 'p1');
  const game: any = ensureGame(gameId);
  game.state.players = [{ id: 'p1', name: 'P1', spectator: false, life: 40 }, { id: 'p2', name: 'P2', spectator: false, life: 40 }];
  game.state.life = { p1: 40, p2: 40 };
  game.state.startingLife = 40;
  game.state.phase = 'precombatMain';
  game.state.step = 'MAIN1';
  game.state.turnPlayer = 'p1';
  game.state.priority = 'p1';
  game.state.stack = [];
  game.state.manaPool = { p1: pool(mana), p2: pool() };
  game.state.battlefield = [creature('bear', 'p1', 'Bear', '3'), creature('elf', 'p1', 'Elf', '1'), creature('giant', 'p2', 'Giant')];
  const p1 = emptyZones();
  p1.hand = hand.map((card) => ({ ...card, zone: 'hand' }));
  p1.handCount = p1.hand.length;
  game.state.zones = { p1, p2: emptyZones() };

  const emitted: Array<{ event: string; payload: any }> = [];
  const push = (event: string, payload: any) => emitted.push({ event, payload });
  const io: any = { to: () => ({ emit: push }), emit: push, sockets: { sockets: new Map() } };
  const handlers: Record<string, (...args: any[]) => any> = {};
  const socket: any = {
    data: { playerId: 'p1', spectator: false, gameId },
    rooms: new Set([gameId]),
    on: (event: string, handler: any) => { handlers[event] = handler; },
    emit: push,
  };
  io.sockets.sockets.set('p1', socket);
  registerGameActions(io, socket);
  registerResolutionHandlers(io, socket);
  return { game, handlers, emitted };
}

const pendingSteps = () => ResolutionQueueManager.getQueue(gameId).steps.filter((step: any) => step.status === 'pending') as any[];
const nextStep = () => pendingSteps()[0];
const answer = (handlers: any, step: any, selections: any) =>
  handlers.submitResolutionResponse({ gameId, stepId: step.id, selections });
const errors = (emitted: Array<{ event: string; payload: any }>) => emitted.filter((e) => e.event === 'error').map((e) => e.payload);
const battlefieldIds = (game: any) => game.state.battlefield.map((p: any) => p.id);
const pendingCastsFor = (game: any, cardId: string) => Object.values(game.state.pendingSpellCasts || {}).filter((entry: any) => entry?.cardId === cardId);

async function castCorpseCobbleToSacrificePrompt(handlers: any) {
  await handlers.requestCastSpell({ gameId, cardId: 'cc' });
  const costStep = nextStep();
  expect(costStep?.spellAnyNumberSacrificeCost).toBe(true);
  expect(costStep.minTargets).toBe(0);
  return costStep;
}

function expectCorpseCobbleRolledBack(game: any) {
  const card = game.state.zones.p1.hand.find((c: any) => c.id === 'cc');
  expect(card, 'Corpse Cobble is back in hand').toBeTruthy();
  expect(card.additionalCostPaid).not.toBe(true);
  expect(battlefieldIds(game)).toEqual(['bear', 'elf', 'giant']);
  expect(game.state.zones.p1.graveyard.map((c: any) => c.name)).not.toContain('Bear');
  expect(game.state.manaPool.p1).toMatchObject({ blue: 1, black: 1 });
  expect(pendingCastsFor(game, 'cc')).toEqual([]);
  expect(pendingSteps()).toHaveLength(0);
  expect(game.state.stack).toHaveLength(0);
}

async function castCorpseCobbleNormally(game: any, handlers: any, emitted: Array<{ event: string; payload: any }>) {
  const costStep = await castCorpseCobbleToSacrificePrompt(handlers);
  await answer(handlers, costStep, ['bear']);
  const paymentStep = nextStep();
  expect(paymentStep?.type).toBe('mana_payment_choice');
  await answer(handlers, paymentStep, { payment: [] });
  expect(errors(emitted)).toEqual([]);
  expect(game.state.stack).toHaveLength(1);
  expect(game.state.stack[0].card?.name).toBe('Corpse Cobble');
  expect(battlefieldIds(game)).not.toContain('bear');
}

describe('cancelling a no-target "sacrifice any number" additional cost (live socket)', () => {
  beforeAll(async () => { await initDb(); });
  beforeEach(async () => { try { await deleteGame(gameId); } catch { /* fresh game */ } });

  it('Corpse Cobble: cancelled:true at the sacrifice prompt rolls the cast back, and a later cast works', async () => {
    const { game, handlers, emitted } = setup([CORPSE_COBBLE], { blue: 1, black: 1 });
    const costStep = await castCorpseCobbleToSacrificePrompt(handlers);
    await handlers.submitResolutionResponse({ gameId, stepId: costStep.id, selections: [], cancelled: true });

    expect(errors(emitted)).toEqual([]);
    expectCorpseCobbleRolledBack(game);

    await castCorpseCobbleNormally(game, handlers, emitted);
  });

  it('Corpse Cobble: cancelResolutionStep at the sacrifice prompt rolls the cast back', async () => {
    const { game, handlers, emitted } = setup([CORPSE_COBBLE], { blue: 1, black: 1 });
    const costStep = await castCorpseCobbleToSacrificePrompt(handlers);
    await handlers.cancelResolutionStep({ gameId, stepId: costStep.id });

    expect(errors(emitted)).toEqual([]);
    expectCorpseCobbleRolledBack(game);

    await castCorpseCobbleNormally(game, handlers, emitted);
  });

  it('another no-target additional cost (discard) can be cancelled with the same rollback', async () => {
    const { game, handlers, emitted } = setup([CATHARTIC_REUNION, { id: 'filler', name: 'Filler Card', mana_cost: '{1}', type_line: 'Artifact', cmc: 1, oracle_text: '' }], { red: 1 });
    await handlers.requestCastSpell({ gameId, cardId: 'cr' });
    const costStep = nextStep();
    expect(costStep?.type).toBe('additional_cost_payment');
    expect(costStep.costType).toBe('discard');
    expect(costStep.spellCostBeforePayment).toBe(true);
    await handlers.cancelResolutionStep({ gameId, stepId: costStep.id });

    expect(errors(emitted)).toEqual([]);
    expect(pendingSteps()).toHaveLength(0);
    expect(pendingCastsFor(game, 'cr')).toEqual([]);
    expect(game.state.stack).toHaveLength(0);
    expect(game.state.zones.p1.hand.map((c: any) => c.id).sort()).toEqual(['cr', 'filler']);
    expect(game.state.manaPool.p1.red).toBe(1);
  });

  it('Vicious Betrayal (targeted) still cancels at its sacrifice prompt', async () => {
    const { game, handlers, emitted } = setup([VICIOUS_BETRAYAL], { black: 2, colorless: 3 });
    await handlers.requestCastSpell({ gameId, cardId: 'vb' });
    const targetStep = nextStep();
    expect(targetStep?.type).toBe('target_selection');
    await answer(handlers, targetStep, ['giant']);
    const costStep = nextStep();
    expect(costStep?.spellAnyNumberSacrificeCost).toBe(true);
    await handlers.cancelResolutionStep({ gameId, stepId: costStep.id });

    expect(errors(emitted)).toEqual([]);
    expect(pendingSteps()).toHaveLength(0);
    expect(pendingCastsFor(game, 'vb')).toEqual([]);
    expect(game.state.stack).toHaveLength(0);
    expect(battlefieldIds(game)).toEqual(['bear', 'elf', 'giant']);
    expect(game.state.zones.p1.hand.find((c: any) => c.id === 'vb')).toBeTruthy();
  });
});
