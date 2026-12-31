import { beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';

process.env.SQLITE_FILE = ':memory:';

import { initOutcomeSweepHarness } from '../scripts/outcome-sweep/sweepHarness.js';
import { calibrateSweepNoise, sweepOneCard } from '../scripts/outcome-sweep/sweepDriver.js';
import { seedAm109ForText } from '../scripts/outcome-sweep/sweepAm109ConditionSeeds.js';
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

let index = 1090000;
async function run(card: SweepCard) {
  const result = await sweepOneCard(card, { index: ++index, timeoutMs: 20000 });
  return { result, info: JSON.stringify(result.phases.map((p) => ({ phase: p.phase, class: p.class, detail: p.detail, changes: p.changes, notes: p.notes }))) };
}

describe('outcome sweep full_1230d harness seeds', () => {
  it.each([
    // Raid / attacked this turn
    ['Storm Fleet Spy', 'etb'],
    ['Mardu Hordechief', 'etb'],
    ['Windbrisk Heights', 'activate'],
    // Morbid / creature died this turn
    ['Wakedancer', 'etb'],
    ['Morkrut Banshee', 'etb'],
    // Revolt
    ['Airdrop Aeronauts', 'etb'],
    ['Hidden Herbalists', 'etb'],
    // "if you control another <Subtype>" and "each other <Subtype> you control"
    ['Acclaimed Contender', 'etb'],
    ['Ghitu Journeymage', 'etb'],
    ["Thalia's Lieutenant", 'etb'],
    // "if you control two or more Gates"
    ['Sunspire Gatekeepers', 'etb'],
    // top of library checks
    ['Domri Rade', 'activate'],
    ['Scrying Sheets', 'activate'],
    ['Narset Transcendent', 'activate'],
    ['Iron Lad, Diverging Destiny', 'activate'],
    // counters the effect reads
    ['The Millennium Calendar', 'activate'],
    ['Time Bomb', 'activate'],
    ['Golden Urn', 'activate'],
    // tap-other costs
    ['Meria, Scholar of Antiquity', 'activate'],
    ['Kumena, Tyrant of Orazca', 'activate'],
    // missing targets
    ['Balduvian Conjurer', 'activate'],
    ['Guidelight Matrix', 'activate'],
    ['Zul Ashur, Lich Lord', 'activate'],
    ['Northern Paladin', 'activate'],
    ['Wallop', 'cast'],
    // Corrupted and Equipment conditions
    ['Vivisection Evangelist', 'etb'],
    ['Settlement Blacksmith', 'etb'],
  ])('%s (%s) is observable once its oracle-pattern situation is seeded', async (name, kind) => {
    const { result, info } = await run(cardByName(name));
    expect(result.class, info).toBe('ok');
    expect(result.phases.some((p) => p.phase === kind && p.class === 'ok'), info).toBe(true);
  }, 60000);

  it.each(['Storm Fleet Spy', 'Wakedancer', 'Airdrop Aeronauts', 'Acclaimed Contender', 'Domri Rade', 'Time Bomb', 'Kumena, Tyrant of Orazca', 'Balduvian Conjurer'])(
    'renamed %s follows the same oracle-pattern seed',
    async (name) => {
      const original = cardByName(name);
      const short = name.split(',')[0];
      const card: SweepCard = {
        ...original,
        name: 'Sweep Renamed Fixture',
        oracle_text: String(original.oracle_text || '').split(name).join('Sweep Renamed Fixture').split(short).join('Sweep Renamed Fixture'),
        ...(Array.isArray((original as any).card_faces)
          ? { card_faces: (original as any).card_faces.map((face: any) => ({ ...face, name: 'Sweep Renamed Fixture', oracle_text: String(face.oracle_text || '').split(short).join('Sweep Renamed Fixture') })) }
          : {}),
      };
      const { result, info } = await run(card);
      expect(result.class, info).toBe('ok');
    },
    60000,
  );

  it('seeds only what the oracle pattern asks for', () => {
    const empty = () => {
      const lib = [{ id: 'a', name: 'Plains', type_line: 'Basic Land \u2014 Plains' }, { id: 'b', name: 'Bear', type_line: 'Creature \u2014 Bear' }];
      return {
        game: {
          state: { players: [{ id: 'p1' }, { id: 'p2' }], battlefield: [] as any[], zones: { p1: { graveyard: [] as any[], library: lib }, p2: { graveyard: [] as any[] } } } as any,
          libraries: new Map([['p1', lib]]),
        },
      };
    };
    const plain = empty();
    expect(seedAm109ForText(plain, 'Draw a card.')).toEqual([]);
    expect(seedAm109ForText(plain, "Raid \u2014 When this creature enters, if you didn't attack this turn, sacrifice it.")).toEqual([]);
    expect(plain.game.state.creatureDiedThisTurn).toBeUndefined();

    const raid = empty();
    expect(seedAm109ForText(raid, 'Raid \u2014 When this creature enters, if you attacked this turn, draw a card.')).toContain('am109_seeded:attacked_this_turn:1');
    expect(raid.game.state.creatureDiedThisTurn).toBeUndefined();
    expect(raid.game.state.permanentLeftBattlefieldThisTurn).toBeUndefined();

    const morbid = empty();
    seedAm109ForText(morbid, 'Morbid \u2014 When this creature enters, if a creature died this turn, you gain 5 life.');
    expect(morbid.game.state.creatureDiedThisTurn).toBe(true);
    expect(morbid.game.state.creaturesAttackedThisTurn).toBeUndefined();

    const revolt = empty();
    seedAm109ForText(revolt, 'Revolt \u2014 When this creature enters, if a permanent left the battlefield under your control this turn, draw a card.');
    expect(revolt.game.state.permanentLeftBattlefieldThisTurn).toEqual({ p1: true });

    const knight = empty();
    seedAm109ForText(knight, 'When this creature enters, if you control another Knight, draw a card.');
    expect(knight.game.state.battlefield).toHaveLength(1);
    expect(knight.game.state.battlefield[0]).toMatchObject({ controller: 'p1', card: { type_line: 'Creature \u2014 Knight' } });

    const gates = empty();
    seedAm109ForText(gates, 'When this creature enters, if you control two or more Gates, you gain 7 life.');
    expect(gates.game.state.battlefield.filter((p: any) => /Gate/.test(p.card.type_line))).toHaveLength(2);

    const top = empty();
    seedAm109ForText(top, "Look at the top card of your library. If it's a creature card, you may reveal it and put it into your hand.");
    expect(/Creature/.test(top.game.libraries.get('p1')![0].type_line)).toBe(true);

    const tap = empty();
    seedAm109ForText(tap, 'Tap three untapped Merfolk you control: Draw a card.');
    expect(tap.game.state.battlefield.filter((p: any) => /Merfolk/.test(p.card.type_line) && p.controller === 'p1')).toHaveLength(3);

    const snow = empty();
    seedAm109ForText(snow, '{T}: Target snow land becomes a 2/2 creature until end of turn.');
    expect(snow.game.state.battlefield.some((p: any) => /Snow/.test(p.card.type_line))).toBe(true);

    const poison = empty();
    seedAm109ForText(poison, 'Corrupted \u2014 When this creature enters, if an opponent has three or more poison counters, destroy target creature an opponent controls.');
    expect(poison.game.state.players[1].poisonCounters).toBe(3);
    expect(poison.game.state.players[0].poisonCounters).toBeUndefined();
  });

  it.each(['Hecatomb', 'Bull Elephant', 'Mold Demon', 'War Elemental', 'Rathi Dragon', 'Volrath the Fallen', 'Command Tower', 'Radiant Lotus', 'Myojin of Cryptic Dreams', 'Park Bleater', 'Rafter Demon', 'Cyclopean Tomb', 'Inner Fire', 'Aetherflux Reservoir', 'Deadly Grub', 'Lost Auramancers', 'Chronozoa', 'Selkie Hedge-Mage', 'Supply Caravan', 'Vorel of the Hull Clade'])(
    '%s remains a reported failure',
    async (name) => {
      const { result, info } = await run(cardByName(name));
      expect(result.class, info).not.toBe('ok');
      expect(result.class, info).not.toBe('skipped');
    },
    60000,
  );
});

describe('outcome sweep full_1230d second-batch harness seeds', () => {
  it.each([
    ['Dogpile', 'cast'],
    ['Foul-Tongue Shriek', 'cast'],
    ['Jazal Goldmane', 'activate'],
    ['Evasive Maneuvers', 'cast'],
    ["Aang's Defense", 'cast'],
    ['Fry', 'cast'],
    ['Pure // Simple', 'cast'],
    ['On Thin Ice', 'cast'],
    ['Animate Wall', 'cast'],
    ['Sinister Waltz', 'cast'],
    ['Recoup', 'cast'],
    ['Sophia, Dogged Detective', 'activate'],
    ["Sphinx's Herald", 'activate'],
    ["Talara's Battalion", 'cast'],
    ['Dusk Urchins', 'death'],
    ['Vogar, Necropolis Tyrant', 'death'],
    ['Arctic Nishoba', 'death'],
    ['Kilnmouth Dragon', 'activate'],
    ['Canopy Crawler', 'activate'],
    ['Lost Isle Calling', 'activate'],
  ])('%s (%s) is observable once its oracle-pattern situation is seeded', async (name, kind) => {
    const { result, info } = await run(cardByName(name));
    expect(result.class, info).toBe('ok');
    expect(result.phases.some((p) => p.phase === kind && p.class === 'ok'), info).toBe(true);
    expect(result.phases.some((p) => p.notes.some((n) => n.startsWith('am109_seeded:'))), info).toBe(true);
  }, 60000);

  it.each(['Hecatomb', 'Bull Elephant', 'Mold Demon', 'War Elemental', 'Rathi Dragon', 'Volrath the Fallen', 'Deadly Grub', 'Savaen Elves', 'Nomad Mythmaker'])(
    '%s remains a reported failure',
    async (name) => {
      const { result, info } = await run(cardByName(name));
      expect(result.class, info).not.toBe('ok');
    },
    60000,
  );
});
