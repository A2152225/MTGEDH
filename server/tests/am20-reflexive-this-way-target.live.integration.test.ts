import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createGameIfNotExists, deleteGame, initDb, truncateEventsForUndo } from '../src/db/index.js';
import { registerGameActions } from '../src/socket/game-actions.js';
import { registerInteractionHandlers } from '../src/socket/interaction.js';
import { initializePriorityResolutionHandler, registerResolutionHandlers } from '../src/socket/resolution.js';
import { games } from '../src/socket/socket.js';
import { ensureGame } from '../src/socket/util.js';
import '../src/state/modules/priority.js';
import { queueSelfETBTriggersForPermanent } from '../src/state/modules/triggerEtbEntryEffects.js';
import { ResolutionQueueManager, ResolutionStepType } from '../src/state/resolution/index.js';
import GameManager from '../src/GameManager.js';

type Handler = (payload: Record<string, unknown>) => unknown;
type GameKey = Parameters<typeof games.delete>[0];
type Card = { id: string; name: string; type_line: string; zone: string };
type QueuePlayer = Parameters<typeof ResolutionQueueManager.getStepsForPlayer>[1];

// AM-20: reflexive "When you <verb> one or more cards this way, ... target ..." (CR 603.12) goes on the stack
// after the discard so its target is chosen then (Borborygmos and Fblthp), instead of an unbound target gap.
const BORBORYGMOS_TEXT =
  'Whenever Borborygmos and Fblthp enters or attacks, draw a card, then you may discard any number of land cards. When you discard one or more cards this way, Borborygmos and Fblthp deals twice that much damage to target creature.';

function createIo() {
  return {
    to: () => ({ emit: () => undefined }),
    emit: () => undefined,
    sockets: { sockets: new Map() },
  };
}

function createSocket(playerId: string, gameId: string, errors: Array<{ event: string; payload: unknown }>) {
  const handlers: Record<string, Handler> = {};
  const socket = {
    data: { spectator: false, playerId, gameId },
    rooms: new Set<string>([gameId]),
    on: (ev: string, fn: Handler) => {
      handlers[ev] = fn;
    },
    emit: (event: string, payload: unknown) => {
      if (event === 'error') errors.push({ event, payload });
    },
  };
  return { socket, handlers };
}

async function resetGame(gameId: string) {
  ResolutionQueueManager.removeQueue(gameId);
  GameManager.deleteGame(gameId);
  games.delete(gameId as GameKey);
  try {
    truncateEventsForUndo(gameId, 0);
  } catch {
    // fresh game
  }
  await deleteGame(gameId);
}

function gaps(state: any): string[] {
  return (state.oracleAutomationGaps || []).map((gap: any) => `${gap.stepKind}|${gap.reasonCode}|${gap.raw}`);
}

function pendingSteps(gameId: string): any[] {
  return ResolutionQueueManager.getStepsForPlayer(gameId, 'p1' as QueuePlayer) as any[];
}

function damageGaps(state: any): string[] {
  return gaps(state).filter((gap) => gap.startsWith('deal_damage|'));
}

async function boot(gameId: string, errors: Array<{ event: string; payload: unknown }>, name: string, text: string) {
  await resetGame(gameId);
  createGameIfNotExists(gameId, 'commander', 40, undefined, 'p1');
  const game = ensureGame(gameId) as any;
  if (!game) throw new Error('ensureGame returned undefined');
  game.gameId = gameId;
  games.set(gameId as GameKey, game);
  const state = game.state;
  const library: Card[] = ['a', 'b', 'c', 'd'].map((s) => ({
    id: `p1_lib_${s}`,
    name: `Lib ${s}`,
    type_line: 'Instant',
    zone: 'library',
  }));
  const forest: Card = { id: 'p1_hand_forest', name: 'Forest', type_line: 'Basic Land — Forest', zone: 'hand' };
  const island: Card = { id: 'p1_hand_island', name: 'Island', type_line: 'Basic Land — Island', zone: 'hand' };
  const bolt: Card = { id: 'p1_hand_bolt', name: 'Lightning Bolt', type_line: 'Instant', zone: 'hand' };
  state.players = ['p1', 'p2'].map((id, seat) => ({
    id, name: id, spectator: false, life: 40, library: [], hand: [], seat,
  }));
  state.life = { p1: 40, p2: 40 };
  state.zones = {
    p1: {
      hand: [forest, island, bolt],
      handCount: 3,
      library: library.map((c) => ({ ...c })),
      libraryCount: 4,
      graveyard: [],
      graveyardCount: 0,
      exile: [],
      exileCount: 0,
    },
    p2: { hand: [], handCount: 0, library: [], libraryCount: 0, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
  };
  state.players[0].hand = state.zones.p1.hand;
  state.players[0].library = state.zones.p1.library;
  game.libraries = new Map([['p1', state.zones.p1.library], ['p2', []]]);
  const permanent = {
    id: 'etb_source',
    controller: 'p1',
    owner: 'p1',
    tapped: false,
    counters: {},
    card: {
      id: 'etb_source_card',
      name,
      type_line: 'Creature',
      oracle_text: text,
      power: '3',
      toughness: '3',
    },
  };
  const ogre = { id: 'p2_ogre', controller: 'p2', owner: 'p2', tapped: false, counters: {}, damage: 0, card: { id: 'p2_ogre_card', name: 'Ogre', type_line: 'Creature — Ogre', power: '3', toughness: '7' } };
  state.battlefield = [permanent, ogre];
  state.stack = [];
  state.turnPlayer = 'p1';
  state.priority = 'p1';
  state.activePlayer = 'p1';
  state.phase = 'precombatMain';
  state.step = 'MAIN1';
  const io = createIo();
  const { socket, handlers } = createSocket('p1', gameId, errors);
  registerGameActions(io as never, socket as never);
  registerResolutionHandlers(io as never, socket as never);
  registerInteractionHandlers(io as never, socket as never);
  return { game, state, handlers, permanent };
}

async function resolveUntilDiscardPrompt(game: any, gameId: string, handlers: Record<string, Handler>): Promise<any> {
  queueSelfETBTriggersForPermanent(game, game.state.battlefield[0], 'p1');
  expect(game.state.stack.length).toBeGreaterThan(0);
  game.resolveTopOfStack();
  const fn = handlers.submitResolutionResponse;
  if (!fn) throw new Error('missing submitResolutionResponse');
  const mayPrompt = pendingSteps(gameId).find((step) => {
    if (step.type !== ResolutionStepType.OPTION_CHOICE) return false;
    const ids = (step.options || []).map((entry: any) => String(entry?.id || ''));
    return ids.includes('yes') && ids.includes('no');
  });
  if (mayPrompt) {
    await fn({
      gameId,
      stepId: String(mayPrompt.id),
      playerId: 'p1',
      selections: ['yes'],
      cancelled: false,
    });
  }
  return pendingSteps(gameId).find((step) => step.type === ResolutionStepType.DISCARD_SELECTION);
}

describe.each([
  ['legacy', '0'],
  ['IR primary', '1'],
] as const)('reflexive discard-this-way trigger chooses its target after the discard (live, %s)', (_mode, primary) => {
  beforeAll(async () => {
    await initDb();
    initializePriorityResolutionHandler(createIo() as never);
  });
  beforeEach(() => {
    process.env.ORACLE_IR_SPELL_PRIMARY = primary;
    process.env.ORACLE_IR_TRIGGER_PRIMARY = primary;
  });

  it('puts "deals twice that much damage to target creature" on the stack with the discarded count', async () => {
    const gameId = 'test_am20_reflexive_discard_' + primary;
    const errors: Array<{ event: string; payload: unknown }> = [];
    const { game, handlers } = await boot(gameId, errors, 'Borborygmos and Fblthp', BORBORYGMOS_TEXT);
    const prompt = await resolveUntilDiscardPrompt(game, gameId, handlers);
    expect(prompt, 'missing discard_selection; pending=' + JSON.stringify(pendingSteps(gameId))).toBeTruthy();
    const fn = handlers.submitResolutionResponse;
    if (!fn) throw new Error('missing submitResolutionResponse');
    await fn({ gameId, stepId: String(prompt.id), playerId: 'p1', selections: ['p1_hand_forest', 'p1_hand_island'], cancelled: false });
    expect(errors, 'socket errors: ' + JSON.stringify(errors)).toEqual([]);
    expect(damageGaps(game.state), 'damage gaps: ' + damageGaps(game.state).join(';')).toEqual([]);
    const reflexive = (game.state.stack || []).find((item: any) => /target creature/i.test(String(item?.effect || item?.description || '')));
    expect(reflexive, 'stack=' + JSON.stringify((game.state.stack || []).map((item: any) => item?.effect || item?.description))).toBeTruthy();
    expect(reflexive.triggerType).toBe('reflexive_when_you_do');
    expect(reflexive.requiresTarget).toBe(true);
    expect(Number(reflexive.referenceAmount)).toBe(2);
    // Choose the reflexive target and resolve it: twice the two discarded lands.
    let targetPrompt = pendingSteps(gameId).find((step) => step.type === ResolutionStepType.TARGET_SELECTION);
    for (let i = 0; !targetPrompt && i < 2 && (game.state.stack || []).length > 0; i++) {
      game.resolveTopOfStack();
      targetPrompt = pendingSteps(gameId).find((step) => step.type === ResolutionStepType.TARGET_SELECTION);
    }
    expect(targetPrompt, 'pending=' + JSON.stringify(pendingSteps(gameId).map((step: any) => step.type + ':' + step.description))).toBeTruthy();
    await fn({ gameId, stepId: String(targetPrompt.id), playerId: 'p1', selections: ['p2_ogre'], cancelled: false });
    for (let i = 0; i < 2 && (game.state.stack || []).some((item: any) => item?.id === reflexive.id); i++) game.resolveTopOfStack();
    expect(errors, 'socket errors: ' + JSON.stringify(errors)).toEqual([]);
    const ogre = game.state.battlefield.find((p: any) => p.id === 'p2_ogre');
    expect(Number(ogre?.damage ?? ogre?.markedDamage ?? 0), 'gaps=' + gaps(game.state).join(';')).toBe(4);
    await resetGame(gameId);
  });

  it('does not trigger when no card was discarded', async () => {
    const gameId = 'test_am20_reflexive_discard_none_' + primary;
    const errors: Array<{ event: string; payload: unknown }> = [];
    const { game, handlers } = await boot(gameId, errors, 'Borborygmos and Fblthp', BORBORYGMOS_TEXT);
    const prompt = await resolveUntilDiscardPrompt(game, gameId, handlers);
    expect(prompt, 'missing discard_selection; pending=' + JSON.stringify(pendingSteps(gameId))).toBeTruthy();
    const fn = handlers.submitResolutionResponse;
    if (!fn) throw new Error('missing submitResolutionResponse');
    await fn({ gameId, stepId: String(prompt.id), playerId: 'p1', selections: [], cancelled: false });
    expect(errors, 'socket errors: ' + JSON.stringify(errors)).toEqual([]);
    expect(damageGaps(game.state), 'damage gaps: ' + damageGaps(game.state).join(';')).toEqual([]);
    const reflexive = (game.state.stack || []).find((item: any) => /target creature/i.test(String(item?.effect || item?.description || '')));
    expect(reflexive).toBeUndefined();
    await resetGame(gameId);
  });
});

