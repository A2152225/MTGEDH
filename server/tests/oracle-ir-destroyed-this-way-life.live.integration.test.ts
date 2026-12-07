import { beforeAll, describe, expect, it } from 'vitest';

import { createGameIfNotExists, initDb } from '../src/db/index.js';
import { initializePriorityResolutionHandler } from '../src/socket/resolution.js';
import { ensureGame } from '../src/socket/util.js';
import '../src/state/modules/priority.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';
import { resolveTopOfStack } from '../src/state/modules/stackResolveTopOfStackUtils.js';

// "Destroy all creatures. You gain 2 life for each creature destroyed this way.": the life gain
// counts the permanents the spell's destroy actually destroyed; "creatures you controlled that were
// destroyed this way" counts only the caster's. Live path: a sorcery resolved from the stack.

const io: any = { to: () => ({ emit: () => {} }), emit: () => {}, sockets: { sockets: new Map() } };

function creature(id: string, controller: string, typeLine = 'Creature — Bear') {
  return {
    id, controller, owner: controller, tapped: false, summoningSickness: false, counters: {},
    card: { id: `${id}_card`, name: id, type_line: typeLine, power: '2', toughness: '2', oracle_text: '' },
  };
}

function setup(gameId: string, text: string) {
  createGameIfNotExists(gameId, 'commander', 40);
  const g: any = ensureGame(gameId);
  ResolutionQueueManager.removeQueue(gameId);
  g.state.players = [{ id: 'p1', name: 'P1', life: 40 }, { id: 'p2', name: 'P2', life: 40 }];
  g.state.life = { p1: 40, p2: 40 };
  g.state.turnPlayer = 'p1';
  g.state.priority = 'p1';
  g.state.phase = 'precombatMain';
  g.state.step = 'MAIN1';
  g.state.oracleAutomationGaps = [];
  const empty = () => ({ hand: [], handCount: 0, graveyard: [], graveyardCount: 0, library: [], libraryCount: 0, exile: [], exileCount: 0 });
  g.state.zones = { p1: empty(), p2: empty() };
  g.state.battlefield = [
    creature('mine_1', 'p1'),
    creature('theirs_1', 'p2'),
    creature('theirs_2', 'p2'),
    { id: 'aura_1', controller: 'p2', owner: 'p2', tapped: false, counters: {}, card: { id: 'aura_1_card', name: 'Aura', type_line: 'Enchantment', oracle_text: '' } },
  ];
  g.state.stack = [{
    id: 'st_wrath', type: 'spell', controller: 'p1',
    card: { id: 'wrath', name: 'Test Wrath', type_line: 'Sorcery', mana_cost: '{2}{W}{W}', cmc: 4, oracle_text: text },
    targets: [],
  }];
  return g;
}

function lifeOf(g: any, pid: string): number {
  return Number(g.state.players.find((p: any) => p.id === pid)?.life ?? g.state.life?.[pid]);
}

function gainLifeGaps(g: any): string[] {
  return (g.state.oracleAutomationGaps || [])
    .filter((gap: any) => gap.stepKind === 'gain_life')
    .map((gap: any) => `${gap.reasonCode}|${gap.raw}`);
}

describe('"gain life for each creature destroyed this way" counts what the destroy destroyed (live)', () => {
  beforeAll(async () => {
    await initDb();
    initializePriorityResolutionHandler(io);
  });

  it('"You gain 2 life for each creature destroyed this way" gains 2 per destroyed creature', () => {
    const g = setup('test_destroyed_this_way_life_each', 'Destroy all creatures. You gain 2 life for each creature destroyed this way.');
    resolveTopOfStack(g);

    expect(g.state.battlefield.map((perm: any) => perm.id)).toEqual(['aura_1']);
    expect(lifeOf(g, 'p1')).toBe(46);
    expect(gainLifeGaps(g)).toEqual([]);
  });

  it('"the number of creatures you controlled that were destroyed this way" counts only yours', () => {
    const g = setup(
      'test_destroyed_this_way_life_yours',
      'Destroy all creatures. You gain life equal to the number of creatures you controlled that were destroyed this way.',
    );
    resolveTopOfStack(g);

    expect(g.state.battlefield.map((perm: any) => perm.id)).toEqual(['aura_1']);
    expect(lifeOf(g, 'p1')).toBe(41);
    expect(gainLifeGaps(g)).toEqual([]);
  });
});
