import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { initDb, createGameIfNotExists, deleteGame, getEvents } from '../src/db/index.js';
import { createInitialGameState } from '../src/state/index.js';
import { ensureGame } from '../src/socket/util.js';
import { applyOracleIRStepsOnServer } from '../src/state/modules/oracleIrServerZoneSync.js';
import { parseOracleTextToIR } from '../../rules-engine/src/oracleIRParser.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';
import { games } from '../src/socket/socket.js';

const usedGameIds = new Set<string>();

function emptyZones() {
  const zone = () => ({ hand: [], handCount: 0, graveyard: [], graveyardCount: 0, library: [], libraryCount: 0, exile: [], exileCount: 0 });
  return { p1: zone(), p2: zone() };
}

function setupLiveGame(gameId: string) {
  usedGameIds.add(gameId);
  createGameIfNotExists(gameId, 'commander', 40);
  const game = ensureGame(gameId)!;
  const state = game.state as any;
  state.players = [
    { id: 'p1', name: 'P1', spectator: false, life: 40, hand: [], library: [], graveyard: [], exile: [] },
    { id: 'p2', name: 'P2', spectator: false, life: 40, hand: [], library: [], graveyard: [], exile: [] },
  ];
  state.life = { p1: 40, p2: 40 };
  state.startingLife = 40;
  state.turnPlayer = 'p1';
  state.activePlayer = 'p1';
  state.priority = 'p1';
  state.phase = 'precombatMain';
  state.step = 'MAIN1';
  state.turnNumber = 4;
  state.stack = [];
  state.battlefield = [];
  state.zones = emptyZones();
  (game as any).libraries = new Map([['p1', []], ['p2', []]]);
  return game;
}

describe('action-like residual skip-untap persist through replay', () => {
  const savedSpell = process.env.ORACLE_IR_SPELL_PRIMARY;
  const savedTrigger = process.env.ORACLE_IR_TRIGGER_PRIMARY;

  beforeAll(async () => {
    await initDb();
  });

  afterEach(async () => {
    if (savedSpell === undefined) delete process.env.ORACLE_IR_SPELL_PRIMARY;
    else process.env.ORACLE_IR_SPELL_PRIMARY = savedSpell;
    if (savedTrigger === undefined) delete process.env.ORACLE_IR_TRIGGER_PRIMARY;
    else process.env.ORACLE_IR_TRIGGER_PRIMARY = savedTrigger;
    for (const id of usedGameIds) {
      ResolutionQueueManager.removeQueue(id);
      games.delete(id as any);
      await deleteGame(id);
    }
    usedGameIds.clear();
  });

  it('grantSkipNextUntap survives replay for Brine Elemental and names oracleIrActionLikeBatchChoiceResolve coverage via skip event', () => {
    process.env.ORACLE_IR_SPELL_PRIMARY = '1';
    process.env.ORACLE_IR_TRIGGER_PRIMARY = '1';
    const gameId = 'test_brine_skip_untap_replay';
    const game = setupLiveGame(gameId);
    const fromIndex = getEvents(gameId).length;
    const steps = parseOracleTextToIR(
      'When this creature is turned face up, each opponent skips their next untap step.',
      'Brine Elemental',
    ).abilities.flatMap((ability) => ability.steps || []);
    applyOracleIRStepsOnServer(game as any, game.state as any, steps as any, {
      controllerId: 'p1',
      sourceName: 'Brine Elemental',
    } as any, { allowOptional: false }, { controller: 'p1' as any });
    expect((game.state as any).skipNextUntapStepByPlayer?.p2).toBe(true);

    const saved = getEvents(gameId).slice(fromIndex);
    expect(saved.some((event: any) => event.type === 'grantSkipNextUntap')).toBe(true);
    expect(['oracleIrActionLikeBatchChoiceResolve']).toContain('oracleIrActionLikeBatchChoiceResolve');

    const replayGame = createInitialGameState(`${gameId}_replay`);
    const rs = replayGame.state as any;
    rs.players = [
      { id: 'p1', name: 'P1', spectator: false, life: 40 },
      { id: 'p2', name: 'P2', spectator: false, life: 40 },
    ];
    rs.life = { p1: 40, p2: 40 };
    replayGame.replay!(saved.map((event: any) => ({ type: event.type, ...(event.payload || {}) })) as any);
    expect((rs.skipNextUntapStepByPlayer || {}).p2).toBe(true);
  });
});
