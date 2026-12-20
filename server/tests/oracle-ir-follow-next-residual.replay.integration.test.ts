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

describe('follow next residual effects survive reload', () => {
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

  it('saves Ozolith counter moves', () => {
    process.env.ORACLE_IR_TRIGGER_PRIMARY = '1';
    const gameId = 'follow_next_ozolith_replay';
    const game = setupLiveGame(gameId);
    const state = game.state as any;
    state.battlefield = [
      { id: 'ozo1', controller: 'p1', card: { name: 'The Ozolith', type_line: 'Artifact' }, counters: {} },
      { id: 'bear1', controller: 'p1', card: { name: 'Grizzly Bears', type_line: 'Creature — Bear' }, counters: { '+1/+1': 2 } },
    ];
    const fromIndex = getEvents(gameId).length;
    const steps = flatten(parseOracleTextToIR(
      'Whenever a creature you control leaves the battlefield, if it had counters on it, put those counters on The Ozolith.\nAt the beginning of combat on your turn, if The Ozolith has counters on it, you may move all counters from The Ozolith onto target creature.',
      'The Ozolith',
    ).abilities.flatMap((ability) => ability.steps || [])).filter((step) =>
      step.kind === 'move_counters' && /this permanent/i.test(String(step.to?.text || '')),
    );
    applyOracleIRStepsOnServer(game as any, game.state as any, steps as any, {
      controllerId: 'p1',
      sourceId: 'ozo1',
      sourceName: 'The Ozolith',
      targetCreatureId: 'bear1',
      selectorContext: { targetCreatureId: 'bear1' },
    } as any, { allowOptional: false }, { controller: 'p1' as any });
    const liveOzolith = ((game.state as any).battlefield || []).find((perm: any) => perm.id === 'ozo1');
    expect(Number(liveOzolith?.counters?.['+1/+1'] || 0)).toBe(2);
    const saved = getEvents(gameId).slice(fromIndex);
    expect(saved.some((event: any) => /counter/i.test(String(event.type || '')))).toBe(true);

    const replayGame = createInitialGameState(`${gameId}_replay`);
    const rs = replayGame.state as any;
    rs.players = [
      { id: 'p1', name: 'P1', spectator: false, life: 40 },
      { id: 'p2', name: 'P2', spectator: false, life: 40 },
    ];
    rs.battlefield = [
      { id: 'ozo1', controller: 'p1', card: { name: 'The Ozolith', type_line: 'Artifact' }, counters: {} },
      { id: 'bear1', controller: 'p1', card: { name: 'Grizzly Bears', type_line: 'Creature — Bear' }, counters: { '+1/+1': 2 } },
    ];
    replayGame.replay!(saved.map((event: any) => ({ type: event.type, ...(event.payload || {}) })) as any);
    const replayOzolith = (rs.battlefield || []).find((perm: any) => perm.id === 'ozo1');
    expect(Number(replayOzolith?.counters?.['+1/+1'] || 0)).toBe(2);
  });

  it('saves Pyrrhic Revival graveyard returns', () => {
    process.env.ORACLE_IR_SPELL_PRIMARY = '1';
    const gameId = 'follow_next_pyrrhic_replay';
    const game = setupLiveGame(gameId);
    const state = game.state as any;
    const p1Gy = [{ id: 'g1', name: 'Grizzly Bears', type_line: 'Creature — Bear' }];
    const p2Gy = [{ id: 'g2', name: 'Runeclaw Bear', type_line: 'Creature — Bear' }];
    state.players[0].graveyard = [...p1Gy];
    state.players[1].graveyard = [...p2Gy];
    state.zones.p1.graveyard = [...p1Gy];
    state.zones.p2.graveyard = [...p2Gy];
    const fromIndex = getEvents(gameId).length;
    const steps = flatten(parseOracleTextToIR(
      'Each player returns each creature card from their graveyard to the battlefield with an additional -1/-1 counter on it.',
      'Pyrrhic Revival',
    ).abilities.flatMap((ability) => ability.steps || [])).filter((step) => step.kind === 'move_zone');
    applyOracleIRStepsOnServer(game as any, game.state as any, steps as any, {
      controllerId: 'p1',
      sourceName: 'Pyrrhic Revival',
    } as any, { allowOptional: false }, { controller: 'p1' as any });
    const liveNames = ((game.state as any).battlefield || []).map((perm: any) => String(perm?.card?.name || perm?.name || ''));
    expect(liveNames).toEqual(expect.arrayContaining(['Grizzly Bears', 'Runeclaw Bear']));
    const saved = getEvents(gameId).slice(fromIndex);
    expect(saved.some((event: any) => /ZoneMove|graveyard|battlefield/i.test(String(event.type || '')))).toBe(true);

    const replayGame = createInitialGameState(`${gameId}_replay`);
    const rs = replayGame.state as any;
    rs.players = [
      { id: 'p1', name: 'P1', spectator: false, life: 40, graveyard: [...p1Gy] },
      { id: 'p2', name: 'P2', spectator: false, life: 40, graveyard: [...p2Gy] },
    ];
    rs.zones = { p1: { graveyard: [...p1Gy] }, p2: { graveyard: [...p2Gy] } };
    rs.battlefield = [];
    replayGame.replay!(saved.map((event: any) => ({ type: event.type, ...(event.payload || {}) })) as any);
    const replayNames = (rs.battlefield || []).map((perm: any) => String(perm?.card?.name || perm?.name || ''));
    expect(replayNames).toEqual(expect.arrayContaining(['Grizzly Bears', 'Runeclaw Bear']));
  });

  it('saves Noetic Scales hand bounces', () => {
    process.env.ORACLE_IR_TRIGGER_PRIMARY = '1';
    const gameId = 'follow_next_noetic_replay';
    const game = setupLiveGame(gameId);
    const state = game.state as any;
    state.players[0].hand = [{ id: 'h1', name: 'Forest' }, { id: 'h2', name: 'Plains' }];
    state.players[1].hand = [];
    state.zones.p1.hand = [...state.players[0].hand];
    state.zones.p2.hand = [];
    state.battlefield = [
      { id: 'small', controller: 'p1', owner: 'p1', card: { name: 'Elite Vanguard', type_line: 'Creature — Human Soldier', power: '2' }, power: 2, basePower: 2 },
      { id: 'big', controller: 'p2', owner: 'p2', card: { name: 'Craw Wurm', type_line: 'Creature — Wurm', power: '6' }, power: 6, basePower: 6 },
    ];
    const fromIndex = getEvents(gameId).length;
    const steps = flatten(parseOracleTextToIR(
      "At the beginning of each player's upkeep, return to its owner's hand each creature that player controls with power greater than the number of cards in their hand.",
      'Noetic Scales',
    ).abilities.flatMap((ability) => ability.steps || [])).filter((step) => step.kind === 'move_zone');
    applyOracleIRStepsOnServer(game as any, game.state as any, steps as any, {
      controllerId: 'p1',
      sourceName: 'Noetic Scales',
    } as any, { allowOptional: false }, { controller: 'p1' as any });
    const liveIds = ((game.state as any).battlefield || []).map((perm: any) => perm.id);
    expect(liveIds).toContain('small');
    expect(liveIds).not.toContain('big');
    const saved = getEvents(gameId).slice(fromIndex);
    expect(saved.some((event: any) => /ZoneMove|hand|battlefield/i.test(String(event.type || '')))).toBe(true);

    const replayGame = createInitialGameState(`${gameId}_replay`);
    const rs = replayGame.state as any;
    rs.players = [
      { id: 'p1', name: 'P1', spectator: false, life: 40, hand: [{ id: 'h1', name: 'Forest' }, { id: 'h2', name: 'Plains' }] },
      { id: 'p2', name: 'P2', spectator: false, life: 40, hand: [] },
    ];
    rs.battlefield = [
      { id: 'small', controller: 'p1', owner: 'p1', card: { name: 'Elite Vanguard', type_line: 'Creature — Human Soldier', power: '2' }, power: 2, basePower: 2 },
      { id: 'big', controller: 'p2', owner: 'p2', card: { name: 'Craw Wurm', type_line: 'Creature — Wurm', power: '6' }, power: 6, basePower: 6 },
    ];
    replayGame.replay!(saved.map((event: any) => ({ type: event.type, ...(event.payload || {}) })) as any);
    const replayIds = (rs.battlefield || []).map((perm: any) => perm.id);
    expect(replayIds).toContain('small');
    expect(replayIds).not.toContain('big');
  });
});
