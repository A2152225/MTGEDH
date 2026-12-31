import { beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';

process.env.SQLITE_FILE = ':memory:';
process.env.MTGEDH_SKIP_HOOK_FAILURE_CHECK = '1';

import { appendEvent } from '../src/db/index.js';
import { seedCountedManaBoard } from '../scripts/outcome-sweep/sweepCountedManaBoardSeeds.js';
import { closeSweepTable, initOutcomeSweepHarness, openSweepTable } from '../scripts/outcome-sweep/sweepHarness.js';
import { calibrateSweepNoise, sweepOneCard } from '../scripts/outcome-sweep/sweepDriver.js';
import { manaAdditionCanBeZero, manaAdditionsSince, sweepEventCount } from '../scripts/outcome-sweep/sweepManaAdditionSignal.js';
import { runAction } from '../scripts/outcome-sweep/sweepPhaseCore.js';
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

let index = 970000;
async function run(card: SweepCard) {
  const result = await sweepOneCard(card, { index: ++index, timeoutMs: 20000 });
  return { result, info: JSON.stringify(result.phases.map((p) => ({ phase: p.phase, class: p.class, detail: p.detail, changes: p.changes, notes: p.notes }))) };
}

function generic(name: string, type_line: string, oracle_text: string): SweepCard {
  return { name, type_line, oracle_text, mana_cost: type_line === 'Land' ? '' : '{1}', cmc: type_line === 'Land' ? 0 : 1, colors: [],
    ...(/Creature/.test(type_line) ? { power: '2', toughness: '2' } : {}) };
}

describe('outcome sweep counted mana board seeds', () => {
  it.each([
    ['Brightstone Ritual', 'cast'],
    ['Cabal Coffers', 'activate'],
    ['Magus of the Coffers', 'activate'],
    ['Battle Hymn', 'cast'],
  ])('%s records the mana added per counted permanent', async (name, kind) => {
    const { result, info } = await run(cardByName(name));
    const entry = result.phases.find((p) => p.phase === kind);
    expect(result.class, info).toBe('ok');
    expect(entry?.class, info).toBe('ok');
    expect(entry?.changes.some((change) => change.startsWith('mana_added:')), info).toBe(true);
    if (name === 'Brightstone Ritual') expect(entry?.notes.some((note) => note.startsWith('counted_mana_seeded:')), info).toBe(true);
  }, 60000);

  it.each([
    ['Merfolk spell', generic('Sweep Counted Merfolk', 'Sorcery', 'Add {U} for each Merfolk on the battlefield.'), 'cast', 'Merfolk'],
    ['Desert land', generic('Sweep Counted Desert', 'Land', '{2}, {T}: Add {C} for each Desert you control.'), 'activate', 'Desert'],
    ['Zombie enter trigger', generic('Sweep Counted Zombie', 'Creature \u2014 Ox', 'When this creature enters, add {B} for each Zombie you control.'), 'etb', 'Zombie'],
    ['Dragon dying trigger', generic('Sweep Counted Dragon', 'Creature \u2014 Ox', 'When this creature dies, add {R} for each Dragon on the battlefield.'), 'death', 'Dragon'],
  ] as Array<[string, SweepCard, string, string]>)('seeds and observes a generic counted subtype (%s)', async (_label, card, kind, subtype) => {
    const { result, info } = await run(card);
    const entry = result.phases.find((p) => p.phase === kind);
    expect(entry?.notes.some((note) => note.startsWith('counted_mana_seeded:') && note.includes(subtype)), info).toBe(true);
    expect(entry?.class, info).toBe('ok');
    expect(entry?.changes.some((change) => change.startsWith('mana_added:')), info).toBe(true);
  }, 60000);

  it('counts the seed only in the controller scope, and seeds once', async () => {
    const mod = { seedCountedManaBoard };
    const gameId = 'am97_scope_' + (++index);
    const table: any = openSweepTable(gameId, generic('Sweep Scope', 'Sorcery', ''));
    try {
      const state = table.game.state;
      const swamps = () => state.battlefield.filter((p: any) => /\bSwamp\b/.test(String(p.card?.type_line || '')));
      mod.seedCountedManaBoard(table, 'Add {B} for each Swamp you control.', 'p1');
      expect(swamps()).toHaveLength(2);

      // An opponent's matching permanent does not satisfy "you control".
      state.battlefield = state.battlefield.filter((p: any) => !(p.controller === 'p1' && /\bSwamp\b/.test(String(p.card?.type_line || ''))));
      expect(mod.seedCountedManaBoard(table, 'Add {B} for each Swamp you control.', 'p1')).toHaveLength(1);
      expect(swamps().filter((p: any) => p.controller === 'p1')).toHaveLength(1);
      expect(mod.seedCountedManaBoard(table, 'Add {B} for each Swamp you control.', 'p1')).toEqual([]);

      for (const text of [
        'Add {B} for each creature card in your graveyard.',
        'Add {R} for each card in your hand.',
        'Add {C} for each charge counter on this artifact.',
        'Draw a card for each Goblin you control.',
        'Create a token with "Add {R} for each Goblin you control."',
      ]) expect(mod.seedCountedManaBoard(table, text, 'p1'), text).toEqual([]);
    } finally {
      closeSweepTable(gameId);
    }
  });

  it('does not use erroneous mana as evidence when no counted permanent exists', async () => {
    const card = generic('Sweep Zero Count', 'Creature \u2014 Ox', 'Add {R} for each Goblin on the battlefield.');
    const gameId = 'am97_zero_' + (++index);
    const table: any = openSweepTable(gameId, card, { placeOnBattlefield: true });
    try {
      const state = table.game.state;
      expect(manaAdditionCanBeZero(state)).toBe(true);
      const zero = await runAction(table, () => {
        appendEvent(gameId, sweepEventCount(gameId) + 1, 'addManaToPool', { playerId: 'p1', color: 'red', amount: 1 });
        // A permanent that appears only afterwards cannot make the earlier count positive.
        state.battlefield.push({
          id: 'perm_am97_late', controller: 'p1', owner: 'p1', tapped: false, counters: {},
          basePower: 1, baseToughness: 1,
          card: { id: 'am97_late', name: 'Sweep Late Goblin', type_line: 'Creature \u2014 Goblin', power: '1', toughness: '1', oracle_text: '', colors: [] },
        });
      });
      expect(manaAdditionsSince(gameId, 0).length).toBeGreaterThan(0);
      expect(zero.diff.strong.some((change) => change.startsWith('mana_added:'))).toBe(false);

      const positive = await runAction(table, () => {
        appendEvent(gameId, sweepEventCount(gameId) + 1, 'addManaToPool', { playerId: 'p1', color: 'red', amount: 1 });
      });
      expect(positive.diff.strong.some((change) => change.startsWith('mana_added:'))).toBe(true);
    } finally {
      closeSweepTable(gameId);
    }
  });

  it('keeps unsupported variable mana excluded even when other counted permanents exist', () => {
    const goblin = { id: 'g', controller: 'p1', card: { id: 'gc', type_line: 'Creature \u2014 Goblin', colors: [] } };
    const check = (oracle_text: string, battlefield: any[] = [goblin]) =>
      manaAdditionCanBeZero({ priority: 'p1', battlefield: [{ controller: 'p1', card: { id: 'sweep_source', oracle_text } }, ...battlefield] });
    expect(check('Add {R} for each Goblin you control.')).toBe(false);
    expect(check('Add {R} for each Goblin you control.', [{ ...goblin, controller: 'p2' }])).toBe(true);
    expect(check('Add {R} for each Goblin you control and X mana.')).toBe(true);
    expect(check('Add {R} for each Goblin you control.\nAdd {R} for each card in your hand.')).toBe(true);
    expect(check('Add {R} for each creature card in your graveyard.')).toBe(true);
    expect(check('When this creature enters, add {B}{B}{B}.')).toBe(false);
  });

  it.each(["Gaea's Cradle", 'Priest of Titania', 'Elvish Archdruid', 'Coal Stoker', 'Priest of Gix'])('%s remains ok', async (name) => {
    const { result, info } = await run(cardByName(name));
    expect(result.class, info).toBe('ok');
  }, 60000);

  // Selkie Hedge-Mage and Supply Caravan were control noops; the engine now applies their ETB effects once seeded, so they must be ok.
  it.each([['Selkie Hedge-Mage', 'life:p1'], ['Supply Caravan', 'perm:+Warrior']])('%s is now ok once its condition is seeded', async (name, change) => {
    const { result, info } = await run(cardByName(name));
    expect(result.class, info).toBe('ok');
    expect(result.phases.some((p) => p.phase === 'etb' && p.class === 'ok' && p.changes.some((ch) => ch.startsWith(change))), info).toBe(true);
  }, 60000);

  it.each(['Hecatomb', 'Bull Elephant', 'Volrath the Fallen', 'Radiant Lotus', 'Inner Fire'])('%s remains a reported noop', async (name) => {
    const { result, info } = await run(cardByName(name));
    expect(result.class, info).toBe('noop');
    expect(result.phases.flatMap((p) => p.notes).some((note) => note.startsWith('counted_mana_seeded:')), info).toBe(false);
  }, 60000);
});
