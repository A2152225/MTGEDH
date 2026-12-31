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


const waste: SweepCard = { name: 'Waste Management', mana_cost: '{2}{B}', cmc: 3, type_line: 'Instant', colors: ['B'],
  oracle_text: "Kicker {3}{B}\nExile up to two target cards from a single graveyard. If this spell was kicked, instead exile target player's graveyard. Create a 2/2 black Rogue creature token for each creature card exiled this way." };
const ids = (cards: any[]) => cards.map((c: any) => String(c.id)).filter((id: string) => /^p[12]_gy_/.test(id)).sort();

describe('Kicked replacement exile of a player graveyard', () => {
  it.each(['p1', 'p2'])('kicked Waste Management exiles only chosen player %s graveyard', async (player) => {
    const r = await runCast(waste, { kicked: true, answer: (_t, s) => {
      if (s.type !== 'target_selection') return undefined;
      const valid = (s.validTargets || []).map((v: any) => v.id);
      return valid.includes(player) ? [player] : [];
    } });
    const targets = r.prompts.filter((p: any) => p.type === 'target_selection');
    expect(targets.length).toBe(1);
    expect(targets[0].validTargets.map((v: any) => v.id).sort()).toEqual(['p1', 'p2']);
    const other = player === 'p1' ? 'p2' : 'p1';
    expect(ids(r.player(player).graveyard)).toEqual([]);
    expect(ids(r.player(other).graveyard)).toEqual([0, 1, 2, 3].map(i => other + '_gy_' + i));
    expect(ids(r.player(player).exile)).toEqual([0, 1, 2, 3].map(i => player + '_gy_' + i));
    expect(r.battlefield.filter((p: any) => p.card?.name === 'Rogue').length).toBe(2);
    expect(r.errors).toEqual([]);
    expect(r.gaps).toEqual([]);
    expect(r.finished).toBe(true);
  });

  it('unkicked Waste Management exiles the chosen cards only', async () => {
    const r = await runCast(waste, { answer: (_t, s) => {
      if (s.type !== 'target_selection') return undefined;
      const valid = (s.validTargets || []).map((v: any) => v.id);
      return valid.includes('p2') ? ['p2'] : ['p2_gy_0', 'p2_gy_1'];
    } });
    expect(ids(r.player('p2').exile)).toEqual(['p2_gy_0', 'p2_gy_1']);
    expect(ids(r.player('p2').graveyard)).toEqual(['p2_gy_2', 'p2_gy_3']);
    expect(ids(r.player('p1').graveyard)).toEqual([0, 1, 2, 3].map(i => 'p1_gy_' + i));
    expect(r.battlefield.filter((p: any) => p.card?.name === 'Rogue').length).toBe(1);
    expect(r.errors).toEqual([]);
    expect(r.gaps).toEqual([]);
    expect(r.finished).toBe(true);
  });
});
