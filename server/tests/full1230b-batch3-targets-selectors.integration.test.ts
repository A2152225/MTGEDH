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
  const gameId = 'am99_tgt_sel_' + (++seq);
  const table = openSweepTable(gameId, card);
  try {
    await body(table);
  } finally {
    closeSweepTable(gameId);
  }
}

async function resolveAll(
  table: SweepTable,
  opts?: { xChoice?: number; preferTargets?: string[]; promiseGift?: boolean }
) {
  const queue = [...(opts?.preferTargets || [])];
  for (let i = 0; i < 80; i++) {
    await sweepTick();
    const pending = pendingSweepSteps(table.gameId);
    if (pending.length) {
      const step: any = pending[0];
      const h = table.handlers[String(step.playerId)];
      if (opts?.xChoice !== undefined && String(step.type || '') === 'x_value_selection') {
        await h.submitResolutionResponse({ gameId: table.gameId, stepId: String(step.id), selections: opts.xChoice, cancelled: false });
        continue;
      }
      if (opts?.promiseGift && String(step.type || '') === 'option_choice' && Array.isArray(step.options)) {
        const yesOpt = step.options.find((o: any) => String(o?.id || '').startsWith('gift:') && String(o?.id || '') !== 'gift:none');
        if (yesOpt) {
          await h.submitResolutionResponse({ gameId: table.gameId, stepId: String(step.id), selections: String(yesOpt.id ?? yesOpt), cancelled: false });
          continue;
        }
      }
      if (String(step.type || '') === 'target_selection' && Array.isArray(step.validTargets) && queue.length > 0) {
        const minT = Number(step.minTargets ?? 1);
        const maxT = Number(step.maxTargets ?? 1);
        if (maxT >= 2 && queue.length >= 2) {
          const picked = queue.splice(0, maxT).filter((id) => step.validTargets.some((t: any) => String(t?.id || t) === id));
          if (picked.length >= minT) {
            await h.submitResolutionResponse({ gameId: table.gameId, stepId: String(step.id), selections: picked, cancelled: false });
            continue;
          }
        } else {
          const wanted = queue[0];
          if (step.validTargets.some((t: any) => String(t?.id || t) === wanted)) {
            queue.shift();
            await h.submitResolutionResponse({ gameId: table.gameId, stepId: String(step.id), selections: [wanted], cancelled: false });
            continue;
          }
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

describe('full_1230b Clusters 3 & 4: X-substituted targets/restrictions and graveyard move_zone selectors', () => {
  it('Droning Bureaucrats restricts creatures with mana value X from attacking and blocking when X is substituted', async () => {
    const card: SweepCard = {
      name: 'Droning Bureaucrats',
      mana_cost: '{3}{W}',
      cmc: 4,
      type_line: 'Creature — Human Advisor',
      power: '1',
      toughness: '4',
      colors: ['W'],
      oracle_text: "{X}, {T}: Each creature with mana value X can't attack or block this turn.",
    };
    await withTable(card, async (table) => {
      await table.handlers[SWEEP_P1].requestCastSpell({ gameId: table.gameId, cardId: SWEEP_SOURCE_CARD_ID });
      await resolveAll(table);

      const perm = (table.game.state.battlefield || []).find((p: any) => p.card?.name === card.name);
      expect(perm).toBeTruthy();
      perm.summoningSickness = false;

      // Ensure an opponent creature has mana value 2
      const oppCreature: any = (table.game.state.battlefield || []).find(
        (p: any) => p.controller === SWEEP_P2 && /creature/i.test(String(p.card?.type_line || ''))
      );
      expect(oppCreature).toBeTruthy();
      oppCreature.card.cmc = 2;
      oppCreature.card.mana_cost = '{1}{G}';

      await table.handlers[SWEEP_P1].activateBattlefieldAbility({
        gameId: table.gameId,
        permanentId: perm.id,
        abilityId: perm.id + '-ability-0',
        xValue: 2,
      } as any);
      await resolveAll(table, { xChoice: 2 });

      const oppAfter: any = (table.game.state.battlefield || []).find((p: any) => p.id === oppCreature.id);
      const effects = Array.isArray(oppAfter?.temporaryEffects) ? oppAfter.temporaryEffects : [];
      const descriptions = effects.map((e: any) => String(e?.description || '').toLowerCase());
      expect(descriptions.some((d: string) => d.includes("can't attack"))).toBe(true);
      expect(descriptions.some((d: string) => d.includes("can't block"))).toBe(true);
      expect(table.game.state.oracleAutomationGaps || []).toEqual([]);
    });
  });

  it('Orcish Settlers destroys X target lands when X is substituted to 1', async () => {
    const card: SweepCard = {
      name: 'Orcish Settlers',
      mana_cost: '{1}{R}',
      cmc: 2,
      type_line: 'Creature — Orc',
      power: '1',
      toughness: '1',
      colors: ['R'],
      oracle_text: '{X}{X}{R}, {T}, Sacrifice this creature: Destroy X target lands.',
    };
    await withTable(card, async (table) => {
      await table.handlers[SWEEP_P1].requestCastSpell({ gameId: table.gameId, cardId: SWEEP_SOURCE_CARD_ID });
      await resolveAll(table);

      const perm = (table.game.state.battlefield || []).find((p: any) => p.card?.name === card.name);
      expect(perm).toBeTruthy();
      perm.summoningSickness = false;

      const oppLand: any = (table.game.state.battlefield || []).find(
        (p: any) => p.controller === SWEEP_P2 && /land/i.test(String(p.card?.type_line || ''))
      );
      expect(oppLand).toBeTruthy();

      await table.handlers[SWEEP_P1].activateBattlefieldAbility({
        gameId: table.gameId,
        permanentId: perm.id,
        abilityId: perm.id + '-ability-0',
        xValue: 1,
      } as any);
      await resolveAll(table, { xChoice: 1, preferTargets: [oppLand.id] });

      const stillOnBf = (table.game.state.battlefield || []).some((p: any) => p.id === oppLand.id);
      expect(stillOnBf).toBe(false);
      expect(table.game.state.oracleAutomationGaps || []).toEqual([]);
    });
  });

  it('Badlands Revival resolves cleanly without player_choice_required when both targets pick the same card (CR 608.2b)', async () => {
    const card: SweepCard = {
      name: 'Badlands Revival',
      mana_cost: '{3}{B}{G}',
      cmc: 5,
      type_line: 'Sorcery',
      colors: ['B', 'G'],
      oracle_text:
        'Return up to one target creature card from your graveyard to the battlefield. Return up to one target permanent card from your graveyard to your hand.',
    };
    await withTable(card, async (table) => {
      const gy: any[] = (table.game.state.zones as any)[SWEEP_P1]?.graveyard || [];
      const gyCreature = gy.find((c: any) => /creature/i.test(String(c?.type_line || '')));
      expect(gyCreature).toBeTruthy();

      await table.handlers[SWEEP_P1].requestCastSpell({ gameId: table.gameId, cardId: SWEEP_SOURCE_CARD_ID });
      await resolveAll(table, { preferTargets: [gyCreature.id, gyCreature.id] });

      const onBf = (table.game.state.battlefield || []).some((p: any) => p.card?.id === gyCreature.id || p.card?.name === gyCreature.name);
      expect(onBf).toBe(true);
      expect(table.game.state.oracleAutomationGaps || []).toEqual([]);
    });
  });

  it('Peerless Recycling with gift promised returns two target permanent cards from your graveyard to your hand', async () => {
    const card: SweepCard = {
      name: 'Peerless Recycling',
      mana_cost: '{1}{G}',
      cmc: 2,
      type_line: 'Instant',
      colors: ['G'],
      oracle_text:
        'Gift a card (You may promise an opponent a gift as you cast this spell. If you do, they draw a card before its other effects.)\nReturn target permanent card from your graveyard to your hand. If the gift was promised, instead return two target permanent cards from your graveyard to your hand.',
    };
    await withTable(card, async (table) => {
      const gy: any[] = (table.game.state.zones as any)[SWEEP_P1].graveyard;
      gy.push(
        { id: 'pr_perm_1', name: 'Llanowar Elves', type_line: 'Creature — Elf Druid', mana_cost: '{G}', cmc: 1 },
        { id: 'pr_perm_2', name: 'Sol Ring', type_line: 'Artifact', mana_cost: '{1}', cmc: 1 },
      );

      await table.handlers[SWEEP_P1].requestCastSpell({ gameId: table.gameId, cardId: SWEEP_SOURCE_CARD_ID });
      await resolveAll(table, { promiseGift: true, preferTargets: ['pr_perm_1', 'pr_perm_2'] });

      const hand: any[] = (table.game.state.zones as any)[SWEEP_P1].hand || [];
      expect(hand.some((c: any) => c.id === 'pr_perm_1')).toBe(true);
      expect(hand.some((c: any) => c.id === 'pr_perm_2')).toBe(true);
      expect(table.game.state.oracleAutomationGaps || []).toEqual([]);
    });
  });
});
