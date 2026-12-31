import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.SQLITE_FILE = ':memory:';
process.env.MTGEDH_SKIP_HOOK_FAILURE_CHECK = '1';

import { appendSweepResultLine } from '../scripts/outcome-sweep/sweepResultAppend.js';
import { diffSweepSnapshots, takeSweepSnapshot } from '../scripts/outcome-sweep/sweepSnapshot.js';
import { initOutcomeSweepHarness } from '../scripts/outcome-sweep/sweepHarness.js';
import { calibrateSweepNoise, sweepOneCard } from '../scripts/outcome-sweep/sweepDriver.js';
import type { SweepCard } from '../scripts/outcome-sweep/sweepBoard.js';
import { beforeAll } from 'vitest';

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

let index = 980000;
async function run(card: SweepCard) {
  const result = await sweepOneCard(card, { index: ++index, timeoutMs: 20000 });
  return { result, info: JSON.stringify(result.phases.map((p) => ({ phase: p.phase, class: p.class, detail: p.detail, changes: p.changes, notes: p.notes }))) };
}

function busyError(code: string) {
  return Object.assign(new Error(code + ': resource busy or locked'), { code });
}

describe('outcome sweep result append retry', () => {
  it('retries EBUSY / EPERM / EACCES and then appends the line once', () => {
    for (const code of ['EBUSY', 'EPERM', 'EACCES']) {
      let calls = 0;
      const written: string[] = [];
      const append = ((_file: any, data: any) => {
        calls += 1;
        if (calls <= 2) throw busyError(code);
        written.push(String(data));
      }) as typeof fs.appendFileSync;
      const retries = appendSweepResultLine('unused.jsonl', '{"a":1}\n', { append, delayMs: 1 });
      expect(calls, code).toBe(3);
      expect(retries, code).toBe(2);
      expect(written, code).toEqual(['{"a":1}\n']);
    }
  });

  it('does not retry other errors and gives up after the attempt limit', () => {
    let calls = 0;
    const enoent = ((_file: any) => { calls += 1; throw busyError('ENOENT'); }) as typeof fs.appendFileSync;
    expect(() => appendSweepResultLine('unused.jsonl', 'x', { append: enoent, delayMs: 1 })).toThrow(/ENOENT/);
    expect(calls).toBe(1);
    calls = 0;
    const busy = ((_file: any) => { calls += 1; throw busyError('EBUSY'); }) as typeof fs.appendFileSync;
    expect(() => appendSweepResultLine('unused.jsonl', 'x', { append: busy, delayMs: 1, attempts: 4 })).toThrow(/EBUSY/);
    expect(calls).toBe(4);
  });

  it('appends to a real file', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'am98-'));
    const file = path.join(dir, 'results.0.jsonl');
    appendSweepResultLine(file, 'one\n');
    appendSweepResultLine(file, 'two\n');
    expect(fs.readFileSync(file, 'utf8')).toBe('one\ntwo\n');
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

function game(library: string[], graveyard: string[], battlefield: any[]) {
  return {
    state: {
      players: [{ id: 'p1', life: 40 }, { id: 'p2', life: 40 }],
      life: { p1: 40, p2: 40 },
      zones: {
        p1: { hand: [], graveyard: graveyard.map((id) => ({ id })), library: library.map((id) => ({ id })), exile: [] },
        p2: { hand: [], graveyard: [], library: [], exile: [] },
      },
      battlefield,
    },
  };
}
const perm = (id: string, cardId: string) => ({ id, controller: 'p1', owner: 'p1', tapped: false, counters: {}, card: { id: cardId, name: cardId, type_line: 'Creature - Beast' } });

describe('outcome sweep library destination of the swept card', () => {
  it('counts the swept permanent moving from the battlefield to a library', () => {
    const before = takeSweepSnapshot(game(['top'], [], [perm('perm_src', 'sweep_source'), perm('perm_other', 'other')]));
    const after = takeSweepSnapshot(game(['sweep_source', 'top'], [], [perm('perm_other', 'other')]));
    const diff = diffSweepSnapshots(before, after, { ignoreCardIds: ['sweep_source'] });
    expect(diff.strong.some((change) => /library/.test(change)), JSON.stringify(diff)).toBe(true);
  });

  it('still ignores the swept card going to the graveyard or hand', () => {
    const before = takeSweepSnapshot(game(['top'], [], [perm('perm_src', 'sweep_source')]));
    const grave = takeSweepSnapshot(game(['top'], ['sweep_source'], []));
    expect(diffSweepSnapshots(before, grave, { ignoreCardIds: ['sweep_source'] }).strong).toEqual([]);
  });

  it('Nulltread Gargantuan is observed putting a creature on top of its library', async () => {
    const { result, info } = await run(cardByName('Nulltread Gargantuan'));
    expect(result.class, info).toBe('ok');
  }, 60000);

  it.each(['Hecatomb', 'Bull Elephant', 'Mold Demon', 'War Elemental', 'Rathi Dragon'])('%s stays a reported failure (leaves for the graveyard)', async (name) => {
    const { result, info } = await run(cardByName(name));
    expect(result.class, info).not.toBe('ok');
  }, 60000);
});

describe('outcome sweep untap, kicker and requirement seeds', () => {
  it.each([
    ['Horseshoe Crab', 'activate'],
    ['Grim Monolith', 'activate'],
    ['Crab Umbra', 'activate'],
    ['Fain, the Broker', 'activate'],
    ['Llanowar Druid', 'activate'],
    ['Vitalize', 'cast'],
    ['Blinkmoth Infusion', 'cast'],
  ].filter((row) => row.length === 2) as Array<[string, string]>)('%s untap is observable', async (name, kind) => {
    const { result, info } = await run(cardByName(name));
    expect(result.class, info).toBe('ok');
    expect(result.phases.some((p) => p.phase === kind && p.class === 'ok'), info).toBe(true);
  }, 60000);

  it.each(['Burst of Energy', 'Act of Heroism'])('%s untap targets a tapped permanent', async (name) => {
    const { result, info } = await run(cardByName(name));
    expect(result.class, info).toBe('ok');
  }, 60000);

  it.each(['Phyrexian Warhorse', 'Kor Aeronaut', 'Tolarian Emissary', 'Stormscape Battlemage', 'Skyclave Relic'])('%s is cast kicked', async (name) => {
    const { result, info } = await run(cardByName(name));
    expect(result.class, info).toBe('ok');
    const etb = result.phases.find((p) => p.phase === 'etb');
    expect(etb?.class, info).toBe('ok');
  }, 60000);

  it.each(['Gallant Strike', 'Pillar of Light', "Goryo's Vengeance", 'Cabal Inquisitor', "Bonders' Enclave", 'Skyshroud Condor'])('%s meets its target or condition requirement', async (name) => {
    const { result, info } = await run(cardByName(name));
    expect(result.class, info).toBe('ok');
  }, 60000);

  it('kicker option is chosen from oracle text only', async () => {
    const { kickerCastOption } = await import('../scripts/outcome-sweep/sweepKickerCastOption.js');
    expect(kickerCastOption('Kicker {W}\nWhen this creature enters, if it was kicked, draw a card.')).toEqual({ timesKicked: 1, alternateCostId: 'kicker' });
    expect(kickerCastOption('Multikicker {1}')).toEqual({ timesKicked: 1, alternateCostId: 'kicker' });
    expect(kickerCastOption('Flying\nWhen this creature enters, draw a card.')).toEqual({});
    expect(kickerCastOption('Create a token with "Kicker {R}"')).toEqual({});
  });

  it('self-untap detection uses the source name and respects {T} costs', async () => {
    const { abilityUntapsSource } = await import('../scripts/outcome-sweep/sweepUntapBoardSeeds.js');
    expect(abilityUntapsSource('{U}: Untap this creature.')).toBe(true);
    expect(abilityUntapsSource('{3}{B}: Untap Fain.', 'Fain, the Broker')).toBe(true);
    expect(abilityUntapsSource('{3}{B}: Untap Fain.', 'Other Card')).toBe(false);
    expect(abilityUntapsSource('{T}: Untap this creature.')).toBe(false);
    expect(abilityUntapsSource('{T}: Untap target creature.')).toBe(false);
  });

  it.each(['Hecatomb', 'Bull Elephant', 'Mold Demon', 'War Elemental', 'Volrath the Fallen', 'Rathi Dragon'])('%s remains a reported failure', async (name) => {
    const { result, info } = await run(cardByName(name));
    expect(result.class, info).not.toBe('ok');
  }, 60000);
});
