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

describe('next follow residual effects survive reload', () => {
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

  it("saves Faith's Reward this-turn graveyard returns", () => {
    process.env.ORACLE_IR_SPELL_PRIMARY = '1';
    const gameId = 'next_follow_faith_replay';
    const game = setupLiveGame(gameId);
    const state = game.state as any;
    state.turnNumber = 3;
    const graveyard = [
      { id: 'gy1', name: 'Grizzly Bears', type_line: 'Creature — Bear', putIntoGraveyardTurn: 3, putIntoGraveyardFrom: 'battlefield' },
      { id: 'gy2', name: 'Forest', type_line: 'Basic Land — Forest', putIntoGraveyardTurn: 2, putIntoGraveyardFrom: 'battlefield' },
    ];
    state.players[0].graveyard = [...graveyard];
    state.zones.p1.graveyard = [...graveyard];
    const fromIndex = getEvents(gameId).length;
    const steps = flatten(parseOracleTextToIR(
      'Return to the battlefield all permanent cards in your graveyard that were put there from the battlefield this turn.',
      "Faith's Reward",
    ).abilities.flatMap((ability) => ability.steps || [])).filter((step) => step.kind === 'move_zone');
    applyOracleIRStepsOnServer(game as any, game.state as any, steps as any, {
      controllerId: 'p1',
      sourceName: "Faith's Reward",
    } as any, { allowOptional: false }, { controller: 'p1' as any });
    const liveNames = ((game.state as any).battlefield || []).map((perm: any) => String(perm?.card?.name || perm?.name || ''));
    expect(liveNames).toContain('Grizzly Bears');
    expect(liveNames).not.toContain('Forest');
    const saved = getEvents(gameId).slice(fromIndex);
    expect(saved.some((event: any) => /ZoneMove|graveyard|library/i.test(String(event.type || '')))).toBe(true);

    const replayGame = createInitialGameState(`${gameId}_replay`);
    const rs = replayGame.state as any;
    rs.players = [
      { id: 'p1', name: 'P1', spectator: false, life: 40, graveyard: [...graveyard] },
      { id: 'p2', name: 'P2', spectator: false, life: 40, graveyard: [] },
    ];
    rs.zones = { p1: { graveyard: [...graveyard] }, p2: { graveyard: [] } };
    rs.battlefield = [];
    rs.turnNumber = 3;
    replayGame.replay!(saved.map((event: any) => ({ type: event.type, ...(event.payload || {}) })) as any);
    const replayNames = (rs.battlefield || []).map((perm: any) => String(perm?.card?.name || perm?.name || ''));
    expect(replayNames).toContain('Grizzly Bears');
    expect(replayNames).not.toContain('Forest');
  });

  it('saves Collision of Realms creature shuffles', () => {
    process.env.ORACLE_IR_SPELL_PRIMARY = '1';
    const gameId = 'next_follow_collision_replay';
    const game = setupLiveGame(gameId);
    const state = game.state as any;
    const p1Lib = [{ id: 'p1lib', name: 'Forest', type_line: 'Basic Land — Forest' }];
    const p2Lib = [{ id: 'p2lib', name: 'Island', type_line: 'Basic Land — Island' }];
    state.players[0].library = [...p1Lib];
    state.players[1].library = [...p2Lib];
    state.zones.p1.library = [...p1Lib];
    state.zones.p2.library = [...p2Lib];
    (game as any).libraries = new Map([['p1', [...p1Lib]], ['p2', [...p2Lib]]]);
    state.__serverLibraries = (game as any).libraries;
    state.battlefield = [
      { id: 'c1', controller: 'p1', owner: 'p1', card: { id: 'c1', name: 'Grizzly Bears', type_line: 'Creature — Bear' } },
      { id: 'c2', controller: 'p2', owner: 'p2', card: { id: 'c2', name: 'Runeclaw Bear', type_line: 'Creature — Bear' } },
    ];
    const fromIndex = getEvents(gameId).length;
    const steps = flatten(parseOracleTextToIR(
      'Each player shuffles all creatures they own into their library. Each player who shuffled a nontoken creature into their library this way reveals cards from the top of their library until they reveal a creature card, then puts that card onto the battlefield and the rest on the bottom of their library in a random order.',
      'Collision of Realms',
    ).abilities.flatMap((ability) => ability.steps || [])).filter((step) =>
      step.kind === 'move_zone' && /all creatures they own/i.test(String(step.what?.text || '')),
    );
    applyOracleIRStepsOnServer(game as any, game.state as any, steps as any, {
      controllerId: 'p1',
      sourceName: 'Collision of Realms',
    } as any, { allowOptional: false }, { controller: 'p1' as any });
    expect(((game.state as any).battlefield || []).length).toBe(0);
    const saved = getEvents(gameId).slice(fromIndex);
    expect(saved.some((event: any) => /ZoneMove|shuffleLibrary|library/i.test(String(event.type || '')))).toBe(true);

    const replayGame = createInitialGameState(`${gameId}_replay`);
    const rs = replayGame.state as any;
    rs.players = [
      { id: 'p1', name: 'P1', spectator: false, life: 40, library: [...p1Lib] },
      { id: 'p2', name: 'P2', spectator: false, life: 40, library: [...p2Lib] },
    ];
    rs.zones = { p1: { library: [...p1Lib] }, p2: { library: [...p2Lib] } };
    (replayGame as any).libraries = new Map([['p1', [...p1Lib]], ['p2', [...p2Lib]]]);
    rs.battlefield = [
      { id: 'c1', controller: 'p1', owner: 'p1', card: { id: 'c1', name: 'Grizzly Bears', type_line: 'Creature — Bear' } },
      { id: 'c2', controller: 'p2', owner: 'p2', card: { id: 'c2', name: 'Runeclaw Bear', type_line: 'Creature — Bear' } },
    ];
    replayGame.replay!(saved.map((event: any) => ({ type: event.type, ...(event.payload || {}) })) as any);
    expect((rs.battlefield || []).length).toBe(0);
  });

  it('saves Resolute Archangel starting-life set', () => {
    process.env.ORACLE_IR_TRIGGER_PRIMARY = '1';
    const gameId = 'next_follow_archangel_replay';
    const game = setupLiveGame(gameId);
    const state = game.state as any;
    state.startingLife = 40;
    state.life = { p1: 27, p2: 40 };
    state.players[0].life = 27;
    const fromIndex = getEvents(gameId).length;
    const steps = flatten(parseOracleTextToIR(
      'Flying\nWhen this creature enters, if your life total is less than your starting life total, it becomes equal to your starting life total.',
      'Resolute Archangel',
    ).abilities.flatMap((ability) => ability.steps || [])).filter((step) =>
      step.kind === 'set_life' || step.kind === 'conditional',
    );
    const setLife = flatten(steps).find((step) => step.kind === 'set_life');
    applyOracleIRStepsOnServer(game as any, game.state as any, (setLife ? [setLife] : steps) as any, {
      controllerId: 'p1',
      sourceName: 'Resolute Archangel',
    } as any, { allowOptional: false }, { controller: 'p1' as any });
    expect(Number((game.state as any).life?.p1 ?? (game.state as any).players?.[0]?.life)).toBe(40);
    const saved = getEvents(gameId).slice(fromIndex);
    expect(saved.some((event: any) => event.type === 'adjustLife')).toBe(true);

    const replayGame = createInitialGameState(`${gameId}_replay`);
    const rs = replayGame.state as any;
    rs.players = [
      { id: 'p1', name: 'P1', spectator: false, life: 27 },
      { id: 'p2', name: 'P2', spectator: false, life: 40 },
    ];
    rs.life = rs.life || {};
    rs.life.p1 = 27;
    rs.life.p2 = 40;
    rs.startingLife = 40;
    replayGame.replay!(saved.map((event: any) => ({ type: event.type, ...(event.payload || {}) })) as any);
    expect(Number(rs.life?.p1 ?? rs.players?.[0]?.life)).toBe(40);
  });
});
