import { beforeEach, describe, expect, it, beforeAll } from 'vitest';
import fs from 'node:fs';
import { initOutcomeSweepHarness, installSweepConsoleCapture } from '../scripts/outcome-sweep/sweepHarness.js';
import { sweepOneCard } from '../scripts/outcome-sweep/sweepDriver.js';

const cards = JSON.parse(fs.readFileSync('D:/tmp/mtgpatch/outcome-sweep/full_1228/cards.json', 'utf8'));

function cardByName(name: string) {
  const card = cards.find((entry: any) => entry.name === name);
  if (!card) throw new Error('missing card ' + name);
  return card;
}

async function sweep(name: string) {
  return sweepOneCard(cardByName(name), { index: 0, timeoutMs: 20000 });
}

function gapText(result: any): string {
  return JSON.stringify(result.phases || []);
}

beforeAll(async () => {
  process.env.SQLITE_FILE = ':memory:';
  installSweepConsoleCapture(false);
  await initOutcomeSweepHarness();
});

describe('full_1228 regressions', () => {
  beforeEach(() => {
    // Vitest defaults spell/trigger IR primary off; the outcome sweep runs production IR-primary.
    process.env.ORACLE_IR_SPELL_PRIMARY = '1';
    process.env.ORACLE_IR_TRIGGER_PRIMARY = '1';
  });

  it('opponent-choice revealed/searched picks do not reject INVALID_SELECTION_COUNT', async () => {
    for (const name of ['Emergent Ultimatum', 'Murmurs from Beyond', 'Turtles Forever', 'Extrapolate the Impossible']) {
      const result = await sweep(name);
      expect(result.class, name + ' ' + result.detail + ' ' + gapText(result)).toBe('ok');
    }
  });

  it('optional change-target on a gained-control spell does not leave a player_choice_required gap', async () => {
    for (const name of ['Aethersnatch', 'Commandeer']) {
      const result = await sweep(name);
      expect(result.class, name + ' ' + result.detail + ' ' + gapText(result)).toBe('ok');
    }
  });

  it('Spry and Mighty resolves the chosen creatures power difference', async () => {
    const result = await sweep('Spry and Mighty');
    expect(result.class, result.detail + ' ' + gapText(result)).toBe('ok');
  });

  it('Cosmium Confluence does not gap animate when no Cave is available', async () => {
    const result = await sweep('Cosmium Confluence');
    expect(result.class, result.detail + ' ' + gapText(result)).toBe('ok');
  });

  it('Mr. House evaluates "you rolled 6 or higher" when the trigger happens', async () => {
    const original = Math.random;
    // Keep every roll at 6, but vary the value so token ids (which use Math.random) stay unique.
    let rollSeq = 0;
    Math.random = () => {
      rollSeq += 1;
      return 0.90 + ((rollSeq % 90) / 1000);
    };
    try {
      const result = await sweep('Mr. House, President and CEO');
      expect(result.class, result.detail + ' ' + gapText(result)).toBe('ok');
      const activate = (result.phases || []).find((phase: any) => phase.phase === 'activate');
      expect(JSON.stringify(activate?.notes || []), gapText(result)).not.toContain('unsupported_condition_clause');
      expect(JSON.stringify(activate?.changes || []), gapText(result)).toContain('perm:+Robot');
      expect(JSON.stringify(activate?.changes || []), gapText(result)).toContain('perm:+Treasure');
    } finally {
      Math.random = original;
    }
  });
});
