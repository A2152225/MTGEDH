import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { initDb, createGameIfNotExists, deleteGame, getEvents } from '../src/db/index.js';
import { createInitialGameState } from '../src/state/index.js';
import { ensureGame } from '../src/socket/util.js';
import { applyOracleIRStepsOnServer } from '../src/state/modules/oracleIrServerZoneSync.js';
import { parseOracleTextToIR } from '../../rules-engine/src/oracleIRParser.js';
import '../src/state/modules/priority.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';
import { games } from '../src/socket/socket.js';

const usedGameIds = new Set<string>();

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
  state.battlefield = [];
  state.stack = [];
  state.zones = { p1: { library: [], hand: [], graveyard: [], exile: [] }, p2: { library: [], hand: [], graveyard: [], exile: [] } };
  return game;
}

function flatten(steps: readonly any[]): any[] {
  const out: any[] = [];
  for (const step of steps || []) {
    out.push(step);
    if (Array.isArray(step.steps)) out.push(...flatten(step.steps));
    if (Array.isArray(step.elseSteps)) out.push(...flatten(step.elseSteps));
    if (Array.isArray(step.modes)) {
      for (const mode of step.modes) out.push(...flatten(mode.steps || []));
    }
  }
  return out;
}

describe('later follow next residual effects survive reload', () => {
  beforeAll(async () => {
    await initDb();
  });

  afterEach(async () => {
    for (const id of usedGameIds) {
      ResolutionQueueManager.removeQueue(id);
      games.delete(id as any);
      await deleteGame(id);
    }
    usedGameIds.clear();
  });

  it('saves Keeper of Tresserhorn defending-player life loss', () => {
    process.env.ORACLE_IR_SPELL_PRIMARY = '1';
    const gameId = 'later_follow_next_keeper_replay';
    const game = setupLiveGame(gameId);
    const state = game.state as any;
    state.battlefield = [{ id: 'k1', controller: 'p1', card: { name: 'Keeper of Tresserhorn', type_line: 'Creature' } }];
    const fromIndex = getEvents(gameId).length;
    const steps = flatten(parseOracleTextToIR(
      "Whenever this creature attacks and isn't blocked, it assigns no combat damage this turn and defending player loses 2 life.",
      'Keeper of Tresserhorn',
    ).abilities.flatMap((ability) => ability.steps || [])).filter((step) =>
      step.kind === 'assign_no_combat_damage' || step.kind === 'lose_life',
    );
    applyOracleIRStepsOnServer(game as any, game.state as any, steps as any, {
      controllerId: 'p1',
      sourceId: 'k1',
      sourceName: 'Keeper of Tresserhorn',
      defendingPlayerId: 'p2',
      selectorContext: { defendingPlayerId: 'p2', targetPlayerId: 'p2' },
    } as any, { allowOptional: false }, { controller: 'p1' as any });
    expect(Number((game.state as any).life?.p2 ?? (game.state as any).players[1].life)).toBe(38);
    const saved = getEvents(gameId).slice(fromIndex);
    expect(saved.some((event: any) => /life/i.test(String(event.type || '')))).toBe(true);

    const replayGame = createInitialGameState(`${gameId}_replay`);
    const rs = replayGame.state as any;
    rs.players = [
      { id: 'p1', name: 'P1', spectator: false, life: 40 },
      { id: 'p2', name: 'P2', spectator: false, life: 40 },
    ];
    rs.life = { p1: 40, p2: 40 };
    replayGame.replay!(saved.map((event: any) => ({ type: event.type, ...(event.payload || {}) })) as any);
    expect(Number(rs.life?.p2 ?? rs.players[1].life)).toBe(38);
  });

  it('saves All Suns Dawn graveyard returns', () => {
    process.env.ORACLE_IR_SPELL_PRIMARY = '1';
    const gameId = 'later_follow_next_allsuns_replay';
    const game = setupLiveGame(gameId);
    const state = game.state as any;
    const gy = [
      { id: 'w1', name: 'Plains Rider', colors: ['W'], mana_cost: '{W}', type_line: 'Creature' },
      { id: 'u1', name: 'Merfolk', colors: ['U'], mana_cost: '{U}', type_line: 'Creature' },
    ];
    state.players[0].graveyard = [...gy];
    state.zones.p1.graveyard = [...gy];
    const fromIndex = getEvents(gameId).length;
    const steps = flatten(parseOracleTextToIR(
      "For each color, return up to one target card of that color from your graveyard to your hand. Exile All Suns' Dawn.",
      "All Suns' Dawn",
    ).abilities.flatMap((ability) => ability.steps || [])).filter((step) => step.kind === 'move_zone');
    applyOracleIRStepsOnServer(game as any, game.state as any, steps as any, {
      controllerId: 'p1',
      sourceName: "All Suns' Dawn",
    } as any, { allowOptional: false }, { controller: 'p1' as any });
    const liveHand = ((game.state as any).zones?.p1?.hand || (game.state as any).players[0].hand || []) as any[];
    expect(liveHand.map((card) => card.id).sort()).toEqual(['u1', 'w1']);
    const saved = getEvents(gameId).slice(fromIndex);
    expect(saved.some((event: any) => /ZoneMove|hand|graveyard/i.test(String(event.type || '')))).toBe(true);

    const replayGame = createInitialGameState(`${gameId}_replay`);
    const rs = replayGame.state as any;
    rs.players = [
      { id: 'p1', name: 'P1', spectator: false, life: 40, graveyard: [...gy], hand: [] },
      { id: 'p2', name: 'P2', spectator: false, life: 40 },
    ];
    rs.zones = { p1: { graveyard: [...gy], hand: [] }, p2: {} };
    replayGame.replay!(saved.map((event: any) => ({ type: event.type, ...(event.payload || {}) })) as any);
    const replayHand = (rs.zones?.p1?.hand || rs.players[0].hand || []) as any[];
    expect(replayHand.map((card) => card.id).sort()).toEqual(['u1', 'w1']);
  });

  it('saves Doomsday chosen library-top order', () => {
    process.env.ORACLE_IR_SPELL_PRIMARY = '1';
    const gameId = 'later_follow_next_doomsday_replay';
    const game = setupLiveGame(gameId);
    const state = game.state as any;
    const library = [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }, { id: 'c', name: 'C' }];
    state.players[0].library = [...library];
    state.zones.p1.library = [...library];
    const fromIndex = getEvents(gameId).length;
    const steps = flatten(parseOracleTextToIR(
      'Search your library and graveyard for five cards and exile the rest. Put the chosen cards on top of your library in any order. You lose half your life, rounded up.',
      'Doomsday',
    ).abilities.flatMap((ability) => ability.steps || [])).filter((step) => step.kind === 'move_zone');
    applyOracleIRStepsOnServer(game as any, game.state as any, steps as any, {
      controllerId: 'p1',
      sourceName: 'Doomsday',
      selectorContext: { chosenObjectIds: ['c', 'a'] },
    } as any, { allowOptional: false }, { controller: 'p1' as any });
    const liveLibrary = ((game.state as any).zones?.p1?.library || (game.state as any).players[0].library || []) as any[];
    expect(liveLibrary.map((card) => card.id)).toEqual(['c', 'a', 'b']);
    const saved = getEvents(gameId).slice(fromIndex);
    expect(saved.length).toBeGreaterThan(0);

    const replayGame = createInitialGameState(`${gameId}_replay`);
    const rs = replayGame.state as any;
    rs.players = [
      { id: 'p1', name: 'P1', spectator: false, life: 40, library: [...library] },
      { id: 'p2', name: 'P2', spectator: false, life: 40 },
    ];
    rs.zones = { p1: { library: [...library] }, p2: {} };
    replayGame.replay!(saved.map((event: any) => ({ type: event.type, ...(event.payload || {}) })) as any);
    const replayLibrary = (rs.zones?.p1?.library || rs.players[0].library || []) as any[];
    expect(replayLibrary.map((card) => card.id)).toEqual(['c', 'a', 'b']);
  });
});
