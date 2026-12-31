import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import { initOutcomeSweepHarness, installSweepConsoleCapture } from '../scripts/outcome-sweep/sweepHarness.js';
import { calibrateSweepNoise, sweepOneCard } from '../scripts/outcome-sweep/sweepDriver.js';

const cards = JSON.parse(fs.readFileSync('D:/tmp/mtgpatch/outcome-sweep/full_1228b/cards.json', 'utf8'));

function cardByName(name: string) {
  const card = cards.find((entry: any) => entry.name === name);
  if (!card) throw new Error('missing card ' + name);
  return card;
}

async function sweep(name: string) {
  return sweepOneCard(cardByName(name), { index: 0, timeoutMs: 20000 });
}

function detailText(result: any): string {
  return JSON.stringify(result.phases || []);
}

beforeAll(async () => {
  process.env.SQLITE_FILE = ':memory:';
  installSweepConsoleCapture(false);
  await initOutcomeSweepHarness();
  await calibrateSweepNoise();
});

describe('full_1228b top noop buckets', () => {
  beforeEach(() => {
    process.env.ORACLE_IR_SPELL_PRIMARY = '1';
    process.env.ORACLE_IR_TRIGGER_PRIMARY = '1';
  });

  it('modal activated abilities preserve bullet modes and prompt MODAL_CHOICE before executing', async () => {
    for (const name of ['Bow of Nylea', 'Cankerbloom', 'Goblin Cratermaker', 'Insidious Fungus', 'Three Bowls of Porridge']) {
      const result = await sweep(name);
      expect(result.class, name + ' ' + result.detail + ' ' + detailText(result)).toBe('ok');
      const act = (result.phases || []).find((p: any) => p.phase === 'activate');
      expect(act?.prompts || [], name + ' ' + detailText(result)).toContain('mode_selection');
    }
  });

  it('support N ETB triggers prompt for up to N target creatures and place +1/+1 counters', async () => {
    for (const name of ['Gladehart Cavalry', 'Together Forever', 'Relief Captain']) {
      const result = await sweep(name);
      expect(result.class, name + ' ' + result.detail + ' ' + detailText(result)).toBe('ok');
      const etb = (result.phases || []).find((p: any) => p.phase === 'etb');
      expect(etb?.prompts || [], name + ' ' + detailText(result)).toContain('target_selection');
      expect((etb?.changes || []).some((c: string) => c.startsWith('perm:~')), name + ' ' + detailText(result)).toBe(true);
    }
  });

  it('compound "When this <type> enters and whenever <event>, <effect>" ETB triggers resolve cleanly', async () => {
    for (const name of ['March from the Black Gate', 'Mindless Conscription']) {
      const result = await sweep(name);
      expect(result.class, name + ' ' + result.detail + ' ' + detailText(result)).toBe('ok');
      const etb = (result.phases || []).find((p: any) => p.phase === 'etb');
      expect((etb?.changes || []).length, name + ' ' + detailText(result)).toBeGreaterThan(0);
    }
    const hoarder = await sweep("Hoarder's Overflow");
    const castPhase = (hoarder.phases || []).find((p: any) => p.phase === 'cast');
    expect((castPhase?.notes || []).join(','), detailText(hoarder)).toContain('"stash":1');
    const actPhase = (hoarder.phases || []).find((p: any) => p.phase === 'activate');
    expect(JSON.stringify(actPhase?.changes || []), detailText(hoarder)).toContain('zone:p1.library +0 -1');
  });

  it('special land storage-counter and animate abilities use the stack and resolve cleanly', async () => {
    for (const name of ['Saltcrusted Steppe', 'Calciform Pools', 'Dreadship Reef', 'Molten Slagheap', 'Fungal Reaches', 'Mutavault']) {
      const result = await sweep(name);
      expect(result.class, name + ' ' + result.detail + ' ' + detailText(result)).toBe('ok');
    }
  });
});
