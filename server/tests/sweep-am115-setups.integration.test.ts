import { beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';

process.env.SQLITE_FILE = ':memory:';

import { initOutcomeSweepHarness } from '../scripts/outcome-sweep/sweepHarness.js';
import { calibrateSweepNoise, sweepOneCard } from '../scripts/outcome-sweep/sweepDriver.js';
import type { SweepCard } from '../scripts/outcome-sweep/sweepBoard.js';

const cards = JSON.parse(fs.readFileSync('D:/tmp/mtgpatch/outcome-sweep/full_1230e/cards.json', 'utf8'));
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

let index = 1150000;
async function run(card: SweepCard) {
  const result = await sweepOneCard(card, { index: ++index, timeoutMs: 20000 });
  return { result, info: JSON.stringify({ class: result.class, telemetry: result.telemetry, phases: result.phases.map((p) => ({ phase: p.phase, class: p.class, detail: p.detail, changes: p.changes, notes: p.notes })) }) };
}
const notesOf = (result: any): string[] => result.phases.flatMap((p: any) => p.notes || []);

describe('outcome sweep AM-115 exile, commander and attachment setups', () => {
  it.each([
    ['Runic Repetition', 'am115_seeded:exiled_flashback_card'],
    ['Rootcoil Creeper', 'am115_seeded:exiled_flashback_card'],
    ['Sanctum of Eternity', 'am115_seeded:commander_you_own'],
    ['Wings of Hubris', 'am115_seeded:attached_source'],
    ['Storm Elemental', 'am115_seeded:library_top:'],
  ])('%s is observable once its oracle-pattern setup is seeded (%s)', async (name, note) => {
    const { result, info } = await run(cardByName(name));
    expect(notesOf(result).some((n) => n.startsWith(note)), info).toBe(true);
    expect(result.class, info).toBe('ok');
  }, 60000);

  it('renamed Runic Repetition follows the same exiled-flashback seed', async () => {
    const original = cardByName('Runic Repetition');
    const card: SweepCard = { ...original, name: 'Sweep Renamed Fixture' };
    const { result, info } = await run(card);
    expect(result.class, info).toBe('ok');
  }, 60000);

  it.each([
    ['Crown of Ascension', 'ok'],
    ['Crown of Awe', 'ok'],
    ['Sorceress\'s Schemes', 'ok'],
    ['Lightning Bolt', 'ok'],
    ['Inner Fire', 'noop'],
  ])('control %s stays %s without an AM-115 seed', async (name, cls) => {
    const { result, info } = await run(cardByName(name));
    expect(result.class, info).toBe(cls);
    expect(notesOf(result).some((n) => n.startsWith('am115_seeded:')), info).toBe(false);
  }, 60000);
});
