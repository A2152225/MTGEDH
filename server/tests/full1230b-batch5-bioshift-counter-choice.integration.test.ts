import { beforeAll, describe, expect, it } from 'vitest';
import {
  closeSweepTable,
  initOutcomeSweepHarness,
  openSweepTable,
  pendingSweepSteps,
  sweepTick,
  type SweepTable,
} from '../scripts/outcome-sweep/sweepHarness.js';
import { SWEEP_P1, SWEEP_P2, SWEEP_SOURCE_CARD_ID, type SweepCard } from '../scripts/outcome-sweep/sweepBoard.js';
import { answerSweepStep } from '../scripts/outcome-sweep/sweepResponder.js';

process.env.SQLITE_FILE = ':memory:';

beforeAll(async () => {
  await initOutcomeSweepHarness();
});

const bioshift: SweepCard = {
  name: 'Bioshift',
  mana_cost: '{G/U}',
  cmc: 1,
  type_line: 'Instant',
  colors: ['G', 'U'],
  oracle_text: 'Move any number of +1/+1 counters from target creature onto another target creature with the same controller.',
};

let seq = 0;
async function withTable(card: SweepCard, body: (table: SweepTable) => Promise<void>) {
  const gameId = 'am102_counter_move_' + (++seq);
  const table = openSweepTable(gameId, card);
  try {
    await body(table);
  } finally {
    closeSweepTable(gameId);
  }
}

const ids = (step: any): string[] => (Array.isArray(step.validTargets) ? step.validTargets : []).map((t: any) => String(t?.id || t));
const perm = (table: SweepTable, id: string): any => (table.game.state.battlefield || []).find((p: any) => p.id === id);

type Seen = { targets: any[]; amounts: any[] };

async function resolveAll(
  table: SweepTable,
  seen: Seen,
  choices: { targets?: string[]; amount?: number; checkAmount?: (step: any) => Promise<void> } = {},
) {
  const queue = [...(choices.targets || [])];
  for (let i = 0; i < 100; i++) {
    await sweepTick();
    const pending = pendingSweepSteps(table.gameId);
    if (pending.length) {
      const step: any = pending[0];
      const h = table.handlers[String(step.playerId)];
      if (step.type === 'target_selection') {
        seen.targets.push(step);
        if (queue.length) {
          const wanted = queue.shift()!;
          expect(ids(step)).toContain(wanted);
          await h.submitResolutionResponse({ gameId: table.gameId, stepId: String(step.id), selections: [wanted], cancelled: false });
          continue;
        }
      }
      if (step.type === 'x_value_selection' || step.type === 'number_selection' || step.type === 'choose_number') {
        seen.amounts.push(step);
        if (choices.checkAmount) await choices.checkAmount(step);
        if (choices.amount !== undefined) {
          await h.submitResolutionResponse({ gameId: table.gameId, stepId: String(step.id), selections: choices.amount, cancelled: false });
          continue;
        }
      }
      await answerSweepStep(table, step, 1);
      continue;
    }
    if ((table.game.state.stack || []).length === 0) {
      await sweepTick();
      if ((table.game.state.stack || []).length === 0 && pendingSweepSteps(table.gameId).length === 0) return;
      continue;
    }
    const holder = String(table.game.state.priority || SWEEP_P1);
    await (table.handlers[holder] || table.handlers[SWEEP_P1]).passPriority({ gameId: table.gameId });
  }
  throw new Error('Resolution did not finish');
}

describe('generic two-target counter moves between creatures with the same controller', () => {
  for (const amount of [0, 2, 3]) {
    it('Bioshift chooses two legal targets and moves ' + amount + ' chosen +1/+1 counters', async () => {
      await withTable(bioshift, async (table) => {
        const originId = 'perm_p2_bf_creature';
        const destId = 'perm_p2_bf_artifact';
        perm(table, originId).counters = { '+1/+1': 3, charge: 1 };
        perm(table, destId).counters = {};
        const seen: Seen = { targets: [], amounts: [] };

        await table.handlers[SWEEP_P1].requestCastSpell({ gameId: table.gameId, cardId: SWEEP_SOURCE_CARD_ID });
        await resolveAll(table, seen, {
          targets: [originId, destId],
          amount,
          checkAmount: async (step) => {
            expect(String(step.playerId)).toBe(String(SWEEP_P1));
            expect(Number(step.minValue)).toBe(0);
            expect(Number(step.maxValue)).toBe(3);
            expect(step.cancellable).toBe(false);
            expect(perm(table, originId).counters['+1/+1']).toBe(3);

            const h = table.handlers[String(step.playerId)];
            await h.submitResolutionResponse({ gameId: table.gameId, stepId: String(step.id), selections: [], cancelled: true });
            await sweepTick();
            expect(pendingSweepSteps(table.gameId).some((p: any) => String(p.id) === String(step.id))).toBe(true);
          },
        });

        expect(seen.targets.length).toBe(2);
        expect(ids(seen.targets[1]).sort()).toEqual([destId].sort());
        expect(ids(seen.targets[1])).not.toContain(originId);
        expect(ids(seen.targets[1])).not.toContain('perm_p1_bf_creature');
        expect(seen.amounts.length).toBe(1);
        expect(Number(perm(table, originId)?.counters?.['+1/+1'] || 0)).toBe(3 - amount);
        expect(Number(perm(table, destId)?.counters?.['+1/+1'] || 0)).toBe(amount);
        expect(Number(perm(table, originId)?.counters?.charge || 0)).toBe(1);
        expect(table.game.state.oracleAutomationGaps || []).toEqual([]);
      });
    });
  }

  it('Simic Guildmage activates a single-counter move onto another creature with the same controller', async () => {
    const card: SweepCard = {
      name: 'Simic Guildmage',
      mana_cost: '{G/U}{G/U}',
      cmc: 2,
      type_line: 'Creature — Elf Wizard',
      power: '2',
      toughness: '2',
      colors: ['G', 'U'],
      oracle_text: "({G/U} can be paid with either {G} or {U}.)\n{1}{G}: Move a +1/+1 counter from target creature onto another target creature with the same controller.\n{1}{U}: Attach target Aura attached to a permanent to another permanent with the same controller.",
    };
    await withTable(card, async (table) => {
      await table.handlers[SWEEP_P1].requestCastSpell({ gameId: table.gameId, cardId: SWEEP_SOURCE_CARD_ID });
      await resolveAll(table, { targets: [], amounts: [] });
      const source: any = (table.game.state.battlefield || []).find((p: any) => p.card?.name === card.name);
      expect(source).toBeTruthy();

      const origin = perm(table, 'perm_p1_bf_creature');
      origin.counters = { '+1/+1': 2 };
      const dest = perm(table, 'perm_p1_bf_artifact');
      dest.counters = {};
      const seen: Seen = { targets: [], amounts: [] };
      await table.handlers[SWEEP_P1].activateBattlefieldAbility({
        gameId: table.gameId,
        permanentId: source.id,
        abilityId: source.id + '-ability-0',
      });
      await resolveAll(table, seen, { targets: [origin.id, dest.id] });

      expect(seen.targets.length).toBe(2);
      expect(ids(seen.targets[1])).not.toContain(origin.id);
      expect(ids(seen.targets[1])).not.toContain('perm_p2_bf_creature');
      expect(Number(perm(table, origin.id)?.counters?.['+1/+1'] || 0)).toBe(1);
      expect(Number(perm(table, dest.id)?.counters?.['+1/+1'] || 0)).toBe(1);
      expect(seen.amounts.length).toBe(0);
      expect(table.game.state.oracleAutomationGaps || []).toEqual([]);
    });
  });

  it('Bioshift moves nothing and asks for no amount when the first creature has no +1/+1 counters', async () => {
    await withTable(bioshift, async (table) => {
      perm(table, 'perm_p1_bf_creature').counters = { charge: 2 };
      const seen: Seen = { targets: [], amounts: [] };
      await table.handlers[SWEEP_P1].requestCastSpell({ gameId: table.gameId, cardId: SWEEP_SOURCE_CARD_ID });
      await resolveAll(table, seen, { targets: ['perm_p1_bf_creature', 'perm_p1_bf_artifact'], amount: 0 });
      expect(seen.targets.length).toBe(2);
      expect(seen.amounts.length).toBe(0);
      expect(perm(table, 'perm_p1_bf_creature').counters).toEqual({ charge: 2 });
      expect(Number(perm(table, 'perm_p1_bf_artifact')?.counters?.['+1/+1'] || 0)).toBe(0);
      expect(table.game.state.oracleAutomationGaps || []).toEqual([]);
    });
  });
});
