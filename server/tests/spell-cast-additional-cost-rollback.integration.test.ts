/**
 * Round 10 casting fixes: the legacy castSpellFromHand path picks targets before additional costs
 * (CR 601.2c / 601.2h), "<cost> or pay {N}" additional costs (Lightning Axe), and cancelling at mana
 * payment undoes the additional cost already paid (CR 601.2 / 728): discards, life, sacrifice choice.
 */
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createGameIfNotExists, deleteGame, initDb } from '../src/db/index.js';
import { registerGameActions } from '../src/socket/game-actions.js';
import { registerResolutionHandlers } from '../src/socket/resolution.js';
import { games } from '../src/socket/socket.js';
import { ensureGame } from '../src/socket/util.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';
import '../src/state/modules/priority.js';

const gameId = 'test_spell_cast_additional_cost_rollback';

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
// Same generic pattern with a card-type filter on the discard.
const FIERY_CLEAVE = { id: 'cleave', name: 'Fiery Cleave', mana_cost: '{R}', type_line: 'Instant', cmc: 1, oracle_text: 'As an additional cost to cast this spell, discard a creature card or pay {5}.\nFiery Cleave deals 5 damage to target creature.' };
const LIFE_SPELL = { id: 'toll', name: 'Bloody Toll', mana_cost: '{B}', type_line: 'Instant', cmc: 1, oracle_text: 'As an additional cost to cast this spell, pay 3 life.\nDestroy target creature.' };
const CREATURE_CARD = { id: 'ogre', name: 'Hand Ogre', mana_cost: '{2}{R}', type_line: 'Creature — Ogre', cmc: 3, power: '3', toughness: '3', oracle_text: '' };
const ARTIFACT_CARD = { id: 'trinket', name: 'Trinket', mana_cost: '{1}', type_line: 'Artifact', cmc: 1, oracle_text: '' };
const errors = (emitted: any[]) => emitted.filter((e) => e.event === 'error').map((e) => e.payload);
const cancel = (handlers: any, step: any) => handlers.submitResolutionResponse({ gameId, stepId: step.id, selections: [], cancelled: true });

describe('legacy castSpellFromHand follows targets-first ordering (CR 601.2c / 601.2h)', () => {
  beforeAll(async () => { await initDb(); });
  beforeEach(async () => { try { await deleteGame(gameId); } catch { /* fresh game */ } });

  it('Bone Splinters cast through castSpellFromHand asks for the target before the sacrifice', async () => {
    const { game, handlers, emitted } = setup([BONE_SPLINTERS], { black: 1 });
    await handlers.castSpellFromHand({ gameId, cardId: 'bs' });

    const targetStep = nextStep();
    expect(targetStep?.type).toBe('target_selection');
    expect(pendingSteps().some((step) => step.type === 'additional_cost_payment')).toBe(false);
    await answer(handlers, targetStep, ['giant']);

    const costStep = nextStep();
    expect(costStep?.type).toBe('additional_cost_payment');
    expect(costStep.costType).toBe('sacrifice');
    await answer(handlers, costStep, ['bear']);

    const paymentStep = nextStep();
    expect(paymentStep?.type).toBe('mana_payment_choice');
    await answer(handlers, paymentStep, { payment: [] });

    expect(errors(emitted)).toEqual([]);
    expect(game.state.stack).toHaveLength(1);
    expect(Array.from(game.state.stack[0].targets)).toEqual(['giant']);
    expect(game.state.battlefield.map((p: any) => p.id)).not.toContain('bear');
  });

  it('Thud cast through castSpellFromHand with a target locks it and still offers it for the sacrifice (CR 601.2h)', async () => {
    const { game, handlers, emitted } = setup([THUD], { red: 1 });
    await handlers.castSpellFromHand({ gameId, cardId: 'thud', targets: ['bear'] });

    const costStep = nextStep();
    expect(costStep?.type).toBe('additional_cost_payment');
    expect(pendingSteps().some((step) => step.type === 'target_selection')).toBe(false);
    const offered = costStep.availableTargets.map((t: any) => t.id);
    // CR 601.2h: a cost may be paid with an object the spell targets (it just fizzles later, CR 608.2b).
    expect(offered).toContain('bear');
    expect(offered).toContain('elf');
    await answer(handlers, costStep, ['elf']);

    const paymentStep = nextStep();
    expect(paymentStep?.type).toBe('mana_payment_choice');
    await answer(handlers, paymentStep, { payment: [] });

    expect(errors(emitted)).toEqual([]);
    expect(Array.from(game.state.stack[0].targets)).toEqual(['bear']);
    expect(game.state.battlefield.map((p: any) => p.id)).toContain('bear');
    expect(game.state.battlefield.map((p: any) => p.id)).not.toContain('elf');
  });
});

describe('"<cost> or pay {N}" additional costs (Lightning Axe and the generic pattern)', () => {
  beforeAll(async () => { await initDb(); });
  beforeEach(async () => { try { await deleteGame(gameId); } catch { /* fresh game */ } });

  it('Lightning Axe offers discard a card or pay {5}; paying {5} adds it to the mana cost', async () => {
    const { game, handlers, emitted } = setup([LIGHTNING_AXE, CREATURE_CARD], { red: 1, colorless: 5 });
    await handlers.requestCastSpell({ gameId, cardId: 'axe' });
    await answer(handlers, nextStep(), ['giant']);

    const choice = nextStep();
    expect(choice?.type).toBe('option_choice');
    expect(choice.options.map((o: any) => o.id)).toEqual(['pay_additional_cost', 'pay_instead']);
    await answer(handlers, choice, ['pay_instead']);

    const paymentStep = nextStep();
    expect(paymentStep?.type).toBe('mana_payment_choice');
    expect(paymentStep.manaCost).toBe('{R}{5}');
    expect(pendingSteps().some((step) => step.type === 'target_selection' || step.type === 'additional_cost_payment')).toBe(false);
    await answer(handlers, paymentStep, { payment: [] });

    expect(errors(emitted)).toEqual([]);
    expect(game.state.stack).toHaveLength(1);
    expect(Array.from(game.state.stack[0].targets)).toEqual(['giant']);
    expect(game.state.zones.p1.hand.map((c: any) => c.id)).toEqual(['ogre']);
    expect(game.state.manaPool.p1.red + game.state.manaPool.p1.colorless).toBe(0);
  });

  it('"discard a creature card or pay {5}": the discard only offers creature cards', async () => {
    const { game, handlers, emitted } = setup([FIERY_CLEAVE, CREATURE_CARD, ARTIFACT_CARD], { red: 1 });
    await handlers.requestCastSpell({ gameId, cardId: 'cleave' });
    await answer(handlers, nextStep(), ['giant']);
    await answer(handlers, nextStep(), ['pay_additional_cost']);

    const costStep = nextStep();
    expect(costStep?.type).toBe('additional_cost_payment');
    expect(costStep.costType).toBe('discard');
    expect(costStep.availableCards.map((c: any) => c.id)).toEqual(['ogre']);
    await answer(handlers, costStep, ['ogre']);

    const paymentStep = nextStep();
    expect(paymentStep?.type).toBe('mana_payment_choice');
    expect(paymentStep.manaCost).toBe('{R}');
    await answer(handlers, paymentStep, { payment: [] });

    expect(errors(emitted)).toEqual([]);
    expect(game.state.stack).toHaveLength(1);
    expect(game.state.zones.p1.graveyard.map((c: any) => c.id)).toEqual(['ogre']);
    expect(game.state.zones.p1.hand.map((c: any) => c.id)).toEqual(['trinket']);
  });

  it('"discard a creature card or pay {5}" without a creature card in hand only offers the payment', async () => {
    const { handlers } = setup([FIERY_CLEAVE, ARTIFACT_CARD], { red: 1, colorless: 5 });
    await handlers.requestCastSpell({ gameId, cardId: 'cleave' });
    await answer(handlers, nextStep(), ['giant']);
    const choice = nextStep();
    expect(choice?.type).toBe('option_choice');
    expect(choice.options.map((o: any) => o.id)).toEqual(['pay_instead']);
  });
});

describe('cancelling mana payment rolls back the paid additional cost (CR 601.2 / 728)', () => {
  beforeAll(async () => { await initDb(); });
  beforeEach(async () => { try { await deleteGame(gameId); } catch { /* fresh game */ } });

  it('a discarded card goes back to hand', async () => {
    const { game, handlers, emitted } = setup([LIGHTNING_AXE, CREATURE_CARD], { red: 1 });
    await handlers.requestCastSpell({ gameId, cardId: 'axe' });
    await answer(handlers, nextStep(), ['giant']);
    await answer(handlers, nextStep(), ['pay_additional_cost']);
    await answer(handlers, nextStep(), ['ogre']);
    expect(game.state.zones.p1.graveyard.map((c: any) => c.id)).toEqual(['ogre']);

    const paymentStep = nextStep();
    expect(paymentStep?.type).toBe('mana_payment_choice');
    await cancel(handlers, paymentStep);

    expect(errors(emitted)).toEqual([]);
    expect(pendingSteps()).toHaveLength(0);
    expect(game.state.stack).toHaveLength(0);
    expect(game.state.zones.p1.graveyard).toHaveLength(0);
    expect(game.state.zones.p1.hand.map((c: any) => c.id).sort()).toEqual(['axe', 'ogre']);
    const axe = game.state.zones.p1.hand.find((c: any) => c.id === 'axe');
    for (const key of ['additionalCostPaid', 'additionalCostRollback', 'lockedSpellTargets', 'additionalCostOrPayChoice', 'additionalCostTax']) {
      expect(axe[key]).toBeUndefined();
    }
    await handlers.requestCastSpell({ gameId, cardId: 'axe' });
    expect(nextStep()?.type).toBe('target_selection');
  });

  it('life paid as the additional cost is refunded', async () => {
    const { game, handlers, emitted } = setup([LIFE_SPELL], { black: 1 });
    await handlers.requestCastSpell({ gameId, cardId: 'toll' });
    await answer(handlers, nextStep(), ['giant']);
    const paymentStep = nextStep();
    expect(paymentStep?.type).toBe('mana_payment_choice');
    expect(game.state.life.p1).toBe(37);

    await cancel(handlers, paymentStep);
    expect(errors(emitted)).toEqual([]);
    expect(game.state.life.p1).toBe(40);
    expect(game.state.players.find((p: any) => p.id === 'p1').life).toBe(40);
    const card = game.state.zones.p1.hand.find((c: any) => c.id === 'toll');
    expect(card?.additionalCostPaid).toBeUndefined();
    expect(card?.additionalCostRollback).toBeUndefined();
  });

  it('a chosen sacrifice is not applied and its pending choice is cleared', async () => {
    const { game, handlers, emitted } = setup([THUD], { red: 1 });
    await handlers.requestCastSpell({ gameId, cardId: 'thud' });
    await answer(handlers, nextStep(), ['giant']);
    await answer(handlers, nextStep(), ['elf']);
    await cancel(handlers, nextStep());

    expect(errors(emitted)).toEqual([]);
    expect(game.state.battlefield.map((p: any) => p.id)).toEqual(['bear', 'elf', 'giant']);
    const card = game.state.zones.p1.hand.find((c: any) => c.id === 'thud');
    expect(card?.pendingAdditionalCostSacrificeIds).toBeUndefined();
    expect(card?.additionalCostPaid).toBeUndefined();
  });
});
