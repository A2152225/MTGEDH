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

let index = 1130000;
async function run(card: SweepCard) {
  const result = await sweepOneCard(card, { index: ++index, timeoutMs: 20000 });
  return { result, info: JSON.stringify({ class: result.class, detail: result.detail, phases: result.phases.map((p) => ({ phase: p.phase, class: p.class, detail: p.detail, changes: p.changes, notes: p.notes })) }) };
}
const notesOf = (result: any): string[] => result.phases.flatMap((p: any) => p.notes || []);

describe('outcome sweep AM-113 newly broken regressions', () => {
  it('unless you attacked: Bellowing Saddlebrute still loses life because the sweep does not seed the unless clause', async () => {
    const { result, info } = await run(cardByName('Bellowing Saddlebrute'));
    expect(result.class, info).toBe('ok');
    expect(notesOf(result).some((n) => n.startsWith('am109_seeded:attacked_this_turn')), info).toBe(false);
    expect(result.phases.some((p: any) => (p.changes || []).some((c: string) => /^life:p1 40->36/.test(c))), info).toBe(true);
  }, 60000);

  it.each(['Chart a Course', 'Kaito Shizuki'])('unless you attacked control: %s stays ok', async (name) => {
    const { result, info } = await run(cardByName(name));
    expect(result.class, info).toBe('ok');
  }, 60000);

  it('raid control: Storm Fleet Spy is still seeded as having attacked', async () => {
    const { result, info } = await run(cardByName('Storm Fleet Spy'));
    expect(result.class, info).toBe('ok');
    expect(notesOf(result).some((n) => n.startsWith('am109_seeded:attacked_this_turn')), info).toBe(true);
  }, 60000);

  it.each(["Necromancer's Familiar", 'Nihilistic Glee'])('hand-empty seed keeps a card to discard for a discard-cost ability: %s', async (name) => {
    const { result, info } = await run(cardByName(name));
    expect(result.class, info).toBe('ok');
    const discardAbility = result.phases.find((p: any) => p.phase === 'activate' && /discard a card:/i.test(String(p.text || '')));
    expect(discardAbility, info).toBeTruthy();
    expect(discardAbility?.class, info).toBe('ok');
  }, 60000);

  it('hellbent activation still gets an empty hand: Nihilistic Glee draws from its hellbent ability', async () => {
    const { result, info } = await run(cardByName('Nihilistic Glee'));
    const hellbent = result.phases.find((p: any) => p.phase === 'activate' && /no cards in hand/i.test(String(p.text || '')));
    expect(hellbent, info).toBeTruthy();
    expect(hellbent?.class, info).toBe('ok');
    expect((hellbent?.notes || []).some((n: string) => n.startsWith('am111_seeded:hand_empty')), info).toBe(true);
  }, 60000);

  it('hellbent spell: Demonfire resolves its uncounterable rider without an automation gap', async () => {
    const { result, info } = await run(cardByName('Demonfire'));
    expect(result.class, info).toBe('ok');
    expect(notesOf(result).some((n) => n.startsWith('am111_seeded:hand_empty')), info).toBe(true);
    expect(notesOf(result).some((n) => n === 'automation_gap_recorded'), info).toBe(false);
  }, 60000);

  it('delayed mana: Mana Sculpt counters and schedules its next-main-phase mana instead of failing the amount', async () => {
    const { result, info } = await run(cardByName('Mana Sculpt'));
    expect(result.class, info).toBe('ok');
    expect(notesOf(result).some((n) => n.startsWith('am109_seeded:control_subtype:wizard')), info).toBe(true);
    expect(result.phases.some((p: any) => (p.changes || []).some((c: string) => /graveyard \+1/.test(c))), info).toBe(true);
  }, 60000);

  it.each(['Mana Drain', 'Plasm Capture', 'Idle Thoughts', 'Lightning Bolt'])('control %s stays ok', async (name) => {
    const { result, info } = await run(cardByName(name));
    expect(result.class, info).toBe('ok');
  }, 60000);
});
