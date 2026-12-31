import { beforeAll, describe, expect, it } from 'vitest';
import {
  closeSweepTable,
  initOutcomeSweepHarness,
  openSweepTable,
  pendingSweepSteps,
  sweepTick,
  type SweepTable,
} from '../scripts/outcome-sweep/sweepHarness.js';
import { SWEEP_P1, SWEEP_P2, SWEEP_SOURCE_CARD_ID, refillManaPool, type SweepCard } from '../scripts/outcome-sweep/sweepBoard.js';
import { answerSweepStep } from '../scripts/outcome-sweep/sweepResponder.js';

process.env.SQLITE_FILE = ':memory:';

beforeAll(async () => {
  await initOutcomeSweepHarness();
});

let seq = 0;
type Driver = (table: SweepTable, step: any) => any;

function makePerm(id: string, name: string, typeLine: string, controller: string, extra: Record<string, any> = {}) {
  return {
    id,
    controller,
    owner: controller,
    tapped: false,
    summoningSickness: false,
    counters: extra.counters || {},
    card: {
      id: id + '_card',
      name,
      type_line: typeLine,
      oracle_text: extra.oracle_text || '',
      mana_cost: extra.mana_cost || '{2}',
      cmc: extra.cmc ?? 2,
      power: extra.power,
      toughness: extra.toughness,
    },
    ...(extra.power !== undefined ? { basePower: Number(extra.power), baseToughness: Number(extra.toughness) } : {}),
    ...extra,
  };
}

async function runCard(
  card: SweepCard,
  mode: 'cast' | 'activate',
  opts: {
    abilityIndex?: number;
    setup?: (table: SweepTable) => void;
    answer?: Driver;
    permExtra?: Record<string, any>;
  } = {},
) {
  const gameId = 'am108_cond_' + (++seq);
  const table = openSweepTable(gameId, card);
  const prompts: any[] = [];
  let srcPermId = '';
  try {
    const s = table.game.state;
    refillManaPool(s, SWEEP_P1);
    opts.setup?.(table);

    if (mode === 'cast') {
      await table.handlers[SWEEP_P1].requestCastSpell({
        gameId,
        cardId: SWEEP_SOURCE_CARD_ID,
      });
    } else {
      const bf = s.battlefield as any[];
      const srcPerm = makePerm('src_perm_' + seq, card.name, card.type_line, SWEEP_P1, {
        oracle_text: card.oracle_text,
        mana_cost: card.mana_cost,
        cmc: card.cmc,
        summoningSickness: false,
        ...(opts.permExtra || {}),
      });
      srcPermId = srcPerm.id;
      bf.push(srcPerm);
      await table.handlers[SWEEP_P1].activateBattlefieldAbility({
        gameId,
        permanentId: srcPerm.id,
        abilityId: srcPerm.id + '-ability-' + (opts.abilityIndex ?? 0),
      });
    }

    let finished = false;
    for (let i = 0; i < 100; i++) {
      await sweepTick();
      const pending = pendingSweepSteps(gameId);
      if (pending.length) {
        const step: any = pending[0];
        prompts.push({ ...step });
        const chosen = opts.answer?.(table, step);
        if (chosen !== undefined) {
          await table.handlers[String(step.playerId)].submitResolutionResponse({
            gameId,
            stepId: String(step.id),
            selections: chosen,
            cancelled: false,
          });
          continue;
        }
        await answerSweepStep(table, step, prompts.filter(p => p.id === step.id).length || 1);
        continue;
      }
      if ((s.stack || []).length === 0) {
        await sweepTick();
        if ((s.stack || []).length === 0 && pendingSweepSteps(gameId).length === 0) {
          finished = true;
          break;
        }
        continue;
      }
      const holder = String(s.priority || SWEEP_P1);
      await (table.handlers[holder] || table.handlers[SWEEP_P1]).passPriority({ gameId });
    }
    const snap = JSON.parse(JSON.stringify({
      battlefield: s.battlefield || [],
      life: s.life || {},
      zones: s.zones || {},
      gaps: s.oracleAutomationGaps || [],
      errors: table.emitted.filter(e => e.event === 'error').map(e => e.payload),
    }));
    return {
      ...snap,
      srcPermId,
      finished,
      prompts,
      perm: (id: string) => snap.battlefield.find((p: any) => p.id === id),
    };
  } finally {
    closeSweepTable(gameId);
  }
}

const cards: Record<string, SweepCard> = {
  'Silvan Reveler': {
    name: 'Silvan Reveler',
    mana_cost: '{2}{G}{U}',
    cmc: 4,
    type_line: 'Creature — Elf Citizen',
    colors: ['G', 'U'],
    power: '3',
    toughness: '3',
    oracle_text: 'When this creature enters, draw a card, then discard a card. If you discard a land card this way, put it from your graveyard onto the battlefield tapped.\nLandfall — Whenever a land you control enters, you may pay {1}{G}{U}. If you do, return this card from your graveyard to your hand.',
  },
  'Lumengrid Augur': {
    name: 'Lumengrid Augur',
    mana_cost: '{3}{U}',
    cmc: 4,
    type_line: 'Creature — Vedalken Wizard',
    colors: ['U'],
    power: '2',
    toughness: '2',
    oracle_text: '{1}, {T}: Target player draws a card, then discards a card. If that player discards an artifact card this way, untap this creature.',
  },
  'Cragganwick Cremator': {
    name: 'Cragganwick Cremator',
    mana_cost: '{2}{R}{R}',
    cmc: 4,
    type_line: 'Creature — Giant Shaman',
    colors: ['R'],
    power: '5',
    toughness: '4',
    oracle_text: "When this creature enters, discard a card at random. If you discard a creature card this way, this creature deals damage equal to that card's power to target player or planeswalker.",
  },
  'Chandra, Chill of Compliance': {
    name: 'Chandra, Chill of Compliance',
    mana_cost: '{1}{U}{U}',
    cmc: 3,
    type_line: 'Legendary Planeswalker — Chandra',
    colors: ['U'],
    loyalty: '4',
    oracle_text: '+1: Surveil 1. If you put a noncreature, nonland card into your graveyard this way, put that card into your hand.\n+1: Add {U}. Spend this mana only to cast a noncreature spell.\n−X: Tap target artifact or creature. Put X stun counters on it.\n−6: You get an emblem with "Whenever you cast a spell, draw a card."',
  },
  'Storm Elemental': {
    name: 'Storm Elemental',
    mana_cost: '{5}{U}',
    cmc: 6,
    type_line: 'Creature — Elemental',
    colors: ['U'],
    power: '3',
    toughness: '4',
    oracle_text: 'Flying\n{U}, Exile the top card of your library: Tap target creature with flying.\n{U}, Exile the top card of your library: If the exiled card is a snow land, this creature gets +1/+1 until end of turn.',
  },
};

describe('full_1230d batch1: conditional this-way discard/surveil/exile follow-ups', () => {
  it('Silvan Reveler puts discarded land onto battlefield tapped and leaves nonland in graveyard', async () => {
    const rLand = await runCard(cards['Silvan Reveler'], 'cast', {
      setup: (t) => {
        const z = t.game.state.zones[SWEEP_P1] as any;
        z.hand.push({ id: 'my_forest', name: 'Forest', type_line: 'Basic Land — Forest', oracle_text: '', mana_cost: '', cmc: 0, zone: 'hand' });
      },
      answer: (_t, step) => {
        if (step.type === 'discard_selection') return ['my_forest'];
        return undefined;
      },
    });
    expect(rLand.errors).toEqual([]);
    expect(rLand.gaps.map((g: any) => g.message || g)).toEqual([]);
    expect(rLand.finished).toBe(true);
    const forestOnBf = rLand.battlefield.find((p: any) => p.card?.id === 'my_forest');
    expect(forestOnBf).toBeTruthy();
    expect(forestOnBf.tapped).toBe(true);

    const rSpell = await runCard(cards['Silvan Reveler'], 'cast', {
      setup: (t) => {
        const z = t.game.state.zones[SWEEP_P1] as any;
        z.hand.push({ id: 'my_opt', name: 'Opt', type_line: 'Instant', oracle_text: 'Scry 1. Draw a card.', mana_cost: '{U}', cmc: 1, zone: 'hand' });
      },
      answer: (_t, step) => {
        if (step.type === 'discard_selection') return ['my_opt'];
        return undefined;
      },
    });
    expect(rSpell.errors).toEqual([]);
    expect(rSpell.gaps.map((g: any) => g.message || g)).toEqual([]);
    expect(rSpell.finished).toBe(true);
    expect(rSpell.battlefield.some((p: any) => p.card?.id === 'my_opt')).toBe(false);
    expect((rSpell.zones[SWEEP_P1]?.graveyard || []).some((c: any) => c.id === 'my_opt')).toBe(true);
  });

  it('Lumengrid Augur untaps when target player discards an artifact, stays tapped otherwise', async () => {
    const rArt = await runCard(cards['Lumengrid Augur'], 'activate', {
      abilityIndex: 0,
      setup: (t) => {
        const z = t.game.state.zones[SWEEP_P1] as any;
        z.hand.push({ id: 'my_sol', name: 'Sol Ring', type_line: 'Artifact', oracle_text: '{T}: Add {C}{C}.', mana_cost: '{1}', cmc: 1, zone: 'hand' });
      },
      answer: (_t, step) => {
        if (step.type === 'target_selection') return [SWEEP_P1];
        if (step.type === 'discard_selection') return ['my_sol'];
        return undefined;
      },
    });
    expect(rArt.errors).toEqual([]);
    expect(rArt.gaps.map((g: any) => g.message || g)).toEqual([]);
    expect(rArt.finished).toBe(true);
    expect(rArt.perm(rArt.srcPermId)?.tapped).toBe(false);

    const rNonArt = await runCard(cards['Lumengrid Augur'], 'activate', {
      abilityIndex: 0,
      setup: (t) => {
        const z = t.game.state.zones[SWEEP_P1] as any;
        z.hand.push({ id: 'my_island', name: 'Island', type_line: 'Basic Land — Island', oracle_text: '', mana_cost: '', cmc: 0, zone: 'hand' });
      },
      answer: (_t, step) => {
        if (step.type === 'target_selection') return [SWEEP_P1];
        if (step.type === 'discard_selection') return ['my_island'];
        return undefined;
      },
    });
    expect(rNonArt.errors).toEqual([]);
    expect(rNonArt.gaps.map((g: any) => g.message || g)).toEqual([]);
    expect(rNonArt.finished).toBe(true);
    expect(rNonArt.perm(rNonArt.srcPermId)?.tapped).toBe(true);
  });

  it("Cragganwick Cremator deals discarded creature's power as damage to target player", async () => {
    const r = await runCard(cards['Cragganwick Cremator'], 'cast', {
      setup: (t) => {
        const z = t.game.state.zones[SWEEP_P1] as any;
        const src = z.hand.find((c: any) => c.id === SWEEP_SOURCE_CARD_ID);
        z.hand = [
          ...(src ? [src] : []),
          { id: 'big_beast', name: 'Rumbling Baloth', type_line: 'Creature — Beast', oracle_text: '', mana_cost: '{2}{G}{G}', cmc: 4, power: '4', toughness: '4', zone: 'hand' },
        ];
      },
      answer: (_t, step) => {
        if (step.type === 'target_selection') return [SWEEP_P2];
        return undefined;
      },
    });
    expect(r.errors).toEqual([]);
    expect(r.gaps.map((g: any) => g.message || g)).toEqual([]);
    expect(r.finished).toBe(true);
    expect(r.life[SWEEP_P2]).toBe(36);
  });

  it('Chandra, Chill of Compliance returns noncreature nonland card surveiled into graveyard to hand', async () => {
    const r = await runCard(cards['Chandra, Chill of Compliance'], 'activate', {
      abilityIndex: 0,
      permExtra: { counters: { loyalty: 4 }, loyalty: 4 },
      setup: (t) => {
        const lib = (t.game as any).libraries?.get?.(SWEEP_P1);
        const card = { id: 'top_opt', name: 'Opt', type_line: 'Instant', oracle_text: 'Scry 1. Draw a card.', mana_cost: '{U}', cmc: 1, zone: 'library' };
        if (Array.isArray(lib)) lib.unshift(card);
        const z = t.game.state.zones[SWEEP_P1] as any;
        if (Array.isArray(z?.library)) z.library.unshift(card);
      },
      answer: (_t, step) => {
        if (step.type === 'surveil') return { toGraveyard: ['top_opt'], keepTopOrder: [] };
        return undefined;
      },
    });
    expect(r.errors).toEqual([]);
    expect(r.gaps.map((g: any) => g.message || g)).toEqual([]);
    expect(r.finished).toBe(true);
    expect((r.zones[SWEEP_P1]?.hand || []).some((c: any) => c.id === 'top_opt')).toBe(true);
  });

  it('Storm Elemental gets +1/+1 until end of turn when exiled top card is a snow land', async () => {
    const r = await runCard(cards['Storm Elemental'], 'activate', {
      abilityIndex: 1,
      permExtra: { power: '3', toughness: '4' },
      setup: (t) => {
        const lib = (t.game as any).libraries?.get?.(SWEEP_P1);
        const snowLand = { id: 'top_snow', name: 'Snow-Covered Island', type_line: 'Basic Snow Land — Island', oracle_text: '', mana_cost: '', cmc: 0, zone: 'library' };
        if (Array.isArray(lib)) lib.unshift(snowLand);
        const z = t.game.state.zones[SWEEP_P1] as any;
        if (Array.isArray(z?.library)) z.library.unshift(snowLand);
      },
    });
    expect(r.errors).toEqual([]);
    expect(r.gaps.map((g: any) => g.message || g)).toEqual([]);
    expect(r.finished).toBe(true);
    const elem = r.perm(r.srcPermId);
    const mods = elem?.temporaryPTMods || elem?.ptModifiers || [];
    expect(mods.length).toBeGreaterThan(0);
  });
});
