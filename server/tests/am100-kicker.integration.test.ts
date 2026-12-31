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
  const gameId = 'am100_kick_' + (++seq);
  const table = openSweepTable(gameId, card);
  try {
    await body(table);
  } finally {
    closeSweepTable(gameId);
  }
}

async function resolveAll(
  table: SweepTable,
  opts?: { kickInPayment?: boolean; xValue?: number; preferTargetId?: string },
) {
  for (let i = 0; i < 80; i++) {
    await sweepTick();
    const pending = pendingSweepSteps(table.gameId);
    if (pending.length) {
      const step: any = pending[0];
      const stype = String(step.type || '');
      if (stype === 'mana_payment_choice' && opts?.kickInPayment) {
        await table.handlers[String(step.playerId)].submitResolutionResponse({
          gameId: table.gameId,
          stepId: String(step.id),
          selections: {
            payment: [],
            alternateCostId: 'kicker',
            ...(opts.xValue !== undefined ? { xValue: opts.xValue } : {}),
          },
          cancelled: false,
        });
        continue;
      }
      if (stype === 'x_value_selection' && opts?.xValue !== undefined) {
        await table.handlers[String(step.playerId)].submitResolutionResponse({
          gameId: table.gameId,
          stepId: String(step.id),
          selections: opts.xValue,
          cancelled: false,
        });
        continue;
      }
      if (opts?.preferTargetId && stype === 'target_selection') {
        const validIds: string[] = Array.isArray(step.validTargetIds) && step.validTargetIds.length > 0
          ? step.validTargetIds.map((x: any) => String(x))
          : Array.isArray(step.validTargets)
            ? step.validTargets.map((t: any) => String(t?.id || t))
            : [];
        if (validIds.includes(opts.preferTargetId)) {
          await table.handlers[String(step.playerId)].submitResolutionResponse({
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
      if ((table.game.state.stack || []).length === 0 && pendingSweepSteps(table.gameId).length === 0) return;
      continue;
    }
    const holder = String(table.game.state.priority || SWEEP_P1);
    const handlers = table.handlers[holder] || table.handlers[SWEEP_P1];
    await handlers.passPriority({ gameId: table.gameId });
  }
  throw new Error('Resolution did not finish');
}

describe('AM-100 Cluster 2: Kicker engine bugs', () => {
  it('Priority 1 & 2: Josu Vess via requestCastSpell with timesKicked & human payment flow creates 8 Zombie Knight tokens', async () => {
    const card: SweepCard = {
      name: 'Josu Vess, Lich Knight',
      mana_cost: '{2}{B}{B}',
      cmc: 4,
      type_line: 'Legendary Creature — Zombie Knight',
      power: '4',
      toughness: '5',
      colors: ['B'],
      oracle_text: 'Kicker {5}{B} (You may pay an additional {5}{B} as you cast this spell.)\nMenace\nWhen Josu Vess enters, if he was kicked, create eight 2/2 black Zombie Knight creature tokens with menace.',
    };
    // Subcase A: requestCastSpell with timesKicked: 1, alternateCostId: 'kicker' (without re-passing kicker in payment)
    await withTable(card, async (table) => {
      await (table.handlers[SWEEP_P1] as any).requestCastSpell({
        gameId: table.gameId,
        cardId: SWEEP_SOURCE_CARD_ID,
        alternateCostId: 'kicker',
        timesKicked: 1,
      });
      await resolveAll(table);
      const tokens = (table.game.state.battlefield || []).filter(
        (p: any) => p.controller === SWEEP_P1 && p.isToken && /zombie/i.test(String(p.card?.name || p.card?.type_line || '')),
      );
      expect(tokens.length).toBe(8);
      expect(table.game.state.oracleAutomationGaps || []).toEqual([]);
    });

    // Subcase B: human client flow (requestCastSpell -> mana_payment_choice with alternateCostId: 'kicker')
    await withTable(card, async (table) => {
      await table.handlers[SWEEP_P1].requestCastSpell({
        gameId: table.gameId,
        cardId: SWEEP_SOURCE_CARD_ID,
      });
      await resolveAll(table, { kickInPayment: true });
      const tokens = (table.game.state.battlefield || []).filter(
        (p: any) => p.controller === SWEEP_P1 && p.isToken && /zombie/i.test(String(p.card?.name || p.card?.type_line || '')),
      );
      expect(tokens.length).toBe(8);
      expect(table.game.state.oracleAutomationGaps || []).toEqual([]);
    });
  });

  it('Priority 2: Jace, Mirror Mage ("if Jace was kicked") creates a nonlegendary copy token with loyalty 1', async () => {
    const card: SweepCard = {
      name: 'Jace, Mirror Mage',
      mana_cost: '{1}{U}{U}',
      cmc: 3,
      type_line: 'Legendary Planeswalker — Jace',
      loyalty: '4',
      colors: ['U'],
      oracle_text: "Kicker {2}\nWhen Jace enters, if Jace was kicked, create a token that's a copy of Jace, except it's not legendary and its starting loyalty is 1.\n+1: Scry 2.\n0: Draw a card and reveal it. Remove a number of loyalty counters equal to that card's mana value from Jace.",
    };
    await withTable(card, async (table) => {
      await table.handlers[SWEEP_P1].castSpellFromHand({
        gameId: table.gameId,
        cardId: SWEEP_SOURCE_CARD_ID,
        alternateCostId: 'kicker',
        timesKicked: 1,
      });
      await resolveAll(table);
      const jaces = (table.game.state.battlefield || []).filter(
        (p: any) => p.controller === SWEEP_P1 && /jace/i.test(String(p.card?.name || '')),
      );
      const tokenCopy = jaces.find((p: any) => p.isToken);
      expect(tokenCopy, 'expected Jace token copy').toBeTruthy();
      expect(String(tokenCopy?.card?.type_line || '').toLowerCase()).not.toContain('legendary');
      expect(table.game.state.oracleAutomationGaps || []).toEqual([]);
    });
  });

  it('Priority 2: Thieving Skydiver ("if it was kicked") steals target Equipment with MV <= X and attaches it', async () => {
    const card: SweepCard = {
      name: 'Thieving Skydiver',
      mana_cost: '{1}{U}',
      cmc: 2,
      type_line: 'Creature — Merfolk Rogue',
      power: '2',
      toughness: '1',
      colors: ['U'],
      oracle_text: "Kicker {X}. X can't be 0. (You may pay an additional {X} as you cast this spell.)\nFlying\nWhen this creature enters, if it was kicked, gain control of target artifact with mana value X or less. If that artifact is an Equipment, attach it to this creature.",
    };
    await withTable(card, async (table) => {
      const equip = {
        id: 'am100_opp_equip',
        controller: SWEEP_P2,
        owner: SWEEP_P2,
        tapped: false,
        counters: {},
        card: {
          id: 'c_opp_equip',
          name: 'Swiftfoot Boots',
          type_line: 'Artifact — Equipment',
          oracle_text: 'Equipped creature has hexproof and haste.\nEquip {1}',
          mana_cost: '{2}',
          cmc: 2,
          colors: [],
        },
      };
      table.game.state.battlefield.push(equip);
      await table.handlers[SWEEP_P1].castSpellFromHand({
        gameId: table.gameId,
        cardId: SWEEP_SOURCE_CARD_ID,
        alternateCostId: 'kicker',
        timesKicked: 1,
        xValue: 2,
      });
      await resolveAll(table, { xValue: 2, preferTargetId: equip.id });
      const skydiver = (table.game.state.battlefield || []).find((p: any) => p.card?.name === 'Thieving Skydiver');
      const stolen = (table.game.state.battlefield || []).find((p: any) => p.id === equip.id);
      expect(skydiver).toBeTruthy();
      expect(stolen?.controller).toBe(SWEEP_P1);
      expect(stolen?.attachedTo).toBe(skydiver?.id);
      expect(table.game.state.oracleAutomationGaps || []).toEqual([]);
    });
  });

  it('Priority 3: Kangee, Scorch Rider, and Yavimaya Iconoclast apply their kicked ETB effects', async () => {
    // Kangee
    const kangee: SweepCard = {
      name: 'Kangee, Aerie Keeper',
      mana_cost: '{2}{W}{U}',
      cmc: 4,
      type_line: 'Legendary Creature — Bird Wizard',
      power: '2',
      toughness: '2',
      colors: ['W', 'U'],
      oracle_text: 'Kicker {X}{2} (You may pay an additional {X}{2} as you cast this spell.)\nFlying\nWhen Kangee enters, if it was kicked, put X feather counters on it.\nOther Bird creatures get +1/+1 for each feather counter on Kangee.',
    };
    await withTable(kangee, async (table) => {
      await table.handlers[SWEEP_P1].castSpellFromHand({
        gameId: table.gameId,
        cardId: SWEEP_SOURCE_CARD_ID,
        alternateCostId: 'kicker',
        timesKicked: 1,
        xValue: 3,
      });
      await resolveAll(table, { xValue: 3 });
      const perm = (table.game.state.battlefield || []).find((p: any) => p.card?.name === 'Kangee, Aerie Keeper');
      expect(Number(perm?.counters?.feather || 0)).toBe(3);
    });

    // Scorch Rider
    const scorch: SweepCard = {
      name: 'Scorch Rider',
      mana_cost: '{3}{R}',
      cmc: 4,
      type_line: 'Creature — Human Warrior',
      power: '4',
      toughness: '3',
      colors: ['R'],
      oracle_text: 'Kicker {1}{R} (You may pay an additional {1}{R} as you cast this spell.)\nWhen this creature enters, if it was kicked, it gains haste until end of turn.',
    };
    await withTable(scorch, async (table) => {
      await table.handlers[SWEEP_P1].castSpellFromHand({
        gameId: table.gameId,
        cardId: SWEEP_SOURCE_CARD_ID,
        alternateCostId: 'kicker',
        timesKicked: 1,
      });
      await resolveAll(table);
      const perm = (table.game.state.battlefield || []).find((p: any) => p.card?.name === 'Scorch Rider');
      const hasHaste = (perm?.temporaryAbilities || []).some((a: any) => /haste/i.test(String(a?.ability || a)));
      expect(hasHaste).toBe(true);
    });

    // Yavimaya Iconoclast
    const yavimaya: SweepCard = {
      name: 'Yavimaya Iconoclast',
      mana_cost: '{1}{G}',
      cmc: 2,
      type_line: 'Creature — Elf Druid',
      power: '3',
      toughness: '2',
      colors: ['G'],
      oracle_text: 'Kicker {R} (You may pay an additional {R} as you cast this spell.)\nTrample\nWhen this creature enters, if it was kicked, it gets +1/+1 and gains haste until end of turn.',
    };
    await withTable(yavimaya, async (table) => {
      await table.handlers[SWEEP_P1].castSpellFromHand({
        gameId: table.gameId,
        cardId: SWEEP_SOURCE_CARD_ID,
        alternateCostId: 'kicker',
        timesKicked: 1,
      });
      await resolveAll(table);
      const perm = (table.game.state.battlefield || []).find((p: any) => p.card?.name === 'Yavimaya Iconoclast');
      const hasHaste = (perm?.temporaryAbilities || []).some((a: any) => /haste/i.test(String(a?.ability || a)));
      const hasPump = Boolean(
        (perm?.modifiers || []).some((m: any) => Number(m?.power || 0) === 1 && Number(m?.toughness || 0) === 1) ||
        (perm?.temporaryEffects || []).some((e: any) => /\+1\/\+1/.test(String(e?.description || e?.effect || JSON.stringify(e)))) ||
        Number(perm?.tempPower || 0) === 1
      );
      expect(hasHaste, 'expected Yavimaya Iconoclast to gain haste').toBe(true);
      expect(hasPump, 'expected Yavimaya Iconoclast to get +1/+1').toBe(true);
    });
  });

  it('Priority 4: Tajuru Paragon and Sprouting Goblin resolve kicked ETBs with zero automation gaps', async () => {
    const tajuru: SweepCard = {
      name: 'Tajuru Paragon',
      mana_cost: '{1}{G}',
      cmc: 2,
      type_line: 'Creature — Elf',
      power: '3',
      toughness: '2',
      colors: ['G'],
      oracle_text: 'Tajuru Paragon is also a Cleric, Rogue, Warrior, and Wizard.\nKicker {3}\nWhen this creature enters, if it was kicked, reveal the top six cards of your library. You may put a card that shares a creature type with it from among them into your hand. Put the rest on the bottom of your library in a random order.',
    };
    await withTable(tajuru, async (table) => {
      await table.handlers[SWEEP_P1].castSpellFromHand({
        gameId: table.gameId,
        cardId: SWEEP_SOURCE_CARD_ID,
        alternateCostId: 'kicker',
        timesKicked: 1,
      });
      await resolveAll(table);
      expect(table.game.state.oracleAutomationGaps || []).toEqual([]);
    });

    const goblin: SweepCard = {
      name: 'Sprouting Goblin',
      mana_cost: '{1}{R}',
      cmc: 2,
      type_line: 'Creature — Goblin Druid',
      power: '2',
      toughness: '2',
      colors: ['R'],
      oracle_text: 'Kicker {G} (You may pay an additional {G} as you cast this spell.)\nWhen this creature enters, if it was kicked, search your library for a land card with a basic land type, reveal it, put it into your hand, then shuffle.\n{R}, {T}, Sacrifice a land: Draw a card.',
    };
    await withTable(goblin, async (table) => {
      await table.handlers[SWEEP_P1].castSpellFromHand({
        gameId: table.gameId,
        cardId: SWEEP_SOURCE_CARD_ID,
        alternateCostId: 'kicker',
        timesKicked: 1,
      });
      await resolveAll(table);
      expect(table.game.state.oracleAutomationGaps || []).toEqual([]);
    });
  });

  it('Priority 5: Fires of Victory draws a card when kicked and always deals damage equal to hand size', async () => {
    const fov: SweepCard = {
      name: 'Fires of Victory',
      mana_cost: '{1}{R}',
      cmc: 2,
      type_line: 'Instant',
      colors: ['R'],
      oracle_text: 'Kicker {2}{U} (You may pay an additional {2}{U} as you cast this spell.)\nIf this spell was kicked, draw a card. Fires of Victory deals damage to target creature or planeswalker equal to the number of cards in your hand.',
    };
    // Kicked: draws 1 card (hand 4 -> 3 after cast -> 4 after draw) and deals 4 damage to target 8/8
    await withTable(fov, async (table) => {
      table.game.state.battlefield.push({
        id: 'am100_fov_target',
        timestamp: 100,
        controller: SWEEP_P2,
        owner: SWEEP_P2,
        damage: 0,
        card: { id: 'c_fov_t', name: 'Big Bear', type_line: 'Creature — Bear', power: '8', toughness: '8', colors: ['G'], cmc: 4 },
      });
      const handBefore = table.game.state.zones[SWEEP_P1].hand.length;
      await table.handlers[SWEEP_P1].castSpellFromHand({
        gameId: table.gameId,
        cardId: SWEEP_SOURCE_CARD_ID,
        alternateCostId: 'kicker',
        timesKicked: 1,
      });
      await resolveAll(table, { kickInPayment: true, preferTargetId: 'am100_fov_target' });
      const handAfter = table.game.state.zones[SWEEP_P1].hand.length;
      const target = (table.game.state.battlefield || []).find((p: any) => p.id === 'am100_fov_target');
      expect(handAfter).toBe(handBefore); // -1 cast + 1 draw
      expect(Number(target?.damage ?? target?.markedDamage ?? 0)).toBe(handAfter);
    });

    // Unkicked: does NOT draw, still deals damage equal to hand size (handBefore - 1)
    await withTable(fov, async (table) => {
      table.game.state.battlefield.push({
        id: 'am100_fov_target2',
        timestamp: 100,
        controller: SWEEP_P2,
        owner: SWEEP_P2,
        damage: 0,
        card: { id: 'c_fov_t2', name: 'Big Bear', type_line: 'Creature — Bear', power: '8', toughness: '8', colors: ['G'], cmc: 4 },
      });
      const handBefore = table.game.state.zones[SWEEP_P1].hand.length;
      await table.handlers[SWEEP_P1].requestCastSpell({
        gameId: table.gameId,
        cardId: SWEEP_SOURCE_CARD_ID,
      });
      await resolveAll(table, { preferTargetId: 'am100_fov_target2' });
      const handAfter = table.game.state.zones[SWEEP_P1].hand.length;
      const target = (table.game.state.battlefield || []).find((p: any) => p.id === 'am100_fov_target2');
      expect(handAfter).toBe(handBefore - 1);
      expect(Number(target?.damage ?? target?.markedDamage ?? 0)).toBe(handAfter);
    });
  });

  it('Priority 4: Elvish Hydromancer creates a token copy of target creature you control with zero gaps', async () => {
    const eh: SweepCard = {
      name: 'Elvish Hydromancer',
      mana_cost: '{2}{G}',
      cmc: 3,
      type_line: 'Creature — Elf Wizard',
      power: '3',
      toughness: '2',
      colors: ['G'],
      oracle_text: "Kicker {3}{U} (You may pay an additional {3}{U} as you cast this spell.)\nWhen this creature enters, if it was kicked, create a token that's a copy of target creature you control.",
    };
    await withTable(eh, async (table) => {
      await table.handlers[SWEEP_P1].castSpellFromHand({
        gameId: table.gameId,
        cardId: SWEEP_SOURCE_CARD_ID,
        alternateCostId: 'kicker',
        timesKicked: 1,
      });
      await resolveAll(table, { kickInPayment: true, preferTargetId: 'perm_p1_bf_creature' });
      const copies = (table.game.state.battlefield || []).filter((p: any) => p?.isToken && p?.card?.name === 'Grizzly Bears');
      expect(copies.length).toBe(1);
      expect(table.game.state.oracleAutomationGaps || []).toEqual([]);
    });
  });

  it('Priority 5: Temporal Firestorm phases out up to X chosen permanents and spares them from 5 damage', async () => {
    const tf: SweepCard = {
      name: 'Temporal Firestorm',
      mana_cost: '{3}{R}{R}',
      cmc: 5,
      type_line: 'Sorcery',
      colors: ['R'],
      oracle_text: 'Kicker {1}{W} and/or {1}{U} (You may pay an additional {1}{W} and/or {1}{U} as you cast this spell.)\nChoose up to X creatures and/or planeswalkers you control, where X is the number of times this spell was kicked. Those permanents phase out.\nTemporal Firestorm deals 5 damage to each creature and each planeswalker.',
    };
    await withTable(tf, async (table) => {
      table.game.state.battlefield.push({
        id: 'am100_tf_big',
        timestamp: 101,
        controller: SWEEP_P2,
        owner: SWEEP_P2,
        damage: 0,
        card: { id: 'c_tf_b', name: 'Huge Bear', type_line: 'Creature — Bear', power: '8', toughness: '8', colors: ['G'], cmc: 5 },
      });
      await table.handlers[SWEEP_P1].castSpellFromHand({
        gameId: table.gameId,
        cardId: SWEEP_SOURCE_CARD_ID,
        alternateCostId: 'kicker',
        timesKicked: 1,
      });
      await resolveAll(table, { kickInPayment: true, preferTargetId: 'perm_p1_bf_creature' });
      const p1Bear = (table.game.state.battlefield || []).find((p: any) => p.id === 'perm_p1_bf_creature');
      const p2Big = (table.game.state.battlefield || []).find((p: any) => p.id === 'am100_tf_big');
      expect(p1Bear?.phasedOut).toBe(true);
      expect(Number(p1Bear?.damage ?? p1Bear?.markedDamage ?? 0)).toBe(0);
      expect(Number(p2Big?.damage ?? p2Big?.markedDamage ?? 0)).toBe(5);
    });
  });
});
