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
  const gameId = 'am93c_xvalue_' + (++seq);
  const table = openSweepTable(gameId, card);
  try {
    await body(table);
  } finally {
    closeSweepTable(gameId);
  }
}

type ResolveOptions = {
  chosenX?: number;
  lifePayment?: number;
  preferTargetIds?: string[];
};

async function resolveAll(table: SweepTable, opts: ResolveOptions = {}) {
  for (let i = 0; i < 100; i++) {
    await sweepTick();
    const pending = pendingSweepSteps(table.gameId);
    if (pending.length) {
      const step: any = pending[0];
      const h = table.handlers[String(step.playerId || SWEEP_P1)] || table.handlers[SWEEP_P1];
      if (opts.chosenX !== undefined && step.type === 'x_value_selection') {
        await h.submitResolutionResponse({
          gameId: table.gameId,
          stepId: String(step.id),
          selections: opts.chosenX,
          cancelled: false,
        });
      } else if (opts.lifePayment !== undefined && step.type === 'life_payment') {
        await h.submitResolutionResponse({
          gameId: table.gameId,
          stepId: String(step.id),
          selections: opts.lifePayment,
          cancelled: false,
        });
      } else if (
        opts.preferTargetIds?.length
        && step.type === 'target_selection'
        && Array.isArray(step.validTargets)
      ) {
        const validIds = new Set(step.validTargets.map((t: any) => String(t?.id ?? t)));
        const picked = opts.preferTargetIds.filter((id) => validIds.has(id));
        if (picked.length >= Number(step.minTargets ?? 1)) {
          await h.submitResolutionResponse({
            gameId: table.gameId,
            stepId: String(step.id),
            selections: picked.slice(0, Number(step.maxTargets ?? picked.length)),
            cancelled: false,
          });
        } else {
          await answerSweepStep(table, step, 1);
        }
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

describe('full_1230 Cluster 5: sacrifice-X costs, monstrosity X, pay-X-life, and dying-counter X', () => {
  it('Devastating Summons sacrifices X=2 lands and creates two 2/2 Elemental tokens', async () => {
    const card: SweepCard = {
      name: 'Devastating Summons',
      mana_cost: '{R}',
      cmc: 1,
      type_line: 'Sorcery',
      colors: ['R'],
      oracle_text: 'As an additional cost to cast this spell, sacrifice X lands.\nCreate two X/X red Elemental creature tokens.',
    };
    await withTable(card, async (table) => {
      const landsBefore = (table.game.state.battlefield || []).filter(
        (p: any) => p.controller === SWEEP_P1 && /\bland\b/i.test(String(p.card?.type_line || '')),
      ).length;
      expect(landsBefore).toBeGreaterThanOrEqual(2);

      await table.handlers[SWEEP_P1].requestCastSpell({ gameId: table.gameId, cardId: SWEEP_SOURCE_CARD_ID });
      await resolveAll(table, { chosenX: 2 });

      const landsAfter = (table.game.state.battlefield || []).filter(
        (p: any) => p.controller === SWEEP_P1 && /\bland\b/i.test(String(p.card?.type_line || '')),
      ).length;
      const elementals = (table.game.state.battlefield || []).filter(
        (p: any) => p.controller === SWEEP_P1 && /elemental/i.test(String(p.card?.name || p.card?.type_line || '')),
      );
      expect(landsAfter).toBe(landsBefore - 2);
      expect(elementals.length).toBe(2);
      for (const tok of elementals) {
        expect(Number(tok.basePower ?? tok.card?.power)).toBe(2);
        expect(Number(tok.baseToughness ?? tok.card?.toughness)).toBe(2);
      }
      expect(table.game.state.oracleAutomationGaps || []).toEqual([]);
    });
  });

  it('Eliminate the Competition sacrifices X=2 creatures and destroys 2 target creatures', async () => {
    const card: SweepCard = {
      name: 'Eliminate the Competition',
      mana_cost: '{4}{B}',
      cmc: 5,
      type_line: 'Sorcery',
      colors: ['B'],
      oracle_text: 'As an additional cost to cast this spell, sacrifice X creatures.\nDestroy X target creatures.',
    };
    await withTable(card, async (table) => {
      const bf = table.game.state.battlefield as any[];
      bf.push(
        {
          id: 'am93_p1_c2',
          controller: SWEEP_P1,
          owner: SWEEP_P1,
          tapped: false,
          card: { id: 'am93_p1_c2_card', name: 'P1 Bear 2', type_line: 'Creature — Bear', power: '2', toughness: '2', cmc: 2 },
          basePower: 2,
          baseToughness: 2,
        },
        {
          id: 'am93_p2_c2',
          controller: SWEEP_P2,
          owner: SWEEP_P2,
          tapped: false,
          card: { id: 'am93_p2_c2_card', name: 'P2 Bear 2', type_line: 'Creature — Bear', power: '2', toughness: '2', cmc: 2 },
          basePower: 2,
          baseToughness: 2,
        },
      );
      const p1CreaturesBefore = bf.filter((p) => p.controller === SWEEP_P1 && /\bcreature\b/i.test(String(p.card?.type_line || ''))).length;
      const p2Creatures = bf.filter((p) => p.controller === SWEEP_P2 && /\bcreature\b/i.test(String(p.card?.type_line || '')));
      expect(p1CreaturesBefore).toBeGreaterThanOrEqual(2);
      expect(p2Creatures.length).toBeGreaterThanOrEqual(2);
      const targetIds = p2Creatures.slice(0, 2).map((p) => String(p.id));

      await table.handlers[SWEEP_P1].requestCastSpell({ gameId: table.gameId, cardId: SWEEP_SOURCE_CARD_ID });
      await resolveAll(table, { chosenX: 2, preferTargetIds: targetIds });

      const p1CreaturesAfter = (table.game.state.battlefield || []).filter(
        (p: any) => p.controller === SWEEP_P1 && /\bcreature\b/i.test(String(p.card?.type_line || '')),
      ).length;
      const remainingTargets = (table.game.state.battlefield || []).filter((p: any) => targetIds.includes(String(p.id)));
      expect(p1CreaturesAfter).toBe(p1CreaturesBefore - 2);
      expect(remainingTargets.length).toBe(0);
      expect(table.game.state.oracleAutomationGaps || []).toEqual([]);
    });
  });

  it('Immoral Bargain sacrifices X=1 creature and destroys 1 target nonland permanent', async () => {
    const card: SweepCard = {
      name: 'Immoral Bargain',
      mana_cost: '{1}{B}{G}',
      cmc: 3,
      type_line: 'Sorcery',
      colors: ['B', 'G'],
      oracle_text: 'As an additional cost to cast this spell, sacrifice X creatures.\nDestroy X target nonland permanents.',
    };
    await withTable(card, async (table) => {
      const bf = table.game.state.battlefield as any[];
      const p1CreaturesBefore = bf.filter((p) => p.controller === SWEEP_P1 && /\bcreature\b/i.test(String(p.card?.type_line || ''))).length;
      const p2Nonland = bf.find((p) => p.controller === SWEEP_P2 && !/\bland\b/i.test(String(p.card?.type_line || '')));
      expect(p1CreaturesBefore).toBeGreaterThanOrEqual(1);
      expect(p2Nonland).toBeTruthy();

      await table.handlers[SWEEP_P1].requestCastSpell({ gameId: table.gameId, cardId: SWEEP_SOURCE_CARD_ID });
      await resolveAll(table, { chosenX: 1, preferTargetIds: [String(p2Nonland.id)] });

      const p1CreaturesAfter = (table.game.state.battlefield || []).filter(
        (p: any) => p.controller === SWEEP_P1 && /\bcreature\b/i.test(String(p.card?.type_line || '')),
      ).length;
      const stillThere = (table.game.state.battlefield || []).some((p: any) => String(p.id) === String(p2Nonland.id));
      expect(p1CreaturesAfter).toBe(p1CreaturesBefore - 1);
      expect(stillThere).toBe(false);
      expect(table.game.state.oracleAutomationGaps || []).toEqual([]);
    });
  });

  it('Hydra Broodmaster monstrosity X=2 creates two 2/2 Hydra tokens via trigger', async () => {
    const card: SweepCard = {
      name: 'Hydra Broodmaster',
      mana_cost: '{4}{G}{G}',
      cmc: 6,
      type_line: 'Creature — Hydra',
      power: '7',
      toughness: '7',
      colors: ['G'],
      oracle_text: '{X}{X}{G}: Monstrosity X. (If this creature isn\'t monstrous, put X +1/+1 counters on it and it becomes monstrous.)\nWhen this creature becomes monstrous, create X X/X green Hydra creature tokens.',
    };
    await withTable(card, async (table) => {
      const perm = await castAndFindPerm(table, card.name);
      await table.handlers[SWEEP_P1].activateBattlefieldAbility({
        gameId: table.gameId,
        permanentId: perm.id,
        abilityId: SWEEP_SOURCE_CARD_ID + '-ability-0',
        xValue: 2,
      });
      await resolveAll(table, { chosenX: 2 });

      const livePerm = (table.game.state.battlefield || []).find((p: any) => p.id === perm.id);
      expect(livePerm?.isMonstrous).toBe(true);
      expect(Number(livePerm?.counters?.['+1/+1'] || 0)).toBe(2);
      const tokens = (table.game.state.battlefield || []).filter(
        (p: any) => p.id !== perm.id && p.controller === SWEEP_P1 && /hydra/i.test(String(p.card?.name || p.card?.type_line || '')),
      );
      expect(tokens.length).toBe(2);
      for (const tok of tokens) {
        expect(Number(tok.basePower ?? tok.card?.power)).toBe(2);
        expect(Number(tok.baseToughness ?? tok.card?.toughness)).toBe(2);
      }
      expect(table.game.state.oracleAutomationGaps || []).toEqual([]);
    });
  });

  it('Unwilling Vessel creates an X/X Spirit token on death where X is total counters on it', async () => {
    const card: SweepCard = {
      name: 'Unwilling Vessel',
      mana_cost: '{2}{U}',
      cmc: 3,
      type_line: 'Creature — Human Wizard',
      power: '3',
      toughness: '2',
      colors: ['U'],
      oracle_text: 'Vigilance\nEerie — Whenever an enchantment you control enters and whenever you fully unlock a Room, put a possession counter on this creature.\nWhen this creature dies, create an X/X blue Spirit creature token with flying, where X is the number of counters on this creature.',
    };
    await withTable(card, async (table) => {
      const perm = await castAndFindPerm(table, card.name);
      perm.counters = { possession: 2, '+1/+1': 1 };

      table.game.movePermanentToGraveyard(String(perm.id), true);
      await resolveAll(table);

      const spirits = (table.game.state.battlefield || []).filter(
        (p: any) => p.controller === SWEEP_P1 && /spirit/i.test(String(p.card?.name || p.card?.type_line || '')),
      );
      expect(spirits.length).toBe(1);
      expect(Number(spirits[0].basePower ?? spirits[0].card?.power)).toBe(3);
      expect(Number(spirits[0].baseToughness ?? spirits[0].card?.toughness)).toBe(3);
      expect(table.game.state.oracleAutomationGaps || []).toEqual([]);
    });
  });

  it('Mister Gutsy creates X Junk tokens on death where X is its +1/+1 counters', async () => {
    const card: SweepCard = {
      name: 'Mister Gutsy',
      mana_cost: '{2}',
      cmc: 2,
      type_line: 'Artifact Creature — Robot Soldier',
      power: '2',
      toughness: '2',
      colors: [],
      oracle_text: 'Whenever you cast an Aura or Equipment spell, put a +1/+1 counter on this creature.\nWhen this creature dies, create X Junk tokens, where X is the number of +1/+1 counters on it. (They\'re artifacts with "{T}, Sacrifice this token: Exile the top card of your library. You may play that card this turn. Activate only as a sorcery.")',
    };
    await withTable(card, async (table) => {
      const perm = await castAndFindPerm(table, card.name);
      perm.counters = { '+1/+1': 2 };

      table.game.movePermanentToGraveyard(String(perm.id), true);
      await resolveAll(table);

      const junks = (table.game.state.battlefield || []).filter(
        (p: any) => p.controller === SWEEP_P1 && /junk/i.test(String(p.card?.name || p.card?.type_line || '')),
      );
      expect(junks.length).toBe(2);
      expect(table.game.state.oracleAutomationGaps || []).toEqual([]);
    });
  });

  it('Necrologia pays X=3 life and draws 3 cards during end step', async () => {
    const card: SweepCard = {
      name: 'Necrologia',
      mana_cost: '{3}{B}{B}',
      cmc: 5,
      type_line: 'Instant',
      colors: ['B'],
      oracle_text: 'Cast this spell only during your end step.\nAs an additional cost to cast this spell, pay X life.\nDraw X cards.',
    };
    await withTable(card, async (table) => {
      table.game.state.phase = 'ending';
      table.game.state.step = 'END_STEP';
      const lifeBefore = Number((table.game.state.life || {})[SWEEP_P1] ?? 40);
      const handBefore = ((table.game.state.zones as any)?.[SWEEP_P1]?.hand || []).length;

      await table.handlers[SWEEP_P1].requestCastSpell({ gameId: table.gameId, cardId: SWEEP_SOURCE_CARD_ID });
      await resolveAll(table, { lifePayment: 3 });

      const lifeAfter = Number((table.game.state.life || {})[SWEEP_P1] ?? 40);
      const handAfter = ((table.game.state.zones as any)?.[SWEEP_P1]?.hand || []).length;
      expect(lifeAfter).toBe(lifeBefore - 3);
      // Hand loses Necrologia (-1) and draws 3 (+3) => +2 net
      expect(handAfter).toBe(handBefore - 1 + 3);
      expect(table.game.state.oracleAutomationGaps || []).toEqual([]);
    });
  });
});
