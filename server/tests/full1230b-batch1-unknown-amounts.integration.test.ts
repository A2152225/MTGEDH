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
  const gameId = 'am99_unk_amt_' + (++seq);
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

describe('full_1230b Cluster 1: generic unknown-amount quantities', () => {
  it('The Goose Mother enters with X +1/+1 counters and creates half X Food tokens rounded up', async () => {
    const card: SweepCard = {
      name: 'The Goose Mother',
      mana_cost: '{X}{G}{U}',
      cmc: 2,
      type_line: 'Legendary Creature — Bird Hydra',
      power: '2',
      toughness: '2',
      colors: ['G', 'U'],
      oracle_text:
        'Flying\nThe Goose Mother enters with X +1/+1 counters on it.\nWhen The Goose Mother enters, create half X Food tokens, rounded up.\nWhenever The Goose Mother attacks, you may sacrifice a Food. If you do, draw a card.',
    };
    await withTable(card, async (table) => {
      const foodsBefore = (table.game.state.battlefield || []).filter(
        (p: any) => p.controller === SWEEP_P1 && p.isToken && /food/i.test(String(p.card?.name || p.card?.type_line || ""))
      ).length;
      await table.handlers[SWEEP_P1].requestCastSpell({ gameId: table.gameId, cardId: SWEEP_SOURCE_CARD_ID });
      await resolveAll(table, { xChoice: 3 });

      const perm = (table.game.state.battlefield || []).find((p: any) => p.card?.name === card.name);
      expect(perm).toBeTruthy();
      expect(Number(perm?.counters?.['+1/+1'] || 0)).toBe(3);

      const foods = (table.game.state.battlefield || []).filter(
        (p: any) => p.controller === SWEEP_P1 && p.isToken && /food/i.test(String(p.card?.name || p.card?.type_line || ''))
      );
      expect(foods.length - foodsBefore).toBe(2);
      expect(table.game.state.oracleAutomationGaps || []).toEqual([]);
    });
  });

  it('Soulgorger Orgg ETB makes controller lose all but 1 life', async () => {
    const card: SweepCard = {
      name: 'Soulgorger Orgg',
      mana_cost: '{3}{R}{R}',
      cmc: 5,
      type_line: 'Creature — Nightmare Orgg',
      power: '6',
      toughness: '6',
      colors: ['R'],
      oracle_text:
        'Trample\nWhen this creature enters, you lose all but 1 life.\nWhen this creature leaves the battlefield, you gain life equal to the life you lost when it entered.',
    };
    await withTable(card, async (table) => {
      await table.handlers[SWEEP_P1].requestCastSpell({ gameId: table.gameId, cardId: SWEEP_SOURCE_CARD_ID });
      await resolveAll(table);

      expect(Number((table.game.state.life || {})[SWEEP_P1] ?? 40)).toBe(1);
      expect(table.game.state.oracleAutomationGaps || []).toEqual([]);
    });
  });

  it('Spock, Voice of Reason draws a card for each nontoken permanent you control that entered this turn', async () => {
    const card: SweepCard = {
      name: 'Spock, Voice of Reason',
      mana_cost: '{2}{U}',
      cmc: 3,
      type_line: 'Legendary Creature — Vulcan Human Scientist',
      power: '3',
      toughness: '2',
      colors: ['U'],
      oracle_text: '{2}, {T}: Draw a card for each nontoken permanent you control that entered this turn.',
    };
    await withTable(card, async (table) => {
      await table.handlers[SWEEP_P1].requestCastSpell({ gameId: table.gameId, cardId: SWEEP_SOURCE_CARD_ID });
      await resolveAll(table);

      const perm = (table.game.state.battlefield || []).find((p: any) => p.card?.name === card.name);
      expect(perm).toBeTruthy();
      perm.summoningSickness = false;
      perm.enteredThisTurn = true;
      // Add a second nontoken permanent that entered this turn + a token that entered this turn (should not count)
      (table.game.state.battlefield as any[]).push(
        { id: 'nt_entered', controller: SWEEP_P1, owner: SWEEP_P1, tapped: false, enteredThisTurn: true, isToken: false, card: { id: 'nt_entered_c', name: 'Relic', type_line: 'Artifact' } },
        { id: 'tok_entered', controller: SWEEP_P1, owner: SWEEP_P1, tapped: false, enteredThisTurn: true, isToken: true, card: { id: 'tok_entered_c', name: 'Food', type_line: 'Token Artifact — Food' } },
      );

      const handBefore = ((table.game.state.zones as any)[SWEEP_P1]?.hand || []).length;
      await table.handlers[SWEEP_P1].activateBattlefieldAbility({
        gameId: table.gameId,
        permanentId: perm.id,
        abilityId: perm.id + '-ability-0',
      });
      await resolveAll(table);

      const handAfter = ((table.game.state.zones as any)[SWEEP_P1]?.hand || []).length;
      expect(handAfter - handBefore).toBe(2);
      expect(table.game.state.oracleAutomationGaps || []).toEqual([]);
    });
  });

  it('Tainted Sigil gains life equal to the total life lost by all players this turn', async () => {
    const card: SweepCard = {
      name: 'Tainted Sigil',
      mana_cost: '{1}{W}{B}',
      cmc: 3,
      type_line: 'Artifact',
      colors: ['B', 'W'],
      oracle_text: '{T}, Sacrifice this artifact: You gain life equal to the total life lost by all players this turn. (Damage causes loss of life.)',
    };
    await withTable(card, async (table) => {
      await table.handlers[SWEEP_P1].requestCastSpell({ gameId: table.gameId, cardId: SWEEP_SOURCE_CARD_ID });
      await resolveAll(table);

      const perm = (table.game.state.battlefield || []).find((p: any) => p.card?.name === card.name);
      expect(perm).toBeTruthy();
      (table.game.state as any).lifeLostThisTurn = { [SWEEP_P1]: 3, [SWEEP_P2]: 4 };

      const lifeBefore = Number((table.game.state.life || {})[SWEEP_P1] ?? 40);
      await table.handlers[SWEEP_P1].activateBattlefieldAbility({
        gameId: table.gameId,
        permanentId: perm.id,
        abilityId: perm.id + '-ability-0',
      });
      await resolveAll(table);

      expect(Number((table.game.state.life || {})[SWEEP_P1] ?? 40)).toBe(lifeBefore + 7);
      expect(table.game.state.oracleAutomationGaps || []).toEqual([]);
    });
  });

  it('Misty Knight, Hero for Hire draws a card for each card you discarded this turn', async () => {
    const card: SweepCard = {
      name: 'Misty Knight, Hero for Hire',
      mana_cost: '{1}{R}',
      cmc: 2,
      type_line: 'Legendary Creature — Human Detective Hero',
      power: '3',
      toughness: '1',
      colors: ['R'],
      oracle_text: "{2}, {T}, Discard a card: Draw a card for each card you've discarded this turn.",
    };
    await withTable(card, async (table) => {
      await table.handlers[SWEEP_P1].requestCastSpell({ gameId: table.gameId, cardId: SWEEP_SOURCE_CARD_ID });
      await resolveAll(table);

      const perm = (table.game.state.battlefield || []).find((p: any) => p.card?.name === card.name);
      expect(perm).toBeTruthy();
      perm.summoningSickness = false;
      (table.game.state as any).cardsDiscardedThisTurn = { [SWEEP_P1]: 1 };
      ((table.game.state.zones as any)[SWEEP_P1].hand as any[]).push({
        id: 'discard_fodder_1',
        name: 'Mountain',
        type_line: 'Basic Land — Mountain',
      });

      const handBefore = ((table.game.state.zones as any)[SWEEP_P1]?.hand || []).length;
      await table.handlers[SWEEP_P1].activateBattlefieldAbility({
        gameId: table.gameId,
        permanentId: perm.id,
        abilityId: perm.id + '-ability-0',
      });
      await resolveAll(table);

      const handAfter = ((table.game.state.zones as any)[SWEEP_P1]?.hand || []).length;
      // Discarded 1 (making total discarded this turn >= 2), drew >= 2 -> net >= +1
      expect(handAfter).toBeGreaterThanOrEqual(handBefore + 1);
      expect(table.game.state.oracleAutomationGaps || []).toEqual([]);
    });
  });

  it('The Master of Lake-town death trigger draws a card for each graveyard with seven or more cards', async () => {
    const card: SweepCard = {
      name: 'The Master of Lake-town',
      mana_cost: '{1}{B}{B}',
      cmc: 3,
      type_line: 'Legendary Creature — Human Advisor',
      power: '3',
      toughness: '2',
      colors: ['B'],
      oracle_text:
        'Deathtouch\nWhenever a player loses life, that player mills that many cards. (Damage causes loss of life.)\nWhen The Master of Lake-town dies, draw a card for each graveyard with seven or more cards in it.',
    };
    await withTable(card, async (table) => {
      await table.handlers[SWEEP_P1].requestCastSpell({ gameId: table.gameId, cardId: SWEEP_SOURCE_CARD_ID });
      await resolveAll(table);

      const perm = (table.game.state.battlefield || []).find((p: any) => p.card?.name === card.name);
      expect(perm).toBeTruthy();

      // Put 7 cards in P1 graveyard and 7 cards in P2 graveyard
      const mkGy = (prefix: string) =>
        Array.from({ length: 7 }, (_, i) => ({ id: prefix + i, name: 'Plains', type_line: 'Basic Land — Plains' }));
      (table.game.state.zones as any)[SWEEP_P1].graveyard = mkGy('p1_gy_');
      (table.game.state.zones as any)[SWEEP_P2].graveyard = mkGy('p2_gy_');

      const handBefore = ((table.game.state.zones as any)[SWEEP_P1]?.hand || []).length;
      table.game.movePermanentToGraveyard(String(perm.id), true);
      await resolveAll(table);

      const handAfter = ((table.game.state.zones as any)[SWEEP_P1]?.hand || []).length;
      expect(handAfter - handBefore).toBe(2);
      expect(table.game.state.oracleAutomationGaps || []).toEqual([]);
    });
  });

  it('Torture Chamber removes all pain counters as cost and deals that much damage to target creature', async () => {
    const card: SweepCard = {
      name: 'Torture Chamber',
      mana_cost: '{3}',
      cmc: 3,
      type_line: 'Artifact',
      colors: [],
      oracle_text:
        'At the beginning of your upkeep, put a pain counter on this artifact.\nAt the beginning of your end step, this artifact deals damage to you equal to the number of pain counters on it.\n{1}, {T}, Remove all pain counters from this artifact: It deals damage to target creature equal to the number of pain counters removed this way.',
    };
    await withTable(card, async (table) => {
      await table.handlers[SWEEP_P1].requestCastSpell({ gameId: table.gameId, cardId: SWEEP_SOURCE_CARD_ID });
      await resolveAll(table);

      const perm = (table.game.state.battlefield || []).find((p: any) => p.card?.name === card.name);
      expect(perm).toBeTruthy();
      perm.counters = { pain: 3 };

      const oppCreature = (table.game.state.battlefield || []).find(
        (p: any) => p.controller === SWEEP_P2 && /creature/i.test(String(p.card?.type_line || ''))
      );
      expect(oppCreature).toBeTruthy();
      // Give it toughness 5 so we can observe damage cleanly
      oppCreature.baseToughness = 5;
      if (oppCreature.card) oppCreature.card.toughness = '5';

      await table.handlers[SWEEP_P1].activateBattlefieldAbility({
        gameId: table.gameId,
        permanentId: perm.id,
        abilityId: perm.id + '-ability-0',
      });
      await resolveAll(table, { preferTargetId: oppCreature.id });

      expect(Number(perm.counters?.pain || 0)).toBe(0);
      const oppAfter: any = (table.game.state.battlefield || []).find((p: any) => p.id === oppCreature.id);
      expect(oppAfter).toBeTruthy();
      expect(Number(oppAfter.damage || oppAfter.markedDamage || 0)).toBe(3);
      expect(table.game.state.oracleAutomationGaps || []).toEqual([]);
    });
  });
});
