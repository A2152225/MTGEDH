import { beforeAll, describe, expect, it } from 'vitest';

process.env.SQLITE_FILE = ':memory:';
// The sweep collects hook failures itself, so opt out of the global vitest afterEach hook-failure check.
process.env.MTGEDH_SKIP_HOOK_FAILURE_CHECK = '1';

import { closeSweepTable, initOutcomeSweepHarness, openSweepTable } from '../scripts/outcome-sweep/sweepHarness.js';
import { calibrateSweepNoise, sweepOneCard } from '../scripts/outcome-sweep/sweepDriver.js';
import { seedSituationStack, type SweepCard } from '../scripts/outcome-sweep/sweepBoard.js';
import { seedPatternBoardForText, subtypeGrantGroups } from '../scripts/outcome-sweep/sweepPatternBoardSeeds.js';

beforeAll(async () => {
  process.env.SQLITE_FILE = ':memory:';
  await initOutcomeSweepHarness();
  await calibrateSweepNoise();
});

let index = 900900;
async function run(card: SweepCard) {
  const result = await sweepOneCard(card, { index: ++index, timeoutMs: 20000 });
  return { result, info: JSON.stringify(result.phases) };
}

function seededStack(text: string): any[] {
  const state: any = { stack: [], battlefield: [] };
  seedSituationStack(state, text);
  return state.stack;
}

describe('outcome sweep counterspell target lists and pattern board seeds', () => {
  it('seeds a matching spell for counterspells with a list of target types', () => {
    const swan = seededStack('Counter target enchantment, instant, or sorcery spell.');
    expect(swan).toHaveLength(1);
    expect(swan[0].controller).toBe('p2');
    expect(swan[0].card.type_line).toBe('Sorcery');
    expect(seededStack('Counter target artifact, creature, or planeswalker spell.')[0].card.type_line).toMatch(/^Creature/);
    expect(seededStack('Counter target artifact, enchantment, or planeswalker spell.')[0].card.type_line).toBe('Artifact');
    expect(seededStack('Counter target artifact, enchantment, and/or instant spell.')[0].card.type_line).toBe('Artifact');
    expect(seededStack('Counter target enchantment, instant or sorcery spell an opponent controls.')[0].controller).toBe('p2');
    const big = seededStack('Counter up to two target artifact, enchantment, or planeswalker spells with mana value 4 or greater.');
    expect(big).toHaveLength(2);
    expect(big.every((item) => item.card.cmc >= 4)).toBe(true);
  });

  it('does not extend list seeding to non-counter effects or battlefield targets', () => {
    expect(seededStack('Exile target artifact, enchantment, or planeswalker spell.')).toEqual([]);
    expect(seededStack('Copy target artifact, enchantment, or planeswalker spell.')).toEqual([]);
    expect(seededStack('Destroy target artifact, creature, or enchantment.')).toEqual([]);
    expect(seededStack('Counter target activated ability, triggered ability, or legendary spell.').every((item) => item.type !== 'spell')).toBe(true);
  });

  it.each([
    { name: 'Swan Song', mana_cost: '{U}', cmc: 1, type_line: 'Instant', colors: ['U'],
      oracle_text: "Counter target enchantment, instant, or sorcery spell. Its controller creates a 2/2 blue Bird creature token with flying." },
    { name: 'Strix Serenade', mana_cost: '{U}', cmc: 1, type_line: 'Instant', colors: ['U'],
      oracle_text: "Counter target artifact, creature, or planeswalker spell. Its controller creates a 2/2 blue Bird creature token with flying." },
  ])('counters the seeded spell through the live sweep ($name)', async (card) => {
    const { result, info } = await run(card);
    const cast = result.phases.find((entry) => entry.phase === 'cast');
    expect(cast?.class, info).toBe('ok');
    expect(result.detail, info).toBe('cast:counter_spell');
    expect(cast?.changes, info).toContain('zone:p2.graveyard +1 -0');
    expect(cast?.changes, info).toContain('perm:+Bird');
    expect(cast?.notes.some((note) => note.startsWith('stack_seeded:')), info).toBe(true);
  }, 60000);

  it('recognizes subtype group grants but leaves individual targets to existing seeding', () => {
    expect(subtypeGrantGroups('Soldiers and Heroes you control gain indestructible until end of turn.')[0]?.kinds.map((kind) => kind.subtype))
      .toEqual(['Soldier', 'Hero']);
    expect(subtypeGrantGroups('Other Elves, Dwarves, and Mercenaries you control get +1/+1.')[0]?.kinds.map((kind) => kind.subtype))
      .toEqual(['Elf', 'Dwarf', 'Mercenary']);
    expect(subtypeGrantGroups('Creatures you control get +1/+1.')).toEqual([]);
    expect(subtypeGrantGroups('Target attacking Goblin you control gets +1/+1.')).toEqual([]);
  });

  const cases: Array<{ card: SweepCard; phase: 'etb' | 'activate'; change: RegExp }> = [
    { phase: 'etb', change: /^perm:~Sweep Soldier$/, card: { name: "Captain America, Unbowed", type_line: 'Legendary Creature \u2014 Human Soldier Hero',
      mana_cost: '{2}{W}', cmc: 3, power: '3', toughness: '4', colors: ['W'],
      oracle_text: 'Flash\nWhen Captain America enters, Soldiers and Heroes you control gain indestructible until end of turn.' } },
    { phase: 'etb', change: /^perm:~Sweep Mercenary$/, card: { name: 'Phyrexian Driver', type_line: 'Creature \u2014 Phyrexian Zombie Mercenary',
      mana_cost: '{B}', cmc: 1, power: '1', toughness: '1', colors: ['B'],
      oracle_text: 'When this creature enters, other Mercenary creatures get +1/+1 until end of turn.' } },
    { phase: 'activate', change: /^perm:~Sweep Orc$/, card: { name: 'Orc General', type_line: 'Creature \u2014 Orc Warrior',
      mana_cost: '{1}{B}{R}', cmc: 3, power: '2', toughness: '2', colors: ['B', 'R'],
      oracle_text: '{T}, Sacrifice another Orc or Goblin: Other Orc creatures get +1/+1 until end of turn.' } },
    { phase: 'activate', change: /^perm:~Sweep Vehicle$/, card: { name: 'Peacewalker Colossus', type_line: 'Artifact \u2014 Vehicle',
      mana_cost: '{3}', cmc: 3, power: '6', toughness: '6', colors: ['W'],
      oracle_text: '{1}{W}: Another target Vehicle you control becomes an artifact creature until end of turn.\nCrew 4' } },
    { phase: 'activate', change: /^perm:\+Sweep Creature from Battlefield$/, card: { name: 'Abyssal Harvester', type_line: 'Creature \u2014 Demon Warlock',
      mana_cost: '{2}{B}', cmc: 3, power: '3', toughness: '2', colors: ['B'],
      oracle_text: "{T}: Exile target creature card from a graveyard that was put there this turn. Create a token that's a copy of it, except it's a Nightmare in addition to its other types. Then exile all other Nightmare tokens you control." } },
  ];

  it.each(cases.map((entry) => [entry.card.name, entry] as const))('gives $0 something to act on through the live sweep', async (_name, entry) => {
    const { result, info } = await run(entry.card);
    const tested = result.phases.find((phase) => phase.phase === entry.phase);
    expect(tested?.class, info).toBe('ok');
    // The Vehicle target may be seeded before the cast (its note then sits on the cast phase) instead of before activation.
    expect(result.phases.some((phase) => phase.notes.some((note) => note.startsWith('pattern_seeded:') || note === 'am109_seeded:target_vehicle')), info).toBe(true);
    expect(tested?.changes.some((change) => entry.change.test(change)), info).toBe(true);
  }, 60000);

  it('seeds subtype permanents for the right player and leaves enough after a sacrifice', () => {
    const gameId = 'am90_board_' + (++index);
    const table: any = openSweepTable(gameId, { name: 'Sweep Vanilla', type_line: 'Sorcery', oracle_text: '' });
    try {
      const state = table.game.state;
      const seeded = () => state.battlefield.filter((perm: any) => String(perm.card?.id || '').startsWith('sweep_seed_pattern_'));
      const orc = '{T}, Sacrifice another Orc or Goblin: Other Orc creatures get +1/+1 until end of turn.';
      seedPatternBoardForText(table, orc, 'p1');
      expect(seeded()).toHaveLength(2);
      expect(seeded().every((perm: any) => perm.controller === 'p1' && perm.card.type_line === 'Creature \u2014 Orc')).toBe(true);
      expect(seedPatternBoardForText(table, orc, 'p1')).toEqual([]);
      seedPatternBoardForText(table, 'Another target Vehicle you control becomes an artifact creature until end of turn.', 'p2');
      expect(seeded().filter((perm: any) => /Vehicle/.test(perm.card.type_line)).map((perm: any) => perm.controller)).toEqual(['p2']);
      expect(seedPatternBoardForText(table, 'Draw a card.', 'p1')).toEqual([]);
    } finally {
      closeSweepTable(gameId);
    }
  });

  it('moves graveyard seeds from the battlefield through the engine so the engine records their origin', () => {
    const gameId = 'am90_graveyard_' + (++index);
    const table: any = openSweepTable(gameId, { name: 'Sweep Vanilla', type_line: 'Sorcery', oracle_text: '' });
    try {
      const state = table.game.state;
      const dies = (pid: string) => state.zones[pid].graveyard.filter((card: any) => String(card.id).startsWith('sweep_seed_died_'));
      const text = 'Return to the battlefield all artifact, creature, enchantment, and land cards in your opponents\' graveyards that were put there from the battlefield this turn.';
      seedPatternBoardForText(table, text, 'p1');
      expect(dies('p1')).toHaveLength(0);
      expect(dies('p2')).toHaveLength(1);
      const card = dies('p2')[0];
      expect(card.type_line).toMatch(/Creature/);
      expect(card.putIntoGraveyardFrom).toBe('battlefield');
      expect(card.putIntoGraveyardTurn).toBe(Number(state.turnNumber ?? state.turn ?? 0) || 0);
      expect(state.battlefield.some((perm: any) => perm.card?.id === card.id)).toBe(false);
      expect(seedPatternBoardForText(table, text, 'p1')).toEqual([]);
      expect(seedPatternBoardForText(table, 'Return target creature card in your graveyard that was put there from your library this turn to your hand.', 'p1')).toEqual([]);
    } finally {
      closeSweepTable(gameId);
    }
  });
});
