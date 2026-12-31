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

let index = 1010000;
async function run(card: SweepCard) {
  const result = await sweepOneCard(card, { index: ++index, timeoutMs: 20000 });
  return { result, info: JSON.stringify(result.phases.map((p) => ({ phase: p.phase, class: p.class, detail: p.detail, changes: p.changes, notes: p.notes }))) };
}

describe('outcome sweep turn-history and counter seeds', () => {
  it.each([
    [
      "Spock, Voice of Reason",
      "activate"
    ],
    [
      "Tainted Sigil",
      "activate"
    ],
    [
      "The Master of Lake-town",
      "death"
    ],
    [
      "Jar of Eyeballs",
      "activate"
    ],
    [
      "Torture Chamber",
      "activate"
    ],
    [
      "Geistflame Reservoir",
      "activate"
    ],
    [
      "Droning Bureaucrats",
      "activate"
    ],
    [
      "Simic Fluxmage",
      "activate"
    ],
    [
      "Cytoplast Root-Kin",
      "activate"
    ],
    [
      "Rikku, Resourceful Guardian",
      "activate"
    ]
  ])('%s (%s) is observable with seeded history or counters', async (name, kind) => {
    const { result, info } = await run(cardByName(name));
    expect(result.class, info).toBe('ok');
    expect(result.phases.some((p) => p.phase === kind && p.class === 'ok'), info).toBe(true);
  }, 60000);

  // The same oracle patterns under a different card name must behave the same way.
  it.each(['Spock, Voice of Reason', 'Tainted Sigil', 'The Master of Lake-town', 'Jar of Eyeballs', 'Droning Bureaucrats', 'Rikku, Resourceful Guardian'])(
    'renamed %s follows the same oracle-pattern seed',
    async (name) => {
      const original = cardByName(name);
      const card: SweepCard = {
        ...original,
        name: 'Sweep Renamed Fixture',
        oracle_text: String(original.oracle_text || '').split(name).join('Sweep Renamed Fixture'),
      };
      const { result, info } = await run(card);
      expect(result.class, info).toBe('ok');
    },
    60000,
  );

  it('seeds only the history or counters the text asks for, before any action', async () => {
    const { seedHistoryAndCounters } = await import('../scripts/outcome-sweep/sweepHistoryCounterSeeds.js');
    const empty = () => ({ game: { state: { battlefield: [] as any[], zones: { p1: { graveyard: [] as any[] }, p2: { graveyard: [] as any[] } } } as any } });
    const negative = empty();
    expect(seedHistoryAndCounters(negative, 'When this creature enters, sacrifice it unless an opponent was dealt damage this turn.')).toEqual([]);
    expect(seedHistoryAndCounters(negative, "If you haven't lost life this turn, draw a card.")).toEqual([]);
    expect(seedHistoryAndCounters(negative, 'Whenever you gain life this turn, each opponent loses that much life.')).toEqual([]);
    expect(seedHistoryAndCounters(negative, 'Draw a card.')).toEqual([]);

    const gained = empty();
    seedHistoryAndCounters(gained, 'Create X 2/2 creature tokens, where X is the amount of life you gained this turn.');
    expect(gained.game.state.lifeGainedThisTurn).toEqual({ p1: 3 });
    expect(gained.game.state.lifeLostThisTurn).toBeUndefined();

    const lost = empty();
    seedHistoryAndCounters(lost, 'When this creature enters, if an opponent lost life this turn, create a 1/1 black Bat creature token.');
    expect(lost.game.state.lifeLostThisTurn).toEqual({ p2: 3 });

    const removed = empty();
    seedHistoryAndCounters(removed, '{T}: Remove all charge counters from target artifact an opponent controls.');
    expect(removed.game.state.battlefield).toHaveLength(1);
    expect(removed.game.state.battlefield[0]).toMatchObject({ controller: 'p2', counters: { charge: 2 } });
  });

  it.each(["Hecatomb","Bull Elephant","Mold Demon","War Elemental","Rathi Dragon","Volrath the Fallen","Command Tower","Radiant Lotus","Myojin of Cryptic Dreams","Park Bleater","Rafter Demon","Cyclopean Tomb","Inner Fire","Aetherflux Reservoir","Selkie Hedge-Mage"])('%s remains a reported failure', async (name) => {
    const { result, info } = await run(cardByName(name));
    expect(result.class, info).not.toBe('ok');
    expect(result.class, info).not.toBe('skipped');
  }, 60000);
});
