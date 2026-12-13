import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { initDb, createGameIfNotExists, deleteGame, getEvents } from '../src/db/index.js';
import { createInitialGameState } from '../src/state/index.js';
import { ensureGame } from '../src/socket/util.js';
import '../src/state/modules/priority.js';
import { initializePriorityResolutionHandler } from '../src/socket/resolution.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';
import { games } from '../src/socket/socket.js';
import { tryResolveTriggerViaOracleIR } from '../src/state/modules/oracleIrTriggerExecution.js';
import { resolveTopOfStack } from '../src/state/modules/stackResolveTopOfStackUtils.js';

/**
 * Library / hand / graveyard / exile moves made by a step whose result names no cards ("Look at the top four cards,
 * put two into your hand and the rest on the bottom", "Exile the top card of your library") and the cycling draw
 * must be saved as events: a reload replays events only. Invented names avoid local-DB oracle hydration.
 */
const usedGameIds = new Set<string>();

function libCard(index: number) {
  return { id: `lib_${index}`, name: `Test Lib ${index}`, type_line: 'Creature - Bear', oracle_text: '', zone: 'library' };
}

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
    const cards = Array.from({ length: 10 }, (_, i) => ({ ...libCard(i), id: `${pid}_${libCard(i).id}` }));
    game.libraries.set(pid, cards);
    state.zones[pid].library = cards;
    state.zones[pid].libraryCount = cards.length;
    // Graveyard cards carry no owner stamp, like the cards a real graveyard holds.
    state.zones[pid].graveyard = [0, 1].map((i) => ({ id: `${pid}_gy_${i}`, name: `Test Grave ${i}`, type_line: 'Creature - Bear', zone: 'graveyard' }));
    state.zones[pid].graveyardCount = 2;
  }
}

function board(game: any) {
  const ids = (cards: any[] = []) => cards.map((card) => String(card?.id || ''));
  const z = game.state.zones?.p1 || {};
  return {
    hand: ids(z.hand).sort(),
    graveyard: ids(z.graveyard).sort(),
    exile: ids(z.exile).sort(),
    library: ids(game.libraries.get('p1')),
    otherGraveyard: ids(game.state.zones?.p2?.graveyard).sort(),
    otherExile: ids(game.state.zones?.p2?.exile).sort(),
  };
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
  return { live: board(game), replayed: board(replayGame), saved };
}

describe('library and hand moves survive reload', () => {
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

  it('saves "exile the top card of your library" and rebuilds it on replay', () => {
    process.env.ORACLE_IR_TRIGGER_PRIMARY = '1';
    const { live, replayed, saved } = runTriggerAndReplay('zone_departure_exile_top', 'Exile the top card of your library.');
    expect(live.exile).toEqual(['p1_lib_0']);
    expect(live.library).toHaveLength(9);
    expect(saved.some((event: any) => event.type === 'effectProgramZoneMove')).toBe(true);
    expect(replayed).toEqual(live);
  });

  it('saves a library reorder (top card to the bottom) and rebuilds it on replay', () => {
    process.env.ORACLE_IR_TRIGGER_PRIMARY = '1';
    const { live, replayed } = runTriggerAndReplay(
      'zone_departure_top_to_bottom',
      'Put the top card of your library on the bottom of your library.',
    );
    expect(live.library[0]).toBe('p1_lib_1');
    expect(live.library[9]).toBe('p1_lib_0');
    expect(replayed).toEqual(live);
  });

  it('saves the card drawn by cycling and rebuilds the same hand on replay', () => {
    const gameId = 'zone_departure_cycling';
    usedGameIds.add(gameId);
    createGameIfNotExists(gameId, 'commander', 40);
    const game = ensureGame(gameId)!;
    seed(game);
    const start = getEvents(gameId).length;
    (game.state as any).stack.push({
      id: 'cycle-1', type: 'ability', controller: 'p1', source: 'cycled_card', sourceName: 'Test Cycler',
      abilityType: 'cycling', abilityId: 'cycling', cardId: 'cycled_card', cardName: 'Test Cycler',
    });
    resolveTopOfStack(game as any);
    const live = board(game);
    expect(live.hand).toEqual(['p1_lib_0']);
    const saved = getEvents(gameId).slice(start);
    expect(saved.map((event: any) => event.type)).toContain('drawCards');
    const replayGame = createInitialGameState(`${gameId}_replay`);
    seed(replayGame);
    replayGame.replay!(saved.map((event: any) => ({ type: event.type, ...(event.payload || {}) })) as any);
    expect(board(replayGame)).toEqual(live);
  });

  it('saves "shuffle your graveyard into your library" and rebuilds the same library order on replay', () => {
    process.env.ORACLE_IR_TRIGGER_PRIMARY = '1';
    const { live, replayed, saved } = runTriggerAndReplay(
      'zone_departure_shuffle_graveyard',
      'Shuffle all cards from your graveyard into your library.',
    );
    expect(live.graveyard).toEqual([]);
    expect(live.library).toHaveLength(12);
    expect(saved.some((event: any) => event.type === 'effectProgramZoneMove')).toBe(true);
    expect(replayed).toEqual(live);
  });

  it('moves an unstamped graveyard card out of its owner graveyard, not the controller one', () => {
    process.env.ORACLE_IR_TRIGGER_PRIMARY = '1';
    const { live, replayed } = runTriggerAndReplay(
      'zone_departure_other_graveyard',
      'Exile all cards from all graveyards.',
    );
    expect(live.otherExile.length).toBe(2);
    expect(live.otherGraveyard).toEqual([]);
    expect(replayed).toEqual(live);
  });
});
