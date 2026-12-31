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
  const gameId = 'am93_destroy_filters_' + (++seq);
  const table = openSweepTable(gameId, card);
  try {
    await body(table);
  } finally {
    closeSweepTable(gameId);
  }
}

async function resolveAll(table: SweepTable, xChoice = 2) {
  for (let i = 0; i < 80; i++) {
    await sweepTick();
    const pending = pendingSweepSteps(table.gameId);
    if (pending.length) {
      if (String((pending[0] as any)?.type || "") === "x_value_selection") {
        const h = table.handlers[String(pending[0].playerId)];
        await h.submitResolutionResponse({ gameId: table.gameId, stepId: String(pending[0].id), selections: xChoice, cancelled: false });
      } else {
        await answerSweepStep(table, pending[0], 1);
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

describe('full_1230 Cluster 1: filtered mass destroy board wipes', () => {
  it("In Garruk's Wake destroys opponent creatures and planeswalkers while keeping yours", async () => {
    const card: SweepCard = {
      name: "In Garruk's Wake",
      mana_cost: '{7}{B}{B}',
      cmc: 9,
      type_line: 'Sorcery',
      colors: ['B'],
      oracle_text: "Destroy all creatures you don't control and all planeswalkers you don't control.",
    };
    await withTable(card, async (table) => {
      const oppBefore = (table.game.state.battlefield || []).filter(
        (p: any) => String(p.controller) === SWEEP_P2 && /creature|planeswalker/i.test(String(p.card?.type_line || '')),
      );
      const myBefore = (table.game.state.battlefield || []).filter(
        (p: any) => String(p.controller) === SWEEP_P1 && /creature|planeswalker/i.test(String(p.card?.type_line || '')),
      );
      expect(oppBefore.length).toBeGreaterThan(0);
      expect(myBefore.length).toBeGreaterThan(0);

      await table.handlers[SWEEP_P1].requestCastSpell({ gameId: table.gameId, cardId: SWEEP_SOURCE_CARD_ID });
      await resolveAll(table);

      const remainingIds = new Set((table.game.state.battlefield || []).map((p: any) => String(p.id)));
      for (const p of oppBefore) expect(remainingIds.has(String(p.id))).toBe(false);
      for (const p of myBefore) expect(remainingIds.has(String(p.id))).toBe(true);
    });
  });

  it("Iridian Maelstrom destroys each creature that isn't all colors and keeps 5-color creatures", async () => {
    const card: SweepCard = {
      name: 'Iridian Maelstrom',
      mana_cost: '{W}{U}{B}{R}{G}',
      cmc: 5,
      type_line: 'Sorcery',
      colors: ['W', 'U', 'B', 'R', 'G'],
      oracle_text: "Destroy each creature that isn't all colors.",
    };
    await withTable(card, async (table) => {
      table.game.state.battlefield.push({
        id: 'perm_five_color',
        controller: SWEEP_P1,
        owner: SWEEP_P1,
        tapped: false,
        summoningSickness: false,
        counters: {},
        card: {
          id: 'card_five_color',
          name: 'Progenitus Test',
          type_line: 'Creature — Hydra Avatar',
          colors: ['W', 'U', 'B', 'R', 'G'],
          power: '5',
          toughness: '5',
          cmc: 5,
        },
      } as any);

      await table.handlers[SWEEP_P1].requestCastSpell({ gameId: table.gameId, cardId: SWEEP_SOURCE_CARD_ID });
      await resolveAll(table);

      const remainingCreatures = (table.game.state.battlefield || []).filter((p: any) =>
        /\bcreature\b/i.test(String(p.card?.type_line || '')),
      );
      expect(remainingCreatures.map((p: any) => String(p.id))).toEqual(['perm_five_color']);
    });
  });

  it('Slash the Ranks destroys non-commander creatures and planeswalkers and keeps commanders', async () => {
    const card: SweepCard = {
      name: 'Slash the Ranks',
      mana_cost: '{3}{W}{W}',
      cmc: 5,
      type_line: 'Sorcery',
      colors: ['W'],
      oracle_text: 'Destroy all creatures and planeswalkers except for commanders.',
    };
    await withTable(card, async (table) => {
      table.game.state.battlefield.push({
        id: 'perm_my_cmdr',
        controller: SWEEP_P1,
        owner: SWEEP_P1,
        isCommander: true,
        tapped: false,
        summoningSickness: false,
        counters: {},
        card: {
          id: 'card_my_cmdr',
          name: 'Test Commander',
          type_line: 'Legendary Creature — Knight',
          colors: ['W'],
          power: '3',
          toughness: '3',
          cmc: 3,
        },
      } as any);

      await table.handlers[SWEEP_P1].requestCastSpell({ gameId: table.gameId, cardId: SWEEP_SOURCE_CARD_ID });
      await resolveAll(table);

      const remaining = (table.game.state.battlefield || []).filter((p: any) =>
        /creature|planeswalker/i.test(String(p.card?.type_line || '')),
      );
      expect(remaining.map((p: any) => String(p.id))).toEqual(['perm_my_cmdr']);
    });
  });

  it("Winds of Rath destroys unenchanted creatures and keeps enchanted ones", async () => {
    const card: SweepCard = {
      name: 'Winds of Rath',
      mana_cost: '{3}{W}{W}',
      cmc: 5,
      type_line: 'Sorcery',
      colors: ['W'],
      oracle_text: "Destroy all creatures that aren't enchanted. They can't be regenerated.",
    };
    await withTable(card, async (table) => {
      const auraTargets = new Set(
        (table.game.state.battlefield || [])
          .filter((p: any) => /\baura\b/i.test(String(p.card?.type_line || '')) && p.attachedTo)
          .map((p: any) => String(p.attachedTo)),
      );
      expect(auraTargets.size).toBeGreaterThan(0);

      await table.handlers[SWEEP_P1].requestCastSpell({ gameId: table.gameId, cardId: SWEEP_SOURCE_CARD_ID });
      await resolveAll(table);

      const remainingCreatures = (table.game.state.battlefield || []).filter((p: any) =>
        /\bcreature\b/i.test(String(p.card?.type_line || '')),
      );
      expect(remainingCreatures.length).toBeGreaterThan(0);
      for (const c of remainingCreatures) {
        expect(auraTargets.has(String(c.id))).toBe(true);
      }
    });
  });

  it('Forced March destroys creatures with mana value X or less and keeps higher-MV creatures', async () => {
    const card: SweepCard = {
      name: 'Forced March',
      mana_cost: '{X}{B}{B}{B}',
      cmc: 3,
      type_line: 'Sorcery',
      colors: ['B'],
      oracle_text: 'Destroy all creatures with mana value X or less.',
    };
    await withTable(card, async (table) => {
      table.game.state.battlefield.push({
        id: 'perm_big_creature',
        controller: SWEEP_P2,
        owner: SWEEP_P2,
        tapped: false,
        summoningSickness: false,
        counters: {},
        card: {
          id: 'card_big_creature',
          name: 'Big Wurm',
          type_line: 'Creature — Wurm',
          colors: ['G'],
          power: '6',
          toughness: '6',
          cmc: 6,
          mana_cost: '{4}{G}{G}',
        },
      } as any);

      await table.handlers[SWEEP_P1].requestCastSpell({ gameId: table.gameId, cardId: SWEEP_SOURCE_CARD_ID });
      await resolveAll(table, 2);

      const remainingIds = new Set((table.game.state.battlefield || []).map((p: any) => String(p.id)));
      expect(remainingIds.has('perm_big_creature')).toBe(true);
      const lowMvRemaining = (table.game.state.battlefield || []).filter(
        (p: any) => /\bcreature\b/i.test(String(p.card?.type_line || '')) && Number(p.card?.cmc ?? 0) <= 2,
      );
      expect(lowMvRemaining).toEqual([]);
    });
  });

  it('Meltdown destroys artifacts with mana value X or less and keeps higher-MV artifacts', async () => {
    const card: SweepCard = {
      name: 'Meltdown',
      mana_cost: '{X}{R}',
      cmc: 1,
      type_line: 'Sorcery',
      colors: ['R'],
      oracle_text: 'Destroy each artifact with mana value X or less.',
    };
    await withTable(card, async (table) => {
      table.game.state.battlefield.push({
        id: 'perm_big_artifact',
        controller: SWEEP_P2,
        owner: SWEEP_P2,
        tapped: false,
        summoningSickness: false,
        counters: {},
        card: {
          id: 'card_big_artifact',
          name: 'Gilded Lotus Test',
          type_line: 'Artifact',
          colors: [],
          cmc: 5,
          mana_cost: '{5}',
        },
      } as any);

      await table.handlers[SWEEP_P1].requestCastSpell({ gameId: table.gameId, cardId: SWEEP_SOURCE_CARD_ID });
      await resolveAll(table, 2);

      const remainingIds = new Set((table.game.state.battlefield || []).map((p: any) => String(p.id)));
      expect(remainingIds.has('perm_big_artifact')).toBe(true);
      const lowMvArtifacts = (table.game.state.battlefield || []).filter(
        (p: any) => /\bartifact\b/i.test(String(p.card?.type_line || '')) && Number(p.card?.cmc ?? 0) <= 2,
      );
      expect(lowMvArtifacts).toEqual([]);
    });
  });
});
