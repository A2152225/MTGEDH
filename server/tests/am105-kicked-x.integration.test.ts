import { calibrateSweepNoise, sweepOneCard } from '../scripts/outcome-sweep/sweepDriver.js';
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
  await calibrateSweepNoise();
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


const cards: SweepCard[] = [
  { name: 'Illuminate', mana_cost: '{X}{R}', cmc: 1, type_line: 'Sorcery', colors: ['R'],
    oracle_text: "Kicker {2}{R} and/or {3}{U}\nIlluminate deals X damage to target creature. If this spell was kicked with its {2}{R} kicker, it deals X damage to that creature's controller. If this spell was kicked with its {3}{U} kicker, you draw X cards." },
  { name: 'Banefire', mana_cost: '{X}{R}', cmc: 1, type_line: 'Sorcery', colors: ['R'],
    oracle_text: 'Banefire deals X damage to any target.' },
];
const full = (name: string): SweepCard => cards.find(c => c.name === name)!;
const giant: Driver = (_t, step) => step.type === 'target_selection' ? ['perm_p2_bf_creature'] : undefined;
const damage = (r: any) => Number(r.perm('perm_p2_bf_creature')?.damage ?? r.perm('perm_p2_bf_creature')?.markedDamage ?? 0);

describe('X on kicked casts', () => {
  it('sweep asks for X and kicks Illuminate', async () => {
    const r: any = await sweepOneCard(full('Illuminate'), { index: 10501 });
    expect(r.class).toBe('ok');
    const cast = r.phases.find((p: any) => p.phase === 'cast');
    expect(cast.castPrompts).toContain('x_value_selection');
    expect(cast.changes.some((c: string) => c.startsWith('perm:'))).toBe(true);
  });

  it('requestCastSpell honours an announced X on a kicked spell', async () => {
    const r = await runCast(full('Illuminate'), { kicked: true, extra: { xValue: 2 }, answer: giant });
    expect(r.errors).toEqual([]);
    expect(r.prompts.map(p => p.type)).not.toContain('x_value_selection');
    expect(r.prompts.map(p => p.type)).toContain('target_selection');
    expect(damage(r)).toBe(2);
  });

  it('requestCastSpell honours an announced zero X', async () => {
    const r = await runCast(full('Banefire'), { extra: { xValue: 0 }, answer: (_t, s) => s.type === 'target_selection' ? ['p2'] : undefined });
    expect(r.prompts.map(p => p.type)).not.toContain('x_value_selection');
    expect(r.player('p2').life).toBe(40);
    expect(r.player('p1').graveyard.some((c: any) => c.name === 'Banefire')).toBe(true);
  });

  for (const value of [-1, 1.5, '2']) {
    it('invalid announced X ' + JSON.stringify(value) + ' still prompts for X', async () => {
      const r = await runCast(full('Illuminate'), { kicked: true, extra: { xValue: value }, x: 2, answer: giant });
      expect(r.prompts.map(p => p.type)).toContain('x_value_selection');
      expect(damage(r)).toBe(2);
    });
  }

  it('interactive unkicked Illuminate still asks for X', async () => {
    const r = await runCast(full('Illuminate'), { x: 2, answer: giant });
    expect(r.prompts.map(p => p.type)).toContain('x_value_selection');
    expect(damage(r)).toBe(2);
    expect(r.player('p2').life).toBe(40);
  });

  it('a kicked X spell that deals zero damage remains unobserved by the sweep', async () => {
    const r: any = await sweepOneCard({ name: 'Control Empty X', mana_cost: '{X}{R}', cmc: 1, type_line: 'Sorcery', colors: ['R'],
      oracle_text: 'Kicker {R}\nControl Empty X deals 0 damage to target creature. If this spell was kicked, Control Empty X deals 0 damage to that creature.' }, { index: 10502 });
    expect(r.class).not.toBe('ok');
  });
});
