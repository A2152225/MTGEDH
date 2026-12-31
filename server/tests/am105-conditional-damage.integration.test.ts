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

const jilt: SweepCard = { name: 'Jilt', mana_cost: '{1}{U}', cmc: 2, type_line: 'Instant', colors: ['U'],
  oracle_text: "Kicker {1}{R}\nReturn target creature to its owner's hand. If this spell was kicked, it deals 2 damage to another target creature." };
const magma: SweepCard = { name: 'Magma Burst', mana_cost: '{3}{R}', cmc: 4, type_line: 'Instant', colors: ['R'],
  oracle_text: 'Kicker—Sacrifice two lands.\nMagma Burst deals 3 damage to any target. If this spell was kicked, it deals 3 damage to another target.' };
const urza: SweepCard = { name: "Urza's Rage", mana_cost: '{2}{R}', cmc: 3, type_line: 'Instant', colors: ['R'],
  oracle_text: "Kicker {8}{R}\nThis spell can't be countered.\nUrza's Rage deals 3 damage to any target. If this spell was kicked, instead it deals 10 damage to that permanent or player and the damage can't be prevented." };
const surge: SweepCard = { name: 'Lightning Surge', mana_cost: '{3}{R}{R}', cmc: 5, type_line: 'Sorcery', colors: ['R'],
  oracle_text: "Lightning Surge deals 4 damage to any target.\nThreshold — If there are seven or more cards in your graveyard, instead Lightning Surge deals 6 damage to that permanent or player and the damage can't be prevented.\nFlashback {5}{R}{R}" };
const bolt: SweepCard = { name: 'Lightning Bolt', mana_cost: '{R}', cmc: 1, type_line: 'Instant', colors: ['R'], oracle_text: 'Lightning Bolt deals 3 damage to any target.' };

const pick = (...ids: string[]): Driver => (_t, step, index) => step.type === 'target_selection' && ids[index] ? [ids[index]] : undefined;
function shield(t: SweepTable, target: string, amount = 20) {
  const turn = Number(t.game.state.turnNumber ?? t.game.state.turn ?? 0);
  t.game.state.damagePreventionEffects = [{
    id: 'am105_shield', description: 'Prevent damage', targetSourceId: '*',
    ...(target === 'p2' ? { targetPlayerId: 'p2' } : { targetPermanentId: target }),
    remainingAmount: amount, expiresAtTurn: turn,
  }];
}
function threshold(t: SweepTable) {
  const p = t.game.state.zones[SWEEP_P1];
  while (p.graveyard.length < 7) p.graveyard.push({ id: 'am105_gy_' + p.graveyard.length, name: 'Forest', type_line: 'Basic Land — Forest', zone: 'graveyard' });
}
function damage(p: any) { return Number(p?.damage ?? p?.markedDamage ?? 0); }
function addsToughness(t: SweepTable) {
  const p = t.game.state.battlefield.find((q: any) => q.id === 'perm_p2_bf_creature');
  p.baseToughness = 10; p.card.toughness = '10';
}
function clean(r: any) {
  expect(r.finished).toBe(true);
  expect(r.errors).toEqual([]);
  expect(r.gaps).toEqual([]);
}

describe('Conditional damage with distinct or repeated targets', () => {
  it('kicked Jilt returns its first target and damages a different second target', async () => {
    const r = await runCast(jilt, { kicked: true, setup: addsToughness, answer: pick('perm_p1_bf_creature', 'perm_p2_bf_creature') });
    expect(r.perm('perm_p1_bf_creature')).toBeUndefined();
    expect(r.player('p1').hand.some((c: any) => c.name === 'Grizzly Bears')).toBe(true);
    expect(damage(r.perm('perm_p2_bf_creature'))).toBe(2);
    clean(r);
  });

  it('kicked Jilt does not offer the first target as the different second target', async () => {
    const duplicateOffers: string[][] = [];
    const r = await runCast(jilt, {
      kicked: true,
      answer: (_t, step, index) => {
        if (step.type !== 'target_selection') return undefined;
        if (index === 0) return ['perm_p2_bf_creature'];
        duplicateOffers.push((step.validTargets || []).map((v: any) => v.id));
        return ['perm_p1_bf_creature'];
      },
    });
    expect(duplicateOffers.length).toBe(1);
    expect(duplicateOffers[0]).not.toContain('perm_p2_bf_creature');
    expect(r.finished).toBe(true);
  });

  it('unkicked Jilt returns the creature and deals no damage', async () => {
    const r = await runCast(jilt, { answer: (_t, step, index) => step.type === 'target_selection' ? [index === 0 ? 'perm_p2_bf_creature' : 'perm_p1_bf_creature'] : undefined });
    expect(r.perm('perm_p2_bf_creature')).toBeUndefined();
    expect(damage(r.perm('perm_p1_bf_creature'))).toBe(0);
    clean(r);
  });

  it('kicked Magma Burst damages both chosen targets', async () => {
    const r = await runCast(magma, { kicked: true, answer: pick('perm_p2_bf_walker', 'p2') });
    expect(r.perm('perm_p2_bf_walker')?.loyalty).toBe(2);
    expect(r.player('p2').life).toBe(37);
    clean(r);
  });

  it('unkicked Magma Burst damages only its first target', async () => {
    const r = await runCast(magma, { answer: (t, step) => {
      if (step.type !== 'target_selection') return undefined;
      return [t.game.state.players.some((p: any) => p.id === 'p2') && (step.validTargets || []).some((v: any) => v.id === 'perm_p2_bf_walker') ? 'perm_p2_bf_walker' : 'p1'];
    } });
    expect(r.perm('perm_p2_bf_walker')?.loyalty).toBe(2);
    clean(r);
  });

  it("kicked Urza's Rage deals 10 unpreventable damage once", async () => {
    const r = await runCast(urza, { kicked: true, setup: t => shield(t, 'p2'), answer: pick('p2') });
    expect(r.player('p2').life).toBe(30);
    expect(r.prevention.find((e: any) => e.id === 'am105_shield')?.remainingAmount).toBe(20);
    clean(r);
  });

  it("unkicked Urza's Rage deals 3 preventable damage", async () => {
    const a = await runCast(urza, { answer: pick('perm_p2_bf_walker') });
    expect(a.perm('perm_p2_bf_walker')?.loyalty).toBe(2);
    clean(a);
    const b = await runCast(urza, { setup: t => shield(t, 'p2'), answer: pick('p2') });
    expect(b.player('p2').life).toBe(40);
    clean(b);
  });

  it('threshold Lightning Surge deals 6 unpreventable damage to a creature', async () => {
    const r = await runCast(surge, { setup: t => { threshold(t); shield(t, 'perm_p1_bf_creature'); }, answer: pick('perm_p1_bf_creature') });
    expect(r.perm('perm_p1_bf_creature')).toBeUndefined();
    clean(r);
  });

  it('Lightning Surge without threshold deals 4 preventable damage', async () => {
    const a = await runCast(surge, { answer: pick('p2') });
    expect(a.player('p2').life).toBe(36);
    clean(a);
    const b = await runCast(surge, { setup: t => shield(t, 'p2'), answer: pick('p2') });
    expect(b.player('p2').life).toBe(40);
    clean(b);
  });

  it('ordinary Lightning Bolt damage is still prevented by a shield', async () => {
    const r = await runCast(bolt, { setup: t => shield(t, 'p2'), answer: pick('p2') });
    expect(r.player('p2').life).toBe(40);
    clean(r);
  });
});
