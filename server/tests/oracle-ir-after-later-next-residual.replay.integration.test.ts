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

describe('after later next residual effects survive reload', () => {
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

  it("saves Liliana's Defeat life loss", () => {
    process.env.ORACLE_IR_SPELL_PRIMARY = '1';
    const gameId = 'after_later_next_liliana_replay';
    const game = setupLiveGame(gameId);
    const fromIndex = getEvents(gameId).length;
    const steps = flatten(parseOracleTextToIR(
      "Destroy target black creature or black planeswalker. If that permanent was a Liliana planeswalker, her controller loses 3 life.",
      "Liliana's Defeat",
    ).abilities.flatMap((ability) => ability.steps || [])).filter((step) => step.kind === 'conditional');
    applyOracleIRStepsOnServer(game as any, game.state as any, steps as any, {
      controllerId: 'p1',
      sourceName: "Liliana's Defeat",
      targetPlayerId: 'p2',
      lastMovedCards: [{ id: 'l1', name: 'Liliana of the Veil', type_line: 'Legendary Planeswalker — Liliana' }],
    } as any, { allowOptional: false }, { controller: 'p1' as any });
    expect(Number((game.state as any).life?.p2 ?? (game.state as any).players[1].life)).toBe(37);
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
    expect(Number(rs.life?.p2 ?? rs.players[1].life)).toBe(37);
  });

  it('saves Sanity Grinding mill', () => {
    process.env.ORACLE_IR_SPELL_PRIMARY = '1';
    const gameId = 'after_later_next_sanity_replay';
    const game = setupLiveGame(gameId);
    const state = game.state as any;
    const library = [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }, { id: 'c', name: 'C' }];
    state.players[1].library = [...library];
    state.zones.p2.library = [...library];
    const fromIndex = getEvents(gameId).length;
    const steps = flatten(parseOracleTextToIR(
      'Chroma — Reveal the top ten cards of your library. For each blue mana symbol in the mana costs of the revealed cards, target opponent mills a card. Then put the cards you revealed this way on the bottom of your library in any order.',
      'Sanity Grinding',
    ).abilities.flatMap((ability) => ability.steps || [])).filter((step) => step.kind === 'mill');
    applyOracleIRStepsOnServer(game as any, game.state as any, steps as any, {
      controllerId: 'p1',
      sourceName: 'Sanity Grinding',
      targetPlayerId: 'p2',
      selectorContext: { targetPlayerId: 'p2', targetOpponentId: 'p2' },
      lastRevealedCards: [
        { id: 'u1', name: 'Counterspell', mana_cost: '{U}{U}' },
        { id: 'r1', name: 'Shock', mana_cost: '{R}' },
      ],
    } as any, { allowOptional: false }, { controller: 'p1' as any });
    const liveGy = ((game.state as any).zones?.p2?.graveyard || (game.state as any).players[1].graveyard || []) as any[];
    expect(liveGy).toHaveLength(2);
    const saved = getEvents(gameId).slice(fromIndex);
    expect(saved.length).toBeGreaterThan(0);

    const replayGame = createInitialGameState(`${gameId}_replay`);
    const rs = replayGame.state as any;
    rs.players = [
      { id: 'p1', name: 'P1', spectator: false, life: 40 },
      { id: 'p2', name: 'P2', spectator: false, life: 40, library: [...library], graveyard: [] },
    ];
    rs.zones = { p1: {}, p2: { library: [...library], graveyard: [] } };
    replayGame.replay!(saved.map((event: any) => ({ type: event.type, ...(event.payload || {}) })) as any);
    const replayGy = (rs.zones?.p2?.graveyard || rs.players[1].graveyard || []) as any[];
    expect(replayGy).toHaveLength(2);
  });
});
