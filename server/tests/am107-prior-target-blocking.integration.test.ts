import { beforeAll, describe, expect, it, vi } from 'vitest';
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
  const gameId = 'am107_' + (++seq);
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



const cards: Record<string, SweepCard> = {
  "Feral Contest": {
    "name": "Feral Contest",
    "mana_cost": "{3}{G}",
    "cmc": 4,
    "type_line": "Sorcery",
    "colors": [
      "G"
    ],
    "oracle_text": "Put a +1/+1 counter on target creature you control. Another target creature blocks it this turn if able."
  },
  "Fighting Chance": {
    "name": "Fighting Chance",
    "mana_cost": "{R}",
    "cmc": 1,
    "type_line": "Instant",
    "colors": [
      "R"
    ],
    "oracle_text": "For each blocking creature, flip a coin. If you win the flip, prevent all combat damage that would be dealt by that creature this turn."
  },
  "Take the Bait": {
    "name": "Take the Bait",
    "mana_cost": "{2}{R}{W}",
    "cmc": 4,
    "type_line": "Instant",
    "colors": [
      "R",
      "W"
    ],
    "oracle_text": "Cast this spell only during combat on an opponent's turn.\nPrevent all combat damage that would be dealt to you and planeswalkers you control this turn. Untap all attacking creatures and goad them. After this phase, there is an additional combat phase."
  },
  "Trap the Trespassers": {
    "name": "Trap the Trespassers",
    "mana_cost": "{2}{U}",
    "cmc": 3,
    "type_line": "Instant",
    "colors": [
      "U"
    ],
    "oracle_text": "Secret council — Each player secretly votes for a creature you don't control, then those votes are revealed. For each creature with one or more votes, put that many stun counters on it, then tap it. (If a permanent with a stun counter would become untapped, remove one from it instead.)"
  },
  "Hunt Down": {
    "name": "Hunt Down",
    "mana_cost": "{G}",
    "cmc": 1,
    "type_line": "Sorcery",
    "colors": [
      "G"
    ],
    "oracle_text": "Target creature blocks target creature this turn if able."
  },
  "Monstrous Step": {
    "name": "Monstrous Step",
    "mana_cost": "{4}{G}",
    "cmc": 5,
    "type_line": "Sorcery",
    "colors": [
      "G"
    ],
    "oracle_text": "Target creature gets +7/+7 until end of turn. Up to one other target creature blocks it this turn if able.\nCycling {2} ({2}, Discard this card: Draw a card.)"
  },
  "Coronation of Chaos": {
    "name": "Coronation of Chaos",
    "mana_cost": "{2}{R}",
    "cmc": 3,
    "type_line": "Sorcery",
    "colors": [
      "R"
    ],
    "oracle_text": "Up to three target creatures can't block this turn. Goad them. (Until your next turn, those creatures attack each combat if able and attack a player other than you if able.)"
  }
};

const A = 'perm_p1_bf_creature';
const B = 'perm_p2_bf_creature';
const C = 'perm_p2_bf_artifact';
const board = (t: SweepTable): any[] => t.game.state.battlefield as any[];
const onBoard = (t: SweepTable, id: string) => board(t).find(p => p.id === id);
const clean = (r: any) => {
  expect(r.errors).toEqual([]);
  expect(r.gaps.map((g: any) => g.message || g)).toEqual([]);
  expect(r.finished).toBe(true);
};
const blockingRequirements = (p: any) => (p?.temporaryEffects || [])
  .filter((e: any) => e.mustBlockAttackerId)
  .map((e: any) => e.mustBlockAttackerId);
const counters = (p: any, kind: string) => Number(p?.counters?.[kind] || 0);

describe('Paired target blocking', () => {
  const patterns: [string, SweepCard, string[]][] = [
    ['Feral Contest', cards['Feral Contest'], [A, B]],
    ['Feral Contest with a different blocker', cards['Feral Contest'], [A, C]],
    ['pumped creature', { name: 'Paired Pump Test', mana_cost: '{G}', cmc: 1, type_line: 'Sorcery', colors: ['G'],
      oracle_text: 'Target creature gets +2/+2 until end of turn. Another target creature blocks it this turn if able.' }, [B, A]],
    ['Monstrous Step', cards['Monstrous Step'], [A, B]],
  ];
  it.each(patterns)('%s makes only the second target block the first', async (_name, card, chosen) => {
    let before: Record<string, number> = {};
    const r = await runCast(card, {
      setup: t => { for (const p of board(t)) before[p.id] = counters(p, '+1/+1'); },
      answer: (_t, s, i) => s.type === 'target_selection' && chosen[i] ? [chosen[i]] : undefined,
    });
    for (const p of r.battlefield) {
      expect(blockingRequirements(p)).toEqual(p.id === chosen[1] ? [chosen[0]] : []);
    }
    if (card.name === 'Feral Contest') {
      expect(counters(r.perm(chosen[0]), '+1/+1')).toBe(before[chosen[0]] + 1);
      expect(counters(r.perm(chosen[1]), '+1/+1')).toBe(before[chosen[1]]);
      expect(r.prompts[1].validTargets.map((v: any) => v.id)).not.toContain(chosen[0]);
    }
    clean(r);
  });

  it('does not move the blocking requirement to another creature when a target leaves', async () => {
    const card = cards['Feral Contest'];
    const gameId = 'am107_departed';
    const table = openSweepTable(gameId, card);
    try {
      const s: any = table.game.state;
      refillManaPool(s, SWEEP_P1);
      await table.handlers[SWEEP_P1].requestCastSpell({ gameId, cardId: SWEEP_SOURCE_CARD_ID });
      const chosen = [A, B];
      let targets = 0;
      let removed = false;
      for (let i = 0; i < 100; i++) {
        await sweepTick();
        const pending = pendingSweepSteps(gameId);
        if (pending.length) {
          const step: any = pending[0];
          if (step.type === 'target_selection') {
            await table.handlers[String(step.playerId)].submitResolutionResponse({
              gameId, stepId: String(step.id), selections: [chosen[targets++]], cancelled: false,
            });
          } else await answerSweepStep(table, step, 1);
          continue;
        }
        if ((s.stack || []).length === 0) break;
        if (!removed) {
          s.battlefield = s.battlefield.filter((p: any) => p.id !== B);
          removed = true;
        }
        const holder = String(s.priority || SWEEP_P1);
        await (table.handlers[holder] || table.handlers[SWEEP_P1]).passPriority({ gameId });
      }
      expect(removed).toBe(true);
      expect(targets).toBe(2);
      for (const p of s.battlefield) expect(blockingRequirements(p)).toEqual([]);
    } finally {
      closeSweepTable(gameId);
    }
  });
});

describe('Goad after tapping or untapping a group', () => {
  it.each([
    ['Take the Bait', cards['Take the Bait']],
    ['tap then goad', { name: 'Tap Goad Test', mana_cost: '{R}', cmc: 1, type_line: 'Sorcery', colors: ['R'],
      oracle_text: 'Tap all attacking creatures and goad them.' } as SweepCard],
  ])('%s goads every attacking creature and no others', async (_name, card) => {
    const r = await runCast(card as SweepCard, { setup: t => {
      const s: any = t.game.state;
      if ((card as SweepCard).name === 'Take the Bait') {
        s.activePlayer = SWEEP_P2;
        s.phase = 'combat';
        if (s.step !== undefined) s.step = 'declare_blockers';
      }
      for (const id of [A, B]) {
        const p = onBoard(t, id);
        p.attacking = id === A ? SWEEP_P2 : SWEEP_P1;
        p.attackedThisTurn = true;
        p.tapped = (card as SweepCard).name === 'Take the Bait';
      }
    } });
    for (const id of [A, B]) {
      expect(r.perm(id)?.goadedBy).toBeTruthy();
      expect(Boolean(r.perm(id)?.tapped)).toBe((card as SweepCard).name !== 'Take the Bait');
    }
    expect(r.perm(C)?.goadedBy).toBeFalsy();
    expect(r.perm('perm_p1_bf_artifact')?.goadedBy).toBeFalsy();
    clean(r);
  });

  it('Coronation of Chaos still goads only its chosen targets', async () => {
    const r = await runCast(cards['Coronation of Chaos'], {
      answer: (_t, s) => s.type === 'target_selection' ? [B] : undefined,
    });
    expect(r.perm(B)?.goadedBy).toBeTruthy();
    expect(r.perm(A)?.goadedBy).toBeFalsy();
    clean(r);
  });
});

describe('Counters and tapping based on votes', () => {
  it.each([
    [[B, B]],
    [[B, C]],
  ])('Trap the Trespassers applies votes %j', async (votes) => {
    let vote = 0;
    const r = await runCast(cards['Trap the Trespassers'], {
      answer: (_t, s) => s.type === 'vote' ? votes[vote++] : undefined,
    });
    for (const id of [A, B, C, 'perm_p1_bf_artifact']) {
      const n = votes.filter(v => v === id).length;
      expect(counters(r.perm(id), 'stun')).toBe(n);
      expect(Boolean(r.perm(id)?.tapped)).toBe(n > 0);
    }
    clean(r);
  });
});

describe('Coin flips for each creature', () => {
  it.each([true, false])('Fighting Chance prevents damage only for winning flips (win=%s)', async (win) => {
    const random = vi.spyOn(Math, 'random').mockReturnValue(win ? 0.1 : 0.9);
    let r: any;
    let expectedBlockers: string[] = [];
    try {
      r = await runCast(cards['Fighting Chance'], { setup: t => {
        onBoard(t, A).blocking = true;
        onBoard(t, A).blockedThisTurn = true;
        onBoard(t, C).blocking = true;
        onBoard(t, C).blockedThisTurn = true;
        expectedBlockers = board(t).filter(p => p.blocking).map(p => String(p.id)).sort();
      } });
    } finally {
      random.mockRestore();
    }
    if (win) {
      expect(expectedBlockers).toEqual(expect.arrayContaining([A, C]));
      expect(r.prevention.map((e: any) => String(e.targetSourceId)).sort()).toEqual(expectedBlockers);
      expect(expectedBlockers).not.toContain(B);
    } else {
      expect(r.prevention).toEqual([]);
    }
    clean(r);
  });
});
