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

describe('next after later residual effects survive reload', () => {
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

  it("saves Sphinx's Tutelage mill loop", () => {
    process.env.ORACLE_IR_SPELL_PRIMARY = '1';
    process.env.ORACLE_IR_TRIGGER_PRIMARY = '1';
    const gameId = 'next_after_later_tutelage_replay';
    const game = setupLiveGame(gameId);
    const state = game.state as any;
    const library = [
      { id: 'a', name: 'Opt', type_line: 'Instant', mana_cost: '{U}', colors: ['U'] },
      { id: 'b', name: 'Unsummon', type_line: 'Instant', mana_cost: '{U}', colors: ['U'] },
      { id: 'c', name: 'Brainstorm', type_line: 'Instant', mana_cost: '{U}', colors: ['U'] },
      { id: 'd', name: 'Ponder', type_line: 'Sorcery', mana_cost: '{U}', colors: ['U'] },
      { id: 'e', name: 'Shock', type_line: 'Instant', mana_cost: '{R}', colors: ['R'] },
      { id: 'f', name: 'Lightning Bolt', type_line: 'Instant', mana_cost: '{R}', colors: ['R'] },
    ];
    state.players[1].library = [...library];
    state.zones.p2.library = [...library];
    const fromIndex = getEvents(gameId).length;
    const ir = parseOracleTextToIR(
      'Whenever you draw a card, target opponent mills two cards. If two nonland cards that share a color were milled this way, repeat this process.',
      "Sphinx's Tutelage",
    );
    const steps = (ir.abilities.flatMap((ability) => ability.steps || []) as any[])
      .filter((step) => step.kind === 'mill' || step.kind === 'conditional');
    applyOracleIRStepsOnServer(game as any, game.state as any, steps as any, {
      controllerId: 'p1',
      sourceName: "Sphinx's Tutelage",
      targetPlayerId: 'p2',
      selectorContext: { targetPlayerId: 'p2', targetOpponentId: 'p2' },
    } as any, { allowOptional: false }, { controller: 'p1' as any });
    const liveGy = ((game.state as any).zones?.p2?.graveyard || (game.state as any).players[1].graveyard || []) as any[];
    expect(liveGy).toHaveLength(6);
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
    expect(replayGy).toHaveLength(6);
  });

  it('saves Pollen Lullaby skip-untap on clash win', () => {
    process.env.ORACLE_IR_SPELL_PRIMARY = '1';
    const gameId = 'next_after_later_pollen_replay';
    const game = setupLiveGame(gameId);
    const state = game.state as any;
    state.battlefield = [{ id: 'c1', controller: 'p2', owner: 'p2', tapped: false, card: { id: 'c1', name: 'Bear', type_line: 'Creature — Bear' } }];
    const fromIndex = getEvents(gameId).length;
    const steps = parseOracleTextToIR(
      "Prevent all combat damage that would be dealt this turn. Clash with an opponent. If you win, creatures that player controls don't untap during the player's next untap step. (Each clashing player reveals the top card of their library, then puts that card on their choice of the top or bottom. A player wins if their card had a greater mana value.)",
      'Pollen Lullaby',
    ).abilities.flatMap((ability) => ability.steps || []).filter((step: any) => step.kind === 'conditional');
    applyOracleIRStepsOnServer(game as any, game.state as any, steps as any, {
      controllerId: 'p1',
      sourceName: 'Pollen Lullaby',
      targetPlayerId: 'p2',
      selectorContext: { targetPlayerId: 'p2', targetOpponentId: 'p2' },
      lastClashWon: true,
    } as any, { allowOptional: false }, { controller: 'p1' as any });
    const liveBear = ((game.state as any).battlefield || []).find((perm: any) => perm.id === 'c1');
    expect(
      Boolean(liveBear?.doesntUntapNextTurn)
      || Boolean((game.state as any).skipNextUntapStepByPlayer?.p2)
      || (liveBear?.temporaryEffects || []).some((effect: any) => /doesnt-untap-next-untap-step$/.test(String(effect?.id || ''))),
    ).toBe(true);
    const saved = getEvents(gameId).slice(fromIndex);
    expect(saved.some((event: any) => event.type === 'battlefieldPermanentPatch' || event.type === 'grantSkipNextUntap')).toBe(true);

    const replayGame = createInitialGameState(`${gameId}_replay`);
    const rs = replayGame.state as any;
    rs.players = [
      { id: 'p1', name: 'P1', spectator: false, life: 40 },
      { id: 'p2', name: 'P2', spectator: false, life: 40 },
    ];
    rs.life = { p1: 40, p2: 40 };
    rs.battlefield = [{ id: 'c1', controller: 'p2', owner: 'p2', tapped: false, card: { id: 'c1', name: 'Bear', type_line: 'Creature — Bear' } }];
    replayGame.replay!(saved.map((event: any) => ({ type: event.type, ...(event.payload || {}) })) as any);
    const replayBear = (rs.battlefield || []).find((perm: any) => perm.id === 'c1');
    expect(
      Boolean(replayBear?.doesntUntapNextTurn)
      || Boolean((rs.skipNextUntapStepByPlayer || {}).p2)
      || (replayBear?.temporaryEffects || []).some((effect: any) => /doesnt-untap-next-untap-step$/.test(String(effect?.id || ''))),
    ).toBe(true);
  });
});
