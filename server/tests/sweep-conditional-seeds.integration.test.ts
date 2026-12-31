import { beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import { closeSweepTable, initOutcomeSweepHarness, installSweepConsoleCapture, openSweepTable, pendingSweepSteps } from '../scripts/outcome-sweep/sweepHarness.js';
import { answerSweepStep } from '../scripts/outcome-sweep/sweepResponder.js';
import { seedRoomForText } from '../scripts/outcome-sweep/sweepConditionalBoardSeeds.js';
import { calibrateSweepNoise, sweepOneCard } from '../scripts/outcome-sweep/sweepDriver.js';
import { games } from '../src/socket/socket.js';

const cards = JSON.parse(fs.readFileSync('D:/tmp/mtgpatch/outcome-sweep/full_1228b/cards.json', 'utf8'));

function cardByName(name: string) {
  const card = cards.find((entry: any) => entry.name === name);
  if (!card) throw new Error('missing card ' + name);
  return card;
}

let index = 800800;
/** Runs the real sweep and retains the game only to inspect the final state after the sweep closes it. */
async function sweep(name: string) {
  const current = ++index;
  const gameId = 'outcome_sweep_' + current;
  let retained: any;
  const originalSet = games.set;
  games.set = function (key: any, value: any) {
    if (String(key) === gameId) retained = value;
    return originalSet.call(this, key, value);
  } as typeof games.set;
  try {
    const result = await sweepOneCard(cardByName(name), { index: current, timeoutMs: 20000 });
    expect(retained, name + ' sweep game').toBeTruthy();
    return { result, state: retained.state, info: name + ' ' + result.detail + ' ' + JSON.stringify(result.phases) };
  } finally {
    games.set = originalSet;
  }
}

const isCardRoom = (card: any) => /\bRoom\b/.test(String(card?.type_line || ''));
const totalMana = (pool: any) => ['white', 'blue', 'black', 'red', 'green', 'colorless'].reduce((sum, color) => sum + Number(pool?.[color] || 0), 0);
const isRoom = (perm: any) => /Enchantment\s.*\bRoom\b/.test(String(perm?.card?.type_line || ''));
const allNotes = (result: any): string[] => (result.phases || []).flatMap((p: any) => p.notes || []);
const seedNotes = (result: any) => allNotes(result).filter((note) => /^(room_seeded|artifact_mv_seeded)(:|$)/.test(note));

beforeAll(async () => {
  process.env.SQLITE_FILE = ':memory:';
  installSweepConsoleCapture(false);
  await initOutcomeSweepHarness();
  await calibrateSweepNoise();
});

describe('outcome sweep conditional board seeds', () => {
  it('Marina Vendrell locks or unlocks a door of a real Room seeded for the acting player', async () => {
    const { result, state, info } = await sweep('Marina Vendrell');
    const activation = result.phases.find((p) => p.phase === 'activate');
    expect(activation?.class, info).toBe('ok');
    expect(activation?.notes.some((note) => note.startsWith('room_seeded:')), info).toBe(true);
    const rooms = state.battlefield.filter(isRoom);
    expect(rooms.length, info).toBe(1);
    const room = rooms[0];
    expect(room.controller, info).toBe('p1');
    expect(room.owner, info).toBe('p1');
    const printed = cardByName(room.card.name);
    expect(printed.card_faces.length, info).toBe(2);
    expect(room.card.card_faces.map((face: any) => face.name), info).toEqual(printed.card_faces.map((face: any) => face.name));
    expect(Array.isArray(room.unlockedDoors), info).toBe(true);
    expect([[], [0, 1]], info).toContainEqual(room.unlockedDoors);
    expect(activation?.castPrompts, info).toContain('target_selection');
  });

  it('Anthropede gets a Room before its enters trigger', async () => {
    const { result, state, info } = await sweep('Anthropede');
    const etb = result.phases.find((p) => p.phase === 'etb');
    expect(etb?.notes.some((note) => note.startsWith('room_seeded:')), info).toBe(true);
    expect(result.class, info).toBe('ok');
    const destroyed = (state.zones.p1.graveyard || []).filter((card: any) => /\bRoom\b/.test(String(card.type_line || '')));
    expect(state.battlefield.filter(isRoom).length, info).toBe(0);
    expect(destroyed.length, info).toBe(1);
    expect(state.zones.p1.hand.length, info).toBe(2);
  });

  it('Anthropede can pay mana instead of discarding, then destroys the Room', async () => {
    const gameId = 'am80_anthropede_pay_' + Date.now();
    const table: any = openSweepTable(gameId, cardByName('Anthropede'));
    try {
      seedRoomForText(table, 'target Room', 'p1');
      await table.handlers.p1.requestCastSpell({ gameId, cardId: 'sweep_source' });
      let paid = false;
      for (let i = 0; i < 30; i++) {
        await new Promise((resolve) => setTimeout(resolve, 5));
        const steps = pendingSweepSteps(gameId);
        if (steps.length) {
          const step: any = steps[0];
          if (step.reflexiveDiscardAlternativeManaCost) {
            const manaBefore = totalMana(table.game.state.manaPool.p1);
            expect(step.options.map((option: any) => option.id)).toEqual(['discard', 'pay', 'decline']);
            await table.handlers.p1.submitResolutionResponse({ gameId, stepId: String(step.id), selections: ['pay'], cancelled: false });
            expect(totalMana(table.game.state.manaPool.p1)).toBe(manaBefore - 2);
            paid = true;
          } else {
            await answerSweepStep(table, step, 1);
          }
        } else if ((table.game.state.stack || []).length) {
          await table.handlers[String(table.game.state.priority || 'p1')].passPriority({ gameId });
        } else {
          break;
        }
      }
      expect(paid).toBe(true);
      expect(table.game.state.battlefield.filter(isRoom)).toEqual([]);
      expect(table.game.state.zones.p1.graveyard.some(isCardRoom)).toBe(true);
      expect(table.game.state.zones.p1.hand.length).toBe(3);
    } finally {
      closeSweepTable(gameId);
    }
  });

  for (const name of ['Bosh, Iron Golem', 'Imskir Iron-Eater']) {
    it(name + ' sacrifices an artifact with positive mana value and deals that damage', async () => {
      const { result, state, info } = await sweep(name);
      const activation = result.phases.find((p) => p.phase === 'activate');
      expect(result.class, info).toBe('ok');
      expect(activation?.class, info).toBe('ok');
      expect(activation?.notes.some((note) => note.startsWith('artifact_mv_seeded:')), info).toBe(true);
      const artifacts = (state.zones.p1.graveyard || []).filter((card: any) =>
        /\bArtifact\b/.test(String(card.type_line || '')) && card.id !== 'p1_gy_3');
      expect(artifacts.length, info).toBe(1);
      const sacrificed = artifacts[0];
      expect(Number(sacrificed.cmc), info).toBeGreaterThanOrEqual(1);
      expect(state.battlefield.some((p: any) => p.id === 'perm_p1_bf_artifact'), info).toBe(true);
      expect(state.battlefield.some((p: any) => p.card?.id === 'sweep_source'), info).toBe(true);

      const walker = state.battlefield.find((p: any) => p.id === 'perm_p2_bf_walker');
      const loyaltyLoss = walker ? 5 - Number(walker.counters?.loyalty ?? walker.loyalty ?? 0) : 5;
      const damage = (state.battlefield as any[]).reduce((sum: number, p: any) => sum + Number(p.damage ?? p.markedDamage ?? 0), 0);
      const lifeLoss = Object.values(state.life || {}).reduce((sum: number, value: any) => sum + (40 - Number(value)), 0);
      // Other entry effects of these cards do not change opponent loyalty or mark damage.
      expect(loyaltyLoss + damage, info).toBeGreaterThan(0);
      expect(Math.max(loyaltyLoss, damage), info + ' life loss ' + lifeLoss).toBe(Number(sacrificed.cmc));
    });
  }

  it('leaves cards without either oracle pattern on the default board', async () => {
    for (const name of ['Lightning Bolt', 'Grizzly Bears', 'Bar the Gate', 'Optimistic Scavenger']) {
      const { result, state, info } = await sweep(name);
      expect(seedNotes(result), info).toEqual([]);
      expect(state.battlefield.filter(isRoom), info).toEqual([]);
      expect(state.battlefield.some((p: any) => p.id === 'perm_p1_bf_artifact'), info).toBe(true);
    }
  });
});
