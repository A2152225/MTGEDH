import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createGameIfNotExists, deleteGame, initDb, truncateEventsForUndo } from '../src/db/index.js';
import { initializePriorityResolutionHandler } from '../src/socket/resolution.js';
import { games } from '../src/socket/socket.js';
import { ensureGame } from '../src/socket/util.js';
import '../src/socket/game-actions.js';
import '../src/state/modules/priority.js';
import { persistAndResolveTopOfStack } from '../src/socket/util-handlers/appendGameEvent.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';
import GameManager from '../src/GameManager.js';

// Condition clauses the Oracle IR used to leave as unsupported_condition_clause gaps (so the conditional part, and
// for folded "instead" riders the whole spell, did nothing). These resolve real cards through the live stack path:
//   - "If that land was a snow land" (referent predicate on the destroyed target, Thermokarst)
//   - "If this spell's madness cost was paid" (cast record's alternative cost, Welcome to the Fold)
//   - "If this spell is the first spell you've cast this game" (per-game cast ledger, First Contact)
//   - "When this creature dies, if it wasn't blocking" (last-known information of the dead source, Guildsworn Prowler)

type GameKey = Parameters<typeof games.delete>[0];
const io: any = { to: () => ({ emit: () => {} }), emit: () => {}, sockets: { sockets: new Map() } };

const THERMOKARST = 'Destroy target land. If that land was a snow land, you gain 1 life.';
const WELCOME = 'Madness {X}{U}{U} (If you discard this card, discard it into exile. When you do, cast it for its madness cost or put it into your graveyard.)\nGain control of target creature if its toughness is 2 or less. If this spell\'s madness cost was paid, instead gain control of that creature if its toughness is X or less.';
const FIRST_CONTACT = "Mill four cards. You may put a permanent card from among them into your hand. If this spell is the first spell you've cast this game, you gain 2 life. (To mill four cards, put the top four cards of your library into your graveyard.)";
const PROWLER = "Deathtouch\nWhen this creature dies, if it wasn't blocking, draw a card.";
const EXERT = 'Converge \u2014 Gain control of target creature if its power is less than or equal to the number of colors of mana spent to cast this spell.';
const DAMN = "Destroy target creature. A creature destroyed this way can't be regenerated.\nOverload {2}{W}{W} (You may cast this spell for its overload cost. If you do, change \"target\" to \"each.\")";

async function resetGame(gameId: string) {
  ResolutionQueueManager.removeQueue(gameId);
  GameManager.deleteGame(gameId);
  games.delete(gameId as GameKey);
  try {
    truncateEventsForUndo(gameId, 0);
  } catch {
    // fresh game
  }
  await deleteGame(gameId);
}

const zones = () => ({
  hand: [] as any[], handCount: 0, graveyard: [] as any[], graveyardCount: 0, exile: [] as any[], exileCount: 0,
  library: [{ id: 'lib_forest', name: 'Forest', type_line: 'Basic Land \u2014 Forest' }] as any[], libraryCount: 1,
});

async function setup(gameId: string, battlefield: any[], stack: any[]) {
  await resetGame(gameId);
  createGameIfNotExists(gameId, 'commander', 40, undefined, 'p1');
  const g: any = ensureGame(gameId);
  g.gameId = gameId;
  games.set(gameId as GameKey, g);
  g.state.players = [
    { id: 'p1', name: 'P1', spectator: false, life: 40 },
    { id: 'p2', name: 'P2', spectator: false, life: 40 },
  ];
  g.state.life = { p1: 40, p2: 40 };
  g.state.zones = { p1: zones(), p2: zones() };
  g.state.turnPlayer = 'p1';
  g.state.priority = 'p1';
  g.state.activePlayer = 'p1';
  g.state.phase = 'precombatMain';
  g.state.step = 'MAIN1';
  g.state.oracleAutomationGaps = [];
  g.state.battlefield = battlefield;
  g.state.stack = stack;
  return g;
}

function conditionGaps(g: any): any[] {
  return (g.state.oracleAutomationGaps || []).filter((gap: any) => JSON.stringify(gap).includes('unsupported_condition_clause'));
}

const land = (id: string, typeLine: string, name: string) => ({
  id, controller: 'p2', owner: 'p2', tapped: false, counters: {}, card: { id: id + '_card', name, type_line: typeLine },
});

describe.each([
  ['legacy', '0'],
  ['IR primary', '1'],
] as const)('condition clause grammar on live resolution (%s)', (_mode, primary) => {
  beforeAll(async () => {
    await initDb();
    initializePriorityResolutionHandler(io);
  });
  beforeEach(() => {
    process.env.ORACLE_IR_SPELL_PRIMARY = primary;
    process.env.ORACLE_IR_TRIGGER_PRIMARY = primary;
  });

  it.each([
    ['snow land', 'Basic Snow Land \u2014 Forest', 41],
    ['basic land', 'Basic Land \u2014 Forest', 40],
  ] as const)('Thermokarst on a %s destroys it and gains life only for snow', async (_label, typeLine, life) => {
    const gameId = 'test_am18_thermokarst_' + primary + '_' + life;
    const g = await setup(gameId, [land('tgt_land', typeLine, 'Forest')], [{
      id: 'st_thermo', type: 'spell', controller: 'p1', targets: ['tgt_land'],
      card: { id: 'thermo', name: 'Thermokarst', type_line: 'Sorcery', mana_cost: '{1}{G}{G}', cmc: 3, oracle_text: THERMOKARST },
    }]);
    persistAndResolveTopOfStack(g, gameId);
    expect(g.state.battlefield.some((p: any) => p.id === 'tgt_land')).toBe(false);
    expect(g.state.life.p1, JSON.stringify(g.state.oracleAutomationGaps)).toBe(life);
    expect(conditionGaps(g)).toEqual([]);
    await resetGame(gameId);
  });

  it.each([
    ['cast for its madness cost', 'madness', 'p1'],
    ['cast normally', undefined, 'p2'],
  ] as const)('Welcome to the Fold %s on a toughness-4 creature', async (_label, alternateCostId, controller) => {
    const gameId = 'test_am18_welcome_' + primary + '_' + (alternateCostId || 'none');
    const g = await setup(gameId, [{
      id: 'tgt_ogre', controller: 'p2', owner: 'p2', tapped: false, counters: {},
      card: { id: 'ogre_card', name: 'Thick Ogre', type_line: 'Creature \u2014 Ogre', power: '4', toughness: '4' },
    }], [{
      id: 'st_welcome', type: 'spell', controller: 'p1', targets: ['tgt_ogre'], xValue: 5,
      ...(alternateCostId ? { alternateCostId, madnessCostWasPaid: true } : {}),
      card: { id: 'welcome', name: 'Welcome to the Fold', type_line: 'Sorcery', mana_cost: '{2}{U}{U}', cmc: 4, oracle_text: WELCOME },
    }]);
    persistAndResolveTopOfStack(g, gameId);
    const ogre = g.state.battlefield.find((p: any) => p.id === 'tgt_ogre');
    expect(ogre?.controller, JSON.stringify(g.state.oracleAutomationGaps)).toBe(controller);
    expect(conditionGaps(g)).toEqual([]);
    await resetGame(gameId);
  });

  it.each([
    ['the first spell this game', 1, 42],
    ['the third spell this game', 3, 40],
  ] as const)('First Contact as %s', async (_label, castCount, life) => {
    const gameId = 'test_am18_first_contact_' + primary + '_' + castCount;
    const g = await setup(gameId, [], [{
      id: 'st_contact', type: 'spell', controller: 'p1',
      card: { id: 'contact', name: 'First Contact', type_line: 'Instant', mana_cost: '{1}{G}', cmc: 2, oracle_text: FIRST_CONTACT },
    }]);
    g.state.namedSpellsCastThisGame = {
      p1: Array.from({ length: castCount }, (_v, i) => (i === castCount - 1 ? { name: 'First Contact', id: 'contact' } : { name: 'Opt', id: 'opt_' + i })),
    };
    persistAndResolveTopOfStack(g, gameId);
    expect(g.state.life.p1, JSON.stringify(g.state.oracleAutomationGaps)).toBe(life);
    expect(conditionGaps(g)).toEqual([]);
    await resetGame(gameId);
  });

  it.each([
    ['three colors on a power-2 creature', ['blue', 'red', 'green'], 'p1'],
    ['one color on a power-2 creature', ['blue'], 'p2'],
  ] as const)('Exert Influence (converge) with %s', async (_label, colors, controller) => {
    const gameId = 'test_am18_exert_' + primary + '_' + colors.length;
    const g = await setup(gameId, [{
      id: 'tgt_bear', controller: 'p2', owner: 'p2', tapped: false, counters: {},
      card: { id: 'bear_card', name: 'Grizzly Bears', type_line: 'Creature \u2014 Bear', power: '2', toughness: '2' },
    }], [{
      id: 'st_exert', type: 'spell', controller: 'p1', targets: ['tgt_bear'], manaColorsSpent: [...colors],
      card: { id: 'exert', name: 'Exert Influence', type_line: 'Sorcery', mana_cost: '{4}{U}', cmc: 5, oracle_text: EXERT },
    }]);
    persistAndResolveTopOfStack(g, gameId);
    const bear = g.state.battlefield.find((p: any) => p.id === 'tgt_bear');
    expect(bear?.controller, JSON.stringify(g.state.oracleAutomationGaps)).toBe(controller);
    expect(conditionGaps(g)).toEqual([]);
    await resetGame(gameId);
  });

  it.each([
    ['not blocking', undefined, 1],
    ['blocking', ['attacker_1'], 0],
  ] as const)('Guildsworn Prowler dies while %s', async (_label, blocking, draws) => {
    const gameId = 'test_am18_prowler_' + primary + '_' + draws;
    const g = await setup(gameId, [{
      id: 'prowler', controller: 'p2', owner: 'p2', tapped: false, counters: {}, ...(blocking ? { blocking } : {}),
      card: { id: 'prowler_card', name: 'Guildsworn Prowler', type_line: 'Creature \u2014 Tiefling Rogue Assassin', oracle_text: PROWLER, power: '2', toughness: '1' },
    }], [{
      id: 'st_damn', type: 'spell', controller: 'p1', targets: ['prowler'],
      card: { id: 'damn', name: 'Damn', type_line: 'Sorcery', mana_cost: '{B}{B}', cmc: 2, oracle_text: DAMN },
    }]);
    persistAndResolveTopOfStack(g, gameId);
    expect(g.state.zones.p2.graveyard.map((c: any) => c.name)).toContain('Guildsworn Prowler');
    while ((g.state.stack || []).length > 0) persistAndResolveTopOfStack(g, gameId);
    expect(g.state.zones.p2.hand.length, JSON.stringify(g.state.oracleAutomationGaps)).toBe(draws);
    expect(conditionGaps(g)).toEqual([]);
    await resetGame(gameId);
  });
});
