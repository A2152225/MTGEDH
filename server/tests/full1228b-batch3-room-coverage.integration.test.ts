import { beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import { closeSweepTable, initOutcomeSweepHarness, installSweepConsoleCapture, openSweepTable, pendingSweepSteps, sweepTick } from '../scripts/outcome-sweep/sweepHarness.js';
import { answerSweepStep } from '../scripts/outcome-sweep/sweepResponder.js';
import { seedRoomForText } from '../scripts/outcome-sweep/sweepConditionalBoardSeeds.js';
import { dealCombatDamage } from '../src/state/modules/turn.js';
import { calibrateSweepNoise, sweepOneCard } from '../scripts/outcome-sweep/sweepDriver.js';
import { games } from '../src/socket/socket.js';

const cards = JSON.parse(fs.readFileSync('D:/tmp/mtgpatch/outcome-sweep/full_1228b/cards.json', 'utf8'));
function cardByName(name: string): any {
  const card = cards.find((entry: any) => entry.name === name);
  if (!card) throw new Error('missing card ' + name);
  return structuredClone(card);
}

let index = 811000;
async function sweep(card: any) {
  const current = ++index;
  const gameId = 'outcome_sweep_' + current;
  let retained: any;
  const originalSet = games.set;
  games.set = function (key: any, value: any) {
    if (String(key) === gameId) retained = value;
    return originalSet.call(this, key, value);
  } as typeof games.set;
  try {
    const result = await sweepOneCard(card, { index: current, timeoutMs: 20000 });
    expect(retained, card.name + ' sweep game').toBeTruthy();
    return { result, state: retained.state, info: card.name + ' ' + result.detail + ' ' + JSON.stringify(result.phases) };
  } finally {
    games.set = originalSet;
  }
}

beforeAll(async () => {
  process.env.SQLITE_FILE = ':memory:';
  installSweepConsoleCapture(false);
  await initOutcomeSweepHarness();
  await calibrateSweepNoise();
});

describe('outcome sweep later Room abilities', () => {
  it('Keys to the House still tests its Room ability after its first ability sacrifices it', async () => {
    const { result, state, info } = await sweep(cardByName('Keys to the House'));
    const activations = result.phases.filter((p) => p.phase === 'activate');
    expect(activations, info).toHaveLength(2);
    expect(activations[0].class, info).toBe('ok');
    expect(activations[1].class, info).toBe('ok');
    expect(activations[1].notes.some((note) => note.startsWith('room_seeded:')), info).toBe(true);
    expect(activations[1].notes, info).toContain('source_replaced_for_room_ability');
    const room = state.battlefield.find((p: any) => /\bRoom\b/.test(String(p.card?.type_line || '')));
    expect(room, info).toBeTruthy();
    expect([[], [0, 1]], info).toContainEqual(room.unlockedDoors);
    const keys = (state.zones.p1.graveyard || []).filter((c: any) => c.id === 'sweep_source');
    expect(keys, info).toHaveLength(1);
  });

  it('does not replace a departed source for a later ability that does not target a Room', async () => {
    const card = cardByName('Keys to the House');
    card.oracle_text = String(card.oracle_text).split('\n')[0] + '\n{3}, {T}, Sacrifice this artifact: Draw a card.';
    if (Array.isArray(card.card_faces)) delete card.card_faces;
    const { result, info } = await sweep(card);
    const activations = result.phases.filter((p) => p.phase === 'activate');
    expect(activations[1]?.class, info).toBe('skipped');
    expect(activations[1]?.detail, info).toBe('source_left_battlefield');
  });

  it('Ghostly Keybearer deals combat damage and unlocks a locked door of a Room', async () => {
    const gameId = 'am81_keybearer_' + (++index);
    const card = cardByName('Ghostly Keybearer');
    const table: any = openSweepTable(gameId, card, { placeOnBattlefield: true });
    try {
      const state = table.game.state;
      seedRoomForText(table, String(card.oracle_text), 'p1');
      const source = state.battlefield.find((p: any) => p.card?.id === 'sweep_source');
      const room = state.battlefield.find((p: any) => String(p.card?.id || '').startsWith('sweep_seed_room_'));
      expect(room.unlockedDoors).toEqual([0]);
      source.attacking = 'p2';
      source.blockedBy = [];
      source.summoningSickness = false;
      state.turnPlayer = 'p1';
      state.activePlayer = 'p1';
      state.priority = 'p1';
      state.phase = 'combat';
      state.step = 'COMBAT_DAMAGE';
      dealCombatDamage(table.game);
      const prompts: string[] = [];
      for (let i = 0; i < 30; i++) {
        await sweepTick();
        const step: any = pendingSweepSteps(gameId)[0];
        if (step) {
          prompts.push(step.type);
          if (step.type === 'target_selection') {
            const valid = (step.validTargets || []).map((v: any) => String(v?.id ?? v));
            expect(valid).toEqual([room.id]);
            await table.handlers[step.playerId].submitResolutionResponse({ gameId, stepId: String(step.id), selections: [room.id], cancelled: false });
          } else {
            await answerSweepStep(table, step, 1);
          }
          continue;
        }
        const current = table.game.state;
        if ((current.stack || []).length) {
          await (table.handlers[String(current.priority || 'p1')] || table.handlers.p1).passPriority({ gameId });
          continue;
        }
        break;
      }
      const current = table.game.state;
      const info = JSON.stringify({ prompts, gaps: (current.oracleAutomationGaps || []).map((g: any) => g.message) });
      expect(current.life.p2, info).toBe(37);
      expect(prompts, info).toContain('target_selection');
      expect(current.battlefield.find((p: any) => p.id === room.id)?.unlockedDoors, info).toEqual([0, 1]);
    } finally {
      closeSweepTable(gameId);
    }
  });
});
