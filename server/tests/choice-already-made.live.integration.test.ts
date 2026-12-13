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

// Effects that used to stop at player_choice_required although the choice had already been made (or the prompt
// offered an illegal option), resolved through the live stack path in both Oracle IR modes:
//   - "Exile two target nonartifact creatures" (counted battlefield targets bound at cast, Ashes to Ashes)
//   - "Return two target cards from your graveyard" with one bound target left (CR 608.2b, Restock)
//   - "Target spell or permanent becomes red" aimed at a spell (Chaoslace)
//   - "exile another target permanent" trigger prompt must not offer the source itself (Flickerwisp)

type GameKey = Parameters<typeof games.delete>[0];
const io: any = { to: () => ({ emit: () => {} }), emit: () => {}, sockets: { sockets: new Map() } };

const ASHES = 'Exile two target nonartifact creatures. Ashes to Ashes deals 5 damage to you.';
const RESTOCK = 'Return two target cards from your graveyard to your hand. Exile Restock.';
const CHAOSLACE = 'Target spell or permanent becomes red. (Its mana symbols remain unchanged.)';
const FLICKERWISP_TRIGGER = "exile another target permanent. Return that card to the battlefield under its owner's control at the beginning of the next end step.";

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

const zones = (graveyard: any[] = []) => ({
  hand: [] as any[], handCount: 0, graveyard, graveyardCount: graveyard.length, exile: [] as any[], exileCount: 0,
  library: [{ id: 'lib_forest_' + graveyard.length, name: 'Forest', type_line: 'Basic Land \u2014 Forest' }] as any[], libraryCount: 1,
});

async function setup(gameId: string, battlefield: any[], stack: any[], p1Graveyard: any[] = []) {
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
  g.state.zones = { p1: zones(p1Graveyard), p2: zones() };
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

function choiceGaps(g: any): any[] {
  return (g.state.oracleAutomationGaps || []).filter((gap: any) => JSON.stringify(gap).includes('player_choice_required'));
}

const creature = (id: string, controller: string, name = 'Grizzly Bears', typeLine = 'Creature \u2014 Bear') => ({
  id, controller, owner: controller, tapped: false, counters: {},
  card: { id: id + '_card', name, type_line: typeLine, power: '2', toughness: '2' },
});

const spell = (id: string, name: string, oracle: string, targets: string[], typeLine = 'Sorcery') => ({
  id, type: 'spell', controller: 'p1', targets,
  card: { id: id + '_card', name, type_line: typeLine, mana_cost: '{1}{B}{B}', cmc: 3, oracle_text: oracle },
});

describe.each([
  ['legacy', '0'],
  ['IR primary', '1'],
] as const)('choices already made resolve on the live stack (%s)', (_mode, primary) => {
  beforeAll(async () => {
    await initDb();
    initializePriorityResolutionHandler(io);
  });
  beforeEach(() => {
    process.env.ORACLE_IR_SPELL_PRIMARY = primary;
    process.env.ORACLE_IR_TRIGGER_PRIMARY = primary;
  });

  it('Ashes to Ashes exiles both bound targets and leaves the third creature', async () => {
    const gameId = 'test_am19_ashes_' + primary;
    const g = await setup(gameId, [creature('a1', 'p2'), creature('a2', 'p2'), creature('a3', 'p2')], [
      spell('st_ashes', 'Ashes to Ashes', ASHES, ['a1', 'a2']),
    ]);
    persistAndResolveTopOfStack(g, gameId);
    expect(g.state.battlefield.map((p: any) => p.id), JSON.stringify(g.state.oracleAutomationGaps)).toEqual(['a3']);
    expect(g.state.zones.p2.exile.map((c: any) => c.id).sort()).toEqual(['a1_card', 'a2_card']);
    expect(g.state.life.p1).toBe(35);
    expect(choiceGaps(g)).toEqual([]);
    await resetGame(gameId);
  });

  it('Restock returns the one bound target still in the graveyard', async () => {
    const gameId = 'test_am19_restock_' + primary;
    const gy = ['g1', 'g2', 'g3'].map((id) => ({ id, name: 'Card ' + id, type_line: 'Creature \u2014 Bear', zone: 'graveyard' }));
    const g = await setup(gameId, [], [spell('st_restock', 'Restock', RESTOCK, ['g1'])], gy);
    persistAndResolveTopOfStack(g, gameId);
    expect(g.state.zones.p1.hand.map((c: any) => c.id), JSON.stringify(g.state.oracleAutomationGaps)).toEqual(['g1']);
    expect(g.state.zones.p1.graveyard.map((c: any) => c.id)).toEqual(['g2', 'g3']);
    expect(choiceGaps(g)).toEqual([]);
    await resetGame(gameId);
  });

  it('Chaoslace turns a targeted spell red', async () => {
    const gameId = 'test_am19_chaoslace_' + primary;
    const target = {
      id: 'st_bolt', type: 'spell', controller: 'p2', targets: ['p1'],
      card: { id: 'bolt_card', name: 'Gift of Paradise', type_line: 'Instant', mana_cost: '{G}', cmc: 1, colors: ['G'], oracle_text: 'You gain 1 life.' },
    };
    const g = await setup(gameId, [], [target, spell('st_lace', 'Chaoslace', CHAOSLACE, ['st_bolt'], 'Instant')]);
    persistAndResolveTopOfStack(g, gameId);
    const bolt = g.state.stack.find((s: any) => s.id === 'st_bolt');
    expect(bolt?.card?.colors, JSON.stringify(g.state.oracleAutomationGaps)).toEqual(['R']);
    expect(choiceGaps(g)).toEqual([]);
    await resetGame(gameId);
  });

  it('Flickerwisp trigger prompt offers other permanents but not Flickerwisp itself', async () => {
    const gameId = 'test_am19_flickerwisp_' + primary;
    const g = await setup(gameId, [
      creature('fw', 'p1', 'Flickerwisp', 'Creature \u2014 Elemental'),
      creature('other', 'p2'),
    ], [{
      id: 'trig_fw', type: 'triggered_ability', controller: 'p1', source: 'fw', sourceName: 'Flickerwisp',
      description: FLICKERWISP_TRIGGER, effect: FLICKERWISP_TRIGGER, triggerType: 'etb',
      requiresTarget: true, targetType: 'permanent', mandatory: true,
    }]);
    persistAndResolveTopOfStack(g, gameId);
    const steps = ResolutionQueueManager.getQueue(gameId).steps || [];
    const prompt: any = steps.find((s: any) => String(s.type) === 'target_selection');
    expect(prompt, JSON.stringify(steps.map((s: any) => s.type))).toBeTruthy();
    const ids = (prompt.validTargets || []).map((t: any) => String(t.id ?? t));
    expect(ids).toContain('other');
    expect(ids).not.toContain('fw');
    await resetGame(gameId);
  });
  it.each([
    ['Refute Destiny', "Exile target creature or planeswalker that's green or blue. Its controller creates a 1/1 white Spirit creature token with flying.", 'Spirit', 'b1_card', 'exile'],
    ['Beast Within', 'Destroy target permanent. Its controller creates a 3/3 green Beast creature token.', 'Beast', 'b1_card', 'graveyard'],
  ])('%s gives the removed permanent\'s controller exactly one token', async (name, oracle, tokenType, cardId, zone) => {
    const gameId = 'test_am19_itscontroller_' + tokenType + '_' + primary;
    const target = creature('b1', 'p2');
    (target.card as any).colors = ['G'];
    const g = await setup(gameId, [target], [spell('st_' + tokenType, name, oracle, ['b1'], 'Instant')]);
    persistAndResolveTopOfStack(g, gameId);
    const tokens = g.state.battlefield.filter((p: any) => p.isToken || /token/i.test(String(p.card?.type_line || '')) || String(p.id).startsWith('tok'));
    expect(tokens.length, JSON.stringify(g.state.battlefield.map((p: any) => p.id + ':' + p.card?.name))).toBe(1);
    expect(String(tokens[0].controller)).toBe('p2');
    expect(JSON.stringify(tokens[0].card)).toContain(tokenType);
    expect(g.state.zones.p2[zone].map((c: any) => c.id)).toContain(cardId);
    await resetGame(gameId);
  });
});
