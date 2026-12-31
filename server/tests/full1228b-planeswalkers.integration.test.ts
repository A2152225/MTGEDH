import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import { initOutcomeSweepHarness, installSweepConsoleCapture } from '../scripts/outcome-sweep/sweepHarness.js';
import { sweepOneCard } from '../scripts/outcome-sweep/sweepDriver.js';

const cards = JSON.parse(fs.readFileSync('D:/tmp/mtgpatch/outcome-sweep/full_1228b/cards.json', 'utf8'));

function cardByName(name: string) {
  const card = cards.find((entry: any) => entry.name === name);
  if (!card) throw new Error('missing card ' + name);
  return card;
}

async function sweep(name: string) {
  return sweepOneCard(cardByName(name), { index: 0, timeoutMs: 20000 });
}

function phaseText(result: any): string {
  return JSON.stringify(result.phases || []);
}

function activatePhases(result: any): any[] {
  return (result.phases || []).filter((phase: any) => phase.phase === 'activate');
}

beforeAll(async () => {
  process.env.SQLITE_FILE = ':memory:';
  installSweepConsoleCapture(false);
  await initOutcomeSweepHarness();
});

describe('full_1228b exposed planeswalkers', () => {
  beforeEach(() => {
    // Vitest defaults spell/trigger IR primary off; the outcome sweep runs production IR-primary.
    process.env.ORACLE_IR_SPELL_PRIMARY = '1';
    process.env.ORACLE_IR_TRIGGER_PRIMARY = '1';
  });

  it('quoted granted abilities before loyalty lines do not shift loyalty ability ids', async () => {
    for (const name of ['Tyvar Kell', 'Wrenn and Realmbreaker', 'Kaito, Bane of Nightmares', 'Jiang Yanggu, Wildcrafter']) {
      const result = await sweep(name);
      expect(result.class, name + ' ' + result.detail + ' ' + phaseText(result)).toBe('ok');
      const phases = activatePhases(result);
      expect(phases.some((phase: any) => phase.class === 'throw'), name + ' ' + phaseText(result)).toBe(false);
    }
    const tyvar = activatePhases(await sweep('Tyvar Kell'));
    const tyvarZero = tyvar.find((phase: any) => /^0:/.test(String(phase.text || '')));
    expect(JSON.stringify(tyvarZero?.changes || []), phaseText({ phases: tyvar })).toContain('perm:+Elf Warrior');
    const tyvarUlt = tyvar.find((phase: any) => /^[\u2212-]6:/.test(String(phase.text || '')));
    expect(tyvarUlt?.class, JSON.stringify(tyvarUlt)).toBe('ok');
    expect(JSON.stringify(tyvarUlt?.weak || []), JSON.stringify(tyvarUlt)).toContain('emblems');

    const wrenn = activatePhases(await sweep('Wrenn and Realmbreaker'));
    const wrennMinus = wrenn.find((phase: any) => /^[\u2212-]2:/.test(String(phase.text || '')));
    expect(JSON.stringify(wrennMinus?.prompts || []) + JSON.stringify(wrennMinus?.changes || []), JSON.stringify(wrennMinus)).toMatch(/mill|graveyard|library/);
    const wrennUlt = wrenn.find((phase: any) => /^[\u2212-]7:/.test(String(phase.text || '')));
    expect(wrennUlt?.class, JSON.stringify(wrennUlt)).toBe('ok');

    const kaito = activatePhases(await sweep('Kaito, Bane of Nightmares'));
    const kaitoPlus = kaito.find((phase: any) => /^\+1:/.test(String(phase.text || '')));
    expect(JSON.stringify(kaitoPlus?.weak || []) + JSON.stringify(kaitoPlus?.changes || []), JSON.stringify(kaitoPlus)).toContain('emblem');
  });

  it('divided loyalty damage chooses targets and deals damage', async () => {
    for (const name of ['Ral, Caller of Storms', 'Samut, the Tested']) {
      const result = await sweep(name);
      expect(result.class, name + ' ' + result.detail + ' ' + phaseText(result)).toBe('ok');
      const divided = activatePhases(result).find((phase: any) => /divided as you choose/.test(String(phase.text || '')));
      expect(divided?.class, name + ' ' + JSON.stringify(divided)).toBe('ok');
      expect(phaseText(result), name).not.toContain('unsupported_target');
    }
  });

  it('Domri +1 adds mana and records the riot rider without an automation gap', async () => {
    const result = await sweep('Domri, Chaos Bringer');
    expect(result.class, result.detail + ' ' + phaseText(result)).toBe('ok');
    const plus = activatePhases(result).find((phase: any) => /^\+1:/.test(String(phase.text || '')));
    expect(plus?.class, JSON.stringify(plus)).toBe('ok');
    expect(JSON.stringify(plus?.changes || []), JSON.stringify(plus)).toContain('mana:p1');
    expect(phaseText(result)).not.toContain('unsupported_condition_clause');
  });
});
