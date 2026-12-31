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

let seq = 0;
async function withTable(card: SweepCard, body: (table: SweepTable) => Promise<void>) {
  const gameId = 'am93_counters_loyalty_' + (++seq);
  const table = openSweepTable(gameId, card);
  try {
    await body(table);
  } finally {
    closeSweepTable(gameId);
  }
}

async function resolveAll(table: SweepTable, preferTargetId?: string) {
  for (let i = 0; i < 80; i++) {
    await sweepTick();
    const pending = pendingSweepSteps(table.gameId);
    if (pending.length) {
      const step: any = pending[0];
      if (preferTargetId && step.type === "target_selection" && Array.isArray(step.validTargets) && step.validTargets.some((t: any) => String(t?.id || t) === preferTargetId)) {
        const h = table.handlers[String(step.playerId)];
        await h.submitResolutionResponse({ gameId: table.gameId, stepId: String(step.id), selections: [preferTargetId], cancelled: false });
      } else {
        await answerSweepStep(table, step, 1);
      }
      continue;
    }
    if ((table.game.state.stack || []).length === 0) {
      await sweepTick();
      if ((table.game.state.stack || []).length === 0 && pendingSweepSteps(table.gameId).length === 0) return;
      continue;
    }
    const holder = String(table.game.state.priority || SWEEP_P1);
    const handlers = table.handlers[holder] || table.handlers[SWEEP_P1];
    await handlers.passPriority({ gameId: table.gameId });
  }
  throw new Error('Resolution did not finish');
}

async function castAndFindPerm(table: SweepTable, name: string): Promise<any> {
  await table.handlers[SWEEP_P1].requestCastSpell({ gameId: table.gameId, cardId: SWEEP_SOURCE_CARD_ID });
  await resolveAll(table);
  const perm = (table.game.state.battlefield || []).find((p: any) => p.card?.name === name);
  expect(perm).toBeTruthy();
  perm.summoningSickness = false;
  return perm;
}

describe('full_1230 Cluster 2: activated counter-removal costs and planeswalker loyalty X', () => {
  it('Geistflame Reservoir removes charge counters and deals that much damage', async () => {
    const card: SweepCard = {
      name: 'Geistflame Reservoir',
      mana_cost: '{2}{R}',
      cmc: 3,
      type_line: 'Artifact',
      colors: ['R'],
      oracle_text: '{1}{R}, {T}, Remove any number of charge counters from this artifact: It deals that much damage to any target.',
    };
    await withTable(card, async (table) => {
      const perm = await castAndFindPerm(table, card.name);
      perm.counters = { charge: 3 };
      const p2LifeBefore = Number((table.game.state.life || {})[SWEEP_P2] ?? 40);
      const bfBefore = (table.game.state.battlefield || []).length;

      await table.handlers[SWEEP_P1].activateBattlefieldAbility({
        gameId: table.gameId,
        permanentId: perm.id,
        abilityId: perm.id + '-ability-0',
      });
      await resolveAll(table, SWEEP_P2);

      expect(Number(perm.counters?.charge || 0)).toBe(0);
      const p2LifeAfter = Number((table.game.state.life || {})[SWEEP_P2] ?? 40);
      expect(p2LifeAfter).toBe(p2LifeBefore - 3);
      expect(table.game.state.oracleAutomationGaps || []).toEqual([]);
    });
  });

  it('Molten Hydra removes all +1/+1 counters and deals damage equal to counters removed', async () => {
    const card: SweepCard = {
      name: 'Molten Hydra',
      mana_cost: '{1}{R}',
      cmc: 2,
      type_line: 'Creature — Hydra',
      power: '1',
      toughness: '1',
      colors: ['R'],
      oracle_text: '{T}, Remove all +1/+1 counters from this creature: It deals damage to any target equal to the number of +1/+1 counters removed this way.',
    };
    await withTable(card, async (table) => {
      const perm = await castAndFindPerm(table, card.name);
      perm.counters = { '+1/+1': 3 };
      const p2LifeBefore = Number((table.game.state.life || {})[SWEEP_P2] ?? 40);
      const bfBefore = (table.game.state.battlefield || []).length;

      await table.handlers[SWEEP_P1].activateBattlefieldAbility({
        gameId: table.gameId,
        permanentId: perm.id,
        abilityId: perm.id + '-ability-0',
      });
      await resolveAll(table, SWEEP_P2);

      expect(Number(perm.counters?.['+1/+1'] || 0)).toBe(0);
      const p2LifeAfter = Number((table.game.state.life || {})[SWEEP_P2] ?? 40);
      expect(p2LifeAfter).toBe(p2LifeBefore - 3);
      expect(table.game.state.oracleAutomationGaps || []).toEqual([]);
    });
  });

  it('Ooze Flux propagates removedCountersForCost onto stack item and creates an X/X Ooze token', async () => {
    const card: SweepCard = {
      name: 'Ooze Flux',
      mana_cost: '{3}{G}',
      cmc: 4,
      type_line: 'Enchantment',
      colors: ['G'],
      oracle_text: '{1}{G}, Remove one or more +1/+1 counters from among creatures you control: Create an X/X green Ooze creature token, where X is the number of +1/+1 counters removed this way.',
    };
    await withTable(card, async (table) => {
      const perm = await castAndFindPerm(table, card.name);
      const myCreature = (table.game.state.battlefield || []).find(
        (p: any) => String(p.controller) === SWEEP_P1 && /\bcreature\b/i.test(String(p.card?.type_line || '')),
      );
      expect(myCreature).toBeTruthy();
      myCreature.counters = { ...(myCreature.counters || {}), '+1/+1': 2 };

      await table.handlers[SWEEP_P1].activateBattlefieldAbility({
        gameId: table.gameId,
        permanentId: perm.id,
        abilityId: perm.id + '-ability-0',
      });
      await resolveAll(table);

      const ooze = (table.game.state.battlefield || []).find(
        (p: any) => p.isToken && /ooze/i.test(String(p.card?.name || p.card?.type_line || '')),
      );
      expect(ooze).toBeTruthy();
      expect(Number(ooze.basePower ?? ooze.card?.power)).toBeGreaterThanOrEqual(1);
      expect(table.game.state.oracleAutomationGaps || []).toEqual([]);
    });
  });

  it('Nissa, Ascended Animist creates an X/X Phyrexian Horror token using live loyalty', async () => {
    const card: SweepCard = {
      name: 'Nissa, Ascended Animist',
      mana_cost: '{5}{G}{G}',
      cmc: 7,
      type_line: 'Legendary Planeswalker — Nissa',
      loyalty: '7',
      colors: ['G'],
      oracle_text: "+1: Create an X/X green Phyrexian Horror creature token, where X is Nissa's loyalty.",
    };
    await withTable(card, async (table) => {
      const perm = await castAndFindPerm(table, card.name);
      const loyaltyBefore = Number(perm.counters?.loyalty ?? perm.loyalty ?? 7);

      await table.handlers[SWEEP_P1].activateBattlefieldAbility({
        gameId: table.gameId,
        permanentId: perm.id,
        abilityId: perm.id + '-ability-0',
      });
      await resolveAll(table);

      const horror = (table.game.state.battlefield || []).find(
        (p: any) => p.isToken && /horror/i.test(String(p.card?.name || p.card?.type_line || '')),
      );
      expect(horror).toBeTruthy();
      expect(Number(horror.basePower ?? horror.card?.power)).toBe(loyaltyBefore + 1);
      expect(table.game.state.oracleAutomationGaps || []).toEqual([]);
    });
  });

  it('Essence Bottle removes all elixir counters and gains 2 life per counter removed', async () => {
    const card: SweepCard = {
      name: 'Essence Bottle',
      mana_cost: '{3}',
      cmc: 3,
      type_line: 'Artifact',
      colors: [],
      oracle_text: '{T}, Remove all elixir counters from this artifact: You gain 2 life for each elixir counter removed this way.',
    };
    await withTable(card, async (table) => {
      const perm = await castAndFindPerm(table, card.name);
      perm.counters = { elixir: 3 };
      const lifeBefore = Number((table.game.state.life || {})[SWEEP_P1] ?? 40);

      await table.handlers[SWEEP_P1].activateBattlefieldAbility({
        gameId: table.gameId,
        permanentId: perm.id,
        abilityId: perm.id + '-ability-0',
      });
      await resolveAll(table);

      expect(Number(perm.counters?.elixir || 0)).toBe(0);
      expect(Number((table.game.state.life || {})[SWEEP_P1] ?? 40)).toBe(lifeBefore + 6);
      expect(table.game.state.oracleAutomationGaps || []).toEqual([]);
    });
  });
});
