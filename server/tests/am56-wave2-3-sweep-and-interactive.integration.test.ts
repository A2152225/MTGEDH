import { beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import { initDb } from '../src/db/index.js';
import { sweepOneCard } from '../scripts/outcome-sweep/sweepDriver.js';

const CARDS_BY_NAME = new Map<string, any>();

function loadCard(name: string): any {
  const cached = CARDS_BY_NAME.get(name);
  if (cached) return cached;
  const raw = JSON.parse(
    fs.readFileSync('D:/tmp/mtgpatch/outcome-sweep/am55_final_51/cards.json', 'utf8'),
  );
  for (const c of raw) CARDS_BY_NAME.set(c.name, c);
  const found = CARDS_BY_NAME.get(name);
  if (!found) throw new Error('Card not found in am55_final_51/cards.json: ' + name);
  return found;
}

describe('AM-56 Waves 2 & 3: generic APNAP keep-choice sweeps and interactive player_choice prompts', () => {
  beforeAll(() => {
    initDb();
  });

  const targetNames = [
    'Destined Confrontation',
    'Slaughter the Strong',
    'Tragic Arrogance',
    'Consuming Tide',
    "Urza's Sylex",
    'Worldpurge',
    'Planar Overlay',
    'Selective Obliteration',
    "Pain's Reward",
    'Plague of Vermin',
    'Portent of Calamity',
  ];

  for (let i = 0; i < targetNames.length; i++) {
    const name = targetNames[i];
    it(`${name} resolves cleanly without automation gap`, async () => {
      const card = loadCard(name);
      const res = await sweepOneCard(card, { index: 100 + i } as any);
      expect(res.class).toBe('ok');
      for (const phase of res.phases) {
        expect(phase.notes?.some((n) => n.startsWith('gap:'))).toBeFalsy();
      }
    });
  }
});
