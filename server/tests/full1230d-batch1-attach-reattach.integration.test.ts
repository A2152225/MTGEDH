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
type Driver = (table: SweepTable, step: any, index: number) => any;

function makePerm(id: string, name: string, typeLine: string, controller: string, extra: Record<string, any> = {}) {
  return {
    id,
    controller,
    owner: controller,
    tapped: false,
    summoningSickness: false,
    counters: {},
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

async function driveTable(
  card: SweepCard,
  mode: 'cast' | 'activate',
  opts: {
    abilityIndex?: number;
    setup?: (table: SweepTable) => void;
    answer?: Driver;
  } = {},
) {
  const gameId = 'am108_attach_' + (++seq);
  const table = openSweepTable(gameId, card);
  const prompts: any[] = [];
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
      });
      bf.push(srcPerm);
      await table.handlers[SWEEP_P1].activateBattlefieldAbility({
        gameId,
        permanentId: srcPerm.id,
        abilityId: srcPerm.id + '-ability-' + (opts.abilityIndex ?? 0),
      });
    }

    let targets = 0;
    let finished = false;
    for (let i = 0; i < 100; i++) {
      await sweepTick();
      const pending = pendingSweepSteps(gameId);
      if (pending.length) {
        const step: any = pending[0];
        const index = step.type === 'target_selection' ? targets++ : -1;
        prompts.push({ ...step, validTargets: step.validTargets ? [...step.validTargets] : undefined, index });
        const chosen = opts.answer?.(table, step, index);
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
      gaps: s.oracleAutomationGaps || [],
      errors: table.emitted.filter(e => e.event === 'error').map(e => e.payload),
    }));
    return {
      ...snap,
      finished,
      prompts,
      perm: (id: string) => snap.battlefield.find((p: any) => p.id === id),
    };
  } finally {
    closeSweepTable(gameId);
  }
}

const cards: Record<string, SweepCard> = {
  'Magnetic Theft': {
    name: 'Magnetic Theft',
    mana_cost: '{R}',
    cmc: 1,
    type_line: 'Instant',
    colors: ['R'],
    oracle_text: "Attach target Equipment to target creature. (Control of the Equipment doesn't change.)",
  },
  'Stolen Uniform': {
    name: 'Stolen Uniform',
    mana_cost: '{U}',
    cmc: 1,
    type_line: 'Instant',
    colors: ['U'],
    oracle_text: "Choose target creature you control and target Equipment. Gain control of that Equipment until end of turn. Attach it to the chosen creature. When you lose control of that Equipment this turn, if it's attached to a creature you control, unattach it.",
  },
  'Crown of the Ages': {
    name: 'Crown of the Ages',
    mana_cost: '{2}',
    cmc: 2,
    type_line: 'Artifact',
    colors: [],
    oracle_text: '{4}, {T}: Attach target Aura attached to a creature to another creature.',
  },
  'Simic Guildmage': {
    name: 'Simic Guildmage',
    mana_cost: '{G/U}{G/U}',
    cmc: 2,
    type_line: 'Creature — Elf Wizard',
    colors: ['G', 'U'],
    oracle_text: '({G/U} can be paid with either {G} or {U}.)\n{1}{G}: Move a +1/+1 counter from target creature onto another target creature with the same controller.\n{1}{U}: Attach target Aura attached to a permanent to another permanent with the same controller.',
  },
  'Enchantment Alteration': {
    name: 'Enchantment Alteration',
    mana_cost: '{U}',
    cmc: 1,
    type_line: 'Instant',
    colors: ['U'],
    oracle_text: 'Attach target Aura attached to a creature or land to another permanent of that type.',
  },
};

describe('full_1230d batch1: attach & Aura re-attach', () => {
  it('Magnetic Theft attaches opponent Equipment to opponent creature without changing control', async () => {
    const r = await driveTable(cards['Magnetic Theft'], 'cast', {
      setup: (t) => {
        const bf = t.game.state.battlefield as any[];
        bf.push(makePerm('opp_eq', 'Short Sword', 'Artifact — Equipment', SWEEP_P2, { oracle_text: 'Equipped creature gets +1/+1.\nEquip {1}' }));
        bf.push(makePerm('opp_cr', 'Grizzly Bears', 'Creature — Bear', SWEEP_P2, { power: '2', toughness: '2' }));
      },
      answer: (_t, step, idx) => {
        if (step.type === 'target_selection' && idx === 0) return ['opp_eq'];
        if (step.type === 'target_selection' && idx === 1) return ['opp_cr'];
        return undefined;
      },
    });
    expect(r.errors).toEqual([]);
    expect(r.gaps.map((g: any) => g.message || g)).toEqual([]);
    expect(r.finished).toBe(true);
    expect(r.perm('opp_eq')?.attachedTo).toBe('opp_cr');
    expect(r.perm('opp_eq')?.controller).toBe(SWEEP_P2);
  });

  it('Stolen Uniform gains control of opponent Equipment and attaches it to chosen creature you control', async () => {
    const r = await driveTable(cards['Stolen Uniform'], 'cast', {
      setup: (t) => {
        const bf = t.game.state.battlefield as any[];
        bf.push(makePerm('my_cr', 'Silvercoat Lion', 'Creature — Cat', SWEEP_P1, { power: '2', toughness: '2' }));
        bf.push(makePerm('opp_eq', 'Short Sword', 'Artifact — Equipment', SWEEP_P2, { oracle_text: 'Equipped creature gets +1/+1.\nEquip {1}' }));
      },
      answer: (_t, step) => {
        if (step.type === 'target_selection') {
          const ids = (step.validTargets || []).map((v: any) => v.id);
          if (ids.includes('my_cr') && !ids.includes('opp_eq')) return ['my_cr'];
          if (ids.includes('opp_eq')) return ['opp_eq'];
        }
        return undefined;
      },
    });
    expect(r.errors).toEqual([]);
    expect(r.gaps.map((g: any) => g.message || g)).toEqual([]);
    expect(r.finished).toBe(true);
    expect(r.perm('opp_eq')?.controller).toBe(SWEEP_P1);
    expect(r.perm('opp_eq')?.attachedTo).toBe('my_cr');
  });

  it('Crown of the Ages prompts (mandatory, no Cancel) to move Aura to another creature', async () => {
    const r = await driveTable(cards['Crown of the Ages'], 'activate', {
      abilityIndex: 0,
      setup: (t) => {
        const bf = t.game.state.battlefield as any[];
        bf.length = 0;
        bf.push(makePerm('cr_a', 'Bear A', 'Creature — Bear', SWEEP_P1, { power: '2', toughness: '2' }));
        bf.push(makePerm('cr_b', 'Bear B', 'Creature — Bear', SWEEP_P1, { power: '2', toughness: '2' }));
        bf.push(makePerm('cr_c', 'Bear C', 'Creature — Bear', SWEEP_P2, { power: '2', toughness: '2' }));
        bf.push(makePerm('aura_1', 'Holy Strength', 'Enchantment — Aura', SWEEP_P1, {
          oracle_text: 'Enchant creature\nEnchanted creature gets +1/+2.',
          attachedTo: 'cr_a',
        }));
      },
      answer: (_t, step, idx) => {
        if (step.type === 'target_selection' && idx === 0) return ['aura_1'];
        if (step.type === 'target_selection' && idx >= 1) return ['cr_c'];
        return undefined;
      },
    });
    expect(r.errors).toEqual([]);
    expect(r.gaps.map((g: any) => g.message || g)).toEqual([]);
    expect(r.finished).toBe(true);
    const resPrompts = r.prompts.filter(p => p.type === 'target_selection' && p.index >= 1);
    expect(resPrompts.length).toBe(1);
    expect(resPrompts[0].mandatory).toBe(true);
    const destIds = (resPrompts[0].validTargets || []).map((v: any) => v.id);
    expect(destIds).toContain('cr_b');
    expect(destIds).toContain('cr_c');
    expect(destIds).not.toContain('cr_a');
    expect(destIds).not.toContain('aura_1');
    expect(r.perm('aura_1')?.attachedTo).toBe('cr_c');
  });

  it('Simic Guildmage prompts (mandatory) to move Aura to another permanent with the same controller', async () => {
    const r = await driveTable(cards['Simic Guildmage'], 'activate', {
      abilityIndex: 1,
      setup: (t) => {
        const bf = t.game.state.battlefield as any[];
        bf.length = 0;
        bf.push(makePerm('p1_cr', 'My Bear', 'Creature — Bear', SWEEP_P1, { power: '2', toughness: '2' }));
        bf.push(makePerm('p2_cr_a', 'Opp Bear A', 'Creature — Bear', SWEEP_P2, { power: '2', toughness: '2' }));
        bf.push(makePerm('p2_cr_b', 'Opp Bear B', 'Creature — Bear', SWEEP_P2, { power: '2', toughness: '2' }));
        bf.push(makePerm('p2_cr_c', 'Opp Bear C', 'Creature — Bear', SWEEP_P2, { power: '2', toughness: '2' }));
        bf.push(makePerm('aura_1', 'Pacifism', 'Enchantment — Aura', SWEEP_P1, {
          oracle_text: "Enchant creature\nEnchanted creature can't attack or block.",
          attachedTo: 'p2_cr_a',
        }));
      },
      answer: (_t, step, idx) => {
        if (step.type === 'target_selection' && idx === 0) return ['aura_1'];
        if (step.type === 'target_selection' && idx >= 1) return ['p2_cr_c'];
        return undefined;
      },
    });
    expect(r.errors).toEqual([]);
    expect(r.gaps.map((g: any) => g.message || g)).toEqual([]);
    expect(r.finished).toBe(true);
    const resPrompts = r.prompts.filter(p => p.type === 'target_selection' && p.index >= 1);
    expect(resPrompts.length).toBe(1);
    expect(resPrompts[0].mandatory).toBe(true);
    const destIds = (resPrompts[0].validTargets || []).map((v: any) => v.id);
    expect(destIds).toContain('p2_cr_b');
    expect(destIds).toContain('p2_cr_c');
    expect(destIds).not.toContain('p2_cr_a');
    expect(destIds).not.toContain('p1_cr');
    expect(r.perm('aura_1')?.attachedTo).toBe('p2_cr_c');
  });

  it('Enchantment Alteration prompts (mandatory) to move Aura to another permanent of that type', async () => {
    const r = await driveTable(cards['Enchantment Alteration'], 'cast', {
      setup: (t) => {
        const bf = t.game.state.battlefield as any[];
        bf.length = 0;
        bf.push(makePerm('cr_a', 'Bear A', 'Creature — Bear', SWEEP_P1, { power: '2', toughness: '2' }));
        bf.push(makePerm('cr_b', 'Bear B', 'Creature — Bear', SWEEP_P1, { power: '2', toughness: '2' }));
        bf.push(makePerm('cr_c', 'Bear C', 'Creature — Bear', SWEEP_P2, { power: '2', toughness: '2' }));
        bf.push(makePerm('land_1', 'Island', 'Basic Land — Island', SWEEP_P1));
        bf.push(makePerm('aura_1', 'Holy Strength', 'Enchantment — Aura', SWEEP_P1, {
          oracle_text: 'Enchant creature\nEnchanted creature gets +1/+2.',
          attachedTo: 'cr_a',
        }));
      },
      answer: (_t, step, idx) => {
        if (step.type === 'target_selection' && idx === 0) return ['aura_1'];
        if (step.type === 'target_selection' && idx >= 1) return ['cr_c'];
        return undefined;
      },
    });
    expect(r.errors).toEqual([]);
    expect(r.gaps.map((g: any) => g.message || g)).toEqual([]);
    expect(r.finished).toBe(true);
    const resPrompts = r.prompts.filter(p => p.type === 'target_selection' && p.index >= 1);
    expect(resPrompts.length).toBe(1);
    expect(resPrompts[0].mandatory).toBe(true);
    const destIds = (resPrompts[0].validTargets || []).map((v: any) => v.id);
    expect(destIds).toContain('cr_b');
    expect(destIds).toContain('cr_c');
    expect(destIds).not.toContain('cr_a');
    expect(destIds).not.toContain('land_1');
    expect(r.perm('aura_1')?.attachedTo).toBe('cr_c');
  });
});
