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


const savage: SweepCard = { name: 'Savage Offensive', mana_cost: '{1}{R}', cmc: 2, type_line: 'Sorcery', colors: ['R'],
  oracle_text: 'Kicker {G}\nCreatures you control gain first strike until end of turn. If this spell was kicked, they get +1/+1 until end of turn.' };
const orim: SweepCard = { name: "Orim's Touch", mana_cost: '{W}', cmc: 1, type_line: 'Instant', colors: ['W'],
  oracle_text: 'Kicker {1}\nPrevent the next 2 damage that would be dealt to any target this turn. If this spell was kicked, prevent the next 4 damage that would be dealt to that permanent or player this turn instead.' };
const wave: SweepCard = { name: 'Breaking Wave', mana_cost: '{2}{U}{U}', cmc: 4, type_line: 'Sorcery', colors: ['U'],
  oracle_text: 'Simultaneously untap all tapped creatures and tap all untapped creatures.' };

const clean = (r: any) => {
  expect(r.errors).toEqual([]);
  expect(r.gaps).toEqual([]);
  expect(r.finished).toBe(true);
};
function power(p: any): number {
  const mods = Array.isArray(p?.modifiers) ? p.modifiers : Array.isArray(p?.temporaryPTMods) ? p.temporaryPTMods : [];
  return mods.reduce((n: number, m: any) => n + Number(m?.power || 0), 0);
}

describe('Conditional spell follow-ups and simultaneous toggling', () => {
  it.each([false, true])('Savage Offensive kicked=%s affects only the caster creatures', async (kicked) => {
    const r = await runCast(savage, { kicked });
    const mine = r.perm('perm_p1_bf_creature');
    expect(power(mine)).toBe(kicked ? 1 : 0);
    expect(power(r.perm('perm_p1_bf_artifact'))).toBe(kicked ? 1 : 0);
    expect(power(r.perm('perm_p2_bf_creature'))).toBe(0);
    expect(JSON.stringify(mine).toLowerCase()).toContain('first strike');
    clean(r);
  });

  it.each([false, true])("Orim's Touch kicked=%s prevents only the appropriate amount", async (kicked) => {
    for (const id of ['p1', 'perm_p1_bf_creature']) {
      const r = await runCast(orim, { kicked, answer: (_t, s) => s.type === 'target_selection' ? [id] : undefined });
      expect(r.prevention.map((e: any) => [e.targetPlayerId || e.targetPermanentId, e.remainingAmount])).toEqual([[id, kicked ? 4 : 2]]);
      clean(r);
    }
  });

  it('Breaking Wave toggles both tapped and untapped creatures simultaneously', async () => {
    const r = await runCast(wave, { setup: t => {
      for (const p of t.game.state.battlefield as any[]) {
        if (['perm_p1_bf_creature', 'perm_p2_bf_creature', 'perm_p1_bf_land_0'].includes(p.id)) p.tapped = true;
      }
    } });
    expect(r.perm('perm_p1_bf_creature')?.tapped).toBe(false);
    expect(r.perm('perm_p2_bf_creature')?.tapped).toBe(false);
    expect(r.perm('perm_p1_bf_artifact')?.tapped).toBe(true);
    expect(r.perm('perm_p2_bf_artifact')?.tapped).toBe(true);
    expect(r.perm('perm_p1_bf_land_0')?.tapped).toBe(true);
    clean(r);
  });

  it('ordinary mass untap and mass tap remain unchanged', async () => {
    const untap: SweepCard = { name: 'Mass Untap Test', mana_cost: '{U}', cmc: 1, type_line: 'Sorcery', colors: ['U'], oracle_text: 'Untap all tapped creatures.' };
    const tap: SweepCard = { ...untap, name: 'Mass Tap Test', oracle_text: 'Tap all untapped creatures.' };
    const a = await runCast(untap, { setup: t => { (t.game.state.battlefield as any[]).find(p => p.id === 'perm_p1_bf_creature').tapped = true; } });
    expect(a.perm('perm_p1_bf_creature')?.tapped).toBe(false);
    expect(a.perm('perm_p2_bf_creature')?.tapped || false).toBe(false);
    const b = await runCast(tap);
    expect(b.perm('perm_p2_bf_creature')?.tapped).toBe(true);
  });
});
