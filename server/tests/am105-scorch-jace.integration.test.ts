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

const scorchRider: SweepCard = {
  name: 'Scorch Rider',
  mana_cost: '{3}{R}',
  cmc: 4,
  type_line: 'Creature \u2014 Human Warrior',
  power: '4',
  toughness: '3',
  colors: ['R'],
  oracle_text: 'Kicker {1}{R} (You may pay an additional {1}{R} as you cast this spell.)\nWhen Scorch Rider enters, if it was kicked, it gains haste until end of turn.',
};

const jaceMirrorMage: SweepCard = {
  name: 'Jace, Mirror Mage',
  mana_cost: '{1}{U}{U}',
  cmc: 3,
  type_line: 'Legendary Planeswalker \u2014 Jace',
  loyalty: '4',
  colors: ['U'],
  oracle_text: "Kicker {2}\nWhen Jace, Mirror Mage enters, if Jace was kicked, create a token that's a copy of Jace, Mirror Mage except it's not legendary and its starting loyalty is 1.\n+1: Scry 2.\n0: Draw a card and reveal it. Remove a number of loyalty counters equal to that card's mana value from Jace, Mirror Mage.",
};

async function drainStack(table: any, gameId: string) {
  for (let i = 0; i < 40; i++) {
    await sweepTick();
    const pending = pendingSweepSteps(gameId);
    if (pending.length) {
      await answerSweepStep(table, pending[0], 1);
      continue;
    }
    if ((table.game.state.stack || []).length === 0) {
      await sweepTick();
      if ((table.game.state.stack || []).length === 0 && pendingSweepSteps(gameId).length === 0) break;
      continue;
    }
    const holder = String(table.game.state.priority || SWEEP_P1);
    await (table.handlers[holder] || table.handlers[SWEEP_P1]).passPriority({ gameId });
  }
}

describe('AM-105 Cluster 9: Scorch Rider conditional haste & Jace [0] draw-reveal-remove loyalty', () => {
  it('Scorch Rider cast unkicked does NOT gain haste and has summoning sickness', async () => {
    const gameId = 'am105_scorch_unkicked';
    const table = openSweepTable(gameId, scorchRider);
    try {
      refillManaPool(table.game.state, SWEEP_P1);
      await table.handlers[SWEEP_P1].requestCastSpell({ gameId, cardId: SWEEP_SOURCE_CARD_ID });
      await drainStack(table, gameId);
      const perm = (table.game.state.battlefield || []).find((p: any) => p.card?.name === 'Scorch Rider');
      expect(perm).toBeDefined();
      expect(perm.summoningSickness).toBe(true);
      const granted = (perm.grantedAbilities || []).map((a: any) => String(a).toLowerCase());
      expect(granted).not.toContain('haste');
    } finally {
      closeSweepTable(gameId);
    }
  });

  it('Scorch Rider cast kicked DOES gain haste until end of turn', async () => {
    const gameId = 'am105_scorch_kicked';
    const table = openSweepTable(gameId, scorchRider);
    try {
      refillManaPool(table.game.state, SWEEP_P1);
      await table.handlers[SWEEP_P1].requestCastSpell({
        gameId, cardId: SWEEP_SOURCE_CARD_ID, alternateCostId: 'kicker', timesKicked: 1,
      });
      await drainStack(table, gameId);
      const perm = (table.game.state.battlefield || []).find((p: any) => p.card?.name === 'Scorch Rider');
      expect(perm).toBeDefined();
      expect(perm.summoningSickness).toBe(false);
      const granted = (perm.grantedAbilities || []).map((a: any) => String(a).toLowerCase());
      expect(granted).toContain('haste');
    } finally {
      closeSweepTable(gameId);
    }
  });

  it('Jace, Mirror Mage [0] draws a 2-MV card and removes 2 loyalty counters with no gap', async () => {
    const gameId = 'am105_jace_mv2';
    const table = openSweepTable(gameId, jaceMirrorMage);
    try {
      const s = table.game.state;
      refillManaPool(s, SWEEP_P1);
      s.zones[SWEEP_P1].library.unshift({ id: 'top_mv2', name: 'Grizzly Bears', mana_cost: '{1}{G}', cmc: 2, type_line: 'Creature \u2014 Bear', oracle_text: '' });
      const hand = s.zones[SWEEP_P1].hand;
      const idx = hand.findIndex((c: any) => c.id === SWEEP_SOURCE_CARD_ID);
      const [jCard] = hand.splice(idx, 1);
      s.battlefield.push({ id: 'perm_jace', controller: SWEEP_P1, owner: SWEEP_P1, tapped: false, counters: { loyalty: 4 }, loyalty: 4, summoningSickness: false, card: jCard, attachments: [] });
      const handBefore = s.zones[SWEEP_P1].hand.length;

      await table.handlers[SWEEP_P1].activateBattlefieldAbility({ gameId, permanentId: 'perm_jace', abilityId: 'perm_jace-ability-1' });
      await drainStack(table, gameId);

      const jp = (table.game.state.battlefield || []).find((p: any) => p.id === 'perm_jace');
      expect(table.game.state.zones[SWEEP_P1].hand.length).toBe(handBefore + 1);
      expect(jp?.counters?.loyalty).toBe(2);
      expect(jp?.loyalty).toBe(2);
      expect(table.game.state.oracleAutomationGaps || []).toEqual([]);
    } finally {
      closeSweepTable(gameId);
    }
  });

  it('Jace, Mirror Mage [0] draws a 0-MV land and removes 0 loyalty counters with no gap', async () => {
    const gameId = 'am105_jace_mv0';
    const table = openSweepTable(gameId, jaceMirrorMage);
    try {
      const s = table.game.state;
      refillManaPool(s, SWEEP_P1);
      s.zones[SWEEP_P1].library.unshift({ id: 'top_mv0', name: 'Island', mana_cost: '', cmc: 0, type_line: 'Basic Land \u2014 Island', oracle_text: '' });
      const hand = s.zones[SWEEP_P1].hand;
      const idx = hand.findIndex((c: any) => c.id === SWEEP_SOURCE_CARD_ID);
      const [jCard] = hand.splice(idx, 1);
      s.battlefield.push({ id: 'perm_jace0', controller: SWEEP_P1, owner: SWEEP_P1, tapped: false, counters: { loyalty: 4 }, loyalty: 4, summoningSickness: false, card: jCard, attachments: [] });
      const handBefore = s.zones[SWEEP_P1].hand.length;

      await table.handlers[SWEEP_P1].activateBattlefieldAbility({ gameId, permanentId: 'perm_jace0', abilityId: 'perm_jace0-ability-1' });
      await drainStack(table, gameId);

      const jp = (table.game.state.battlefield || []).find((p: any) => p.id === 'perm_jace0');
      expect(table.game.state.zones[SWEEP_P1].hand.length).toBe(handBefore + 1);
      expect(jp?.counters?.loyalty).toBe(4);
      expect(table.game.state.oracleAutomationGaps || []).toEqual([]);
    } finally {
      closeSweepTable(gameId);
    }
  });

  it('Jace, Mirror Mage [0] drawing a 6-MV card removes all 4 loyalty counters (clamped, no gap)', async () => {
    const gameId = 'am105_jace_mv6';
    const table = openSweepTable(gameId, jaceMirrorMage);
    try {
      const s = table.game.state;
      refillManaPool(s, SWEEP_P1);
      s.zones[SWEEP_P1].library.unshift({ id: 'top_mv6', name: 'Colossal Dreadmaw', mana_cost: '{4}{G}{G}', cmc: 6, type_line: 'Creature \u2014 Dinosaur', oracle_text: 'Trample' });
      const hand = s.zones[SWEEP_P1].hand;
      const idx = hand.findIndex((c: any) => c.id === SWEEP_SOURCE_CARD_ID);
      const [jCard] = hand.splice(idx, 1);
      s.battlefield.push({ id: 'perm_jace6', controller: SWEEP_P1, owner: SWEEP_P1, tapped: false, counters: { loyalty: 4 }, loyalty: 4, summoningSickness: false, card: jCard, attachments: [] });
      const handBefore = s.zones[SWEEP_P1].hand.length;

      await table.handlers[SWEEP_P1].activateBattlefieldAbility({ gameId, permanentId: 'perm_jace6', abilityId: 'perm_jace6-ability-1' });
      await drainStack(table, gameId);

      const jp = (table.game.state.battlefield || []).find((p: any) => p.id === 'perm_jace6');
      expect(table.game.state.zones[SWEEP_P1].hand.length).toBe(handBefore + 1);
      // Either moved to graveyard by SBA or at 0 loyalty on battlefield
      expect(jp ? Number(jp.counters?.loyalty ?? 0) : 0).toBe(0);
      expect(table.game.state.oracleAutomationGaps || []).toEqual([]);
    } finally {
      closeSweepTable(gameId);
    }
  });
});
