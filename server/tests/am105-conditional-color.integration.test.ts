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
      const cur = table.game.state;
      if ((cur.stack || []).length === 0) {
        await sweepTick();
        if ((table.game.state.stack || []).length === 0 && pendingSweepSteps(gameId).length === 0) { finished = true; break; }
        continue;
      }
      const holder = String(cur.priority || SWEEP_P1);
      await (table.handlers[holder] || table.handlers[SWEEP_P1]).passPriority({ gameId });
    }
    const fs = table.game.state;
    const snap = JSON.parse(JSON.stringify({
      battlefield: fs.battlefield || [],
      players: (fs.players || []).map((p: any) => ({ id: p.id, life: p.life, hand: fs.zones?.[p.id]?.hand || [], graveyard: fs.zones?.[p.id]?.graveyard || [], exile: fs.zones?.[p.id]?.exile || [] })),
      gaps: fs.oracleAutomationGaps || [],
      prevention: fs.damagePreventionEffects || [],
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


const aven: SweepCard = { name: 'Aven Warcraft', mana_cost: '{2}{W}', cmc: 3, type_line: 'Instant', colors: ['W'],
  oracle_text: 'Creatures you control get +0/+2 until end of turn.\nThreshold — If there are seven or more cards in your graveyard, choose a color. Creatures you control also gain protection from the chosen color until end of turn.' };
const akroma: SweepCard = { name: "Akroma's Blessing", mana_cost: '{2}{W}', cmc: 3, type_line: 'Instant', colors: ['W'],
  oracle_text: 'Choose a color. Creatures you control gain protection from the chosen color until end of turn.' };

function graveyard(count: number) {
  return (t: SweepTable) => {
    const z: any = t.game.state.zones?.p1;
    while (z.graveyard.length > count) z.graveyard.pop();
    while (z.graveyard.length < count) z.graveyard.push({ ...z.graveyard[2], id: 'am105_threshold_' + z.graveyard.length });
  };
}
const colorPrompts = (r: any) => r.prompts.filter((p: any) => p.type === 'color_choice');
function blue(t: any, step: any) {
  if (step.type !== 'color_choice') return undefined;
  const options: any[] = step.options || [];
  const found = options.find(o => /blue|^\{?U\}?$/i.test(String(o?.id ?? o)) || /^blue$/i.test(String(o?.label || '')));
  return [found ? (found.id ?? found) : 'blue'];
}
const protection = (r: any, id: string) => (r.perm(id)?.temporaryProtection || []).map((p: any) => String(p.from).toLowerCase());

describe('Conditional color choice spells', () => {
  it('Aven Warcraft with threshold asks for a color and grants the chosen protection', async () => {
    const r = await runCast(aven, { setup: graveyard(7), answer: blue });
    const prompts = colorPrompts(r);
    expect(prompts.length).toBe(1);
    expect(prompts[0].cancellable).not.toBe(true);
    expect(protection(r, 'perm_p1_bf_creature')).toEqual(['blue']);
    expect(protection(r, 'perm_p1_bf_artifact')).toEqual(['blue']);
    expect(protection(r, 'perm_p2_bf_creature')).toEqual([]);
    expect((r.perm('perm_p1_bf_creature')?.modifiers || []).map((m: any) => [m.power, m.toughness])).toEqual([[0, 2]]);
    expect(r.gaps).toEqual([]);
    expect(r.errors).toEqual([]);
    expect(r.finished).toBe(true);
  });

  it('kicked generic color choice follows the same rule', async () => {
    const card: SweepCard = { name: 'Kicked Color Test', mana_cost: '{W}', cmc: 1, type_line: 'Instant', colors: ['W'],
      oracle_text: 'Kicker {1}\nCreatures you control get +1/+1 until end of turn. If this spell was kicked, choose a color. Creatures you control also gain protection from the chosen color until end of turn.' };
    const r = await runCast(card, { kicked: true, answer: blue });
    expect(colorPrompts(r).length).toBe(1);
    expect(protection(r, 'perm_p1_bf_creature')).toEqual(['blue']);
    expect(r.gaps).toEqual([]);
    const u = await runCast(card, { answer: blue });
    expect(colorPrompts(u).length).toBe(0);
    expect(protection(u, 'perm_p1_bf_creature')).toEqual([]);
  });

  it('Aven Warcraft without threshold only pumps and asks nothing', async () => {
    const r = await runCast(aven, { setup: graveyard(6), answer: blue });
    expect(colorPrompts(r).length).toBe(0);
    expect((r.perm('perm_p1_bf_creature')?.modifiers || []).map((m: any) => [m.power, m.toughness])).toEqual([[0, 2]]);
    expect(protection(r, 'perm_p1_bf_creature')).toEqual([]);
    expect(JSON.stringify(r.perm('perm_p1_bf_creature') || {}).toLowerCase()).not.toContain('protection from');
    expect(r.gaps).toEqual([]);
    expect(r.finished).toBe(true);
  });

  it("Akroma's Blessing still asks once and grants protection", async () => {
    const r = await runCast(akroma);
    expect(colorPrompts(r).length).toBe(1);
    expect(protection(r, 'perm_p1_bf_creature')).toEqual(['white']);
    expect(protection(r, 'perm_p2_bf_creature')).toEqual([]);
    expect(r.gaps).toEqual([]);
  });
});
