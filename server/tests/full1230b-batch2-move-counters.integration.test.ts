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
  const gameId = 'am99_move_ctr_' + (++seq);
  const table = openSweepTable(gameId, card);
  try {
    await body(table);
  } finally {
    closeSweepTable(gameId);
  }
}

async function resolveAll(table: SweepTable, opts?: { preferTargets?: string[] }) {
  const queue = [...(opts?.preferTargets || [])];
  for (let i = 0; i < 80; i++) {
    await sweepTick();
    const pending = pendingSweepSteps(table.gameId);
    if (pending.length) {
      const step: any = pending[0];
      if (String(step.type || '') === 'target_selection' && Array.isArray(step.validTargets) && queue.length > 0) {
        const wanted = queue[0];
        if (step.validTargets.some((t: any) => String(t?.id || t) === wanted)) {
          queue.shift();
          const h = table.handlers[String(step.playerId)];
          await h.submitResolutionResponse({ gameId: table.gameId, stepId: String(step.id), selections: [wanted], cancelled: false });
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
    const handlers = table.handlers[holder] || table.handlers[SWEEP_P1];
    await handlers.passPriority({ gameId: table.gameId });
  }
  throw new Error('Resolution did not finish');
}

describe('full_1230b Cluster 2: generic move_counters execution', () => {
  it('Spike Cannibal moves all +1/+1 counters from all creatures onto itself', async () => {
    const card: SweepCard = {
      name: 'Spike Cannibal',
      mana_cost: '{1}{B}{B}',
      cmc: 3,
      type_line: 'Creature — Spike',
      power: '0',
      toughness: '0',
      colors: ['B'],
      oracle_text:
        'This creature enters with a +1/+1 counter on it.\nWhen this creature enters, move all +1/+1 counters from all creatures onto it.',
    };
    await withTable(card, async (table) => {
      const p1Creature = (table.game.state.battlefield || []).find(
        (p: any) => p.controller === SWEEP_P1 && /creature/i.test(String(p.card?.type_line || ''))
      );
      const p2Creature = (table.game.state.battlefield || []).find(
        (p: any) => p.controller === SWEEP_P2 && /creature/i.test(String(p.card?.type_line || ''))
      );
      expect(p1Creature).toBeTruthy();
      expect(p2Creature).toBeTruthy();
      p1Creature.counters = { '+1/+1': 2 };
      p2Creature.counters = { '+1/+1': 3 };
      const totalBefore = (table.game.state.battlefield || [])
        .filter((p: any) => /creature/i.test(String(p.card?.type_line || '')))
        .reduce((sum: number, p: any) => sum + Number(p.counters?.['+1/+1'] || 0), 0);

      await table.handlers[SWEEP_P1].requestCastSpell({ gameId: table.gameId, cardId: SWEEP_SOURCE_CARD_ID });
      await resolveAll(table);

      const cannibal = (table.game.state.battlefield || []).find((p: any) => p.card?.name === card.name);
      expect(cannibal).toBeTruthy();
      expect(Number(cannibal?.counters?.['+1/+1'] || 0)).toBe(totalBefore + 1);
      const p1After: any = (table.game.state.battlefield || []).find((p: any) => p.id === p1Creature.id);
      const p2After: any = (table.game.state.battlefield || []).find((p: any) => p.id === p2Creature.id);
      expect(Number(p1After?.counters?.['+1/+1'] || 0)).toBe(0);
      expect(Number(p2After?.counters?.['+1/+1'] || 0)).toBe(0);
      expect(table.game.state.oracleAutomationGaps || []).toEqual([]);
    });
  });

  it('Simic Fluxmage moves a +1/+1 counter from itself onto target creature (and handles self-target per CR 122.5)', async () => {
    const card: SweepCard = {
      name: 'Simic Fluxmage',
      mana_cost: '{2}{U}',
      cmc: 3,
      type_line: 'Creature — Merfolk Wizard',
      power: '1',
      toughness: '2',
      colors: ['U'],
      oracle_text:
        'Evolve (Whenever a creature you control enters, if that creature has greater power or toughness than this creature, put a +1/+1 counter on this creature.)\n{1}{U}, {T}: Move a +1/+1 counter from this creature onto target creature.',
    };
    await withTable(card, async (table) => {
      await table.handlers[SWEEP_P1].requestCastSpell({ gameId: table.gameId, cardId: SWEEP_SOURCE_CARD_ID });
      await resolveAll(table);

      const perm = (table.game.state.battlefield || []).find((p: any) => p.card?.name === card.name);
      expect(perm).toBeTruthy();
      perm.summoningSickness = false;
      perm.counters = { '+1/+1': 2 };

      // Self-target first (CR 122.5: legal no-op, no automation gap)
      await table.handlers[SWEEP_P1].activateBattlefieldAbility({
        gameId: table.gameId,
        permanentId: perm.id,
        abilityId: perm.id + '-ability-0',
      });
      await resolveAll(table, { preferTargets: [perm.id] });
      expect(Number(perm.counters?.['+1/+1'] || 0)).toBe(2);
      expect(table.game.state.oracleAutomationGaps || []).toEqual([]);

      // Now target another creature
      perm.tapped = false;
      const other = (table.game.state.battlefield || []).find(
        (p: any) => p.id !== perm.id && /creature/i.test(String(p.card?.type_line || ''))
      );
      expect(other).toBeTruthy();
      const otherBefore = Number(other.counters?.['+1/+1'] || 0);
      await table.handlers[SWEEP_P1].activateBattlefieldAbility({
        gameId: table.gameId,
        permanentId: perm.id,
        abilityId: perm.id + '-ability-0',
      });
      await resolveAll(table, { preferTargets: [other.id] });
      const permAfter: any = (table.game.state.battlefield || []).find((p: any) => p.id === perm.id);
      const otherAfter: any = (table.game.state.battlefield || []).find((p: any) => p.id === other.id);
      expect(Number(permAfter?.counters?.['+1/+1'] || 0)).toBe(1);
      expect(Number(otherAfter?.counters?.['+1/+1'] || 0)).toBe(otherBefore + 1);
      expect(table.game.state.oracleAutomationGaps || []).toEqual([]);
    });
  });

  it('Cytoplast Root-Kin moves a +1/+1 counter from target creature you control onto itself', async () => {
    const card: SweepCard = {
      name: 'Cytoplast Root-Kin',
      mana_cost: '{2}{G}{G}',
      cmc: 4,
      type_line: 'Creature — Elemental Mutant',
      power: '0',
      toughness: '0',
      colors: ['G'],
      oracle_text:
        'Graft 4 (This creature enters with four +1/+1 counters on it. Whenever another creature enters, you may move a +1/+1 counter from this creature onto it.)\nWhen this creature enters, put a +1/+1 counter on each other creature you control with a +1/+1 counter on it.\n{2}: Move a +1/+1 counter from target creature you control onto this creature.',
    };
    await withTable(card, async (table) => {
      await table.handlers[SWEEP_P1].requestCastSpell({ gameId: table.gameId, cardId: SWEEP_SOURCE_CARD_ID });
      await resolveAll(table);

      const perm = (table.game.state.battlefield || []).find((p: any) => p.card?.name === card.name);
      expect(perm).toBeTruthy();
      const ally = (table.game.state.battlefield || []).find(
        (p: any) => p.id !== perm.id && p.controller === SWEEP_P1 && /creature/i.test(String(p.card?.type_line || ''))
      );
      expect(ally).toBeTruthy();
      ally.counters = { '+1/+1': 2 };
      const rootBefore = Number(perm.counters?.['+1/+1'] || 0);

      await table.handlers[SWEEP_P1].activateBattlefieldAbility({
        gameId: table.gameId,
        permanentId: perm.id,
        abilityId: perm.id + '-ability-0',
      });
      await resolveAll(table, { preferTargets: [ally.id] });

      const allyAfter: any = (table.game.state.battlefield || []).find((p: any) => p.id === ally.id);
      const rootAfter: any = (table.game.state.battlefield || []).find((p: any) => p.id === perm.id);
      expect(Number(allyAfter?.counters?.['+1/+1'] || 0)).toBe(1);
      expect(Number(rootAfter?.counters?.['+1/+1'] || 0)).toBe(rootBefore + 1);
      expect(table.game.state.oracleAutomationGaps || []).toEqual([]);
    });
  });

  it('Black Panther, Wakandan King moves all +1/+1 counters from target land you control onto target creature', async () => {
    const card: SweepCard = {
      name: 'Black Panther, Wakandan King',
      mana_cost: '{G}{W}',
      cmc: 2,
      type_line: 'Legendary Creature — Human Noble Hero',
      power: '2',
      toughness: '2',
      colors: ['G', 'W'],
      oracle_text:
        'First strike\nSurvey the Realm — Whenever Black Panther or another creature you control enters, put a +1/+1 counter on target land you control.\nMine Vibranium — {3}: Move all +1/+1 counters from target land you control onto target creature. If one or more +1/+1 counters are moved this way, you gain that much life and draw a card.',
    };
    await withTable(card, async (table) => {
      await table.handlers[SWEEP_P1].requestCastSpell({ gameId: table.gameId, cardId: SWEEP_SOURCE_CARD_ID });
      await resolveAll(table);

      const perm = (table.game.state.battlefield || []).find((p: any) => p.card?.name === card.name);
      expect(perm).toBeTruthy();
      const land = (table.game.state.battlefield || []).find(
        (p: any) => p.controller === SWEEP_P1 && /land/i.test(String(p.card?.type_line || ''))
      );
      expect(land).toBeTruthy();
      land.counters = { '+1/+1': 3 };
      const bpBefore = Number(perm.counters?.['+1/+1'] || 0);

      await table.handlers[SWEEP_P1].activateBattlefieldAbility({
        gameId: table.gameId,
        permanentId: perm.id,
        abilityId: perm.id + '-ability-0',
      });
      await resolveAll(table, { preferTargets: [land.id, perm.id] });

      const landAfter: any = (table.game.state.battlefield || []).find((p: any) => p.id === land.id);
      const bpAfter: any = (table.game.state.battlefield || []).find((p: any) => p.id === perm.id);
      expect(Number(landAfter?.counters?.['+1/+1'] || 0)).toBe(0);
      expect(Number(bpAfter?.counters?.['+1/+1'] || 0)).toBe(bpBefore + 3);
      expect(table.game.state.oracleAutomationGaps || []).toEqual([]);
    });
  });

  it('Rikku, Resourceful Guardian moves a counter from target opponent creature onto target creature you control', async () => {
    const card: SweepCard = {
      name: 'Rikku, Resourceful Guardian',
      mana_cost: '{2}{U}',
      cmc: 3,
      type_line: 'Legendary Creature — Human Artificer',
      power: '2',
      toughness: '3',
      colors: ['U'],
      oracle_text:
        "Whenever you put one or more counters on a creature, until end of turn, that creature can't be blocked by creatures your opponents control.\nSteal — {1}, {T}: Move a counter from target creature an opponent controls onto target creature you control. Activate only as a sorcery.",
    };
    await withTable(card, async (table) => {
      await table.handlers[SWEEP_P1].requestCastSpell({ gameId: table.gameId, cardId: SWEEP_SOURCE_CARD_ID });
      await resolveAll(table);

      const perm = (table.game.state.battlefield || []).find((p: any) => p.card?.name === card.name);
      expect(perm).toBeTruthy();
      perm.summoningSickness = false;
      const oppCreature = (table.game.state.battlefield || []).find(
        (p: any) => p.controller === SWEEP_P2 && /creature/i.test(String(p.card?.type_line || ''))
      );
      expect(oppCreature).toBeTruthy();
      oppCreature.counters = { '+1/+1': 2 };

      await table.handlers[SWEEP_P1].activateBattlefieldAbility({
        gameId: table.gameId,
        permanentId: perm.id,
        abilityId: perm.id + '-ability-0',
      });
      await resolveAll(table, { preferTargets: [oppCreature.id, perm.id] });

      const oppAfter: any = (table.game.state.battlefield || []).find((p: any) => p.id === oppCreature.id);
      const rikkuAfter: any = (table.game.state.battlefield || []).find((p: any) => p.id === perm.id);
      expect(Number(oppAfter?.counters?.['+1/+1'] || 0)).toBe(1);
      expect(Number(rikkuAfter?.counters?.['+1/+1'] || 0)).toBe(1);
      expect(table.game.state.oracleAutomationGaps || []).toEqual([]);
    });
  });
});
