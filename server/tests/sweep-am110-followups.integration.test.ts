import { beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';

process.env.SQLITE_FILE = ':memory:';

import { initOutcomeSweepHarness } from '../scripts/outcome-sweep/sweepHarness.js';
import { calibrateSweepNoise, sweepOneCard } from '../scripts/outcome-sweep/sweepDriver.js';
import type { SweepCard } from '../scripts/outcome-sweep/sweepBoard.js';

const cards = JSON.parse(fs.readFileSync('D:/tmp/mtgpatch/outcome-sweep/full_1230d/cards.json', 'utf8'));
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

let index = 1100000;
async function run(card: SweepCard) {
  const result = await sweepOneCard(card, { index: ++index, timeoutMs: 20000 });
  return { result, info: JSON.stringify({ class: result.class, telemetry: result.telemetry, phases: result.phases.map((p) => ({ phase: p.phase, class: p.class, detail: p.detail, changes: p.changes, notes: p.notes })) }) };
}

describe('outcome sweep AM-110 follow-ups', () => {
  it('does not count a skipped turn-face-up step as ok (Skirk Alarmist)', async () => {
    const { result, info } = await run(cardByName('Skirk Alarmist'));
    expect(result.telemetry.some((line) => /turn_face_up/.test(line) && /face[- ](?:up|down)/i.test(line)), info).toBe(true);
    expect(result.class, info).not.toBe('ok');
    const activate = result.phases.find((p) => p.phase === 'activate');
    expect(activate?.class, info).not.toBe('ok');
  }, 60000);

  it.each(['Moonmist', 'Waxing Moon'])('still counts %s ok when only a transform step is reported as turn_face_up', async (name) => {
    const { result, info } = await run(cardByName(name));
    expect(result.class, info).toBe('ok');
  }, 60000);

  it.each([
    ['Blood Age General', 'activate'],

  ])('%s (%s) is observable once its oracle-pattern situation is seeded', async (name, kind) => {
    const { result, info } = await run(cardByName(name));
    expect(result.class, info).toBe('ok');
    expect(result.phases.some((p) => p.phase === kind && p.class === 'ok' && p.changes.length > 0), info).toBe(true);
  }, 60000);

  it('Starlit Sanctum gets Cleric sacrifice fodder, but its second sacrifice ability is still rejected', async () => {
    // Seeded: an extra Cleric is added for sacrifice-a-Cleric costs. The first sacrifice ability gains life,
    // but the second one is still rejected with INSUFFICIENT_SACRIFICE_TARGETS, so this stays an engine-bug candidate.
    const { result, info } = await run(cardByName('Starlit Sanctum'));
    expect(result.phases.some((p) => p.notes.includes('am109_seeded:sacrifice_subtype:cleric')), info).toBe(true);
    expect(result.phases.some((p) => p.phase === 'activate' && p.class === 'ok' && p.changes.some((ch) => ch.startsWith('life:p1'))), info).toBe(true);
    expect(result.phases.some((p) => p.detail === 'rejected:INSUFFICIENT_SACRIFICE_TARGETS'), info).toBe(true);
  }, 60000);

  it('renamed Blood Age General follows the same attacking-subtype seed', async () => {
    const original = cardByName('Blood Age General');
    const card: SweepCard = { ...original, name: 'Sweep Renamed Fixture', oracle_text: String(original.oracle_text || '') };
    const { result, info } = await run(card);
    expect(result.class, info).toBe('ok');
  }, 60000);

  it.each(['Hecatomb', 'Bull Elephant', 'Mold Demon', 'War Elemental', 'Rathi Dragon', 'Volrath the Fallen', 'Deadly Grub', 'Lost Auramancers', 'Chronozoa', 'Command Tower'])(
    '%s remains a reported failure',
    async (name) => {
      const { result, info } = await run(cardByName(name));
      expect(result.class, info).not.toBe('ok');
      expect(result.class, info).not.toBe('skipped');
    },
    60000,
  );
});

