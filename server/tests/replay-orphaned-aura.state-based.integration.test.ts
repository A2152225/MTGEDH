import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { initDb, createGameIfNotExists, deleteGame, getEvents } from '../src/db/index.js';
import { createInitialGameState } from '../src/state/index.js';
import { ensureGame } from '../src/socket/util.js';
import '../src/state/modules/priority.js';
import { initializePriorityResolutionHandler } from '../src/socket/resolution.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';
import { games } from '../src/socket/socket.js';
import { tryResolveTriggerViaOracleIR } from '../src/state/modules/oracleIrTriggerExecution.js';
import { runSBA } from '../src/state/modules/counters_tokens.js';

/**
 * Live play runs state-based actions after every stack resolution, so an Aura whose host was exiled goes to its
 * owner's graveyard (CR 704.5m). Replay only pops the stack item, so after a reload the Aura would stay on the
 * battlefield until some later resolution. The replay now runs the same check once at the end.
 * Invented names avoid local-DB oracle hydration.
 */
const usedGameIds = new Set<string>();

function seed(state: any) {
  const zone = () => ({ hand: [], handCount: 0, graveyard: [], graveyardCount: 0, libraryCount: 0, exile: [], exileCount: 0 });
  state.players = [{ id: 'p1', name: 'P1', spectator: false, life: 40 }, { id: 'p2', name: 'P2', spectator: false, life: 40 }];
  state.life = { p1: 40, p2: 40 };
  state.turnPlayer = 'p1';
  state.priority = 'p1';
  state.stack = [];
  state.zones = { p1: zone(), p2: zone() };
  state.battlefield = [
    {
      id: 'perm_host', controller: 'p2', owner: 'p2', tapped: false, counters: {}, basePower: 2, baseToughness: 2,
      card: { id: 'host', name: 'Test Host', type_line: 'Creature - Bear', oracle_text: '', zone: 'battlefield', power: '2', toughness: '2' },
    },
    {
      id: 'perm_aura', controller: 'p1', owner: 'p1', tapped: false, counters: {}, attachedTo: 'perm_host',
      card: { id: 'aura', name: 'Test Aura', type_line: 'Enchantment - Aura', oracle_text: 'Enchant creature', zone: 'battlefield' },
    },
  ];
}

function names(state: any) {
  return {
    battlefield: (state.battlefield || []).map((perm: any) => String(perm.card?.id)).sort(),
    p1Graveyard: (state.zones?.p1?.graveyard || []).map((card: any) => String(card?.id)).sort(),
  };
}

describe('orphaned Auras after reload', () => {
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

  it('puts the Aura into the graveyard on replay, as live play did after the host left', () => {
    process.env.ORACLE_IR_TRIGGER_PRIMARY = '1';
    const gameId = 'replay_orphaned_aura';
    usedGameIds.add(gameId);
    createGameIfNotExists(gameId, 'commander', 40);
    const game = ensureGame(gameId)!;
    seed(game.state as any);
    const start = getEvents(gameId).length;
    const outcome = tryResolveTriggerViaOracleIR(game as any, {
      controller: 'p1' as any, sourceName: 'Test Source', effectText: 'Exile all creatures.', triggerItem: { id: 'trigger-1', controller: 'p1' },
    });
    expect(outcome.handled).toBe(true);
    runSBA(game as any); // live: runs after every stack resolution
    const live = names(game.state);
    expect(live.battlefield).toEqual([]);
    expect(live.p1Graveyard).toEqual(['aura']);

    const saved = getEvents(gameId).slice(start);
    const replayGame = createInitialGameState(`${gameId}_replay`);
    seed(replayGame.state as any);
    replayGame.replay!(saved.map((event: any) => ({ type: event.type, ...(event.payload || {}) })) as any);
    expect(names(replayGame.state)).toEqual(live);
  });
});
