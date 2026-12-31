import { beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';

process.env.SQLITE_FILE = ':memory:';

import { initOutcomeSweepHarness } from '../scripts/outcome-sweep/sweepHarness.js';
import { calibrateSweepNoise, sweepOneCard } from '../scripts/outcome-sweep/sweepDriver.js';
import type { SweepCard } from '../scripts/outcome-sweep/sweepBoard.js';

const cards = JSON.parse(fs.readFileSync('D:/tmp/mtgpatch/outcome-sweep/full_1230b/cards.json', 'utf8'));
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

let index = 1030000;
async function run(card: SweepCard) {
  const result = await sweepOneCard(card, { index: ++index, timeoutMs: 20000 });
  return { result, info: JSON.stringify(result.phases.map((p) => ({ phase: p.phase, label: p.label, class: p.class, detail: p.detail, changes: p.changes, notes: p.notes }))) };
}

describe('outcome sweep subtype and color-qualified untap seeds', () => {
  it.each([
    ['Myr Galvanizer', 'activate'],
    ['Norritt', 'activate'],
    ['Deepway Navigator', 'etb'],
  ])('%s (%s) untaps a seeded tapped permanent', async (name, kind) => {
    const { result, info } = await run(cardByName(name));
    expect(result.phases.some((p) => p.phase === kind && p.class === 'ok' && (kind !== 'activate' || p.label === 'ability_0')), info).toBe(true);
    expect(result.class, info).toBe('ok');
  }, 60000);

  it.each([
    '{1}, {T}: Untap each other Goblin you control.',
    '{T}: Untap all Elves you control.',
    '{T}: Untap target red creature.',
    '{T}: Untap target green creature you control.',
  ])('generic fixture is observable: %s', async (oracle_text) => {
    const card: SweepCard = {
      name: 'Sweep Untap Fixture', mana_cost: '{2}', cmc: 2, type_line: 'Artifact', colors: [], oracle_text,
    };
    const { result, info } = await run(card);
    expect(result.phases.some((p) => p.phase === 'activate' && p.class === 'ok'), info).toBe(true);
  }, 60000);

  it('respects "other", scope and color when seeding', async () => {
    const { seedUntapBoardForText } = await import('../scripts/outcome-sweep/sweepUntapBoardSeeds.js');
    const perm = (id: string, controller: string, type_line: string, colors: string[] = []) =>
      ({ id, controller, owner: controller, tapped: false, counters: {}, card: { id: id + '_card', name: id, type_line, colors } });

    const source = perm('source', 'p1', 'Artifact Creature — Myr');
    const opponent = perm('opponent', 'p2', 'Artifact Creature — Myr');
    const state: any = { battlefield: [source, opponent] };
    seedUntapBoardForText(state, '{1}, {T}: Untap each other Myr you control.', 'p1', source);
    expect(source.tapped).toBe(false);
    expect(opponent.tapped).toBe(false);
    const added = state.battlefield.filter((p: any) => p !== source && p !== opponent);
    expect(added).toHaveLength(1);
    expect(added[0]).toMatchObject({ controller: 'p1', tapped: true });
    expect(added[0].card.type_line).toMatch(/Myr/);

    const red = perm('red', 'p2', 'Creature — Giant', ['R']);
    const blueIsland = perm('island', 'p2', 'Land', ['U']);
    const colored: any = { battlefield: [red, blueIsland] };
    seedUntapBoardForText(colored, '{T}: Untap target blue creature.', 'p1');
    expect(red.tapped).toBe(false);
    expect(blueIsland.tapped).toBe(false);
    const blues = colored.battlefield.filter((p: any) => p !== red && p !== blueIsland);
    expect(blues).toHaveLength(1);
    expect(blues[0].tapped).toBe(true);
    expect(blues[0].card.colors).toEqual(['U']);
  });

  it.each(["Hecatomb","Bull Elephant","Mold Demon","War Elemental","Rathi Dragon","Volrath the Fallen","Selkie Hedge-Mage","Supply Caravan","Yenna, Redtooth Regent"])('%s remains a reported failure', async (name) => {
    const { result, info } = await run(cardByName(name));
    expect(result.class, info).not.toBe('ok');
    expect(result.class, info).not.toBe('skipped');
  }, 60000);
});
