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
  return { p1: zone(), p2: zone(), p3: zone() };
}

function setupLiveGame(gameId: string) {
  usedGameIds.add(gameId);
  createGameIfNotExists(gameId, 'commander', 40);
  const game = ensureGame(gameId)!;
  const state = game.state as any;
  state.players = [
    { id: 'p1', name: 'P1', spectator: false, life: 40, hand: [], library: [{ id: 'l1', name: 'Mountain' }], graveyard: [], exile: [] },
    { id: 'p2', name: 'P2', spectator: false, life: 40, hand: [], library: [{ id: 'l2', name: 'Island' }], graveyard: [], exile: [] },
    { id: 'p3', name: 'P3', spectator: false, life: 40, hand: [], library: [{ id: 'l3', name: 'Forest' }], graveyard: [], exile: [] },
  ];
  state.life = { p1: 40, p2: 40, p3: 40 };
  state.startingLife = 40;
  state.turnPlayer = 'p1';
  state.activePlayer = 'p1';
  state.priority = 'p1';
  state.phase = 'combat';
  state.step = 'DECLARE_ATTACKERS';
  state.turnNumber = 4;
  state.stack = [];
  state.battlefield = [];
  state.zones = emptyZones();
  (game as any).libraries = new Map([
    ['p1', [{ id: 'l1', name: 'Mountain' }]],
    ['p2', [{ id: 'l2', name: 'Island' }]],
    ['p3', [{ id: 'l3', name: 'Forest' }]],
  ]);
  return game;
}

function flatten(steps: readonly any[]): any[] {
  const out: any[] = [];
  for (const step of steps || []) {
    out.push(step);
    if (Array.isArray(step.steps)) out.push(...flatten(step.steps));
    if (Array.isArray(step.elseSteps)) out.push(...flatten(step.elseSteps));
  }
  return out;
}

describe('curse and day/night residual effects survive reload', () => {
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

  it('saves Into the Night as setDayNight', () => {
    process.env.ORACLE_IR_SPELL_PRIMARY = '1';
    const gameId = 'curse_night_into_the_night_replay';
    const game = setupLiveGame(gameId);
    const fromIndex = getEvents(gameId).length;
    const steps = flatten(parseOracleTextToIR(
      'It becomes night. Discard any number of cards, then draw that many cards plus one.',
      'Into the Night',
    ).abilities.flatMap((ability) => ability.steps || [])).filter((step) => step.kind === 'set_day_night');
    applyOracleIRStepsOnServer(game as any, game.state as any, steps as any, {
      controllerId: 'p1',
      sourceName: 'Into the Night',
    } as any, { allowOptional: false }, { controller: 'p1' as any });
    expect((game.state as any).dayNight).toBe('night');
    const saved = getEvents(gameId).slice(fromIndex);
    expect(saved.some((event: any) => event.type === 'setDayNight')).toBe(true);

    const replayGame = createInitialGameState(`${gameId}_replay`);
    const rs = replayGame.state as any;
    rs.players = [
      { id: 'p1', name: 'P1', spectator: false, life: 40 },
      { id: 'p2', name: 'P2', spectator: false, life: 40 },
    ];
    replayGame.replay!(saved.map((event: any) => ({ type: event.type, ...(event.payload || {}) })) as any);
    expect(rs.dayNight).toBe('night');
  });

  it('saves Curse of Opulence attacking-opponent Gold tokens', () => {
    process.env.ORACLE_IR_TRIGGER_PRIMARY = '1';
    const gameId = 'curse_night_opulence_replay';
    const game = setupLiveGame(gameId);
    const state = game.state as any;
    state.battlefield = [
      { id: 'curse1', controller: 'p1', owner: 'p1', enchantedPlayerId: 'p2', attachedTo: 'p2', card: { id: 'curse1c', name: 'Curse of Opulence', type_line: 'Enchantment — Aura Curse' } },
      { id: 'atk1', controller: 'p1', owner: 'p1', attacking: 'p2', card: { id: 'atk1c', name: 'Raging Goblin', type_line: 'Creature — Goblin', power: '1', toughness: '1' } },
      { id: 'atk3', controller: 'p3', owner: 'p3', attacking: 'p2', card: { id: 'atk3c', name: 'Hill Giant', type_line: 'Creature — Giant', power: '3', toughness: '3' } },
    ];
    const fromIndex = getEvents(gameId).length;
    const steps = parseOracleTextToIR(
      'Enchant player\nWhenever enchanted player is attacked, create a Gold token. Each opponent attacking that player does the same. (A Gold token is an artifact with "Sacrifice this token: Add one mana of any color.")',
      'Curse of Opulence',
    ).abilities.flatMap((ability) => ability.steps || []);
    applyOracleIRStepsOnServer(game as any, state, steps as any, {
      controllerId: 'p1',
      sourceId: 'curse1',
      sourceName: 'Curse of Opulence',
      attackingPlayerId: 'p2',
    } as any, { allowOptional: false }, { controller: 'p1' as any });
    const liveGold = (state.battlefield || []).filter((perm: any) => /gold/i.test(String(perm?.card?.name || '')));
    expect(liveGold.filter((perm: any) => perm.controller === 'p1')).toHaveLength(1);
    expect(liveGold.filter((perm: any) => perm.controller === 'p3')).toHaveLength(1);
    const saved = getEvents(gameId).slice(fromIndex);
    expect(saved.some((event: any) => event.type === 'executeEffect' && event.payload?.effectType === 'createToken')).toBe(true);

    const replayGame = createInitialGameState(`${gameId}_replay`);
    const rs = replayGame.state as any;
    rs.players = [
      { id: 'p1', name: 'P1', spectator: false, life: 40 },
      { id: 'p2', name: 'P2', spectator: false, life: 40 },
      { id: 'p3', name: 'P3', spectator: false, life: 40 },
    ];
    rs.battlefield = [
      { id: 'curse1', controller: 'p1', owner: 'p1', enchantedPlayerId: 'p2', attachedTo: 'p2', card: { id: 'curse1c', name: 'Curse of Opulence', type_line: 'Enchantment — Aura Curse' } },
      { id: 'atk1', controller: 'p1', owner: 'p1', attacking: 'p2', card: { id: 'atk1c', name: 'Raging Goblin', type_line: 'Creature — Goblin', power: '1', toughness: '1' } },
      { id: 'atk3', controller: 'p3', owner: 'p3', attacking: 'p2', card: { id: 'atk3c', name: 'Hill Giant', type_line: 'Creature — Giant', power: '3', toughness: '3' } },
    ];
    replayGame.replay!(saved.map((event: any) => ({ type: event.type, ...(event.payload || {}) })) as any);
    const replayGold = (rs.battlefield || []).filter((perm: any) => /gold/i.test(String(perm?.card?.name || perm?.name || '')));
    expect(replayGold.filter((perm: any) => perm.controller === 'p1')).toHaveLength(1);
    expect(replayGold.filter((perm: any) => perm.controller === 'p3')).toHaveLength(1);
  });

  it('saves The Celestus night-to-day toggle as setDayNight', () => {
    process.env.ORACLE_IR_TRIGGER_PRIMARY = '1';
    const gameId = 'curse_night_celestus_replay';
    const game = setupLiveGame(gameId);
    (game.state as any).dayNight = 'night';
    const fromIndex = getEvents(gameId).length;
    const ability = parseOracleTextToIR(
      "If it's neither day nor night, it becomes day as The Celestus enters.\n{T}: Add one mana of any color.\n{3}, {T}: If it's night, it becomes day. Otherwise, it becomes night. Activate only as a sorcery.\nWhenever day becomes night or night becomes day, you gain 1 life. You may draw a card. If you do, discard a card.",
      'The Celestus',
    ).abilities.find((entry) => /If it's night, it becomes day/i.test(String((entry as any).text || (entry as any).effectText || '')));
    applyOracleIRStepsOnServer(game as any, game.state as any, (ability?.steps || []) as any, {
      controllerId: 'p1',
      sourceName: 'The Celestus',
    } as any, { allowOptional: false }, { controller: 'p1' as any });
    expect((game.state as any).dayNight).toBe('day');
    const saved = getEvents(gameId).slice(fromIndex);
    expect(saved.some((event: any) => event.type === 'setDayNight')).toBe(true);

    const replayGame = createInitialGameState(`${gameId}_replay`);
    const rs = replayGame.state as any;
    rs.players = [
      { id: 'p1', name: 'P1', spectator: false, life: 40 },
      { id: 'p2', name: 'P2', spectator: false, life: 40 },
    ];
    rs.dayNight = 'night';
    replayGame.replay!(saved.map((event: any) => ({ type: event.type, ...(event.payload || {}) })) as any);
    expect(rs.dayNight).toBe('day');
  });
});
