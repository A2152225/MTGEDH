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

describe('later follow residual effects survive reload', () => {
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

  it('saves Plow Under library-top tucks', () => {
    process.env.ORACLE_IR_SPELL_PRIMARY = '1';
    const gameId = 'later_follow_plow_replay';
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
      { id: 'land1', controller: 'p1', owner: 'p1', card: { id: 'land1', name: 'Forest', type_line: 'Basic Land — Forest' } },
      { id: 'land2', controller: 'p2', owner: 'p2', card: { id: 'land2', name: 'Island', type_line: 'Basic Land — Island' } },
    ];
    const fromIndex = getEvents(gameId).length;
    const steps = flatten(parseOracleTextToIR(
      "Put two target lands on top of their owners' libraries.",
      'Plow Under',
    ).abilities.flatMap((ability) => ability.steps || [])).filter((step) => step.kind === 'move_zone');
    applyOracleIRStepsOnServer(game as any, game.state as any, steps as any, {
      controllerId: 'p1',
      sourceName: 'Plow Under',
      selectorContext: { chosenObjectIds: ['land1', 'land2'] },
      chosenObjectIds: ['land1', 'land2'],
    } as any, { allowOptional: false }, { controller: 'p1' as any });
    expect(((game.state as any).battlefield || []).some((perm: any) => perm.id === 'land1' || perm.id === 'land2')).toBe(false);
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
      { id: 'land1', controller: 'p1', owner: 'p1', card: { id: 'land1', name: 'Forest', type_line: 'Basic Land — Forest' } },
      { id: 'land2', controller: 'p2', owner: 'p2', card: { id: 'land2', name: 'Island', type_line: 'Basic Land — Island' } },
    ];
    replayGame.replay!(saved.map((event: any) => ({ type: event.type, ...(event.payload || {}) })) as any);
    expect((rs.battlefield || []).some((perm: any) => perm.id === 'land1' || perm.id === 'land2')).toBe(false);
    const replayP1Lib = rs.zones?.p1?.library || rs.players?.[0]?.library || [];
    const replayP2Lib = rs.zones?.p2?.library || rs.players?.[1]?.library || [];
    expect(replayP1Lib[0]?.id || replayP1Lib[0]?.card?.id).toBe('land1');
    expect(replayP2Lib[0]?.id || replayP2Lib[0]?.card?.id).toBe('land2');
  });

  it('saves Experiment Twelve +1/+1 counters', () => {
    process.env.ORACLE_IR_TRIGGER_PRIMARY = '1';
    const gameId = 'later_follow_experiment_replay';
    const game = setupLiveGame(gameId);
    const state = game.state as any;
    state.battlefield = [
      { id: 'bear1', controller: 'p1', card: { name: 'Grizzly Bears', type_line: 'Creature — Bear', power: '2', toughness: '2' }, basePower: 2, baseToughness: 2 },
    ];
    const fromIndex = getEvents(gameId).length;
    const steps = flatten(parseOracleTextToIR(
      'Trample\nWhenever this creature or another creature you control is turned face up, put +1/+1 counters on that creature equal to its power.\nDisguise {4}{G} (You may cast this card face down for {3} as a 2/2 creature with ward {2}. Turn it face up any time for its disguise cost.)',
      'Experiment Twelve',
    ).abilities.flatMap((ability) => ability.steps || [])).filter((step) => step.kind === 'add_counter');
    applyOracleIRStepsOnServer(game as any, game.state as any, steps as any, {
      controllerId: 'p1',
      sourceName: 'Experiment Twelve',
      targetCreatureId: 'bear1',
      selectorContext: { chosenObjectIds: ['bear1'], targetCreatureId: 'bear1' },
    } as any, { allowOptional: false }, { controller: 'p1' as any });
    const liveBear = ((game.state as any).battlefield || []).find((perm: any) => perm.id === 'bear1');
    expect(Number(liveBear?.counters?.['+1/+1'] || 0)).toBe(2);
    const saved = getEvents(gameId).slice(fromIndex);
    expect(saved.some((event: any) => /counter/i.test(String(event.type || '')))).toBe(true);

    const replayGame = createInitialGameState(`${gameId}_replay`);
    const rs = replayGame.state as any;
    rs.players = [
      { id: 'p1', name: 'P1', spectator: false, life: 40 },
      { id: 'p2', name: 'P2', spectator: false, life: 40 },
    ];
    rs.battlefield = [
      { id: 'bear1', controller: 'p1', card: { name: 'Grizzly Bears', type_line: 'Creature — Bear', power: '2', toughness: '2' }, basePower: 2, baseToughness: 2 },
    ];
    replayGame.replay!(saved.map((event: any) => ({ type: event.type, ...(event.payload || {}) })) as any);
    const replayBear = (rs.battlefield || []).find((perm: any) => perm.id === 'bear1');
    expect(Number(replayBear?.counters?.['+1/+1'] || 0)).toBe(2);
  });

  it('saves Winota rest-to-bottom library order', () => {
    process.env.ORACLE_IR_TRIGGER_PRIMARY = '1';
    const gameId = 'later_follow_winota_replay';
    const game = setupLiveGame(gameId);
    const state = game.state as any;
    const library = [
      { id: 'h1', name: 'Elite Vanguard', type_line: 'Creature — Human Soldier', power: '2', toughness: '1' },
      { id: 'c2', name: 'Forest', type_line: 'Basic Land — Forest' },
      { id: 'c3', name: 'Island', type_line: 'Basic Land — Island' },
      { id: 'c4', name: 'Mountain', type_line: 'Basic Land — Mountain' },
      { id: 'c5', name: 'Plains', type_line: 'Basic Land — Plains' },
      { id: 'c6', name: 'Swamp', type_line: 'Basic Land — Swamp' },
      { id: 'c7', name: 'Wastes', type_line: 'Basic Land' },
    ];
    state.players[0].library = [...library];
    state.zones.p1.library = [...library];
    (game as any).libraries = new Map([['p1', [...library]], ['p2', []]]);
    state.__serverLibraries = (game as any).libraries;
    const fromIndex = getEvents(gameId).length;
    const steps = flatten(parseOracleTextToIR(
      'Whenever a non-Human creature you control attacks, look at the top six cards of your library. You may put a Human creature card from among them onto the battlefield tapped and attacking. It gains indestructible until end of turn. Put the rest of the cards on the bottom of your library in a random order.',
      'Winota, Joiner of Forces',
    ).abilities.flatMap((ability) => ability.steps || [])).filter((step) =>
      step.kind === 'look_top' || step.kind === 'move_zone' || step.kind === 'put_on_bottom',
    );
    applyOracleIRStepsOnServer(game as any, game.state as any, steps as any, {
      controllerId: 'p1',
      sourceName: 'Winota, Joiner of Forces',
      selectorContext: { chosenObjectIds: ['h1'] },
      chosenObjectIds: ['h1'],
    } as any, { allowOptional: true }, { controller: 'p1' as any });
    const liveLib = ((game.state as any).zones?.p1?.library || (game.state as any).players?.[0]?.library || []) as any[];
    expect(liveLib[0]?.id).toBe('c7');
    const saved = getEvents(gameId).slice(fromIndex);
    expect(saved.some((event: any) => /ZoneMove|shuffleLibrary|library/i.test(String(event.type || '')))).toBe(true);

    const replayGame = createInitialGameState(`${gameId}_replay`);
    const rs = replayGame.state as any;
    rs.players = [
      { id: 'p1', name: 'P1', spectator: false, life: 40, library: [...library] },
      { id: 'p2', name: 'P2', spectator: false, life: 40, library: [] },
    ];
    rs.zones = { p1: { library: [...library] }, p2: { library: [] } };
    (replayGame as any).libraries = new Map([['p1', [...library]], ['p2', []]]);
    rs.battlefield = [];
    replayGame.replay!(saved.map((event: any) => ({ type: event.type, ...(event.payload || {}) })) as any);
    const replayLib = (rs.zones?.p1?.library || rs.players?.[0]?.library || []) as any[];
    expect(replayLib[0]?.id || replayLib[0]?.card?.id).toBe('c7');
    expect((rs.battlefield || []).some((perm: any) => String(perm?.card?.name || perm?.name) === 'Elite Vanguard')).toBe(true);
  });
});
