/**
 * Spell additional costs paid after the targets (CR 601.2c then 601.2h), AM-2 breaks:
 * - CR 601.2h lets a cost be paid with one of the spell's own targets: Scapegoat can sacrifice a
 *   creature it also returns, and Thud can sacrifice its own target (it then fizzles, CR 608.2b);
 * - Sazacap's Brew (Gift + "discard a card"): the gift is asked once, then the targets, then the
 *   discard; it used to loop gift -> targets -> gift because the restart forgot the gift answer;
 * - a reload after the targets keeps the gift answer and the locked targets.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createGameIfNotExists, deleteGame, getEvents, initDb } from '../src/db/index.js';
import { registerGameActions } from '../src/socket/game-actions.js';
import { registerResolutionHandlers } from '../src/socket/resolution.js';
import { games } from '../src/socket/socket.js';
import { ensureGame } from '../src/socket/util.js';
import { createInitialGameState } from '../src/state/gameState.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';
import '../src/state/modules/priority.js';

const gameId = 'test_spell_cast_costs_with_targets';
const playerId = 'p1';
const opponentId = 'p2';
const replayGameId = gameId + '_replay';

const creature = (id: string, controller: string, name: string) => ({
  id, controller, owner: controller, tapped: false, summoningSickness: false, counters: {},
  card: { id: `${id}_card`, name, type_line: 'Creature — Bear', power: '2', toughness: '2', oracle_text: '' },
});
const zones = (hand: any[] = []) => ({
  hand: hand.map((c) => ({ ...c, zone: 'hand' })), handCount: hand.length, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0,
  library: [{ id: 'lib1', name: 'Library One' }, { id: 'lib2', name: 'Library Two' }], libraryCount: 2,
});
const pool = (mana: Record<string, number> = {}) => ({ white: 0, blue: 0, black: 0, red: 0, green: 0, colorless: 0, ...mana });

function seedState(s: any, hand: any[], mana: Record<string, number>, extra?: (s: any) => void) {
  s.players = [{ id: playerId, name: 'P1', spectator: false, life: 40 }, { id: opponentId, name: 'P2', spectator: false, life: 40 }];
  s.startingLife = 40;
  s.life = { [playerId]: 40, [opponentId]: 40 };
  s.phase = 'precombatMain';
  s.step = 'MAIN1';
  s.turnPlayer = playerId;
  s.activePlayer = playerId;
  s.priority = playerId;
  s.stack = [];
  s.manaPool = { [playerId]: pool(mana), [opponentId]: pool() };
  s.battlefield = [creature('bear', playerId, 'Bear'), creature('elf', playerId, 'Elf'), creature('giant', opponentId, 'Giant')];
  s.zones = { [playerId]: zones(hand), [opponentId]: zones() };
  extra?.(s);
}

async function resetGames() {
  for (const id of [gameId, replayGameId]) {
    ResolutionQueueManager.removeQueue(id);
    games.delete(id as any);
  }
  await deleteGame(gameId);
}

function setupLive(hand: any[], mana: Record<string, number>, extra?: (s: any) => void) {
  createGameIfNotExists(gameId, 'commander', 40, undefined, playerId);
  const game: any = ensureGame(gameId);
  seedState(game.state, hand, mana, extra);
  const emitted: Array<{ event: string; payload: any }> = [];
  const push = (event: string, payload: any) => emitted.push({ event, payload });
  const handlers: Record<string, Function> = {};
  const socket: any = {
    id: playerId + '_socket',
    data: { playerId, spectator: false, gameId },
    rooms: new Set<string>([gameId]),
    on: (event: string, handler: Function) => { handlers[event] = handler; },
    emit: push,
    to: () => ({ emit: push }),
  };
  const io: any = { to: () => ({ emit: push }), emit: push, sockets: { sockets: new Map([[socket.id, socket]]) } };
  registerResolutionHandlers(io, socket);
  registerGameActions(io, socket);
  return { game, handlers, emitted, eventStart: getEvents(gameId).length };
}

function replayInto(startIndex: number, hand: any[], mana: Record<string, number>, extra?: (s: any) => void) {
  const events = getEvents(gameId).slice(startIndex).map((event: any) => (event?.payload && typeof event.payload === 'object'
    ? { type: event.type, ...(event.payload as Record<string, unknown>) }
    : { type: event.type }));
  ResolutionQueueManager.removeQueue(replayGameId);
  const replayGame = createInitialGameState(replayGameId) as any;
  seedState(replayGame.state, hand, mana, extra);
  replayGame.replay(events);
  return replayGame.state as any;
}

const pending = (id: string = gameId) => ResolutionQueueManager.getQueue(id).steps.filter((step: any) => step.status === 'pending') as any[];
const answer = (handlers: any, step: any, selections: any) => handlers.submitResolutionResponse({ gameId, stepId: step.id, selections });
const errors = (emitted: any[]) => emitted.filter((e) => e.event === 'error').map((e) => e.payload);

const SCAPEGOAT = { id: 'goat', name: 'Scapegoat', mana_cost: '{W}', type_line: 'Instant', cmc: 1, oracle_text: "As an additional cost to cast this spell, sacrifice a creature.\nReturn any number of target creatures you control to their owner's hand." };
const THUD = { id: 'thud', name: 'Thud', mana_cost: '{R}', type_line: 'Sorcery', cmc: 1, oracle_text: "As an additional cost to cast this spell, sacrifice a creature.\nThud deals damage equal to the sacrificed creature's power to any target." };
const BREW = { id: 'brew', name: "Sazacap's Brew", mana_cost: '{1}{R}', type_line: 'Instant', cmc: 2, oracle_text: "Gift a tapped Fish (You may promise an opponent a gift as you cast this spell. If you do, they create a tapped 1/1 blue Fish creature token before its other effects.)\nAs an additional cost to cast this spell, discard a card.\nTarget player draws two cards. If the gift was promised, target creature you control gets +2/+0 until end of turn." };
const FILLER = { id: 'filler', name: 'Filler Card', mana_cost: '{2}', type_line: 'Artifact', cmc: 2, oracle_text: '' };

const ids = (list: any[]) => (list || []).map((entry: any) => String(entry?.id ?? entry)).sort();
const graveyardIds = (s: any) => s.zones[playerId].graveyard.map((c: any) => c.id).sort();

/** Answers the Brew's prompts until the mana payment; returns the prompt kinds in order. */
async function driveBrew(handlers: any, maxSteps = 10, stopAtCostType?: string): Promise<string[]> {
  const seen: string[] = [];
  for (let i = 0; i < maxSteps; i++) {
    const step = pending()[0];
    if (!step || step.type === 'mana_payment_choice') break;
    if (stopAtCostType && step.costType === stopAtCostType) break;
    if (step.giftCastChoice === true) {
      seen.push('gift');
      await answer(handlers, step, [`gift:${opponentId}`]);
    } else if (step.costType === 'discard') {
      seen.push('discard');
      await answer(handlers, step, ['filler']);
    } else if (step.type === 'target_selection') {
      seen.push('target');
      const legal = ids(step.validTargets);
      const wanted = Math.max(1, Number(step.minTargets || 1));
      const picks = [playerId, 'bear', 'elf', ...legal].filter((id, index, all) => legal.includes(id) && all.indexOf(id) === index).slice(0, wanted);
      await answer(handlers, step, picks);
    } else {
      seen.push(`other:${step.type}`);
      break;
    }
  }
  return seen;
}

describe('spell costs paid after the targets', () => {
  beforeAll(async () => { await initDb(); });
  beforeEach(resetGames);
  afterEach(resetGames);

  it('Scapegoat: one of its targets can be the sacrificed creature (CR 601.2h)', async () => {
    const { game, handlers, emitted } = setupLive([SCAPEGOAT], { white: 1 });
    await handlers.requestCastSpell({ gameId, cardId: 'goat' });
    const targetStep = pending()[0];
    expect(targetStep?.type).toBe('target_selection');
    expect(ids(targetStep.validTargets)).toEqual(['bear', 'elf']);
    await answer(handlers, targetStep, ['bear', 'elf']);
    expect(errors(emitted)).toEqual([]);

    const sacrificeStep = pending()[0];
    expect(sacrificeStep?.type).toBe('additional_cost_payment');
    expect(sacrificeStep?.lockedSpellTargets).toEqual(['bear', 'elf']);
    expect(ids(sacrificeStep.availableTargets || sacrificeStep.validTargets || sacrificeStep.options)).toEqual(['bear', 'elf']);
    await answer(handlers, sacrificeStep, ['bear']);
    expect(errors(emitted)).toEqual([]);

    const paymentStep = pending()[0];
    expect(paymentStep?.type).toBe('mana_payment_choice');
    await answer(handlers, paymentStep, { payment: [] });
    expect(errors(emitted)).toEqual([]);
    expect(game.state.stack.map((item: any) => item.card?.id)).toEqual(['goat']);
    expect([...(game.state.stack[0].targets || [])].map(String).sort()).toEqual(['bear', 'elf']);
    expect(game.state.battlefield.map((p: any) => p.id).sort()).toEqual(['elf', 'giant']);
    expect(graveyardIds(game.state)).toEqual(['bear_card']);
  });

  it('Thud: sacrificing its own target is a legal cost; the spell still goes on the stack', async () => {
    const { game, handlers, emitted } = setupLive([THUD], { red: 1 });
    await handlers.requestCastSpell({ gameId, cardId: 'thud' });
    await answer(handlers, pending()[0], ['bear']);
    const sacrificeStep = pending()[0];
    expect(sacrificeStep?.type).toBe('additional_cost_payment');
    expect(ids(sacrificeStep.availableTargets || sacrificeStep.validTargets || sacrificeStep.options)).toEqual(['bear', 'elf']);
    await answer(handlers, sacrificeStep, ['bear']);
    await answer(handlers, pending()[0], { payment: [] });
    expect(errors(emitted)).toEqual([]);
    expect(game.state.stack.map((item: any) => item.card?.id)).toEqual(['thud']);
    expect([...(game.state.stack[0].targets || [])].map(String)).toEqual(['bear']);
    expect(graveyardIds(game.state)).toEqual(['bear_card']);
  });

  it("Sazacap's Brew: gift once, then the targets, then the discard, then the payment", async () => {
    const { game, handlers, emitted } = setupLive([BREW, FILLER], { red: 2 });
    await handlers.requestCastSpell({ gameId, cardId: 'brew' });
    const seen = await driveBrew(handlers);
    expect(errors(emitted)).toEqual([]);
    expect(seen[0]).toBe('gift');
    expect(seen.filter((kind) => kind === 'gift')).toHaveLength(1);
    expect(seen.filter((kind) => kind === 'discard')).toHaveLength(1);
    expect(seen.indexOf('discard')).toBeGreaterThan(seen.lastIndexOf('target'));
    expect(seen.every((kind) => !kind.startsWith('other:'))).toBe(true);

    const paymentStep = pending()[0];
    expect(paymentStep?.type).toBe('mana_payment_choice');
    await answer(handlers, paymentStep, { payment: [] });
    expect(errors(emitted)).toEqual([]);
    expect(game.state.stack.map((item: any) => item.card?.id)).toEqual(['brew']);
    expect(game.state.stack[0].giftPromised).toBe(true);
    expect(graveyardIds(game.state)).toEqual(['filler']);
  });

  it("Sazacap's Brew: a reload after the targets keeps the gift answer and the locked targets", async () => {
    const { handlers, emitted, eventStart } = setupLive([BREW, FILLER], { red: 2 });
    await handlers.requestCastSpell({ gameId, cardId: 'brew' });
    await answer(handlers, pending()[0], [`gift:${opponentId}`]);
    const seen = await driveBrew(handlers, 3, 'discard');
    expect(errors(emitted)).toEqual([]);
    expect(seen.filter((kind) => kind === 'gift')).toHaveLength(0);
    const discardStep = pending()[0];
    expect(discardStep?.costType).toBe('discard');

    const replayed = replayInto(eventStart, [BREW, FILLER], { red: 2 });
    const card = replayed.zones[playerId].hand.find((c: any) => c.id === 'brew');
    expect(card?.lockedSpellTargets).toEqual(discardStep.lockedSpellTargets);
    expect(card?.giftChoiceResolved).toBe(true);
    expect(card?.giftPromised).toBe(true);
    expect(card?.giftRecipient).toBe(opponentId);
    const replayedSteps = pending(replayGameId);
    expect(replayedSteps.some((step: any) => step.giftCastChoice === true)).toBe(false);
  });
});
