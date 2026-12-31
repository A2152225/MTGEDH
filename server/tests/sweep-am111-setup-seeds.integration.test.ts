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

let index = 1110000;
async function run(card: SweepCard) {
  const result = await sweepOneCard(card, { index: ++index, timeoutMs: 20000 });
  return { result, info: JSON.stringify({ class: result.class, telemetry: result.telemetry, phases: result.phases.map((p) => ({ phase: p.phase, class: p.class, detail: p.detail, changes: p.changes, notes: p.notes })) }) };
}
const notesOf = (result: any): string[] => result.phases.flatMap((p: any) => p.notes || []);

describe('outcome sweep AM-111 setup seeds', () => {
  it.each(['Seraphic Steed', 'Unswerving Sloth'])('saddle: %s can saddle once enough power is available', async (name) => {
    const { result, info } = await run(cardByName(name));
    expect(result.class, info).toBe('ok');
    expect(notesOf(result).some((n) => n.startsWith('am111_seeded:saddle_power:')), info).toBe(true);
  }, 60000);

  it.each(['Kavaron, Memorial World', 'Evendo, Waking Haven', 'Uthros, Titanic Godcore', 'Hearthhull, the Worldseed', 'Transwarp Hub'])('station threshold: %s activates once it has enough charge counters', async (name) => {
    const { result, info } = await run(cardByName(name));
    expect(result.class, info).toBe('ok');
    expect(notesOf(result).some((n) => n.startsWith('am111_seeded:station_charge:')), info).toBe(true);
  }, 60000);

  it.each(['Idle Thoughts', 'Bloodhall Priest'])('hand size: %s works with no cards in hand', async (name) => {
    const { result, info } = await run(cardByName(name));
    expect(result.class, info).toBe('ok');
    expect(notesOf(result).some((n) => n.startsWith('am111_seeded:hand_empty')), info).toBe(true);
  }, 60000);

  it('hand size: Teachings of the Archaics works when an opponent has more cards in hand', async () => {
    const name = 'Teachings of the Archaics';
    const { result, info } = await run(cardByName(name));
    expect(result.class, info).toBe('ok');
    expect(notesOf(result).some((n) => n.startsWith('am111_seeded:opponent_more_cards_in_hand')), info).toBe(true);
  }, 60000);

  it('hand size: Balance of Power gets the opponent-hand seed but still draws nothing (engine-bug candidate)', async () => {
    // Seeded: the opponent has more cards in hand than you. The spell still does nothing, so this stays an engine-bug candidate.
    const { result, info } = await run(cardByName('Balance of Power'));
    expect(notesOf(result).some((n) => n.startsWith('am111_seeded:opponent_more_cards_in_hand')), info).toBe(true);
    expect(result.class, info).toBe('noop');
  }, 60000);

  it('chosen type: Dawn-Blessed Pennant gets its chosen type, but the return is still a player-choice gap', async () => {
    const { result, info } = await run(cardByName('Dawn-Blessed Pennant'));
    expect(notesOf(result).some((n) => n.startsWith('am111_seeded:chosen_type:')), info).toBe(true);
    expect(result.class, info).toBe('noop');
    expect(notesOf(result).some((n) => n.includes('player_choice_required')), info).toBe(true);
  }, 60000);

  it('cast-only timing: Mirror Match copies creatures attacking you during declare blockers', async () => {
    const { result, info } = await run(cardByName('Mirror Match'));
    expect(notesOf(result).some((n) => n.startsWith('am111_seeded:cast_only:')), info).toBe(true);
    expect(result.class, info).toBe('ok');
  }, 60000);

  it('renamed Seraphic Steed follows the same saddle seed', async () => {
    const original = cardByName('Seraphic Steed');
    const card: SweepCard = { ...original, name: 'Sweep Renamed Mount' };
    const { result, info } = await run(card);
    expect(result.class, info).toBe('ok');
  }, 60000);

  it.each([
    ['Brightfield Mustang', 'ok'],
    ['Galvanizing Sawship', 'ok'],
    ['Guidelight Matrix', 'ok'],
    ['Inner Fire', 'noop'],
    ['Icon of Ancestry', 'ok'],
    ['Lightning Bolt', 'ok'],
  ])('control %s stays %s', async (name, cls) => {
    const { result, info } = await run(cardByName(name));
    expect(result.class, info).toBe(cls);
    if (name !== 'Galvanizing Sawship' && name !== 'Icon of Ancestry') expect(notesOf(result).some((n) => n.startsWith('am111_seeded:')), info).toBe(false);
  }, 60000);
});
