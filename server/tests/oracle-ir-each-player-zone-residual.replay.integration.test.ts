import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { initDb, createGameIfNotExists, deleteGame, getEvents } from '../src/db/index.js';
import { createInitialGameState } from '../src/state/index.js';
import { ensureGame } from '../src/socket/util.js';
import '../src/state/modules/priority.js';
import { initializePriorityResolutionHandler } from '../src/socket/resolution.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';
import { games } from '../src/socket/socket.js';
import { tryResolveTriggerViaOracleIR } from '../src/state/modules/oracleIrTriggerExecution.js';

const usedGameIds = new Set<string>();

function zone() {
  return { hand: [], handCount: 0, graveyard: [], graveyardCount: 0, library: [], libraryCount: 0, exile: [], exileCount: 0 };
}

function seed(game: any, options?: { battlefieldCreatures?: boolean; graveyardCreatures?: boolean }) {
  const state = game.state;
  state.players = [{ id: 'p1', name: 'P1', spectator: false, life: 40 }, { id: 'p2', name: 'P2', spectator: false, life: 40 }];
  state.life = { p1: 40, p2: 40 };
  state.turnPlayer = 'p1';
  state.priority = 'p1';
  state.turnNumber = 3;
  state.stack = [];
  state.battlefield = options?.battlefieldCreatures
    ? [
        { id: 'b1', controller: 'p1', owner: 'p1', tapped: false, summoningSickness: false, counters: {}, card: { id: 'b1c', name: 'Runeclaw Bear', type_line: 'Creature — Bear', power: '2', toughness: '2' } },
        { id: 'b2', controller: 'p2', owner: 'p2', tapped: false, summoningSickness: false, counters: {}, card: { id: 'b2c', name: 'Hill Giant', type_line: 'Creature — Giant', power: '3', toughness: '3' } },
      ]
    : [];
  state.zones = { p1: zone(), p2: zone() };
  for (const pid of ['p1', 'p2'] as const) {
    const cards = Array.from({ length: 4 }, (_, i) => ({
      id: `${pid}_lib_${i}`,
      name: `Test Lib ${pid} ${i}`,
      type_line: 'Basic Land — Forest',
      oracle_text: '',
      zone: 'library',
    }));
    game.libraries.set(pid, cards);
    state.zones[pid].library = cards;
    state.zones[pid].libraryCount = cards.length;
    if (options?.graveyardCreatures) {
      state.zones[pid].graveyard = [{
        id: `${pid}_gy_creature`,
        name: pid === 'p1' ? 'Test Bear' : 'Test Giant',
        type_line: pid === 'p1' ? 'Creature — Bear' : 'Creature — Giant',
        power: '2',
        toughness: '2',
        zone: 'graveyard',
      }];
      state.zones[pid].graveyardCount = 1;
    }
  }
}

function board(game: any) {
  const ids = (cards: any[] = []) => cards.map((card) => String(card?.id || card?.card?.id || '')).sort();
  return {
    p1Graveyard: ids(game.state.zones?.p1?.graveyard),
    p2Graveyard: ids(game.state.zones?.p2?.graveyard),
    p1Library: ids(game.libraries.get('p1')),
    p2Library: ids(game.libraries.get('p2')),
    battlefield: (game.state.battlefield || []).map((perm: any) => String(perm?.id || '')).sort(),
    battlefieldNames: (game.state.battlefield || []).map((perm: any) => String(perm?.card?.name || perm?.name || '')).sort(),
  };
}

function runAndReplay(gameId: string, effectText: string, seedOptions: { battlefieldCreatures?: boolean; graveyardCreatures?: boolean }) {
  usedGameIds.add(gameId);
  createGameIfNotExists(gameId, 'commander', 40);
  const game = ensureGame(gameId)!;
  seed(game, seedOptions);
  const start = getEvents(gameId).length;
  const outcome = tryResolveTriggerViaOracleIR(game as any, {
    controller: 'p1' as any,
    sourceName: 'Test Source',
    effectText,
    triggerItem: { id: 'trigger-1', controller: 'p1' },
  });
  expect(outcome.handled).toBe(true);
  const saved = getEvents(gameId).slice(start);
  const replayGame = createInitialGameState(`${gameId}_replay`);
  seed(replayGame, seedOptions);
  replayGame.replay!(saved.map((event: any) => ({ type: event.type, ...(event.payload || {}) })) as any);
  return { live: board(game), replayed: board(replayGame), saved };
}

describe('each-player zone residual moves survive reload', () => {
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

  it("saves Twilight's Call graveyard returns as effectProgramZoneMove and rebuilds the same battlefield", () => {
    process.env.ORACLE_IR_TRIGGER_PRIMARY = '1';
    const { live, replayed, saved } = runAndReplay(
      'each_player_zone_twilight_call',
      'Each player returns all creature cards from their graveyard to the battlefield.',
      { graveyardCreatures: true },
    );
    expect(live.p1Graveyard).toEqual([]);
    expect(live.p2Graveyard).toEqual([]);
    expect(live.battlefieldNames).toEqual(expect.arrayContaining(['Test Bear', 'Test Giant']));
    expect(saved.some((event: any) => event.type === 'effectProgramZoneMove')).toBe(true);
    expect(replayed).toEqual(live);
  });

  it('saves Terminus creature tuck as effectProgramZoneMove and rebuilds the same libraries', () => {
    process.env.ORACLE_IR_TRIGGER_PRIMARY = '1';
    const { live, replayed, saved } = runAndReplay(
      'each_player_zone_terminus',
      "Put all creatures on the bottom of their owners' libraries.",
      { battlefieldCreatures: true },
    );
    expect(live.battlefield).toEqual([]);
    expect(live.p1Library).toEqual(expect.arrayContaining(['b1c']));
    expect(live.p2Library).toEqual(expect.arrayContaining(['b2c']));
    expect(saved.some((event: any) => event.type === 'effectProgramZoneMove')).toBe(true);
    expect(replayed).toEqual(live);
  });
});
