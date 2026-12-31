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

const merfolk: SweepCard = { name: 'Arctic Merfolk', mana_cost: '{1}{U}', cmc: 2, type_line: 'Creature — Merfolk', power: '1', toughness: '1', colors: ['U'],
  oracle_text: "Kicker—Return a creature you control to its owner's hand.\nIf this creature was kicked, it enters with a +1/+1 counter on it." };
const magma: SweepCard = { name: 'Magma Burst', mana_cost: '{3}{R}', cmc: 4, type_line: 'Instant', colors: ['R'],
  oracle_text: 'Kicker—Sacrifice two lands.\nMagma Burst deals 3 damage to any target. If this spell was kicked, it deals 3 damage to another target.' };
const pollen: SweepCard = { name: 'Pollen Remedy', mana_cost: '{W}', cmc: 1, type_line: 'Instant', colors: ['W'],
  oracle_text: 'Kicker—Sacrifice a land.\nPrevent the next 3 damage that would be dealt this turn to any number of targets, divided as you choose. If this spell was kicked, prevent the next 6 damage this way instead.' };

const lands = (r: any) => r.battlefield.filter((p: any) => p.controller === 'p1' && /Land/.test(String(p.card?.type_line || ''))).length;
const targets: Driver = (_t, step, index) => step.type === 'target_selection' && index >= 0 && index < 2 ? [index === 0 ? 'p1' : 'p2'] : undefined;

describe('Nonmana kicker costs', () => {
  it('kicked Arctic Merfolk returns a controlled creature through the automated responder and enters with a counter', async () => {
    const r = await runCast(merfolk, { kicked: true, entry: 'castSpellFromHand' });
    expect(r.errors).toEqual([]);
    expect(r.finished).toBe(true);
    expect(r.perm('Arctic Merfolk')?.counters?.['+1/+1']).toBe(1);
    const returned = r.player('p1').hand.filter((c: any) => ['p1_bf_creature', 'p1_bf_artifact', 'p1_bf_plus'].includes(c.id));
    expect(returned.length).toBe(1);
  });

  it('Arctic Merfolk cost prompt remains cancellable', async () => {
    let cancellable: any;
    await runCast(merfolk, { kicked: true, answer: (_t, step) => {
      if (step.type !== 'additional_cost_payment') return undefined;
      cancellable = { costOnly: step.costType, cancellable: step.cancellable, values: (step.availableTargets || []).map((v: any) => v.id) };
      return ['perm_p1_bf_creature'];
    } }).then(r => {
      expect(r.perm('perm_p1_bf_creature')).toBeUndefined();
    });
    expect(cancellable.costOnly).toBe('return');
    expect(cancellable.cancellable).not.toBe(false);
    expect(cancellable.values).not.toContain('perm_p2_bf_creature');
  });

  it('unkicked Arctic Merfolk returns nothing', async () => {
    const r = await runCast(merfolk);
    expect(r.perm('Arctic Merfolk')).toBeDefined();
    expect(Number(r.perm('Arctic Merfolk')?.counters?.['+1/+1'] || 0)).toBe(0);
    expect(r.perm('perm_p1_bf_creature')).toBeDefined();
  });

  it('kicked Magma Burst sacrifices the two lands chosen by the caster', async () => {
    const r = await runCast(magma, { kicked: true, answer: (t, step, index) => {
      if (step.type === 'additional_cost_payment') return ['perm_p1_bf_land_0', 'perm_p1_bf_land_1'];
      return targets(t, step, index);
    } });
    expect(lands(r)).toBe(4);
    expect(r.perm('perm_p1_bf_land_0')).toBeUndefined();
    expect(r.perm('perm_p1_bf_land_1')).toBeUndefined();
    expect(r.player('p1').graveyard.filter((c: any) => ['p1_bf_land_0', 'p1_bf_land_1'].includes(c.id)).length).toBe(2);
    expect(r.player('p2').life).toBe(37);
    expect(r.finished).toBe(true);
  });

  it('kicked Pollen Remedy sacrifices one land', async () => {
    const r = await runCast(pollen, { kicked: true, answer: (_t, step) => step.type === 'additional_cost_payment' ? ['perm_p1_bf_land_2'] : undefined });
    expect(lands(r)).toBe(5);
    expect(r.perm('perm_p1_bf_land_2')).toBeUndefined();
  });

  it('kicked targeted Chocobo Kick returns the chosen land after choosing targets', async () => {
    const kick: SweepCard = { name: 'Chocobo Kick', mana_cost: '{2}{G}', cmc: 3, type_line: 'Sorcery', colors: ['G'],
      oracle_text: "Kicker—Return a land you control to its owner's hand.\nTarget creature you control deals damage equal to its power to target creature an opponent controls." };
    const r = await runCast(kick, { kicked: true, answer: (_t, step, index) => {
      if (step.type === 'additional_cost_payment') return ['perm_p1_bf_land_3'];
      if (step.type === 'target_selection' && index === 0) return ['perm_p1_bf_creature'];
      if (step.type === 'target_selection' && index === 1) return ['perm_p2_bf_creature'];
      return undefined;
    } });
    expect(r.errors).toEqual([]);
    expect(r.perm('perm_p1_bf_land_3')).toBeUndefined();
    expect(r.player('p1').hand.some((c: any) => c.id === 'p1_bf_land_3')).toBe(true);
    const costIndex = r.prompts.findIndex((p: any) => p.type === 'additional_cost_payment');
    const targetIndex = r.prompts.findIndex((p: any) => p.type === 'target_selection');
    expect(targetIndex).toBeGreaterThanOrEqual(0);
    expect(costIndex).toBeGreaterThan(targetIndex);
    expect(r.finished).toBe(true);
  });

  it('unkicked sacrifice-kicker spells sacrifice nothing', async () => {
    const a = await runCast(magma, { answer: targets });
    expect(lands(a)).toBe(6);
    const b = await runCast(pollen);
    expect(lands(b)).toBe(6);
  });
});
