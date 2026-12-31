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

const cards: Record<string, SweepCard> = {
  'Runic Repetition': {
    name: 'Runic Repetition',
    mana_cost: '{2}{U}',
    cmc: 3,
    type_line: 'Sorcery',
    colors: ['U'],
    oracle_text: 'Return target exiled card with flashback you own to your hand.',
  } as any,
  'Rootcoil Creeper': {
    name: 'Rootcoil Creeper',
    mana_cost: '{G}{U}',
    cmc: 2,
    type_line: 'Creature — Plant Snake',
    colors: ['G', 'U'],
    power: '2',
    toughness: '2',
    oracle_text: '{T}: Add one mana of any color.\n{T}: Add two mana of any one color. Spend this mana only to cast spells from your graveyard.\n{G}{U}, {T}, Exile this creature: Return target card with flashback you own from exile to your hand.',
  } as any,
  'Sanctum of Eternity': {
    name: 'Sanctum of Eternity',
    mana_cost: '',
    cmc: 0,
    type_line: 'Land',
    colors: [],
    oracle_text: '{T}: Add {C}.\n{2}, {T}: Return target commander you own from the battlefield to your hand. Activate only during your turn.',
  } as any,
};

const THINK_TWICE = { id: 'fb_think', name: 'Think Twice', type_line: 'Instant', oracle_text: 'Draw a card.\nFlashback {2}{U} (You may cast this card from your graveyard for its flashback cost. Then exile it.)', mana_cost: '{1}{U}', cmc: 2, zone: 'exile' };
const SHOCK = { id: 'ex_shock', name: 'Shock', type_line: 'Instant', oracle_text: 'Shock deals 2 damage to any target.', mana_cost: '{R}', cmc: 1, zone: 'exile' };

async function runCard(
  card: SweepCard,
  mode: 'cast' | 'activate',
  opts: { abilityIndex?: number; setup?: (table: SweepTable) => void; answer?: Driver } = {},
) {
  const gameId = 'am108_mz_' + (++seq);
  const table = openSweepTable(gameId, card);
  const prompts: any[] = [];
  let srcPermId = '';
  try {
    const s = table.game.state;
    refillManaPool(s, SWEEP_P1);
    opts.setup?.(table);
    if (mode === 'cast') {
      await table.handlers[SWEEP_P1].requestCastSpell({ gameId, cardId: SWEEP_SOURCE_CARD_ID });
    } else {
      const srcPerm: any = {
        id: 'src_perm_' + seq,
        controller: SWEEP_P1,
        owner: SWEEP_P1,
        tapped: false,
        summoningSickness: false,
        counters: {},
        card: { ...card, id: SWEEP_SOURCE_CARD_ID },
      };
      srcPermId = srcPerm.id;
      (s.battlefield as any[]).push(srcPerm);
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
      zones: s.zones || {},
      gaps: s.oracleAutomationGaps || [],
      errors: table.emitted.filter(e => e.event === 'error').map(e => e.payload),
    }));
    return { ...snap, srcPermId, finished, prompts };
  } finally {
    closeSweepTable(gameId);
  }
}

function optionIds(step: any): string[] {
  const opts = step?.validTargets || step?.options || step?.targets || step?.cards || [];
  return (Array.isArray(opts) ? opts : []).map((o: any) => String(o?.id ?? o));
}

function exileIds(r: any, pid: string): string[] {
  return (r.zones[pid]?.exile || []).map((c: any) => String(c.id));
}

function handIds(r: any, pid: string): string[] {
  return (r.zones[pid]?.hand || []).map((c: any) => String(c.id));
}

describe('full_1230d batch1: exile flashback and commander zone-move targets', () => {
  it('Runic Repetition returns the chosen exiled flashback card you own to your hand', async () => {
    const r = await runCard(cards['Runic Repetition'], 'cast', {
      setup: (t) => {
        const z = t.game.state.zones as any;
        z[SWEEP_P1].exile = [...(z[SWEEP_P1].exile || []), { ...THINK_TWICE, owner: SWEEP_P1 }, { ...SHOCK, owner: SWEEP_P1 }];
      },
      answer: (_t, step) => {
        if (step.type === 'target_selection' && /exiled card/i.test(String(step.description || ''))) return ['fb_think'];
        return undefined;
      },
    });
    expect(r.errors).toEqual([]);
    expect(r.gaps.map((g: any) => g.raw || g.message || g)).toEqual([]);
    expect(r.finished).toBe(true);
    expect(handIds(r, SWEEP_P1)).toContain('fb_think');
    expect(exileIds(r, SWEEP_P1)).not.toContain('fb_think');
    expect(exileIds(r, SWEEP_P1)).toContain('ex_shock');
  });

  it('Runic Repetition only offers exiled cards with flashback you own as targets', async () => {
    const r = await runCard(cards['Runic Repetition'], 'cast', {
      setup: (t) => {
        const z = t.game.state.zones as any;
        z[SWEEP_P1].exile = [...(z[SWEEP_P1].exile || []), { ...THINK_TWICE, owner: SWEEP_P1 }, { ...SHOCK, owner: SWEEP_P1 }];
        z[SWEEP_P2].exile = [...(z[SWEEP_P2].exile || []), { ...THINK_TWICE, id: 'fb_opp', owner: SWEEP_P2 }];
      },
      answer: (_t, step) => {
        if (step.type === 'target_selection' && /exiled card/i.test(String(step.description || ''))) return ['fb_think'];
        return undefined;
      },
    });
    const prompt = r.prompts.find((p: any) => p.type === 'target_selection' && /exiled card/i.test(String(p.description || '')));
    expect(prompt).toBeTruthy();
    const ids = optionIds(prompt);
    expect(ids).toContain('fb_think');
    expect(ids).not.toContain('ex_shock');
    expect(ids).not.toContain('fb_opp');
  });

  it('Rootcoil Creeper asks for a flashback card you own in exile and returns it to hand', async () => {
    const r = await runCard(cards['Rootcoil Creeper'], 'activate', {
      abilityIndex: 2,
      setup: (t) => {
        const z = t.game.state.zones as any;
        z[SWEEP_P1].exile = [...(z[SWEEP_P1].exile || []), { ...THINK_TWICE, owner: SWEEP_P1 }, { ...SHOCK, owner: SWEEP_P1 }];
      },
      answer: (_t, step) => {
        if (step.type === 'target_selection') return ['fb_think'];
        return undefined;
      },
    });
    expect(r.errors).toEqual([]);
    expect(r.gaps.map((g: any) => g.raw || g.message || g)).toEqual([]);
    expect(r.finished).toBe(true);
    const prompt = r.prompts.find((p: any) => p.type === 'target_selection');
    expect(prompt).toBeTruthy();
    expect(handIds(r, SWEEP_P1)).toContain('fb_think');
    expect(exileIds(r, SWEEP_P1)).not.toContain('fb_think');
  });

  it('Sanctum of Eternity returns target commander you own from the battlefield to your hand', async () => {
    const r = await runCard(cards['Sanctum of Eternity'], 'activate', {
      abilityIndex: 1,
      setup: (t) => {
        (t.game.state.battlefield as any[]).push({
          id: 'cmd_perm',
          controller: SWEEP_P1,
          owner: SWEEP_P1,
          tapped: false,
          isCommander: true,
          counters: {},
          card: { id: 'cmd_card', name: 'Isamaru, Hound of Konda', type_line: 'Legendary Creature — Dog', oracle_text: 'Haste', mana_cost: '{W}', cmc: 1, power: '2', toughness: '2', isCommander: true },
        });
      },
      answer: (_t, step) => {
        if (step.type === 'target_selection') return ['cmd_perm'];
        // CR 903.9a replacement choice: keep the commander in hand instead of the command zone.
        if (step.type === 'option_choice' && /command zone instead/i.test(String(step.description || ''))) return ['stay'];
        return undefined;
      },
    });
    expect(r.errors).toEqual([]);
    expect(r.gaps.map((g: any) => g.raw || g.message || g)).toEqual([]);
    expect(r.finished).toBe(true);
    expect(r.battlefield.some((p: any) => p.id === 'cmd_perm')).toBe(false);
    expect(handIds(r, SWEEP_P1)).toContain('cmd_card');
  });
});
