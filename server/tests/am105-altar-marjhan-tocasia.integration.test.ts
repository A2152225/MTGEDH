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
import { sweepOneCard } from '../scripts/outcome-sweep/sweepDriver.js';

process.env.SQLITE_FILE = ':memory:';

beforeAll(async () => {
  await initOutcomeSweepHarness();
});

const tocasia: SweepCard = {
  name: 'Tocasia, Dig Site Mentor',
  mana_cost: '{1}{G}{W}{U}',
  cmc: 4,
  type_line: 'Legendary Creature \u2014 Human Artificer',
  power: '4',
  toughness: '3',
  colors: ['G', 'W', 'U'],
  oracle_text: 'Creatures you control have vigilance and "{T}: Surveil 1."\n{2}{G}{G}{W}{W}{U}{U}, Exile this card from your graveyard: Return any number of target artifact cards with total mana value 10 or less from your graveyard to the battlefield. Activate only as a sorcery.',
};

const marjhan: SweepCard = {
  name: 'Marjhan',
  mana_cost: '{5}{U}{U}',
  cmc: 7,
  type_line: 'Creature \u2014 Serpent',
  power: '8',
  toughness: '8',
  colors: ['U'],
  oracle_text: "Marjhan doesn't untap during your untap step.\n{U}{U}, Sacrifice a creature: Untap Marjhan. Activate only during your upkeep.\nMarjhan can't attack unless defending player controls an Island.\n{U}{U}: Marjhan gets -1/-0 until end of turn and deals 1 damage to target attacking creature without flying.\nWhen you control no Islands, sacrifice Marjhan.",
};

const altarGolem: SweepCard = {
  name: 'Altar Golem',
  mana_cost: '{7}',
  cmc: 7,
  type_line: 'Artifact Creature \u2014 Golem',
  power: '*',
  toughness: '*',
  colors: [],
  oracle_text: "Trample\nAltar Golem's power and toughness are each equal to the number of creatures on the battlefield.\nAltar Golem doesn't untap during your untap step.\nTap five untapped creatures you control: Untap Altar Golem.",
};

describe('AM-105 Cluster 8: Tocasia, Marjhan, Altar Golem', () => {
  it('Tocasia graveyard ability targets graveyard artifact cards with total MV <= 10 and returns them', async () => {
    const gameId = 'am105_tocasia_1';
    const table = openSweepTable(gameId, tocasia);
    try {
      const s = table.game.state;
      refillManaPool(s, SWEEP_P1);
      const hand = s.zones[SWEEP_P1].hand;
      const idx = hand.findIndex((c: any) => c.id === SWEEP_SOURCE_CARD_ID);
      const [tocCard] = hand.splice(idx, 1);
      s.zones[SWEEP_P1].graveyard.push(
        { id: 'gy_sol_ring', name: 'Sol Ring', mana_cost: '{1}', cmc: 1, type_line: 'Artifact', oracle_text: '{T}: Add {C}{C}.' },
        { id: 'gy_colossus', name: 'Darksteel Colossus', mana_cost: '{11}', cmc: 11, type_line: 'Artifact Creature \u2014 Golem', oracle_text: 'Trample, indestructible' },
        tocCard,
      );

      await table.handlers[SWEEP_P1].activateGraveyardAbility({
        gameId,
        cardId: SWEEP_SOURCE_CARD_ID,
        abilityId: 'graveyard-activated',
      });
      await sweepTick();
      const pending = pendingSweepSteps(gameId);
      expect(pending.length).toBe(1);
      const step: any = pending[0];
      expect(step.type).toBe('target_selection');
      const validIds = (step.validTargets || []).map((t: any) => String(t.id));
      expect(validIds).toContain('p1_gy_3');
      expect(validIds).toContain('gy_sol_ring');
      expect(validIds).not.toContain('gy_colossus');
      expect(validIds).not.toContain('perm_p1_bf_artifact');
      expect(step.minTargets).toBe(0);
      expect(step.maxTargets).toBeGreaterThanOrEqual(2);

      await table.handlers[SWEEP_P1].submitResolutionResponse({
        gameId,
        stepId: String(step.id),
        selections: ['p1_gy_3', 'gy_sol_ring'],
        cancelled: false,
      });
      for (let i = 0; i < 30; i++) {
        await sweepTick();
        if ((table.game.state.stack || []).length === 0 && pendingSweepSteps(gameId).length === 0) break;
        const holder = String(table.game.state.priority || SWEEP_P1);
        await (table.handlers[holder] || table.handlers[SWEEP_P1]).passPriority({ gameId });
      }

      const bfNames = (table.game.state.battlefield || [])
        .filter((p: any) => p.controller === SWEEP_P1)
        .map((p: any) => p.card?.name);
      expect(bfNames).toContain('Sol Ring');
      expect(bfNames.filter((n: string) => n === 'Memnite').length).toBe(2);
      const exileNames = (table.game.state.zones[SWEEP_P1].exile || []).map((c: any) => c.name);
      expect(exileNames).toContain('Tocasia, Dig Site Mentor');
      expect(table.game.state.oracleAutomationGaps || []).toEqual([]);
    } finally {
      closeSweepTable(gameId);
    }
  });

  it('Marjhan sacrificing itself to pay its own untap cost resolves with no automation gap', async () => {
    const gameId = 'am105_marjhan_self';
    const table = openSweepTable(gameId, marjhan);
    try {
      const s = table.game.state;
      refillManaPool(s, SWEEP_P1);
      s.phase = 'beginning';
      s.step = 'UPKEEP';
      const hand = s.zones[SWEEP_P1].hand;
      const idx = hand.findIndex((c: any) => c.id === SWEEP_SOURCE_CARD_ID);
      const [mCard] = hand.splice(idx, 1);
      const mPerm = { id: 'perm_marjhan', controller: SWEEP_P1, owner: SWEEP_P1, tapped: true, counters: {}, summoningSickness: false, basePower: 8, baseToughness: 8, card: mCard, attachments: [] };
      s.battlefield.push(mPerm);

      await table.handlers[SWEEP_P1].activateBattlefieldAbility({
        gameId,
        permanentId: 'perm_marjhan',
        abilityId: 'perm_marjhan-ability-0',
      });
      for (let i = 0; i < 30; i++) {
        await sweepTick();
        const pending = pendingSweepSteps(gameId);
        if (pending.length) {
          const st: any = pending[0];
          if (st.type === 'target_selection') {
            await table.handlers[SWEEP_P1].submitResolutionResponse({
              gameId, stepId: String(st.id), selections: ['perm_marjhan'], cancelled: false,
            });
          } else {
            await answerSweepStep(table, st, 1);
          }
          continue;
        }
        if ((table.game.state.stack || []).length === 0) break;
        const holder = String(table.game.state.priority || SWEEP_P1);
        await (table.handlers[holder] || table.handlers[SWEEP_P1]).passPriority({ gameId });
      }
      expect(table.game.state.oracleAutomationGaps || []).toEqual([]);
    } finally {
      closeSweepTable(gameId);
    }
  });

  it('Marjhan sweep passes ok without sacrificing itself', async () => {
    const res = await sweepOneCard(marjhan, { index: 101, timeoutMs: 20000 });
    expect(res.class).toBe('ok');
    const ab0 = (res.phases || []).find((p: any) => p.label === 'ability_0');
    expect(ab0?.class).toBe('ok');
  });

  it('Altar Golem sweep passes ok with enough untapped creatures', async () => {
    const res = await sweepOneCard(altarGolem, { index: 102, timeoutMs: 20000 });
    expect(res.class).toBe('ok');
    const ab0 = (res.phases || []).find((p: any) => p.label === 'ability_0');
    expect(ab0?.class).toBe('ok');
  });
});
