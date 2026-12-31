import { beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';

process.env.SQLITE_FILE = ':memory:';
// The sweep collects hook failures itself, so opt out of the global vitest afterEach hook-failure check.
process.env.MTGEDH_SKIP_HOOK_FAILURE_CHECK = '1';

import { closeSweepTable, initOutcomeSweepHarness, openSweepTable } from '../scripts/outcome-sweep/sweepHarness.js';
import { calibrateSweepNoise, sweepOneCard } from '../scripts/outcome-sweep/sweepDriver.js';
import {
  needsSecondFriendlyCreature, relativePowerTargetNeed, seedFilteredMassRemoval, seedFriendlyAttachTarget,
} from '../scripts/outcome-sweep/sweepFilteredBoardSeeds.js';
import { manaAdditionCanBeZero } from '../scripts/outcome-sweep/sweepManaAdditionSignal.js';
import type { SweepCard } from '../scripts/outcome-sweep/sweepBoard.js';

const cards = JSON.parse(fs.readFileSync('D:/tmp/mtgpatch/outcome-sweep/full_1230/cards.json', 'utf8'));
function cardByName(name: string): SweepCard {
  const card = cards.find((entry: any) => entry.name === name);
  if (!card) throw new Error('missing card ' + name);
  return card;
}

beforeAll(async () => {
  process.env.SQLITE_FILE = ':memory:';
  await initOutcomeSweepHarness();
  await calibrateSweepNoise();
});

let index = 940000;
async function run(name: string) {
  const result = await sweepOneCard(cardByName(name), { index: ++index, timeoutMs: 20000 });
  return { result, info: JSON.stringify(result.phases.map((p) => ({ phase: p.phase, class: p.class, detail: p.detail, changes: p.changes, notes: p.notes }))) };
}
const phaseOf = (result: Awaited<ReturnType<typeof sweepOneCard>>, phase: string, nth = 0) => result.phases.filter((p) => p.phase === phase)[nth];

describe('outcome sweep mana-addition signal', () => {
  it.each(['Priest of Gix', 'Priest of Urabrask', 'Akki Rockspeaker', 'Coal Stoker'])('counts fixed ETB mana hidden by the cast cost (%s)', async (name) => {
    const { result, info } = await run(name);
    const etb = phaseOf(result, 'etb');
    expect(etb?.class, info).toBe('ok');
    expect(etb?.changes.some((change) => change.startsWith('mana_added:')), info).toBe(true);
  }, 60000);

  it.each(['Agent of Stromgald', 'Bog Initiate', 'Initiates of the Ebon Hand', 'Farrelite Priest', 'Fire Sprites'])('counts one-for-one mana filters (%s)', async (name) => {
    const { result, info } = await run(name);
    const activate = phaseOf(result, 'activate');
    expect(activate?.class, info).toBe('ok');
    expect(activate?.changes.some((change) => change.startsWith('mana_added:')), info).toBe(true);
  }, 60000);

  it('does not use variable "for each" mana as evidence, and keeps unmet conditions failing', async () => {
    expect(manaAdditionCanBeZero({ battlefield: [{ card: { id: 'sweep_source', oracle_text: 'Add {R} for each Goblin on the battlefield.' } }] })).toBe(true);
    expect(manaAdditionCanBeZero({ battlefield: [{ card: { id: 'sweep_source', oracle_text: 'When this creature enters, add {B}{B}{B}.' } }] })).toBe(false);
    for (const name of ['Selkie Hedge-Mage', 'Supply Caravan', 'Command Tower']) {
      const { result, info } = await run(name);
      expect(result.class, info).toBe('noop');
    }
  }, 120000);
});

describe('outcome sweep friendly re-attach targets', () => {
  it('recognizes attach / equip oracle patterns', () => {
    expect(needsSecondFriendlyCreature('{1}{W}: Attach this Aura to target creature you control.')).toBe(true);
    expect(needsSecondFriendlyCreature('Equip {1} ({1}: Attach to target creature you control. Equip only as a sorcery.)')).toBe(true);
    expect(needsSecondFriendlyCreature('Draw a card.')).toBe(false);
  });

  it('seeds a second friendly creature only when the actor has fewer than two', () => {
    const gameId = 'am94_attach_' + (++index);
    const table: any = openSweepTable(gameId, { name: 'Sweep Vanilla', type_line: 'Sorcery', oracle_text: '' });
    try {
      const text = '{G}{G}: Attach this Equipment to target creature you control.';
      expect(seedFriendlyAttachTarget(table, text, 'p1')).toBeUndefined();
      const board: any[] = table.game.state.battlefield;
      const mine = board.filter((perm) => perm.controller === 'p1' && /\bCreature\b/.test(perm.card.type_line));
      for (const perm of mine.slice(1)) board.splice(board.indexOf(perm), 1);
      expect(seedFriendlyAttachTarget(table, 'Draw a card.', 'p1')).toBeUndefined();
      expect(seedFriendlyAttachTarget(table, text, 'p1')).toBe('attach_seeded:friendly_creature');
      expect(board.filter((perm) => perm.controller === 'p1' && /\bCreature\b/.test(perm.card.type_line))).toHaveLength(2);
    } finally {
      closeSweepTable(gameId);
    }
  });

  it.each(['Felidar Umbra', 'Horned Helm', "Healer's Headdress", 'Neurok Stealthsuit', 'Sparring Collar'])('re-attaches to a different creature (%s)', async (name) => {
    const { result, info } = await run(name);
    expect(result.class, info).toBe('ok');
    const last = result.phases.filter((p) => p.phase === 'activate').pop();
    expect(last?.class, info).toBe('ok');
  }, 60000);
});

describe('outcome sweep filtered mass-removal seeds', () => {
  function seed(text: string) {
    const gameId = 'am94_filtered_' + (++index);
    const table: any = openSweepTable(gameId, { name: 'Sweep Vanilla', type_line: 'Sorcery', oracle_text: '' });
    try {
      const before = table.game.state.battlefield.length;
      const notes = seedFilteredMassRemoval(table, text, 'p1');
      const added = table.game.state.battlefield.slice(before).map((perm: any) => ({
        controller: perm.controller, type: perm.card.type_line, power: perm.card.power, toughness: perm.card.toughness, counters: perm.counters,
        attachedTo: perm.attachedTo, attachedToPlayerId: perm.attachedToPlayerId,
      }));
      return { notes, added };
    } finally {
      closeSweepTable(gameId);
    }
  }

  it('seeds permanents matching power, toughness, subtype, counter and Curse filters', () => {
    expect(seed('Destroy all creatures with power 4 or greater.').added).toMatchObject([{ controller: 'p2', power: '4' }]);
    expect(seed('Destroy all creatures with toughness 4 or greater.').added).toMatchObject([{ controller: 'p2', toughness: '4' }]);
    expect(seed('Destroy all Goblins.').added).toMatchObject([{ type: 'Creature \u2014 Goblin' }]);
    expect(seed("When this enchantment enters, destroy all Djinns and Efreets. They can't be regenerated.").added.map((p) => p.type))
      .toEqual(['Creature \u2014 Djinn', 'Creature \u2014 Efreet']);
    expect(seed('When this creature enters, destroy all Walls your opponents control.').added).toMatchObject([{ controller: 'p2', type: 'Creature \u2014 Wall' }]);
    expect(seed('When Tetzimoc enters, destroy each creature your opponents control with a prey counter on it.').added)
      .toMatchObject([{ controller: 'p2', counters: { prey: 1 } }]);
    expect(seed('When this artifact enters, destroy all Curses attached to you.').added).toMatchObject([{ attachedToPlayerId: 'p1' }]);
  });

  it('leaves unfiltered or unrelated text alone', () => {
    expect(seed('Destroy all creatures.').notes).toEqual([]);
    expect(seed('Destroy target creature.').notes).toEqual([]);
    expect(seed('Draw a card.').notes).toEqual([]);
    expect(relativePowerTargetNeed("Destroy all creatures with power greater than target creature's power.")).toBe('lower');
    expect(relativePowerTargetNeed("Choose target creature you control. Destroy all creatures with power less than that creature's power.")).toBe('higher');
    expect(relativePowerTargetNeed('Destroy all creatures.')).toBeUndefined();
  });

  it("observes Elspeth, Sun's Champion's -3 destroying the seeded power-4 creature", async () => {
    const { result, info } = await run("Elspeth, Sun's Champion");
    const minus = result.phases.find((p) => p.phase === 'activate' && /power 4 or greater/.test(p.text));
    expect(minus?.class, info).toBe('ok');
    expect(minus?.changes, info).toContain('perm:-Sweep Power 4');
  }, 60000);

  it('seeds a 5-power creature for Fell the Mighty and destroys it when the target is chosen', async () => {
    const { result, info } = await run('Fell the Mighty');
    const cast = phaseOf(result, 'cast');
    expect(cast?.notes, info).toContain('filtered_seeded:power_5_for_relative_power');
    expect(cast?.castPrompts, info).toContain('target_selection');
    expect(cast?.class, info).toBe('ok');
    expect(cast?.changes, info).toContain('perm:-Sweep Power 5');
  }, 60000);

  it.each([
    ['Citywide Bust', 'cast'], ['Retribution of the Meek', 'cast'], ["Tivadar's Crusade", 'cast'],     ['Mandate of Abaddon', 'cast'], ['Siege Dragon', 'etb'], ["Suleiman's Legacy", 'etb'],
    ['Tetzimoc, Primal Death', 'etb'], ['Witchbane Orb', 'etb'],
  ])('observes the filtered removal through the live sweep (%s)', async (name, phase) => {
    const { result, info } = await run(name);
    const entry = phaseOf(result, phase);
    expect(entry?.class, info).toBe('ok');
    expect(entry?.changes.some((change) => change.startsWith('perm:-')), info).toBe(true);
  }, 60000);
});
