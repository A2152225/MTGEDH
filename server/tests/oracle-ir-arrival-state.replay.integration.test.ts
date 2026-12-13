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
 * Permanents that enter with state a zone move alone does not rebuild: lands "returned to the battlefield tapped",
 * a tapped token, a manifested (face-down 2/2) card. A reload replays the saved events only, so the state has to ride
 * on the arrival event. Also covers the type-line override (`becomes`).
 */
const usedGameIds = new Set<string>();

function seed(game: any) {
  const state = game.state;
  const zone = () => ({ hand: [], handCount: 0, graveyard: [], graveyardCount: 0, libraryCount: 0, exile: [], exileCount: 0 });
  state.players = [{ id: 'p1', name: 'P1', spectator: false, life: 40 }, { id: 'p2', name: 'P2', spectator: false, life: 40 }];
  state.life = { p1: 40, p2: 40 };
  state.turnPlayer = 'p1';
  state.priority = 'p1';
  state.stack = [];
  state.battlefield = [];
  state.zones = { p1: zone(), p2: zone() };
  for (const pid of ['p1', 'p2']) {
    const cards = Array.from({ length: 6 }, (_, i) => ({
      id: `${pid}_lib_${i}`, name: `Test Lib ${i}`, type_line: 'Basic Land - Forest', oracle_text: '', zone: 'library',
    }));
    game.libraries.set(pid, cards);
    state.zones[pid].library = cards;
    state.zones[pid].libraryCount = cards.length;
  }
  state.zones.p1.graveyard = [0, 1].map((i) => ({
    id: `p1_land_${i}`, name: `Test Land ${i}`, type_line: 'Basic Land - Forest', zone: 'graveyard',
  }));
  state.zones.p1.graveyardCount = 2;
}

function battlefield(game: any) {
  return (game.state.battlefield || [])
    .map((perm: any) => ({
      id: String(perm.id),
      tapped: perm.tapped === true,
      faceDown: perm.faceDown === true || perm.isFaceDown === true,
      type: String(perm.card?.type_line || ''),
      power: perm.basePower ?? null,
    }))
    .sort((a: any, b: any) => a.id.localeCompare(b.id));
}

function runTriggerAndReplay(gameId: string, effectText: string) {
  usedGameIds.add(gameId);
  createGameIfNotExists(gameId, 'commander', 40);
  const game = ensureGame(gameId)!;
  seed(game);
  const start = getEvents(gameId).length;
  const outcome = tryResolveTriggerViaOracleIR(game as any, {
    controller: 'p1' as any, sourceName: 'Test Source', effectText, triggerItem: { id: 'trigger-1', controller: 'p1' },
  });
  expect(outcome.handled).toBe(true);
  const saved = getEvents(gameId).slice(start);
  const replayGame = createInitialGameState(`${gameId}_replay`);
  seed(replayGame);
  replayGame.replay!(saved.map((event: any) => ({ type: event.type, ...(event.payload || {}) })) as any);
  return { live: battlefield(game), replayed: battlefield(replayGame), saved };
}

describe('permanents keep the state they entered with after reload', () => {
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

  it('returns lands from the graveyard tapped, and replay keeps them tapped', () => {
    process.env.ORACLE_IR_TRIGGER_PRIMARY = '1';
    const { live, replayed } = runTriggerAndReplay(
      'arrival_state_tapped_lands',
      'Return all land cards from your graveyard to the battlefield tapped.',
    );
    expect(live).toHaveLength(2);
    expect(live.every((perm: any) => perm.tapped)).toBe(true);
    expect(replayed).toEqual(live);
  });

  it('manifests the top card face down and replay rebuilds the face-down 2/2', () => {
    process.env.ORACLE_IR_TRIGGER_PRIMARY = '1';
    const { live, replayed } = runTriggerAndReplay(
      'arrival_state_manifest',
      'Manifest the top card of your library.',
    );
    expect(live).toHaveLength(1);
    expect(live[0].faceDown).toBe(true);
    expect(live[0].power).toBe(2);
    expect(replayed).toEqual(live);
  });

  it('creates a tapped token and replay keeps it tapped', () => {
    process.env.ORACLE_IR_TRIGGER_PRIMARY = '1';
    const { live, replayed } = runTriggerAndReplay(
      'arrival_state_tapped_token',
      'Create a tapped Powerstone token.',
    );
    expect(live).toHaveLength(1);
    expect(live[0].tapped).toBe(true);
    expect(replayed).toEqual(live);
  });

  it('applies a saved type-line override to the permanent card, which is what type checks read', () => {
    const replayGame = createInitialGameState('arrival_state_type_line_replay');
    seed(replayGame);
    (replayGame.state as any).battlefield = [{
      id: 'perm_1', controller: 'p1', owner: 'p1', tapped: false, counters: {},
      card: { id: 'perm_1', name: 'Test Land', type_line: 'Basic Land — Plains' },
    }];
    replayGame.replay!([
      { type: 'battlefieldPermanentPatch', permanentId: 'perm_1', patch: { type_line: 'Basic Land - Island', subtypes: ['Island'] } },
    ] as any);
    expect((replayGame.state as any).battlefield[0].card.type_line).toBe('Basic Land - Island');
  });
});
