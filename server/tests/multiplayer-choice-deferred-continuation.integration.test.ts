import { beforeAll, describe, expect, it } from 'vitest';
import { closeSweepTable, initOutcomeSweepHarness, openSweepTable, pendingSweepSteps, sweepTick, type SweepTable } from '../scripts/outcome-sweep/sweepHarness.js';
import { SWEEP_P1, SWEEP_P2, SWEEP_SOURCE_CARD_ID, type SweepCard } from '../scripts/outcome-sweep/sweepBoard.js';
import { answerSweepStep } from '../scripts/outcome-sweep/sweepResponder.js';

process.env.SQLITE_FILE = ':memory:';

beforeAll(async () => { await initOutcomeSweepHarness(); });

const colorCard: SweepCard = {
  name: 'Chromatic Reckoning', mana_cost: '{3}{C}{C}', cmc: 5, type_line: 'Sorcery', colors: [],
  oracle_text: "Each player chooses a color. Then exile each permanent unless it's colorless or it's only the color its controller chose.",
};
const lifeCard: SweepCard = {
  name: 'Swarm of Offerings', mana_cost: '{6}{B}', cmc: 7, type_line: 'Sorcery', colors: ['B'],
  oracle_text: 'Starting with you, each player may pay any amount of life. Repeat this process until no one pays life. Each player creates a 1/1 black Rat creature token for each 1 life they paid this way.',
};

let index = 0;
async function withTable(card: SweepCard, body: (table: SweepTable) => Promise<void>) {
  const gameId = 'am90b_multiplayer_choice_' + (++index);
  const table = openSweepTable(gameId, card);
  try { await body(table); } finally { closeSweepTable(gameId); }
}

async function advance(table: SweepTable, stopKind?: string) {
  for (let i = 0; i < 80; i++) {
    await sweepTick();
    const pending = pendingSweepSteps(table.gameId);
    if (pending.length) {
      if (stopKind && pending[0].oracleIrSweepChoiceKind === stopKind) return pending;
      await answerSweepStep(table, pending[0], 1);
      continue;
    }
    if ((table.game.state.stack || []).length === 0) {
      await sweepTick();
      if ((table.game.state.stack || []).length === 0 && pendingSweepSteps(table.gameId).length === 0) return [];
      continue;
    }
    const holder = String(table.game.state.priority || SWEEP_P1);
    const handlers = table.handlers[holder] || table.handlers[SWEEP_P1];
    await handlers.passPriority({ gameId: table.gameId });
  }
  throw new Error('Resolution did not finish');
}

async function cast(table: SweepTable) {
  await table.handlers[SWEEP_P1].requestCastSpell({ gameId: table.gameId, cardId: SWEEP_SOURCE_CARD_ID });
}

async function submit(table: SweepTable, step: any, selections: any) {
  const handler = table.handlers[String(step.playerId)];
  await handler.submitResolutionResponse({
    gameId: table.gameId, stepId: String(step.id), selections, cancelled: false,
  });
}

const errors = (table: SweepTable) => table.emitted.filter((e) => e.event === 'error').map((e) => e.payload);

describe('live multiplayer resolution choices wait for every player', () => {
  it('keeps colorless permanents and each controller\'s chosen color', async () => {
    await withTable(colorCard, async (table) => {
      await cast(table);
      const pending = await advance(table, 'color_keep_exile');
      expect(pending).toHaveLength(2);
      const before = table.game.state.battlefield.map((p: any) => String(p.id));
      const initial = [...table.game.state.battlefield];
      expect(initial.length).toBeGreaterThan(0);

      const first = pendingSweepSteps(table.gameId)[0];
      await submit(table, first, ['green']);
      expect(errors(table)).toEqual([]);
      expect(table.game.state.battlefield.map((p: any) => String(p.id))).toEqual(before);
      await sweepTick();
      expect(table.game.state.battlefield.map((p: any) => String(p.id))).toEqual(before);

      const second = pendingSweepSteps(table.gameId)[0];
      expect(second?.playerId).not.toBe(first.playerId);
      await submit(table, second, ['white']);
      await advance(table);
      expect(errors(table)).toEqual([]);

      const finalIds = new Set(table.game.state.battlefield.map((p: any) => String(p.id)));
      for (const p of initial) {
        const colors: string[] = p.card?.colors || [];
        const chosen = String(p.controller) === String(first.playerId) ? 'G' : 'W';
        if (p.card?.name === 'Sweep Aura') continue;
        const kept = colors.length === 0 || (colors.length === 1 && colors[0] === chosen);
        expect(finalIds.has(String(p.id)), String(p.controller) + ':' + String(p.card?.name)).toBe(kept);
      }
      expect(table.game.state.oracleAutomationGaps || []).toEqual([]);
    });
  });

  it.each([0, 1, 3])('creates only the tokens paid for when each player pays %i life', async (amount) => {
    await withTable(lifeCard, async (table) => {
      await cast(table);
      const pending = await advance(table, 'pay_any_life_tokens');
      expect(pending).toHaveLength(2);
      const rats = (pid: string) => table.game.state.battlefield.filter((p: any) => p.controller === pid && p.card?.name === 'Rat').length;
      expect(rats(SWEEP_P1) + rats(SWEEP_P2)).toBe(0);
      expect(pendingSweepSteps(table.gameId).filter((s: any) => s.mayAbilityPrompt)).toEqual([]);
      const start = { ...table.game.state.life };
      for (let i = 0; i < 2; i++) {
        const step = pendingSweepSteps(table.gameId)[0];
        expect(step?.oracleIrSweepChoiceKind).toBe('pay_any_life_tokens');
        const pid = String(step.playerId);
        await submit(table, step, amount);
        if (i === 0) expect(rats(pid)).toBe(0);
      }
      await advance(table);
      expect(errors(table)).toEqual([]);
      for (const pid of [SWEEP_P1, SWEEP_P2]) {
        expect(rats(pid)).toBe(amount);
        expect(table.game.state.life[pid]).toBe(start[pid] - amount);
      }
      expect(table.game.state.oracleAutomationGaps || []).toEqual([]);
    });
  });
});
