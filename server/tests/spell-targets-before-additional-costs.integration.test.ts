/**
 * CR 601.2c / 601.2h live path: a spell with an additional cost and targets chooses (and locks) its
 * targets first, then pays the additional cost, then mana. Bone Splinters, Thud and Lightning Axe,
 * plus cancelling the additional-cost step after the targets are locked (nothing paid).
 */
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createGameIfNotExists, deleteGame, initDb } from '../src/db/index.js';
import { registerGameActions } from '../src/socket/game-actions.js';
import { registerResolutionHandlers } from '../src/socket/resolution.js';
import { games } from '../src/socket/socket.js';
import { ensureGame } from '../src/socket/util.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';
import '../src/state/modules/priority.js';

const gameId = 'test_spell_targets_before_additional_costs';

const creature = (id: string, controller: string, name: string, power = '2') => ({
  id, controller, owner: controller, tapped: false, summoningSickness: false, counters: {},
  card: { id: `${id}_card`, name, type_line: 'Creature — Bear', power, toughness: '2', oracle_text: '' },
});
const emptyZones = () => ({ hand: [] as any[], handCount: 0, graveyard: [] as any[], graveyardCount: 0, library: [] as any[], libraryCount: 0, exile: [] as any[], exileCount: 0 });
const pool = (mana: Record<string, number> = {}) => ({ white: 0, blue: 0, black: 0, red: 0, green: 0, colorless: 0, ...mana });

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

const BONE_SPLINTERS = { id: 'bs', name: 'Bone Splinters', mana_cost: '{B}', type_line: 'Sorcery', cmc: 1, oracle_text: 'As an additional cost to cast this spell, sacrifice a creature.\nDestroy target creature.' };
const THUD = { id: 'thud', name: 'Thud', mana_cost: '{R}', type_line: 'Sorcery', cmc: 1, oracle_text: "As an additional cost to cast this spell, sacrifice a creature.\nThud deals damage equal to the sacrificed creature's power to any target." };
const LIGHTNING_AXE = { id: 'axe', name: 'Lightning Axe', mana_cost: '{R}', type_line: 'Instant', cmc: 1, oracle_text: 'As an additional cost to cast this spell, discard a card or pay {5}.\nLightning Axe deals 5 damage to target creature.' };
const FILLER = { id: 'filler', name: 'Filler Card', mana_cost: '{1}', type_line: 'Artifact', cmc: 1, oracle_text: '' };

describe('spell targets are chosen before additional costs (CR 601.2c / 601.2h)', () => {
  beforeAll(async () => { await initDb(); });
  beforeEach(async () => { try { await deleteGame(gameId); } catch { /* fresh game */ } });

  it('Bone Splinters: target, then sacrifice, then mana; one target prompt only', async () => {
    const { game, handlers, emitted } = setup([BONE_SPLINTERS], { black: 1 });
    await handlers.requestCastSpell({ gameId, cardId: 'bs' });

    const targetStep = nextStep();
    expect(targetStep?.type).toBe('target_selection');
    expect(pendingSteps().some((step) => step.type === 'additional_cost_payment')).toBe(false);
    await answer(handlers, targetStep, ['giant']);

    const costStep = nextStep();
    expect(costStep?.type).toBe('additional_cost_payment');
    expect(costStep.costType).toBe('sacrifice');
    expect(pendingSteps().some((step) => step.type === 'target_selection')).toBe(false);
    expect(game.state.battlefield.map((p: any) => p.id)).toContain('bear');
    await answer(handlers, costStep, ['bear']);

    const paymentStep = nextStep();
    expect(paymentStep?.type).toBe('mana_payment_choice');
    expect(pendingSteps().some((step) => step.type === 'target_selection')).toBe(false);
    await answer(handlers, paymentStep, { payment: [] });

    expect(emitted.filter((e) => e.event === 'error').map((e) => e.payload)).toEqual([]);
    expect(game.state.stack).toHaveLength(1);
    expect(Array.from(game.state.stack[0].targets)).toEqual(['giant']);
    expect(game.state.battlefield.map((p: any) => p.id)).not.toContain('bear');
    expect(game.state.stack[0].card?.lockedSpellTargets).toBeUndefined();
  });

  it('Thud: the creature it targets is still offered for the sacrifice, as is another creature (CR 601.2h)', async () => {
    const { game, handlers, emitted } = setup([THUD], { red: 1 });
    await handlers.requestCastSpell({ gameId, cardId: 'thud' });

    const targetStep = nextStep();
    expect(targetStep?.type).toBe('target_selection');
    expect(targetStep.validTargets.map((t: any) => t.id)).toContain('bear');
    await answer(handlers, targetStep, ['bear']);

    const costStep = nextStep();
    expect(costStep?.type).toBe('additional_cost_payment');
    const offered = costStep.availableTargets.map((t: any) => t.id);
    // CR 601.2h: a cost may be paid with an object the spell targets (it just fizzles later, CR 608.2b).
    expect(offered).toContain('bear');
    expect(offered).toContain('elf');
    await answer(handlers, costStep, ['elf']);

    const paymentStep = nextStep();
    expect(paymentStep?.type).toBe('mana_payment_choice');
    await answer(handlers, paymentStep, { payment: [] });

    expect(emitted.filter((e) => e.event === 'error').map((e) => e.payload)).toEqual([]);
    expect(game.state.stack).toHaveLength(1);
    expect(Array.from(game.state.stack[0].targets)).toEqual(['bear']);
    const battlefieldIds = game.state.battlefield.map((p: any) => p.id);
    expect(battlefieldIds).toContain('bear');
    expect(battlefieldIds).not.toContain('elf');
  });

  it('Lightning Axe: target, then discard, then mana', async () => {
    const { game, handlers, emitted } = setup([LIGHTNING_AXE, FILLER], { red: 1 });
    await handlers.requestCastSpell({ gameId, cardId: 'axe' });

    const targetStep = nextStep();
    expect(targetStep?.type).toBe('target_selection');
    expect(game.state.zones.p1.hand.map((c: any) => c.id)).toContain('filler');
    await answer(handlers, targetStep, ['giant']);

    // "discard a card or pay {5}": choose the printed cost (the or-pay choice also follows the targets).
    const orPayChoice = nextStep();
    expect(orPayChoice?.type).toBe('option_choice');
    await answer(handlers, orPayChoice, ['pay_additional_cost']);

    const costStep = nextStep();
    expect(costStep?.type).toBe('additional_cost_payment');
    expect(costStep.costType).toBe('discard');
    await answer(handlers, costStep, ['filler']);

    const paymentStep = nextStep();
    expect(paymentStep?.type).toBe('mana_payment_choice');
    expect(pendingSteps().some((step) => step.type === 'target_selection')).toBe(false);
    await answer(handlers, paymentStep, { payment: [] });

    expect(emitted.filter((e) => e.event === 'error').map((e) => e.payload)).toEqual([]);
    expect(game.state.stack).toHaveLength(1);
    expect(Array.from(game.state.stack[0].targets)).toEqual(['giant']);
    expect(game.state.zones.p1.graveyard.map((c: any) => c.id)).toContain('filler');
  });

  it('cancelling the additional cost after targets are locked rolls back with nothing paid', async () => {
    const { game, handlers } = setup([BONE_SPLINTERS], { black: 1 });
    await handlers.requestCastSpell({ gameId, cardId: 'bs' });
    await answer(handlers, nextStep(), ['giant']);

    const costStep = nextStep();
    expect(costStep?.type).toBe('additional_cost_payment');
    await handlers.submitResolutionResponse({ gameId, stepId: costStep.id, selections: [], cancelled: true });

    expect(pendingSteps()).toHaveLength(0);
    expect(Object.keys(game.state.pendingSpellCasts || {})).toHaveLength(0);
    expect(game.state.stack).toHaveLength(0);
    expect(game.state.battlefield.map((p: any) => p.id)).toEqual(['bear', 'elf', 'giant']);
    expect(game.state.manaPool.p1.black).toBe(1);
    const card = game.state.zones.p1.hand.find((c: any) => c.id === 'bs');
    expect(card).toBeTruthy();
    expect(card.lockedSpellTargets).toBeUndefined();
    expect(card.additionalCostPaid).not.toBe(true);

    // Casting it again asks for targets first again.
    await handlers.requestCastSpell({ gameId, cardId: 'bs' });
    expect(nextStep()?.type).toBe('target_selection');
  });
});
