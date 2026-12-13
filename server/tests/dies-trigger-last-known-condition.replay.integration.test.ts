import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { initDb, createGameIfNotExists, deleteGame, getEvents } from '../src/db/index.js';
import { createInitialGameState } from '../src/state/index.js';
import { ensureGame } from '../src/socket/util.js';
import '../src/state/modules/priority.js';
import { initializePriorityResolutionHandler } from '../src/socket/resolution.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';
import { games } from '../src/socket/socket.js';
import { tryResolveTriggerViaOracleIR } from '../src/state/modules/oracleIrTriggerExecution.js';
import { movePermanentToGraveyard } from '../src/state/modules/counters_tokens.js';

/**
 * "When this creature dies, if it had a revival counter on it, return it to the battlefield ..." reads the
 * source's last-known counters (CR 608.2h). The condition is a pure read; the return is saved by the
 * existing zone events, so a reload must show the same board and no left-over prompt.
 * Invented names keep local-DB oracle hydration from adding a real card's abilities.
 */
const ORACLE =
  'When this creature dies, if it had a revival counter on it, return it to the battlefield under its owner\'s control.';
const usedGameIds = new Set<string>();

function emptyZones() {
  const zone = () => ({ hand: [], handCount: 0, graveyard: [], graveyardCount: 0, libraryCount: 0, exile: [], exileCount: 0 });
  return { p1: zone() };
}

function dyingCreature(counters: Record<string, number>) {
  return {
    id: 'cat_1', controller: 'p1', owner: 'p1', tapped: false, counters, basePower: 2, baseToughness: 2,
    card: { id: 'cat_card_1', name: 'Test Revival Cat', type_line: 'Creature - Cat', oracle_text: ORACLE, zone: 'battlefield', power: '2', toughness: '2' },
  };
}

function seed(state: any, battlefield: any[]) {
  state.players = [{ id: 'p1', name: 'P1', spectator: false, life: 40 }];
  state.life = { p1: 40 };
  state.turnPlayer = 'p1';
  state.priority = 'p1';
  state.stack = [];
  state.pendingDelayedGraveyardReturns = [];
  state.battlefield = battlefield;
  state.zones = emptyZones();
}

function board(state: any) {
  return {
    battlefield: (state.battlefield || []).map((perm: any) => String(perm?.card?.id || '')).sort(),
    graveyard: (state.zones?.p1?.graveyard || []).map((card: any) => String(card?.id || '')).sort(),
    stack: (state.stack || []).length,
    prompts: ResolutionQueueManager.getQueue(String(state.gameId || '')).steps.length,
  };
}

async function runLive(gameId: string, counters: Record<string, number>) {
  usedGameIds.add(gameId);
  createGameIfNotExists(gameId, 'commander', 40);
  const game = ensureGame(gameId)!;
  seed(game.state as any, [dyingCreature(counters)]);
  const eventsBefore = getEvents(gameId).length;
  expect(movePermanentToGraveyard(game as any, 'cat_1')).toBe(true);
  const item = ((game.state as any).stack || []).pop();
  // A false intervening-if never puts the trigger on the stack.
  if (!item) return { game, eventsBefore, item: undefined };
  const outcome = tryResolveTriggerViaOracleIR(game as any, {
    controller: 'p1' as any,
    sourceName: 'Test Revival Cat',
    effectText: String(item.effect || item.description || ''),
    triggerItem: item,
  });
  expect(outcome.handled).toBe(true);
  return { game, eventsBefore, item };
}

/** Replay starts from the board right after the death (the direct move writes no event of its own). */
function replayInto(liveGameId: string, fromIndex: number, counters: Record<string, number>) {
  const saved = getEvents(liveGameId).slice(fromIndex);
  const replayGame = createInitialGameState(`${liveGameId}_replay`);
  const state = replayGame.state as any;
  seed(state, []);
  const dead = dyingCreature(counters);
  state.zones.p1.graveyard = [{ ...dead.card, zone: 'graveyard' }];
  state.zones.p1.graveyardCount = 1;
  replayGame.replay!(saved.map((event: any) => ({ type: event.type, ...(event.payload || {}) })) as any);
  return { state, saved };
}

describe('dies trigger reading last-known counters survives reload', () => {
  const savedTriggerPrimary = process.env.ORACLE_IR_TRIGGER_PRIMARY;

  beforeAll(async () => {
    await initDb();
    initializePriorityResolutionHandler({ to: () => ({ emit: () => {} }), emit: () => {} } as any);
  });

  afterEach(async () => {
    if (savedTriggerPrimary === undefined) delete process.env.ORACLE_IR_TRIGGER_PRIMARY;
    else process.env.ORACLE_IR_TRIGGER_PRIMARY = savedTriggerPrimary;
    for (const id of usedGameIds) {
      ResolutionQueueManager.removeQueue(id);
      games.delete(id as any);
      await deleteGame(id);
    }
    usedGameIds.clear();
  });

  it('returns the creature when it had a revival counter, and replay rebuilds the same board', async () => {
    process.env.ORACLE_IR_TRIGGER_PRIMARY = '1';
    const gameId = 'dies_lki_revival_counter';
    const { game, eventsBefore, item } = await runLive(gameId, { revival: 1 });
    expect(item).toBeTruthy();
    const live = board(game.state);
    expect(live.battlefield).toEqual(['cat_card_1']);
    expect(live.graveyard).toEqual([]);

    const { state, saved } = replayInto(gameId, eventsBefore, { revival: 1 });
    expect(saved.length).toBeGreaterThan(0);
    expect({ ...board(state), prompts: 0 }).toEqual({ ...live, prompts: 0 });
  });

  it('leaves it in the graveyard without the counter, live and after replay', async () => {
    process.env.ORACLE_IR_TRIGGER_PRIMARY = '1';
    const gameId = 'dies_lki_no_counter';
    const { game, eventsBefore, item } = await runLive(gameId, { '+1/+1': 2 });
    expect(item).toBeUndefined();
    const live = board(game.state);
    expect(live.battlefield).toEqual([]);
    expect(live.graveyard).toEqual(['cat_card_1']);

    const { state } = replayInto(gameId, eventsBefore, { '+1/+1': 2 });
    expect({ ...board(state), prompts: 0 }).toEqual({ ...live, prompts: 0 });
  });
});
