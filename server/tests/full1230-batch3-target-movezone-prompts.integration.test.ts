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
  const gameId = 'am93_target_mz_' + (++seq);
  const table = openSweepTable(gameId, card);
  try {
    await body(table);
  } finally {
    closeSweepTable(gameId);
  }
}

async function resolveAll(table: SweepTable, opts?: { xChoice?: number; preferTargetId?: string }) {
  for (let i = 0; i < 80; i++) {
    await sweepTick();
    const pending = pendingSweepSteps(table.gameId);
    if (pending.length) {
      const step: any = pending[0];
      if (opts?.xChoice !== undefined && String(step.type || '') === 'x_value_selection') {
        const h = table.handlers[String(step.playerId)];
        await h.submitResolutionResponse({ gameId: table.gameId, stepId: String(step.id), selections: opts.xChoice, cancelled: false });
      } else if (
        opts?.preferTargetId &&
        String(step.type || '') === 'target_selection' &&
        Array.isArray(step.validTargets) &&
        step.validTargets.some((t: any) => String(t?.id || t) === opts.preferTargetId)
      ) {
        const h = table.handlers[String(step.playerId)];
        await h.submitResolutionResponse({ gameId: table.gameId, stepId: String(step.id), selections: [opts.preferTargetId], cancelled: false });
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

describe('full_1230 Clusters 3 & 4: multi-target deal_damage and battlefield move_zone prompts', () => {
  it('Chandra, the Firebrand (-6) prompts for targets and deals 6 damage', async () => {
    const card: SweepCard = {
      name: 'Chandra, the Firebrand',
      mana_cost: '{3}{R}',
      cmc: 4,
      type_line: 'Legendary Planeswalker — Chandra',
      loyalty: '7',
      colors: ['R'],
      oracle_text: '−6: Chandra, the Firebrand deals 6 damage to each of up to six targets.',
    };
    await withTable(card, async (table) => {
      await table.handlers[SWEEP_P1].requestCastSpell({ gameId: table.gameId, cardId: SWEEP_SOURCE_CARD_ID });
      await resolveAll(table);
      const perm = (table.game.state.battlefield || []).find((p: any) => p.card?.name === card.name);
      expect(perm).toBeTruthy();
      perm.counters = { loyalty: 7 };
      perm.loyalty = 7;

      const p2LifeBefore = Number((table.game.state.life || {})[SWEEP_P2] ?? 40);
      await table.handlers[SWEEP_P1].activateBattlefieldAbility({
        gameId: table.gameId,
        permanentId: perm.id,
        abilityId: perm.id + '-ability-0',
      });
      await resolveAll(table, { preferTargetId: SWEEP_P2 });

      expect(Number((table.game.state.life || {})[SWEEP_P2] ?? 40)).toBe(p2LifeBefore - 6);
      expect(table.game.state.oracleAutomationGaps || []).toEqual([]);
    });
  });

  it('Myojin of Roaring Blades prompts for targets and deals 7 damage', async () => {
    const card: SweepCard = {
      name: 'Myojin of Roaring Blades',
      mana_cost: '{5}{R}{R}{R}',
      cmc: 8,
      type_line: 'Legendary Creature — Spirit',
      power: '7',
      toughness: '4',
      colors: ['R'],
      oracle_text: 'Remove an indestructible counter from Myojin of Roaring Blades: It deals 7 damage to each of up to three targets.',
    };
    await withTable(card, async (table) => {
      await table.handlers[SWEEP_P1].requestCastSpell({ gameId: table.gameId, cardId: SWEEP_SOURCE_CARD_ID });
      await resolveAll(table);
      const perm = (table.game.state.battlefield || []).find((p: any) => p.card?.name === card.name);
      expect(perm).toBeTruthy();
      perm.summoningSickness = false;
      perm.counters = { indestructible: 1 };

      const p2LifeBefore = Number((table.game.state.life || {})[SWEEP_P2] ?? 40);
      await table.handlers[SWEEP_P1].activateBattlefieldAbility({
        gameId: table.gameId,
        permanentId: perm.id,
        abilityId: perm.id + '-ability-0',
      });
      await resolveAll(table, { preferTargetId: SWEEP_P2 });

      expect(Number((table.game.state.life || {})[SWEEP_P2] ?? 40)).toBe(p2LifeBefore - 7);
      expect(table.game.state.oracleAutomationGaps || []).toEqual([]);
    });
  });

  it('Kazandu Stomper prompts and returns lands you control to hand on ETB', async () => {
    const card: SweepCard = {
      name: 'Kazandu Stomper',
      mana_cost: '{5}{G}',
      cmc: 6,
      type_line: 'Creature — Beast',
      power: '6',
      toughness: '5',
      colors: ['G'],
      oracle_text: "When this creature enters, return up to two lands you control to their owner's hand.",
    };
    await withTable(card, async (table) => {
      const landsBefore = (table.game.state.battlefield || []).filter(
        (p: any) => String(p.controller) === SWEEP_P1 && /\bland\b/i.test(String(p.card?.type_line || '')),
      ).length;
      expect(landsBefore).toBeGreaterThanOrEqual(2);

      await table.handlers[SWEEP_P1].requestCastSpell({ gameId: table.gameId, cardId: SWEEP_SOURCE_CARD_ID });
      await resolveAll(table);

      const landsAfter = (table.game.state.battlefield || []).filter(
        (p: any) => String(p.controller) === SWEEP_P1 && /\bland\b/i.test(String(p.card?.type_line || '')),
      ).length;
      expect(landsAfter).toBeLessThan(landsBefore);
      expect(table.game.state.oracleAutomationGaps || []).toEqual([]);
    });
  });

  it('Nulltread Gargantuan prompts and puts a creature you control on top of library on ETB', async () => {
    const card: SweepCard = {
      name: 'Nulltread Gargantuan',
      mana_cost: '{1}{G}{U}',
      cmc: 3,
      type_line: 'Creature — Beast',
      power: '5',
      toughness: '6',
      colors: ['G', 'U'],
      oracle_text: "When this creature enters, put a creature you control on top of its owner's library.",
    };
    await withTable(card, async (table) => {
      const creaturesBefore = (table.game.state.battlefield || []).filter(
        (p: any) => String(p.controller) === SWEEP_P1 && /\bcreature\b/i.test(String(p.card?.type_line || '')),
      ).length;

      await table.handlers[SWEEP_P1].requestCastSpell({ gameId: table.gameId, cardId: SWEEP_SOURCE_CARD_ID });
      await resolveAll(table);

      // Entered (+1 creature) then put 1 creature on top of library (-1) => net 0 change in creature count
      const creaturesAfter = (table.game.state.battlefield || []).filter(
        (p: any) => String(p.controller) === SWEEP_P1 && /\bcreature\b/i.test(String(p.card?.type_line || '')),
      ).length;
      expect(creaturesAfter).toBe(creaturesBefore);
      expect(table.game.state.oracleAutomationGaps || []).toEqual([]);
    });
  });

  it('Nurturing Pixie prompts and returns a non-Faerie nonland permanent you control to hand on ETB', async () => {
    const card: SweepCard = {
      name: 'Nurturing Pixie',
      mana_cost: '{W}',
      cmc: 1,
      type_line: 'Creature — Faerie',
      power: '1',
      toughness: '1',
      colors: ['W'],
      oracle_text: "When this creature enters, return up to one target non-Faerie, nonland permanent you control to its owner's hand.",
    };
    await withTable(card, async (table) => {
      const handBefore = (table.game.state.zones?.[SWEEP_P1]?.hand || []).length;

      await table.handlers[SWEEP_P1].requestCastSpell({ gameId: table.gameId, cardId: SWEEP_SOURCE_CARD_ID });
      await resolveAll(table);

      // Cast 1 card from hand (-1), returned 1 non-Faerie nonland permanent to hand (+1) => hand size equals handBefore
      const handAfter = (table.game.state.zones?.[SWEEP_P1]?.hand || []).length;
      expect(handAfter).toBe(handBefore);
      expect(table.game.state.oracleAutomationGaps || []).toEqual([]);
    });
  });
});
