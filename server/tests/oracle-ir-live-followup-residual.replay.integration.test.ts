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
    { id: 'p1', name: 'P1', spectator: false, life: 13, hand: [], library: [], graveyard: [], exile: [] },
    { id: 'p2', name: 'P2', spectator: false, life: 40, hand: [], library: [], graveyard: [], exile: [] },
  ];
  state.life = { p1: 13, p2: 40 };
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

function flatten(steps: readonly any[]): any[] {
  const out: any[] = [];
  for (const step of steps || []) {
    out.push(step);
    if (Array.isArray(step.steps)) out.push(...flatten(step.steps));
    if (Array.isArray(step.modes)) {
      for (const mode of step.modes) out.push(...flatten(mode.steps || []));
    }
  }
  return out;
}

describe('live follow-up residual effects survive reload', () => {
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

  it('saves Myr Servitor named graveyard returns as effectProgramZoneMove', () => {
    process.env.ORACLE_IR_TRIGGER_PRIMARY = '1';
    const gameId = 'live_followup_myr_servitor_replay';
    const game = setupLiveGame(gameId);
    const state = game.state as any;
    const myr = { id: 'myr1', controller: 'p1', owner: 'p1', tapped: false, card: { id: 'myr1c', name: 'Myr Servitor', type_line: 'Artifact Creature — Myr', power: '1', toughness: '1' } };
    state.battlefield = [myr];
    state.players[0].graveyard = [
      { id: 'g1', name: 'Myr Servitor', type_line: 'Artifact Creature — Myr' },
      { id: 'g1b', name: 'Bear', type_line: 'Creature — Bear' },
    ];
    state.players[1].graveyard = [{ id: 'g2', name: 'Myr Servitor', type_line: 'Artifact Creature — Myr' }];
    state.zones.p1.graveyard = state.players[0].graveyard;
    state.zones.p2.graveyard = state.players[1].graveyard;
    const fromIndex = getEvents(gameId).length;
    const steps = flatten(parseOracleTextToIR(
      'At the beginning of your upkeep, if this creature is on the battlefield, each player returns all cards named Myr Servitor from their graveyard to the battlefield.',
      'Myr Servitor',
    ).abilities.flatMap((ability) => ability.steps || []));
    applyOracleIRStepsOnServer(game as any, state, steps as any, {
      controllerId: 'p1',
      sourceId: 'myr1',
      sourceName: 'Myr Servitor',
    } as any, { allowOptional: false }, { controller: 'p1' as any });
    const liveNames = (state.battlefield || []).map((perm: any) => String(perm?.card?.name || '')).sort();
    expect(liveNames.filter((name: string) => name === 'Myr Servitor').length).toBeGreaterThanOrEqual(3);
    expect((state.players[0].graveyard || []).map((card: any) => card.name)).toEqual(['Bear']);
    const saved = getEvents(gameId).slice(fromIndex);
    expect(saved.some((event: any) => event.type === 'effectProgramZoneMove')).toBe(true);

    const replayGame = createInitialGameState(`${gameId}_replay`);
    const rs = replayGame.state as any;
    rs.players = [
      { id: 'p1', name: 'P1', spectator: false, life: 13, graveyard: [
        { id: 'g1', name: 'Myr Servitor', type_line: 'Artifact Creature — Myr' },
        { id: 'g1b', name: 'Bear', type_line: 'Creature — Bear' },
      ] },
      { id: 'p2', name: 'P2', spectator: false, life: 40, graveyard: [{ id: 'g2', name: 'Myr Servitor', type_line: 'Artifact Creature — Myr' }] },
    ];
    rs.life = { p1: 13, p2: 40 };
    rs.battlefield = [myr];
    rs.zones = emptyZones();
    rs.zones.p1.graveyard = rs.players[0].graveyard;
    rs.zones.p2.graveyard = rs.players[1].graveyard;
    replayGame.replay!(saved.map((event: any) => ({ type: event.type, ...(event.payload || {}) })) as any);
    const replayNames = (rs.battlefield || []).map((perm: any) => String(perm?.card?.name || '')).sort();
    expect(replayNames.filter((name: string) => name === 'Myr Servitor').length).toBeGreaterThanOrEqual(3);
    expect((rs.players[0].graveyard || []).map((card: any) => card.name)).toEqual(['Bear']);
  });

  it('saves Death Pits of Rath destroy as effectProgramZoneMove', () => {
    process.env.ORACLE_IR_TRIGGER_PRIMARY = '1';
    const gameId = 'live_followup_death_pits_replay';
    const game = setupLiveGame(gameId);
    const state = game.state as any;
    state.battlefield = [
      { id: 'b2', controller: 'p2', owner: 'p2', tapped: false, card: { id: 'b2c', name: 'Hill Giant', type_line: 'Creature — Giant', power: '3', toughness: '3' } },
    ];
    const fromIndex = getEvents(gameId).length;
    const steps = flatten(parseOracleTextToIR(
      "Whenever a creature is dealt damage, destroy it. It can't be regenerated.",
      'Death Pits of Rath',
    ).abilities.flatMap((ability) => ability.steps || []));
    applyOracleIRStepsOnServer(game as any, state, steps as any, {
      controllerId: 'p1',
      sourceName: 'Death Pits of Rath',
      chosenObjectIds: ['b2'],
      targets: ['b2'],
      targetCreatureId: 'b2',
    } as any, { allowOptional: false }, { controller: 'p1' as any });
    expect(state.battlefield || []).toEqual([]);
    const saved = getEvents(gameId).slice(fromIndex);
    expect(saved.some((event: any) => event.type === 'effectProgramZoneMove')).toBe(true);

    const replayGame = createInitialGameState(`${gameId}_replay`);
    const rs = replayGame.state as any;
    rs.players = [
      { id: 'p1', name: 'P1', spectator: false, life: 13 },
      { id: 'p2', name: 'P2', spectator: false, life: 40 },
    ];
    rs.battlefield = [
      { id: 'b2', controller: 'p2', owner: 'p2', tapped: false, card: { id: 'b2c', name: 'Hill Giant', type_line: 'Creature — Giant', power: '3', toughness: '3' } },
    ];
    rs.zones = emptyZones();
    replayGame.replay!(saved.map((event: any) => ({ type: event.type, ...(event.payload || {}) })) as any);
    expect(rs.battlefield || []).toEqual([]);
  });

  it('saves Triskaidekaphobia exact-13 loss as setPlayerHasLost', () => {
    process.env.ORACLE_IR_TRIGGER_PRIMARY = '1';
    const gameId = 'live_followup_trisk_replay';
    const game = setupLiveGame(gameId);
    const fromIndex = getEvents(gameId).length;
    const steps = flatten(parseOracleTextToIR(
      'At the beginning of your upkeep, choose one —\n• Each player with exactly 13 life loses the game, then each player gains 1 life.\n• Each player with exactly 13 life loses the game, then each player loses 1 life.',
      'Triskaidekaphobia',
    ).abilities.flatMap((ability) => ability.steps || [])).filter((step) => step.kind === 'lose_game');
    applyOracleIRStepsOnServer(game as any, game.state as any, steps as any, {
      controllerId: 'p1',
      sourceName: 'Triskaidekaphobia',
    } as any, { allowOptional: false }, { controller: 'p1' as any });
    expect((game.state.players.find((p: any) => p.id === 'p1') as any)?.hasLost).toBe(true);
    expect((game.state.players.find((p: any) => p.id === 'p2') as any)?.hasLost).toBeFalsy();
    const saved = getEvents(gameId).slice(fromIndex);
    expect(saved.some((event: any) => event.type === 'setPlayerHasLost')).toBe(true);

    const replayGame = createInitialGameState(`${gameId}_replay`);
    const rs = replayGame.state as any;
    rs.players = [
      { id: 'p1', name: 'P1', spectator: false, life: 13 },
      { id: 'p2', name: 'P2', spectator: false, life: 40 },
    ];
    rs.life = { p1: 13, p2: 40 };
    rs.zones = emptyZones();
    replayGame.replay!(saved.map((event: any) => ({ type: event.type, ...(event.payload || {}) })) as any);
    expect((rs.players.find((p: any) => p.id === 'p1') as any)?.hasLost).toBe(true);
    expect((rs.players.find((p: any) => p.id === 'p2') as any)?.hasLost).toBeFalsy();
  });
});
