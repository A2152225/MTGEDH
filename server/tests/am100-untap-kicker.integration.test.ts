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
  const gameId = 'am100_ut_' + (++seq);
  const table = openSweepTable(gameId, card);
  try {
    await body(table);
  } finally {
    closeSweepTable(gameId);
  }
}

async function resolveUntil(
  table: SweepTable,
  stopOnStep?: (step: any) => boolean,
  opts?: { preferTargetId?: string },
): Promise<any | null> {
  for (let i = 0; i < 80; i++) {
    await sweepTick();
    const pending = pendingSweepSteps(table.gameId);
    if (pending.length) {
      const step: any = pending[0];
      if (stopOnStep && stopOnStep(step)) return step;
      if (
        opts?.preferTargetId &&
        (String(step.type || '') === 'target_selection' || String(step.type || '') === 'tap_untap_target')
      ) {
        const validIds: string[] = Array.isArray(step.validTargetIds) && step.validTargetIds.length > 0
          ? step.validTargetIds.map((x: any) => String(x))
          : Array.isArray(step.validTargets)
            ? step.validTargets.map((t: any) => String(t?.id || t))
            : [];
        if (validIds.includes(opts.preferTargetId)) {
          const h = table.handlers[String(step.playerId)];
          await h.submitResolutionResponse({
            gameId: table.gameId,
            stepId: String(step.id),
            selections: [opts.preferTargetId],
            cancelled: false,
          });
          continue;
        }
      }
      await answerSweepStep(table, step, 1);
      continue;
    }
    if ((table.game.state.stack || []).length === 0) {
      await sweepTick();
      if ((table.game.state.stack || []).length === 0 && pendingSweepSteps(table.gameId).length === 0) return null;
      continue;
    }
    const holder = String(table.game.state.priority || SWEEP_P1);
    const handlers = table.handlers[holder] || table.handlers[SWEEP_P1];
    await handlers.passPriority({ gameId: table.gameId });
  }
  throw new Error('Resolution did not finish');
}

function addPerm(table: SweepTable, id: string, name: string, typeLine: string, controller: string, tapped: boolean, colors: string[] = []) {
  const perm = {
    id,
    controller,
    owner: controller,
    tapped,
    summoningSickness: false,
    counters: {},
    card: {
      id: 'c_' + id,
      name,
      type_line: typeLine,
      oracle_text: '',
      colors,
      color_identity: colors,
      cmc: /Land/i.test(typeLine) ? 0 : 2,
      ...(/Creature/i.test(typeLine) ? { power: '2', toughness: '2' } : {}),
    },
  };
  table.game.state.battlefield.push(perm);
  return perm;
}

describe('AM-100 Cluster 1: Untap engine bugs', () => {
  it('Cloud of Faeries ("untap up to two lands") prompts at resolution with no Cancel, allows choose-none, and untaps only chosen lands', async () => {
    const card: SweepCard = {
      name: 'Cloud of Faeries',
      mana_cost: '{1}{U}',
      cmc: 2,
      type_line: 'Creature — Faerie',
      power: '1',
      toughness: '1',
      colors: ['U'],
      oracle_text: 'Flying\nWhen this creature enters, untap up to two lands.\nCycling {2} ({2}, Discard this card: Draw a card.)',
    };

    // Subcase A: reject Cancel, then choose 2 of 3 tapped lands
    await withTable(card, async (table) => {
      const l1 = addPerm(table, 'am100_l1', 'Island', 'Basic Land — Island', SWEEP_P1, true);
      const l2 = addPerm(table, 'am100_l2', 'Forest', 'Basic Land — Forest', SWEEP_P1, true);
      const l3 = addPerm(table, 'am100_l3', 'Mountain', 'Basic Land — Mountain', SWEEP_P1, true);
      await table.handlers[SWEEP_P1].requestCastSpell({ gameId: table.gameId, cardId: SWEEP_SOURCE_CARD_ID });
      const step = await resolveUntil(table, (s) => String(s.type) === 'tap_untap_target');
      expect(step, 'expected resolution-time tap_untap_target prompt for untap up to two lands').toBeTruthy();
      expect(step.mandatory).toBe(true);
      expect(step.minTargetCount).toBe(0);
      expect(step.targetCount).toBe(2);

      // Cancel must be rejected because the step is mandatory (choose 0..N, no Cancel)
      const beforeErrors = table.emitted.filter((e: any) => e.event === 'error').length;
      await table.handlers[SWEEP_P1].submitResolutionResponse({
        gameId: table.gameId,
        stepId: String(step.id),
        selections: [],
        cancelled: true,
      });
      expect(table.emitted.filter((e: any) => e.event === 'error').length).toBeGreaterThan(beforeErrors);
      expect(pendingSweepSteps(table.gameId).some((s: any) => String(s.id) === String(step.id))).toBe(true);

      // Choose 2 lands (l1, l2); l3 must stay tapped
      await table.handlers[SWEEP_P1].submitResolutionResponse({
        gameId: table.gameId,
        stepId: String(step.id),
        selections: [l1.id, l2.id],
        cancelled: false,
      });
      await resolveUntil(table);
      const byId = (id: string) => (table.game.state.battlefield || []).find((p: any) => p.id === id);
      expect(byId(l1.id)?.tapped).toBe(false);
      expect(byId(l2.id)?.tapped).toBe(false);
      expect(byId(l3.id)?.tapped).toBe(true);
    });

    // Subcase B: choose-none (selections: [], cancelled: false) is legal and leaves lands tapped
    await withTable(card, async (table) => {
      const l1 = addPerm(table, 'am100_ln1', 'Island', 'Basic Land — Island', SWEEP_P1, true);
      await table.handlers[SWEEP_P1].requestCastSpell({ gameId: table.gameId, cardId: SWEEP_SOURCE_CARD_ID });
      const step = await resolveUntil(table, (s) => String(s.type) === 'tap_untap_target');
      expect(step).toBeTruthy();
      const beforeErrors = table.emitted.filter((e: any) => e.event === 'error').length;
      await table.handlers[SWEEP_P1].submitResolutionResponse({
        gameId: table.gameId,
        stepId: String(step.id),
        selections: [],
        cancelled: false,
      });
      await resolveUntil(table);
      expect(table.emitted.filter((e: any) => e.event === 'error').length).toBe(beforeErrors);
      const found = (table.game.state.battlefield || []).find((p: any) => p.id === l1.id);
      expect(found?.tapped).toBe(true);
    });
  });

  it('Dramatic Reversal untaps all nonland permanents you control and leaves lands and opponent permanents tapped', async () => {
    const card: SweepCard = {
      name: 'Dramatic Reversal',
      mana_cost: '{1}{U}',
      cmc: 2,
      type_line: 'Instant',
      colors: ['U'],
      oracle_text: 'Untap all nonland permanents you control.',
    };
    await withTable(card, async (table) => {
      const rock = addPerm(table, 'am100_rock', 'Sol Ring', 'Artifact', SWEEP_P1, true);
      const bear = addPerm(table, 'am100_bear', 'Grizzly Bears', 'Creature — Bear', SWEEP_P1, true, ['G']);
      const land = addPerm(table, 'am100_land', 'Island', 'Basic Land — Island', SWEEP_P1, true);
      const opp = addPerm(table, 'am100_opp', 'Enemy Bear', 'Creature — Bear', SWEEP_P2, true, ['G']);

      await table.handlers[SWEEP_P1].requestCastSpell({ gameId: table.gameId, cardId: SWEEP_SOURCE_CARD_ID });
      await resolveUntil(table);

      const byId = (id: string) => (table.game.state.battlefield || []).find((p: any) => p.id === id);
      expect(byId(rock.id)?.tapped).toBe(false);
      expect(byId(bear.id)?.tapped).toBe(false);
      expect(byId(land.id)?.tapped).toBe(true);
      expect(byId(opp.id)?.tapped).toBe(true);
    });
  });

  it('Early Harvest untaps all basic lands target player controls and leaves nonbasic and other players lands tapped', async () => {
    const card: SweepCard = {
      name: 'Early Harvest',
      mana_cost: '{1}{G}{G}',
      cmc: 3,
      type_line: 'Instant',
      colors: ['G'],
      oracle_text: 'Target player untaps all basic lands they control.',
    };
    await withTable(card, async (table) => {
      const basic = addPerm(table, 'am100_basic', 'Forest', 'Basic Land — Forest', SWEEP_P1, true);
      const nonbasic = addPerm(table, 'am100_nonbasic', 'Command Tower', 'Land', SWEEP_P1, true);
      const oppBasic = addPerm(table, 'am100_opp_basic', 'Island', 'Basic Land — Island', SWEEP_P2, true);

      await table.handlers[SWEEP_P1].requestCastSpell({ gameId: table.gameId, cardId: SWEEP_SOURCE_CARD_ID });
      await resolveUntil(table, undefined, { preferTargetId: SWEEP_P1 });

      const byId = (id: string) => (table.game.state.battlefield || []).find((p: any) => p.id === id);
      expect(byId(basic.id)?.tapped).toBe(false);
      expect(byId(nonbasic.id)?.tapped).toBe(true);
      expect(byId(oppBasic.id)?.tapped).toBe(true);
    });
  });

  it('Myr Galvanizer untaps each other Myr you control', async () => {
    const card: SweepCard = {
      name: 'Myr Galvanizer',
      mana_cost: '{3}',
      cmc: 3,
      type_line: 'Artifact Creature — Myr',
      power: '2',
      toughness: '2',
      colors: [],
      oracle_text: 'Other Myr creatures you control get +1/+1.\n{1}, {T}: Untap each other Myr you control.',
    };
    await withTable(card, async (table) => {
      const src = addPerm(table, 'am100_myr_src', 'Myr Galvanizer', 'Artifact Creature — Myr', SWEEP_P1, false);
      src.card.oracle_text = card.oracle_text;
      const allyMyr = addPerm(table, 'am100_myr_ally', 'Copper Myr', 'Artifact Creature — Myr', SWEEP_P1, true);
      const oppMyr = addPerm(table, 'am100_myr_opp', 'Silver Myr', 'Artifact Creature — Myr', SWEEP_P2, true);
      const nonMyr = addPerm(table, 'am100_non_myr', 'Grizzly Bears', 'Creature — Bear', SWEEP_P1, true, ['G']);

      await table.handlers[SWEEP_P1].activateBattlefieldAbility({
        gameId: table.gameId,
        permanentId: src.id,
        abilityId: src.id + '-ability-0',
      });
      await resolveUntil(table);

      const byId = (id: string) => (table.game.state.battlefield || []).find((p: any) => p.id === id);
      expect(byId(allyMyr.id)?.tapped).toBe(false);
      expect(byId(src.id)?.tapped).toBe(true);
      expect(byId(oppMyr.id)?.tapped).toBe(true);
      expect(byId(nonMyr.id)?.tapped).toBe(true);
    });
  });

  it('Riptide Chronologist prompts for a creature type and untaps all creatures of that chosen type', async () => {
    const card: SweepCard = {
      name: 'Riptide Chronologist',
      mana_cost: '{3}{U}{U}',
      cmc: 5,
      type_line: 'Creature — Human Wizard',
      power: '1',
      toughness: '3',
      colors: ['U'],
      oracle_text: '{U}, Sacrifice this creature: Untap all creatures of the creature type of your choice.',
    };
    await withTable(card, async (table) => {
      const src = addPerm(table, 'am100_rc_src', 'Riptide Chronologist', 'Creature — Human Wizard', SWEEP_P1, false, ['U']);
      src.card.oracle_text = card.oracle_text;
      const merfolk = addPerm(table, 'am100_merfolk', 'Merfolk Looter', 'Creature — Merfolk Rogue', SWEEP_P1, true, ['U']);
      const oppMerfolk = addPerm(table, 'am100_opp_merfolk', 'Coral Merfolk', 'Creature — Merfolk', SWEEP_P2, true, ['U']);
      const bear = addPerm(table, 'am100_rc_bear', 'Grizzly Bears', 'Creature — Bear', SWEEP_P1, true, ['G']);

      await table.handlers[SWEEP_P1].activateBattlefieldAbility({
        gameId: table.gameId,
        permanentId: src.id,
        abilityId: src.id + '-ability-0',
      });
      const step = await resolveUntil(table, (s) => String(s.type) === 'creature_type_choice');
      expect(step, 'expected creature_type_choice prompt for Riptide Chronologist').toBeTruthy();

      await table.handlers[SWEEP_P1].submitResolutionResponse({
        gameId: table.gameId,
        stepId: String(step.id),
        selections: 'Merfolk',
        cancelled: false,
      });
      await resolveUntil(table);

      const byId = (id: string) => (table.game.state.battlefield || []).find((p: any) => p.id === id);
      expect(byId(merfolk.id)?.tapped).toBe(false);
      expect(byId(oppMerfolk.id)?.tapped).toBe(false);
      expect(byId(bear.id)?.tapped).toBe(true);
    });
  });

  it('Norritt untaps a tapped target blue creature', async () => {
    const card: SweepCard = {
      name: 'Norritt',
      mana_cost: '{3}{B}',
      cmc: 4,
      type_line: 'Creature — Imp',
      power: '1',
      toughness: '1',
      colors: ['B'],
      oracle_text: '{T}: Untap target blue creature.\n{T}: Choose target non-Wall creature the active player has controlled continuously since the beginning of the turn. That creature attacks this turn if able. Destroy it at the beginning of the next end step if it didn\'t attack this turn. Activate only before attackers are declared.',
    };
    await withTable(card, async (table) => {
      const src = addPerm(table, 'am100_nor_src', 'Norritt', 'Creature — Imp', SWEEP_P1, false, ['B']);
      src.card.oracle_text = card.oracle_text;
      const blue = addPerm(table, 'am100_nor_blue', 'Merfolk Looter', 'Creature — Merfolk Rogue', SWEEP_P1, true, ['U']);

      await table.handlers[SWEEP_P1].activateBattlefieldAbility({
        gameId: table.gameId,
        permanentId: src.id,
        abilityId: src.id + '-ability-0',
      });
      await resolveUntil(table, undefined, { preferTargetId: blue.id });

      const byId = (id: string) => (table.game.state.battlefield || []).find((p: any) => p.id === id);
      expect(byId(blue.id)?.tapped).toBe(false);
    });
  });
});
