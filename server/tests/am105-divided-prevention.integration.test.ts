import { beforeAll, describe, expect, it } from 'vitest';
import {
  closeSweepTable,
  initOutcomeSweepHarness,
  openSweepTable,
  pendingSweepSteps,
  sweepTick,
  type SweepTable,
} from '../scripts/outcome-sweep/sweepHarness.js';
import { SWEEP_P1, SWEEP_P2, SWEEP_SOURCE_CARD_ID, refillManaPool, type SweepCard } from '../scripts/outcome-sweep/sweepBoard.js';
import { answerSweepStep } from '../scripts/outcome-sweep/sweepResponder.js';

process.env.SQLITE_FILE = ':memory:';

beforeAll(async () => {
  await initOutcomeSweepHarness();
});

let seq = 0;
type Driver = (table: SweepTable, step: any, index: number) => any;
async function runCast(
  card: SweepCard,
  opts: {
    kicked?: boolean;
    setup?: (table: SweepTable) => void;
    answer?: Driver;
    entry?: 'requestCastSpell' | 'castSpellFromHand';
    extra?: Record<string, unknown>;
    x?: number;
  } = {},
) {
  const gameId = 'am105_' + (++seq);
  const table = openSweepTable(gameId, card);
  const prompts: any[] = [];
  try {
    const s = table.game.state;
    refillManaPool(s, SWEEP_P1);
    opts.setup?.(table);
    const entry = opts.entry || 'requestCastSpell';
    await table.handlers[SWEEP_P1][entry]({
      gameId,
      cardId: SWEEP_SOURCE_CARD_ID,
      ...(opts.kicked ? { alternateCostId: 'kicker', timesKicked: 1 } : {}),
      ...(opts.extra || {}),
    });
    let targets = 0;
    let finished = false;
    for (let i = 0; i < 100; i++) {
      await sweepTick();
      const pending = pendingSweepSteps(gameId);
      if (pending.length) {
        const step: any = pending[0];
        const index = step.type === 'target_selection' ? targets++ : -1;
        prompts.push({ ...step, validTargets: step.validTargets ? [...step.validTargets] : undefined, index });
        const chosen = opts.answer?.(table, step, index);
        if (chosen !== undefined) {
          await table.handlers[String(step.playerId)].submitResolutionResponse({
            gameId, stepId: String(step.id), selections: chosen, cancelled: false,
          });
          continue;
        }
        if (step.type === 'x_value_selection' && opts.x !== undefined) {
          await table.handlers[String(step.playerId)].submitResolutionResponse({
            gameId, stepId: String(step.id), selections: opts.x, cancelled: false,
          });
          continue;
        }
        await answerSweepStep(table, step, pending.length && prompts.filter(p => p.id === step.id).length || 1);
        continue;
      }
      if ((s.stack || []).length === 0) {
        await sweepTick();
        if ((s.stack || []).length === 0 && pendingSweepSteps(gameId).length === 0) { finished = true; break; }
        continue;
      }
      const holder = String(s.priority || SWEEP_P1);
      await (table.handlers[holder] || table.handlers[SWEEP_P1]).passPriority({ gameId });
    }
    const snap = JSON.parse(JSON.stringify({
      battlefield: s.battlefield || [],
      players: (s.players || []).map((p: any) => ({ id: p.id, life: p.life, hand: s.zones?.[p.id]?.hand || [], graveyard: s.zones?.[p.id]?.graveyard || [], exile: s.zones?.[p.id]?.exile || [] })),
      gaps: s.oracleAutomationGaps || [],
      prevention: s.damagePreventionEffects || [],
      errors: table.emitted.filter(e => e.event === 'error').map(e => e.payload),
    }));
    return {
      ...snap,
      finished,
      prompts,
      perm: (name: string) => snap.battlefield.find((p: any) => p.id === name || p.card?.name === name),
      player: (id: string) => snap.players.find((p: any) => p.id === id),
    };
  } finally {
    closeSweepTable(gameId);
  }
}


const pollen: SweepCard = { name: 'Pollen Remedy', mana_cost: '{W}', cmc: 1, type_line: 'Instant', colors: ['W'],
  oracle_text: 'Kicker—Sacrifice a land.\nPrevent the next 3 damage that would be dealt this turn to any number of targets, divided as you choose. If this spell was kicked, prevent the next 6 damage this way instead.' };
const remedy: SweepCard = { name: 'Remedy', mana_cost: '{1}{W}', cmc: 2, type_line: 'Instant', colors: ['W'],
  oracle_text: 'Prevent the next 5 damage that would be dealt this turn to any number of targets, divided as you choose.' };

describe('Divided damage prevention spells', () => {
  it.each([false, true])('Pollen Remedy kicked=%s lets the caster choose a single recipient', async (kicked) => {
    const r = await runCast(pollen, { kicked, answer: (_t, s) => s.type === 'target_selection' ? ['perm_p1_bf_creature'] : undefined });
    expect(r.prompts.some((p: any) => p.type === 'target_selection')).toBe(true);
    expect(r.prevention.map((e: any) => [e.targetPlayerId || e.targetPermanentId, e.remainingAmount])).toEqual([['perm_p1_bf_creature', kicked ? 6 : 3]]);
    expect(r.errors).toEqual([]);
    expect(r.gaps).toEqual([]);
    expect(r.finished).toBe(true);
  });

  it('Pollen Remedy can choose no recipients', async () => {
    const r = await runCast(pollen, { answer: (_t, s) => s.type === 'target_selection' ? [] : undefined });
    expect(r.prompts.some((p: any) => p.type === 'target_selection')).toBe(true);
    expect(r.prevention).toEqual([]);
    expect(r.errors).toEqual([]);
    expect(r.gaps).toEqual([]);
    expect(r.finished).toBe(true);
  });

  it('kicked Pollen Remedy asks how to divide all 6 among multiple recipients', async () => {
    let division: any;
    const r = await runCast(pollen, { kicked: true, answer: (_t, s) => {
      if (s.type === 'target_selection') return ['p1', 'perm_p1_bf_creature'];
      if (s.type === 'damage_division') division = { total: s.totalAmount, cancellable: s.cancellable };
      return undefined;
    } });
    expect(division?.total).toBe(6);
    const shields = r.prevention.map((e: any) => [e.targetPlayerId || e.targetPermanentId, e.remainingAmount]);
    expect(shields.map((s: any) => s[0]).sort()).toEqual(['p1', 'perm_p1_bf_creature']);
    expect(shields.reduce((n: number, s: any) => n + s[1], 0)).toBe(6);
    expect(r.errors).toEqual([]);
    expect(r.gaps).toEqual([]);
    expect(r.finished).toBe(true);
  });

  it('Remedy prevents only the announced 5 damage for its chosen player', async () => {
    const r = await runCast(remedy, { answer: (_t, s) => s.type === 'target_selection' ? ['p1'] : undefined });
    expect(r.prevention.map((e: any) => [e.targetPlayerId || e.targetPermanentId, e.remainingAmount])).toEqual([['p1', 5]]);
    expect(r.errors).toEqual([]);
    expect(r.gaps).toEqual([]);
  });
});
