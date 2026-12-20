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

describe('after follow next residual effects survive reload', () => {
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

  it('saves Ritual of the Returned token P/T', () => {
    process.env.ORACLE_IR_SPELL_PRIMARY = '1';
    const gameId = 'after_follow_next_ritual_replay';
    const game = setupLiveGame(gameId);
    const state = game.state as any;
    const gy = [{ id: 'g1', name: 'Craw Wurm', type_line: 'Creature — Wurm', power: '6', toughness: '4' }];
    state.players[0].graveyard = [...gy];
    state.zones.p1.graveyard = [...gy];
    const fromIndex = getEvents(gameId).length;
    const steps = flatten(parseOracleTextToIR(
      "Exile target creature card from your graveyard. Create a black Zombie creature token. Its power is equal to that card's power and its toughness is equal to that card's toughness.",
      'Ritual of the Returned',
    ).abilities.flatMap((ability) => ability.steps || [])).filter((step) =>
      step.kind === 'move_zone' || step.kind === 'create_token',
    );
    applyOracleIRStepsOnServer(game as any, game.state as any, steps as any, {
      controllerId: 'p1',
      sourceName: 'Ritual of the Returned',
      targetCardId: 'g1',
      selectorContext: { chosenObjectIds: ['g1'], targetCardId: 'g1' },
    } as any, { allowOptional: false }, { controller: 'p1' as any });
    const liveToken = ((game.state as any).battlefield || []).find((perm: any) =>
      /zombie/i.test(String(perm?.card?.name || perm?.name || perm?.card?.type_line || '')),
    );
    expect(liveToken).toBeTruthy();
    expect(Number(liveToken?.power ?? liveToken?.basePower ?? liveToken?.card?.power)).toBe(6);
    const saved = getEvents(gameId).slice(fromIndex);
    expect(saved.some((event: any) => /token|ZoneMove|battlefield/i.test(String(event.type || '')))).toBe(true);

    const replayGame = createInitialGameState(`${gameId}_replay`);
    const rs = replayGame.state as any;
    rs.players = [
      { id: 'p1', name: 'P1', spectator: false, life: 40, graveyard: [...gy] },
      { id: 'p2', name: 'P2', spectator: false, life: 40 },
    ];
    rs.zones = { p1: { graveyard: [...gy] }, p2: {} };
    rs.battlefield = [];
    replayGame.replay!(saved.map((event: any) => ({ type: event.type, ...(event.payload || {}) })) as any);
    const replayToken = (rs.battlefield || []).find((perm: any) =>
      /zombie/i.test(String(perm?.card?.name || perm?.name || perm?.card?.type_line || '')),
    );
    expect(replayToken).toBeTruthy();
    expect(Number(replayToken?.power ?? replayToken?.basePower ?? replayToken?.card?.power)).toBe(6);
  });

  it('saves Tales of the Ancestors draws', () => {
    process.env.ORACLE_IR_SPELL_PRIMARY = '1';
    const gameId = 'after_follow_next_tales_replay';
    const game = setupLiveGame(gameId);
    const state = game.state as any;
    state.players[0].hand = [{ id: 'a1', name: 'A' }, { id: 'a2', name: 'B' }, { id: 'a3', name: 'C' }];
    state.players[0].library = [{ id: 'd1', name: 'Draw1' }, { id: 'd2', name: 'Draw2' }];
    state.players[1].hand = [{ id: 'b1', name: 'D' }];
    state.players[1].library = [{ id: 'e1', name: 'E1' }, { id: 'e2', name: 'E2' }, { id: 'e3', name: 'E3' }];
    state.zones.p1.hand = [...state.players[0].hand];
    state.zones.p1.library = [...state.players[0].library];
    state.zones.p2.hand = [...state.players[1].hand];
    state.zones.p2.library = [...state.players[1].library];
    const fromIndex = getEvents(gameId).length;
    const steps = flatten(parseOracleTextToIR(
      'Each player with fewer cards in hand than the player with the most cards in hand draws cards equal to the difference.\nForetell {1}{U}',
      'Tales of the Ancestors',
    ).abilities.flatMap((ability) => ability.steps || [])).filter((step) => step.kind === 'draw');
    applyOracleIRStepsOnServer(game as any, game.state as any, steps as any, {
      controllerId: 'p1',
      sourceName: 'Tales of the Ancestors',
    } as any, { allowOptional: false }, { controller: 'p1' as any });
    expect(((game.state as any).players[1].hand || []).length).toBe(3);
    const saved = getEvents(gameId).slice(fromIndex);
    expect(saved.some((event: any) => /draw/i.test(String(event.type || '')))).toBe(true);

    const replayGame = createInitialGameState(`${gameId}_replay`);
    const rs = replayGame.state as any;
    rs.players = [
      { id: 'p1', name: 'P1', spectator: false, life: 40, hand: [{ id: 'a1', name: 'A' }, { id: 'a2', name: 'B' }, { id: 'a3', name: 'C' }], library: [{ id: 'd1', name: 'Draw1' }, { id: 'd2', name: 'Draw2' }] },
      { id: 'p2', name: 'P2', spectator: false, life: 40, hand: [{ id: 'b1', name: 'D' }], library: [{ id: 'e1', name: 'E1' }, { id: 'e2', name: 'E2' }, { id: 'e3', name: 'E3' }] },
    ];
    rs.zones = {
      p1: { hand: [...rs.players[0].hand], library: [...rs.players[0].library] },
      p2: { hand: [...rs.players[1].hand], library: [...rs.players[1].library] },
    };
    replayGame.replay!(saved.map((event: any) => ({ type: event.type, ...(event.payload || {}) })) as any);
    const replayHand = (rs.zones?.p2?.hand || rs.players[1].hand || []) as any[];
    expect(replayHand.length).toBe(3);
  });

  it('saves Clear the Land land entries', () => {
    process.env.ORACLE_IR_SPELL_PRIMARY = '1';
    const gameId = 'after_follow_next_clear_replay';
    const game = setupLiveGame(gameId);
    const state = game.state as any;
    state.players[0].library = [{ id: 'p1l', name: 'Forest', type_line: 'Basic Land — Forest' }, { id: 'p1s', name: 'Shock', type_line: 'Instant' }];
    state.players[1].library = [{ id: 'p2l', name: 'Island', type_line: 'Basic Land — Island' }];
    state.zones.p1.library = [...state.players[0].library];
    state.zones.p2.library = [...state.players[1].library];
    const fromIndex = getEvents(gameId).length;
    const steps = flatten(parseOracleTextToIR(
      'Each player reveals the top five cards of their library, puts all land cards revealed this way onto the battlefield tapped, and exiles the rest.',
      'Clear the Land',
    ).abilities.flatMap((ability) => ability.steps || [])).filter((step) => step.kind === 'reveal_top');
    applyOracleIRStepsOnServer(game as any, game.state as any, steps as any, {
      controllerId: 'p1',
      sourceName: 'Clear the Land',
    } as any, { allowOptional: false }, { controller: 'p1' as any });
    const liveNames = ((game.state as any).battlefield || []).map((perm: any) => String(perm?.card?.name || perm?.name || ''));
    expect(liveNames).toEqual(expect.arrayContaining(['Forest', 'Island']));
    const saved = getEvents(gameId).slice(fromIndex);
    expect(saved.some((event: any) => /ZoneMove|battlefield|exile/i.test(String(event.type || '')))).toBe(true);

    const replayGame = createInitialGameState(`${gameId}_replay`);
    const rs = replayGame.state as any;
    rs.players = [
      { id: 'p1', name: 'P1', spectator: false, life: 40, library: [{ id: 'p1l', name: 'Forest', type_line: 'Basic Land — Forest' }, { id: 'p1s', name: 'Shock', type_line: 'Instant' }] },
      { id: 'p2', name: 'P2', spectator: false, life: 40, library: [{ id: 'p2l', name: 'Island', type_line: 'Basic Land — Island' }] },
    ];
    rs.battlefield = [];
    replayGame.replay!(saved.map((event: any) => ({ type: event.type, ...(event.payload || {}) })) as any);
    const replayNames = (rs.battlefield || []).map((perm: any) => String(perm?.card?.name || perm?.name || ''));
    expect(replayNames).toEqual(expect.arrayContaining(['Forest', 'Island']));
  });
});
