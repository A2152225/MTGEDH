import { beforeAll, describe, expect, it } from 'vitest';

process.env.SQLITE_FILE = ':memory:';
process.env.MTGEDH_SKIP_HOOK_FAILURE_CHECK = '1';

import { initOutcomeSweepHarness } from '../scripts/outcome-sweep/sweepHarness.js';
import { calibrateSweepNoise, sweepOneCard } from '../scripts/outcome-sweep/sweepDriver.js';
import type { SweepCard } from '../scripts/outcome-sweep/sweepBoard.js';
import { kickerCastOption } from '../scripts/outcome-sweep/sweepKickerCastOption.js';

beforeAll(async () => {
  process.env.SQLITE_FILE = ':memory:';
  await initOutcomeSweepHarness();
  await calibrateSweepNoise();
});

function permanent(name: string, oracle_text: string, type_line = 'Creature — Bird'): SweepCard {
  return {
    name, oracle_text, type_line, mana_cost: '{1}', cmc: 1, colors: [], layout: 'normal',
    ...(/Creature/.test(type_line) ? { power: '2', toughness: '2' } : {}),
    keywords: ['Kicker'],
  };
}

const kangee: SweepCard = {
  name: 'Kangee, Aerie Keeper', mana_cost: '{2}{W}{U}', cmc: 4, type_line: 'Legendary Creature — Bird Wizard',
  power: '2', toughness: '2', colors: ['U', 'W'], keywords: ['Kicker', 'Flying'], layout: 'normal',
  oracle_text: 'Kicker {X}{2} (You may pay an additional {X}{2} as you cast this spell.)\nFlying\nWhen Kangee enters, if it was kicked, put X feather counters on it.\nOther Bird creatures get +1/+1 for each feather counter on Kangee.',
};
const scorch: SweepCard = {
  name: 'Scorch Rider', mana_cost: '{3}{R}', cmc: 4, type_line: 'Creature — Human Warrior',
  power: '4', toughness: '3', colors: ['R'], keywords: ['Kicker'], layout: 'normal',
  oracle_text: 'Kicker {1}{R} (You may pay an additional {1}{R} as you cast this spell.)\nWhen this creature enters, if it was kicked, it gains haste until end of turn.',
};
const yavimaya: SweepCard = {
  name: 'Yavimaya Iconoclast', mana_cost: '{1}{G}', cmc: 2, type_line: 'Creature — Elf',
  power: '3', toughness: '2', colors: ['G'], keywords: ['Kicker', 'Trample'], layout: 'normal',
  oracle_text: 'Kicker {R} (You may pay an additional {R} as you cast this spell.)\nTrample\nWhen this creature enters, if it was kicked, it gets +1/+1 and gains haste until end of turn.',
};

let index = 1040000;
async function run(card: SweepCard) {
  const result = await sweepOneCard(structuredClone(card), { index: ++index, timeoutMs: 20000 });
  return { result, info: JSON.stringify(result.phases.map((p) => ({ phase: p.phase, class: p.class, detail: p.detail, changes: p.changes, weak: p.weak, notes: p.notes }))) };
}

describe('outcome sweep kicked permanent entry effects', () => {
  it.each<[string, SweepCard, RegExp]>([
    ['Kangee, Aerie Keeper', kangee, /counters:feather=1/],
    ['Scorch Rider', scorch, /Scorch Rider.*haste/],
    ['Yavimaya Iconoclast', yavimaya, /Yavimaya Iconoclast.*(?:power|toughness|haste)/],
    ['renamed haste creature', { ...scorch, name: 'Generic Kicked Runner' }, /Generic Kicked Runner.*haste/],
    ['self pump', permanent('Generic Kicked Giant', 'Kicker {1}\nWhen this creature enters, if it was kicked, this creature gets +2/+2 until end of turn.'), /Generic Kicked Giant.*power/],
    ['multikicker X creature', permanent('Generic Variable Flyer', 'Multikicker {X}\nWhen this creature enters, if it was kicked, put X +1/+1 counters on it.'), /counters:\+1\/\+1=1/],
    ['X kicker artifact', permanent('Generic Variable Artifact', 'Kicker {X}\nWhen this artifact enters, if it was kicked, put X charge counters on it.', 'Artifact'), /counters:charge=1/],
  ])('%s makes its kicked entry effect observable', async (_name, card, expected) => {
    const { result, info } = await run(card);
    expect(result.class, info).toBe('ok');
    const etb = result.phases.find((p) => p.phase === 'etb');
    expect(etb?.class, info).toBe('ok');
    expect(etb?.changes.join(' | '), info).toMatch(expected);
  }, 60000);

  it('announces a nonzero X for a kicked token maker', async () => {
    const card = permanent('Generic X Token Maker', 'Kicker {X}\nWhen this creature enters, if it was kicked, create X 1/1 green Saproling creature tokens.');
    const { result, info } = await run(card);
    expect(result.class, info).toBe('ok');
    expect(result.phases.find((p) => p.phase === 'etb')?.changes.join(' | '), info).toMatch(/Saproling/);
  }, 60000);

  it('adds X only for an X in the card\'s own kicker cost', () => {
    expect(kickerCastOption('Kicker {X}{2}')).toEqual({ timesKicked: 1, alternateCostId: 'kicker', xValue: 1 });
    expect(kickerCastOption('Multikicker {G}{X}')).toEqual({ timesKicked: 1, alternateCostId: 'kicker', xValue: 1 });
    expect(kickerCastOption('Kicker {W}\n{X}: Draw a card.')).toEqual({ timesKicked: 1, alternateCostId: 'kicker' });
    expect(kickerCastOption('Kicker {W} (X is not used.)\nWhen this creature enters, draw X cards, where X is the number of lands you control.')).toEqual({ timesKicked: 1, alternateCostId: 'kicker' });
    expect(kickerCastOption('Create a token with "Kicker {X}"')).toEqual({});
    expect(kickerCastOption('Flying')).toEqual({});
  });

  it.each<[string, SweepCard]>([
    ['printed keywords only', permanent('Generic Printed Flyer', 'Kicker {1}\nFlying\nWhen this creature enters, if it was kicked and you control twenty or more artifacts, this creature gains flying until end of turn.')],
    ['unmet self-pump condition', permanent('Generic Unmet Pump', 'Kicker {1}\nWhen this creature enters, if it was kicked and you control twenty or more artifacts, this creature gets +2/+2 and gains vigilance until end of turn.')],
    ['unmet conditional draw', permanent('Generic Unmet Draw', 'Kicker {1}\nFlying\nWhen this creature enters, if it was kicked and you control twenty or more artifacts, draw a card.')],
    ['unquoted noncreature control', permanent('Generic Unmet Artifact', 'Kicker {1}\nWhen this artifact enters, if it was kicked and you control twenty or more artifacts, draw a card.', 'Artifact')],
    ['no kicker keyword', { ...permanent('Generic Conditional Creature', 'Flying\nWhen this creature enters, if it was kicked, this creature gains vigilance until end of turn.'), keywords: ['Flying'] }],
  ])('%s remains an entry noop', async (_name, card) => {
    const { result, info } = await run(card);
    const etb = result.phases.find((p) => p.phase === 'etb');
    expect(result.class, info).toBe('noop');
    expect(etb?.class, info).toBe('noop');
    expect(etb?.changes, info).toEqual([]);
  }, 60000);

  it('a fixed kicked creature still creates its token', async () => {
    const { result, info } = await run(permanent('Generic Fixed Kicker', 'Kicker {1}\nWhen this creature enters, if it was kicked, create a 1/1 white Soldier creature token.'));
    expect(result.class, info).toBe('ok');
    expect(result.phases.find((p) => p.phase === 'etb')?.changes.join(' | '), info).toMatch(/Soldier/);
  }, 60000);
});
