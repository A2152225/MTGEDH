/**
 * Additional-cost gaps closed in round 11:
 * - kicker's "return a creature you control to its owner's hand": a cast that then fails (not enough
 *   mana) puts the returned creature back (CR 601.2 / 728);
 * - "discard a <type> card": the server re-checks the picked cards against the type filter;
 * - "<cost> or pay {N}" on a spell with no targets: both ways to pay;
 * - a cast from the command zone reloaded between its targets and its additional cost keeps the
 *   locked targets, and cancelling its mana payment clears the per-cast flags on the commander.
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

const gameId = 'test_spell_cast_additional_cost_gaps';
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
const cancel = (handlers: any, step: any) => handlers.submitResolutionResponse({ gameId, stepId: step.id, selections: [], cancelled: true });
const errors = (emitted: any[]) => emitted.filter((e) => e.event === 'error').map((e) => e.payload);
const handIds = (s: any) => s.zones[playerId].hand.map((c: any) => c.id).sort();
const perm = (s: any, id: string) => s.battlefield.find((p: any) => p.id === id);

const MERFOLK = { id: 'merf', name: 'Arctic Merfolk', mana_cost: '{1}{U}', type_line: 'Creature — Merfolk', cmc: 2, power: '1', toughness: '1', oracle_text: "Kicker\u2014Return a creature you control to its owner's hand.\nIf Arctic Merfolk was kicked, it enters with a +1/+1 counter on it." };
const FIERY_CLEAVE = { id: 'cleave', name: 'Fiery Cleave', mana_cost: '{R}', type_line: 'Instant', cmc: 1, oracle_text: 'As an additional cost to cast this spell, discard a creature card or pay {5}.\nFiery Cleave deals 5 damage to target creature.' };
const FRANTIC_STUDY = { id: 'study', name: 'Frantic Study', mana_cost: '{U}', type_line: 'Sorcery', cmc: 1, oracle_text: 'As an additional cost to cast this spell, discard a card or pay {2}.\nDraw two cards.' };
const CREATURE_CARD = { id: 'ogre', name: 'Hand Ogre', mana_cost: '{2}{R}', type_line: 'Creature — Ogre', cmc: 3, power: '3', toughness: '3', oracle_text: '' };
const ARTIFACT_CARD = { id: 'trinket', name: 'Trinket', mana_cost: '{1}', type_line: 'Artifact', cmc: 1, oracle_text: '' };
const CMD_BOLT = { id: 'cmdbolt', name: 'Commander Bolt', mana_cost: '{R}', type_line: 'Legendary Sorcery', cmc: 1, oracle_text: 'As an additional cost to cast this spell, sacrifice a creature.\nCommander Bolt deals 3 damage to any target.' };
const withCommander = (s: any) => {
  s.commandZone = { [playerId]: { commanderIds: ['cmdbolt'], commanderNames: ['Commander Bolt'], inCommandZone: ['cmdbolt'], commanderCards: [{ ...CMD_BOLT }], taxById: {}, tax: 0 } };
};
const commanderCard = (s: any) => s.commandZone[playerId].commanderCards[0];

describe('additional-cost gaps: kicker return, discard filter, no-target or-pay, command zone', () => {
  beforeAll(async () => { await initDb(); });
  beforeEach(async () => { await resetGames(); });
  afterEach(async () => { await resetGames(); });

  it('kicker return: the returned creature comes back when the cast then fails', async () => {
    const { game, handlers, emitted } = setupLive([MERFOLK], {});
    await handlers.castSpellFromHand({ gameId, cardId: 'merf', alternateCostId: 'kicker' });
    const returnStep = pending()[0];
    expect(returnStep?.costType).toBe('return');
    await answer(handlers, returnStep, ['bear']);
    expect(errors(emitted).map((e: any) => e.code)).toContain('INSUFFICIENT_MANA');
    expect(game.state.stack).toHaveLength(0);
    expect(perm(game.state, 'bear')).toBeTruthy();
    expect(handIds(game.state)).toEqual(['merf']);
    const merfolk = game.state.zones[playerId].hand[0];
    expect(merfolk.additionalCostPaid ?? null).toBeNull();
    expect(merfolk.additionalCostRollback ?? null).toBeNull();
    expect(merfolk.wasKicked ?? null).toBeNull();
  });

  it('kicker return: a cast that succeeds keeps the creature in hand', async () => {
    const { game, handlers, emitted } = setupLive([MERFOLK], { blue: 1, colorless: 1 });
    await handlers.castSpellFromHand({ gameId, cardId: 'merf', alternateCostId: 'kicker' });
    await answer(handlers, pending()[0], ['bear']);
    expect(errors(emitted)).toEqual([]);
    expect(game.state.stack).toHaveLength(1);
    expect(perm(game.state, 'bear')).toBeUndefined();
    expect(handIds(game.state)).toEqual(['bear_card']);
  });

  it('discard filter: the server rejects a card that does not match, even if the client offered it', async () => {
    const { game, handlers, emitted } = setupLive([FIERY_CLEAVE, ARTIFACT_CARD, CREATURE_CARD], { red: 1 });
    await handlers.requestCastSpell({ gameId, cardId: 'cleave' });
    await answer(handlers, pending()[0], ['giant']);
    await answer(handlers, pending()[0], ['pay_additional_cost']);
    const discardStep = pending()[0];
    expect(discardStep?.costType).toBe('discard');
    expect(discardStep?.filter).toBe('creature');
    delete discardStep.availableCards;
    await answer(handlers, discardStep, ['trinket']);
    expect(errors(emitted).some((e: any) => e.code === 'INVALID_SELECTION')).toBe(true);
    expect(pending()[0]?.id).toBe(discardStep.id);
    expect(handIds(game.state)).toEqual(['cleave', 'ogre', 'trinket']);
    await answer(handlers, pending()[0], ['ogre']);
    expect(pending()[0]?.type).toBe('mana_payment_choice');
    expect(game.state.zones[playerId].graveyard.map((c: any) => c.id)).toEqual(['ogre']);
  });

  it('no-target "discard a card or pay {2}": paying {2} adds it to the cost', async () => {
    const { game, handlers, emitted } = setupLive([FRANTIC_STUDY, CREATURE_CARD], { blue: 1, colorless: 2 });
    await handlers.requestCastSpell({ gameId, cardId: 'study' });
    const choice = pending()[0];
    expect(choice?.spellAdditionalCostOrPayChoice).toBe(true);
    expect(choice.options.map((o: any) => o.id)).toEqual(['pay_additional_cost', 'pay_instead']);
    await answer(handlers, choice, ['pay_instead']);
    const paymentStep = pending()[0];
    expect(paymentStep?.type).toBe('mana_payment_choice');
    expect(paymentStep?.manaCost).toBe('{U}{2}');
    await answer(handlers, paymentStep, { payment: [] });
    expect(errors(emitted)).toEqual([]);
    expect(game.state.stack.map((item: any) => item.card?.id)).toEqual(['study']);
    expect(game.state.manaPool[playerId]).toEqual(pool());
    expect(handIds(game.state)).toEqual(['ogre']);
  });

  it('no-target "discard a card or pay {2}": discarding pays the printed cost only', async () => {
    const { game, handlers, emitted } = setupLive([FRANTIC_STUDY, CREATURE_CARD], { blue: 1, colorless: 2 });
    await handlers.requestCastSpell({ gameId, cardId: 'study' });
    await answer(handlers, pending()[0], ['pay_additional_cost']);
    const discardStep = pending()[0];
    expect(discardStep?.costType).toBe('discard');
    await answer(handlers, discardStep, ['ogre']);
    const paymentStep = pending()[0];
    expect(paymentStep?.manaCost).toBe('{U}');
    await answer(handlers, paymentStep, { payment: [] });
    expect(errors(emitted)).toEqual([]);
    expect(game.state.stack.map((item: any) => item.card?.id)).toEqual(['study']);
    expect(game.state.zones[playerId].graveyard.map((c: any) => c.id)).toEqual(['ogre']);
    expect(game.state.manaPool[playerId]).toEqual(pool({ colorless: 2 }));
  });

  it('command zone: a reload between targets and the sacrifice keeps the locked target', async () => {
    const { game, handlers, eventStart } = setupLive([], { red: 1 }, withCommander);
    await handlers.requestCastSpell({ gameId, cardId: 'cmdbolt', fromZone: 'command' });
    await answer(handlers, pending()[0], ['bear']);
    const costStep = pending()[0];
    expect(costStep?.type).toBe('additional_cost_payment');
    expect(costStep?.lockedSpellTargets).toEqual(['bear']);
    // CR 601.2h: a cost may be paid with an object the spell targets (it just fizzles later, CR 608.2b).
    expect(JSON.stringify(costStep)).toContain('"id":"bear"');
    expect(commanderCard(game.state).lockedSpellTargets).toEqual(['bear']);

    const rs = replayInto(eventStart, [], { red: 1 }, withCommander);
    expect(commanderCard(rs).lockedSpellTargets).toEqual(['bear']);
    const replayed = pending(replayGameId);
    expect(replayed.map((step: any) => step.type)).toEqual(['additional_cost_payment']);
    expect(replayed[0].spellCostsAfterTargets).toBe(true);
    expect(replayed[0].lockedSpellTargets).toEqual(['bear']);
  });

  it('command zone: cancelling mana payment clears the per-cast flags on the commander', async () => {
    const { game, handlers } = setupLive([], { red: 1 }, withCommander);
    await handlers.requestCastSpell({ gameId, cardId: 'cmdbolt', fromZone: 'command' });
    await answer(handlers, pending()[0], ['giant']);
    await answer(handlers, pending()[0], ['elf']);
    const paymentStep = pending()[0];
    expect(paymentStep?.type).toBe('mana_payment_choice');
    await cancel(handlers, paymentStep);
    expect(pending()).toEqual([]);
    expect(perm(game.state, 'elf')).toBeTruthy();
    const card = commanderCard(game.state);
    expect(card.additionalCostPaid ?? null).toBeNull();
    expect(card.pendingAdditionalCostSacrificeIds ?? null).toBeNull();
    expect(card.lockedSpellTargets ?? null).toBeNull();
  });
});
