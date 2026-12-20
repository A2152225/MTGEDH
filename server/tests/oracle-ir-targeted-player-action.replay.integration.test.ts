import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { initDb, createGameIfNotExists, deleteGame, getEvents } from '../src/db/index.js';
import { createInitialGameState } from '../src/state/index.js';
import { ensureGame } from '../src/socket/util.js';
import { applyOracleIRStepsOnServer } from '../src/state/modules/oracleIrServerZoneSync.js';
import { parseOracleTextToIR } from '../../rules-engine/src/oracleIRParser.js';
import { nextStep } from '../src/state/modules/turn.js';
import '../src/state/modules/priority.js';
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
  state.turnPlayer = 'p2';
  state.activePlayer = 'p2';
  state.priority = 'p2';
  state.phase = 'precombatMain';
  state.step = 'MAIN1';
  state.turnNumber = 4;
  state.stack = [];
  state.battlefield = [];
  state.zones = emptyZones();
  (game as any).libraries = new Map([['p1', []], ['p2', []]]);
  return game;
}

describe('targeted residual skip/lose persist through replay', () => {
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

  it('grantSkipNextCombat survives replay and nextStep skips combat once', () => {
    process.env.ORACLE_IR_SPELL_PRIMARY = '1';
    process.env.ORACLE_IR_TRIGGER_PRIMARY = '1';
    const gameId = 'test_empty_city_skip_replay';
    const game = setupLiveGame(gameId);
    const fromIndex = getEvents(gameId).length;
    const steps = parseOracleTextToIR('Target opponent skips all combat phases of their next turn.', 'Empty City Ruse')
      .abilities.flatMap((ability) => ability.steps || []);
    applyOracleIRStepsOnServer(game as any, game.state as any, steps as any, {
      controllerId: 'p1',
      targetOpponentId: 'p2',
      targetPlayerId: 'p2',
      sourceName: 'Empty City Ruse',
    } as any, { allowOptional: false }, { controller: 'p1' as any, targetPlayerId: 'p2' as any });
    const liveSkips = ((game.state as any).skipNextCombatPhaseEffects || []) as any[];
    expect(liveSkips.some((effect) => effect.playerId === 'p2' && effect.allCombatPhases === true)).toBe(true);

    const saved = getEvents(gameId).slice(fromIndex);
    expect(saved.some((event: any) => event.type === 'grantSkipNextCombat')).toBe(true);
    expect(saved.map((event: any) => event.type)).not.toContain('grantSkipNextTurn');

    const replayGame = createInitialGameState(`${gameId}_replay`);
    const rs = replayGame.state as any;
    rs.players = [
      { id: 'p1', name: 'P1', spectator: false, life: 40 },
      { id: 'p2', name: 'P2', spectator: false, life: 40 },
    ];
    rs.life = { p1: 40, p2: 40 };
    rs.startingLife = 40;
    rs.turnPlayer = 'p2';
    rs.turnNumber = 4;
    rs.phase = 'precombatMain';
    rs.step = 'MAIN1';
    rs.stack = [];
    rs.zones = emptyZones();
    rs.battlefield = [];
    replayGame.replay!(saved.map((event: any) => ({ type: event.type, ...(event.payload || {}) })) as any);
    const replaySkips = (rs.skipNextCombatPhaseEffects || []) as any[];
    expect(replaySkips.some((effect: any) => effect.playerId === 'p2')).toBe(true);

    (game.state as any).turnNumber = 5;
    nextStep(game as any);
    expect(String((game.state as any).step || '').toUpperCase()).toBe('MAIN2');
  });

  it('setPlayerHasLost survives replay for Door to Nothingness', () => {
    process.env.ORACLE_IR_SPELL_PRIMARY = '1';
    const gameId = 'test_door_lose_replay';
    const game = setupLiveGame(gameId);
    const fromIndex = getEvents(gameId).length;
    const steps = parseOracleTextToIR('Target player loses the game.', 'Door to Nothingness')
      .abilities.flatMap((ability) => ability.steps || []);
    applyOracleIRStepsOnServer(game as any, game.state as any, steps as any, {
      controllerId: 'p1',
      targetPlayerId: 'p2',
      sourceName: 'Door to Nothingness',
    } as any, { allowOptional: false }, { controller: 'p1' as any, targetPlayerId: 'p2' as any });
    expect((game.state.players.find((p: any) => p.id === 'p2') as any)?.hasLost).toBe(true);
    const saved = getEvents(gameId).slice(fromIndex);
    expect(saved.some((event: any) => event.type === 'setPlayerHasLost')).toBe(true);

    const replayGame = createInitialGameState(`${gameId}_replay`);
    const rs = replayGame.state as any;
    rs.players = [
      { id: 'p1', name: 'P1', spectator: false, life: 40 },
      { id: 'p2', name: 'P2', spectator: false, life: 40 },
    ];
    rs.life = { p1: 40, p2: 40 };
    replayGame.replay!(saved.map((event: any) => ({ type: event.type, ...(event.payload || {}) })) as any);
    expect((rs.players.find((p: any) => p.id === 'p2') as any)?.hasLost).toBe(true);
  });

  it('createEmblem survives replay', () => {
    process.env.ORACLE_IR_SPELL_PRIMARY = '1';
    const gameId = 'test_ob_emblem_replay';
    const game = setupLiveGame(gameId);
    const fromIndex = getEvents(gameId).length;
    const steps = parseOracleTextToIR('Target opponent gets an emblem with "Whenever a player draws a card, you lose 2 life."', 'Ob Nixilis Reignited')
      .abilities.flatMap((ability) => ability.steps || []);
    applyOracleIRStepsOnServer(game as any, game.state as any, steps as any, {
      controllerId: 'p1',
      targetOpponentId: 'p2',
      sourceName: 'Ob Nixilis Reignited',
    } as any, { allowOptional: false }, { controller: 'p1' as any });
    const saved = getEvents(gameId).slice(fromIndex);
    expect(saved.some((event: any) => event.type === 'createEmblem')).toBe(true);
    const replayGame = createInitialGameState(`${gameId}_replay`);
    const rs = replayGame.state as any;
    rs.players = [
      { id: 'p1', name: 'P1', spectator: false, life: 40, emblems: [] },
      { id: 'p2', name: 'P2', spectator: false, life: 40, emblems: [] },
    ];
    replayGame.replay!(saved.map((event: any) => ({ type: event.type, ...(event.payload || {}) })) as any);
    expect(((rs.players.find((p: any) => p.id === 'p2') as any)?.emblems || []).length).toBe(1);
  });
});
