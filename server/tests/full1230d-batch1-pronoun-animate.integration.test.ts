import { beforeAll, describe, expect, it } from 'vitest';
import {
  closeSweepTable,
  initOutcomeSweepHarness,
  openSweepTable,
  pendingSweepSteps,
  sweepTick,
} from '../scripts/outcome-sweep/sweepHarness.js';
import { SWEEP_P1, SWEEP_SOURCE_CARD_ID, refillManaPool, type SweepCard } from '../scripts/outcome-sweep/sweepBoard.js';
import { answerSweepStep } from '../scripts/outcome-sweep/sweepResponder.js';

process.env.SQLITE_FILE = ':memory:';

beforeAll(async () => {
  await initOutcomeSweepHarness();
});

const nissa = {
  name: 'Nissa, Vital Force',
  mana_cost: '{3}{G}{G}',
  cmc: 5,
  type_line: 'Legendary Planeswalker — Nissa',
  colors: ['G'],
  loyalty: '5',
  oracle_text: '+1: Untap target land you control. Until your next turn, it becomes a 5/5 Elemental creature with haste. It\'s still a land.\n\u22123: Return target permanent card from your graveyard to your hand.\n\u22126: You get an emblem with "Whenever a land you control enters, you may draw a card."',
} as any as SweepCard;

describe('full_1230d batch1: pronoun "it" after a targeted land', () => {
  it('Nissa, Vital Force +1 untaps the target land and animates that land, not Nissa', async () => {
    const gameId = 'am108_nissa_1';
    const table: any = openSweepTable(gameId, nissa);
    const prompts: string[] = [];
    try {
      const s = table.game.state;
      refillManaPool(s, SWEEP_P1);
      const land: any = {
        id: 'nissa_land',
        controller: SWEEP_P1,
        owner: SWEEP_P1,
        tapped: true,
        counters: {},
        card: { id: 'nissa_land_card', name: 'Probe Island', type_line: 'Basic Land — Island', oracle_text: '' },
      };
      const src: any = {
        id: 'src_perm',
        controller: SWEEP_P1,
        owner: SWEEP_P1,
        tapped: false,
        counters: { loyalty: 5 },
        loyalty: 5,
        card: { ...nissa, id: SWEEP_SOURCE_CARD_ID },
      };
      s.battlefield.push(land, src);
      await table.handlers[SWEEP_P1].activateBattlefieldAbility({ gameId, permanentId: 'src_perm', abilityId: 'src_perm-ability-0' });
      for (let i = 0; i < 80; i++) {
        await sweepTick();
        const pending = pendingSweepSteps(gameId);
        if (pending.length) {
          const step: any = pending[0];
          const options = Array.isArray(step.options) ? step.options : Array.isArray(step.validTargets) ? step.validTargets : [];
          const landOption = String(step.type) === 'tap_untap_target' ? 'nissa_land' : undefined;
          if (landOption) {
            await table.handlers[String(step.playerId)].submitResolutionResponse({
              gameId,
              stepId: String(step.id),
              selections: { targetIds: ['nissa_land'], action: 'untap' },
              cancelled: false,
            });
          } else {
            await answerSweepStep(table, step, 1);
          }
          continue;
        }
        if ((s.stack || []).length === 0) {
          await sweepTick();
          if ((s.stack || []).length === 0 && pendingSweepSteps(gameId).length === 0) break;
          continue;
        }
        const holder = String(s.priority || SWEEP_P1);
        await (table.handlers[holder] || table.handlers[SWEEP_P1]).passPriority({ gameId });
      }
      const afterLand = (s.battlefield || []).find((p: any) => p.id === 'nissa_land');
      const afterSrc = (s.battlefield || []).find((p: any) => p.id === 'src_perm');
      const errors = table.emitted.filter((e: any) => e.event === 'error').map((e: any) => e.payload);
      const gaps = (s.oracleAutomationGaps || []).map((g: any) => (g.stepKind || g.kind || '') + '|' + (g.reason || ''));
      expect(errors).toEqual([]);
      expect({ prompts, gaps, land: afterLand && { tapped: afterLand.tapped, type: afterLand.card?.type_line, anim: afterLand.animated || afterLand.isAnimated || afterLand.temporaryAnimation || afterLand.basePower }, srcType: afterSrc?.card?.type_line }).toBeTruthy();
      expect(afterLand?.tapped).toBe(false);
      const landText = JSON.stringify(afterLand || {}).toLowerCase();
      expect(landText).toContain('elemental');
      expect(String(afterSrc?.card?.type_line || '').toLowerCase()).not.toContain('elemental');
      expect(gaps.filter((g: string) => g.includes('animate_permanent'))).toEqual([]);
    } finally {
      closeSweepTable(gameId);
    }
  });
});
