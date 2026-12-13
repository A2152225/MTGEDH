import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { initDb, createGameIfNotExists, deleteGame, getEvents } from '../src/db/index.js';
import { createInitialGameState } from '../src/state/index.js';
import { ensureGame } from '../src/socket/util.js';
import '../src/state/modules/priority.js';
import { initializePriorityResolutionHandler } from '../src/socket/resolution.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';
import { games } from '../src/socket/socket.js';
import { tryResolveTriggerViaOracleIR } from '../src/state/modules/oracleIrTriggerExecution.js';

/**
 * "Exile all creatures." and "Return all creatures to their owners' hands." remove permanents without the step
 * result naming their ids. Reload replays saved events only, so the removal must be saved as a committed zone move
 * (CR 400.7: each object lands where it actually went). Invented names avoid local-DB oracle hydration.
 */
const usedGameIds = new Set<string>();

function creature(id: string, owner: string) {
  return {
    id: `perm_${id}`, controller: owner, owner, tapped: false, counters: {}, basePower: 1, baseToughness: 1,
    card: { id, name: `Test ${id}`, type_line: 'Creature - Bear', oracle_text: '', zone: 'battlefield', power: '1', toughness: '1' },
  };
}

function seed(state: any) {
  const zone = () => ({ hand: [], handCount: 0, graveyard: [], graveyardCount: 0, libraryCount: 0, exile: [], exileCount: 0 });
  state.players = [{ id: 'p1', name: 'P1', spectator: false, life: 40 }, { id: 'p2', name: 'P2', spectator: false, life: 40 }];
  state.life = { p1: 40, p2: 40 };
  state.turnPlayer = 'p1';
  state.priority = 'p1';
  state.stack = [];
  state.zones = { p1: zone(), p2: zone() };
  state.battlefield = [creature('bear_a', 'p1'), creature('bear_b', 'p2')];
}

function board(state: any) {
  const ids = (cards: any[] = []) => cards.map((card) => String(card?.id || '')).sort();
  return {
    battlefield: ids((state.battlefield || []).map((perm: any) => perm.card)),
    p1: { hand: ids(state.zones?.p1?.hand), exile: ids(state.zones?.p1?.exile), graveyard: ids(state.zones?.p1?.graveyard) },
    p2: { hand: ids(state.zones?.p2?.hand), exile: ids(state.zones?.p2?.exile), graveyard: ids(state.zones?.p2?.graveyard) },
  };
}

function runAndReplay(gameId: string, effectText: string) {
  usedGameIds.add(gameId);
  createGameIfNotExists(gameId, 'commander', 40);
  const game = ensureGame(gameId)!;
  seed(game.state as any);
  const start = getEvents(gameId).length;
  const outcome = tryResolveTriggerViaOracleIR(game as any, {
    controller: 'p1' as any, sourceName: 'Test Source', effectText, triggerItem: { id: 'trigger-1', controller: 'p1' },
  });
  expect(outcome.handled).toBe(true);
  const saved = getEvents(gameId).slice(start);
  const replayGame = createInitialGameState(`${gameId}_replay`);
  seed(replayGame.state as any);
  replayGame.replay!(saved.map((event: any) => ({ type: event.type, ...(event.payload || {}) })) as any);
  return { live: board(game.state), replayed: board(replayGame.state), saved };
}

describe('battlefield departures survive reload', () => {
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

  it('saves an exile of every creature and rebuilds the same zones on replay', () => {
    process.env.ORACLE_IR_TRIGGER_PRIMARY = '1';
    const { live, replayed, saved } = runAndReplay('departure_exile_all', 'Exile all creatures.');
    expect(live.battlefield).toEqual([]);
    expect(live.p1.exile).toEqual(['bear_a']);
    expect(live.p2.exile).toEqual(['bear_b']);
    expect(saved.some((event: any) => event.type === 'effectProgramZoneMove')).toBe(true);
    expect(replayed).toEqual(live);
  });

  it('saves a return to hand to each owner and rebuilds it on replay', () => {
    process.env.ORACLE_IR_TRIGGER_PRIMARY = '1';
    const { live, replayed } = runAndReplay('departure_bounce_all', "Return all creatures to their owners' hands.");
    expect(live.battlefield).toEqual([]);
    expect(live.p1.hand).toEqual(['bear_a']);
    expect(live.p2.hand).toEqual(['bear_b']);
    expect(replayed).toEqual(live);
  });
});
