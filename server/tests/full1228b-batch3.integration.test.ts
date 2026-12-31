import { beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import { closeSweepTable, initOutcomeSweepHarness, installSweepConsoleCapture, openSweepTable, pendingSweepSteps, sweepTick } from '../scripts/outcome-sweep/sweepHarness.js';
import { answerSweepStep } from '../scripts/outcome-sweep/sweepResponder.js';
import { calibrateSweepNoise, sweepOneCard } from '../scripts/outcome-sweep/sweepDriver.js';
import { games } from '../src/socket/socket.js';

const cards = JSON.parse(fs.readFileSync('D:/tmp/mtgpatch/outcome-sweep/full_1228b/cards.json', 'utf8'));
function cardByName(name: string): any {
  const card = cards.find((entry: any) => entry.name === name);
  if (!card) throw new Error('missing card ' + name);
  return structuredClone(card);
}

let index = 810000;
type Board = {
  t: any;
  s: any;
  add: (name: string, pid?: string, id?: string) => any;
  src: any;
};
type Options = {
  activate?: number;
  stack?: 'creature' | 'artifact';
  extraStack?: boolean;
  payment?: 'pay' | 'decline';
  targets?: string[];
  setup?: (b: Board) => void;
};

async function play(name: string, options: Options = {}) {
  const gameId = 'am81_batch3_' + (++index);
  const card = cardByName(name);
  const t: any = openSweepTable(gameId, card, { placeOnBattlefield: options.activate !== undefined });
  const s = t.game.state;
  const add = (cardName: string, pid = 'p1', id = 'b3_' + cardName.replace(/\W/g, '_') + '_' + s.battlefield.length) => {
    const c = cardByName(cardName);
    const p: any = { id, controller: pid, owner: pid, tapped: false, counters: {}, summoningSickness: false, card: { ...c, id: id + '_card', zone: 'battlefield' } };
    if (c.power !== undefined) p.basePower = Number(c.power);
    if (c.toughness !== undefined) p.baseToughness = Number(c.toughness);
    s.battlefield.push(p);
    return p;
  };
  const src = s.battlefield.find((p: any) => p.card?.id === 'sweep_source');
  try {
    s.stack = [];
    if (options.stack) {
      const stackCard = cardByName(options.stack === 'artifact' ? 'Sol Ring' : 'Grizzly Bears');
      s.stack.push({ id: 'sweep_stack_b3', type: 'spell', controller: 'p2', canBeCountered: true, card: { ...stackCard, id: 'b3_stack_card', zone: 'stack' } });
    }
    if (options.extraStack) {
      const stackCard = cardByName(options.stack === 'artifact' ? 'Grizzly Bears' : 'Sol Ring');
      s.stack.unshift({ id: 'sweep_stack_b3_other', type: 'spell', controller: 'p2', canBeCountered: true, card: { ...stackCard, id: 'b3_stack_other_card', zone: 'stack' } });
    }
    if (src) { src.tapped = false; src.summoningSickness = false; }
    options.setup?.({ t, s, add, src });
    if (options.activate !== undefined) {
      await t.handlers.p1.activateBattlefieldAbility({ gameId, permanentId: src.id, abilityId: 'sweep_source-ability-' + options.activate });
    } else {
      await t.handlers.p1.requestCastSpell({ gameId, cardId: 'sweep_source' });
    }
    const prompts: any[] = [];
    const seen = new Map<string, number>();
    let idle = 0;
    let manaBeforePayment: any;
    for (let i = 0; i < 60; i++) {
      await sweepTick();
      const steps = pendingSweepSteps(gameId);
      if (steps.length) {
        const st: any = steps[0];
        const key = String(st.id);
        const n = (seen.get(key) || 0) + 1;
        seen.set(key, n);
        if (n > 3) throw new Error('repeated prompt: ' + st.type + ' ' + st.description);
        prompts.push({
          type: st.type,
          playerId: st.playerId,
          unless: st.oracleIrUnlessPayChoice === true,
          cost: st.optionalPaymentManaCost,
          valid: (st.validTargets || []).map((v: any) => String(v?.id ?? v)),
        });
        if (st.oracleIrUnlessPayChoice) {
          manaBeforePayment = structuredClone(s.manaPool);
          await t.handlers[st.playerId].submitResolutionResponse({ gameId, stepId: key, selections: [options.payment || 'decline'], cancelled: false });
        } else if (st.type === 'target_selection' && options.targets?.some((id) => (st.validTargets || []).some((v: any) => String(v?.id ?? v) === id))) {
          const chosen = options.targets.find((id) => (st.validTargets || []).some((v: any) => String(v?.id ?? v) === id));
          await t.handlers[st.playerId].submitResolutionResponse({ gameId, stepId: key, selections: [chosen], cancelled: false });
        } else {
          await answerSweepStep(t, st, n);
        }
        continue;
      }
      const stack = s.stack || [];
      if (!stack.some((x: any) => !String(x.id).startsWith('sweep_stack_'))) break;
      const sig = stack.map((x: any) => x.id).join('|');
      await (t.handlers[String(s.priority || 'p1')] || t.handlers.p1).passPriority({ gameId });
      await sweepTick();
      if (sig === (s.stack || []).map((x: any) => x.id).join('|') && !pendingSweepSteps(gameId).length) {
        if (++idle >= 4) { t.game.resolveTopOfStack(); idle = 0; }
      } else idle = 0;
    }
    const info = name + ' ' + JSON.stringify({ prompts, stack: (s.stack || []).map((x: any) => x.id), errors: t.emitted.filter((e: any) => e.event === 'error') });
    return {
      s,
      prompts,
      info,
      manaBeforePayment,
      has: (id: string) => s.battlefield.some((p: any) => p.id === id),
      perm: (id: string) => s.battlefield.find((p: any) => p.id === id),
      stackIds: (s.stack || []).map((x: any) => x.id) as string[],
      payments: prompts.filter((p) => p.unless).map((p) => [p.playerId, p.cost]),
      graveyard: (pid: string): string[] => (s.zones[pid]?.graveyard || []).map((c: any) => c.name),
    };
  } finally {
    closeSweepTable(gameId);
  }
}

async function sweep(name: string) {
  const current = ++index;
  const gameId = 'outcome_sweep_' + current;
  let retained: any;
  const originalSet = games.set;
  games.set = function (key: any, value: any) {
    if (String(key) === gameId) retained = value;
    return originalSet.call(this, key, value);
  } as typeof games.set;
  try {
    const result = await sweepOneCard(cardByName(name), { index: current, timeoutMs: 20000 });
    expect(retained, name + ' sweep game').toBeTruthy();
    return { result, state: retained.state, info: name + ' ' + result.detail + ' ' + JSON.stringify(result.phases) };
  } finally {
    games.set = originalSet;
  }
}

beforeAll(async () => {
  process.env.SQLITE_FILE = ':memory:';
  installSweepConsoleCapture(false);
  await initOutcomeSweepHarness();
  await calibrateSweepNoise();
});

describe('full_1228b batch 3', () => {
  const dynamicCases: Array<{ name: string; cost: string; activate?: number; setup: (b: Board) => void }> = [
    { name: "Thassa's Rebuff", cost: '{2}', setup: ({ add }) => { add('Fugitive Wizard'); add('Merfolk of the Pearl Trident'); } },
    { name: "Ixidor's Will", cost: '{4}', setup: ({ add }) => { add('Fugitive Wizard', 'p1'); add('Fugitive Wizard', 'p2'); } },
    { name: 'Spell Syphon', cost: '{2}', setup: ({ add }) => { add('Fugitive Wizard'); add('Merfolk of the Pearl Trident'); add('Fugitive Wizard', 'p2'); } },
    { name: 'Scent of Brine', cost: '{1}', setup: ({ s }) => { s.zones.p1.hand.push({ ...cardByName('Divination'), id: 'b3_blue_hand', zone: 'hand' }); } },
    { name: 'Brine Seer', cost: '{1}', activate: 0, setup: ({ s }) => { s.zones.p1.hand.push({ ...cardByName('Divination'), id: 'b3_blue_hand', zone: 'hand' }); } },
  ];

  for (const c of dynamicCases) {
    it(c.name + ' asks the targeted spell controller to pay the dynamic amount', async () => {
      const r = await play(c.name, { stack: 'creature', activate: c.activate, setup: c.setup });
      expect(r.payments, r.info).toEqual([['p2', c.cost]]);
      expect(r.stackIds, r.info).toEqual([]);
      expect(r.graveyard('p2'), r.info).toContain('Grizzly Bears');
      if (c.activate === undefined) expect(r.graveyard('p1').filter((n) => n === c.name), r.info).toHaveLength(1);
    });
  }

  it('a paid dynamic tax charges only the player who paid, and the counterspell goes to its graveyard', async () => {
    const r = await play('Spell Syphon', {
      stack: 'creature',
      payment: 'pay',
      setup: ({ add }) => { add('Fugitive Wizard'); },
    });
    expect(r.payments, r.info).toEqual([['p2', '{1}']]);
    expect(r.stackIds, r.info).toEqual(['sweep_stack_b3']);
    expect(r.s.manaPool.p1.colorless, r.info).toBe(r.manaBeforePayment.p1.colorless);
    expect(r.s.manaPool.p1.blue, r.info).toBe(r.manaBeforePayment.p1.blue);
    for (const color of ['white', 'blue', 'black', 'red', 'green', 'colorless']) {
      expect(Number(r.s.manaPool.p2[color] || 0), r.info).toBe(0);
    }
    expect(r.graveyard('p1').filter((n) => n === 'Spell Syphon'), r.info).toHaveLength(1);
  });

  it('Rites of Refusal keeps the spell target chosen when it was cast', async () => {
    const r = await play('Rites of Refusal', { stack: 'creature' });
    expect(r.prompts.filter((p) => p.type === 'target_selection'), r.info).toHaveLength(1);
    expect(r.payments, r.info).toEqual([['p2', '{3}']]);
    expect(r.graveyard('p1'), r.info).toContain('Rites of Refusal');
  });

  it('Repulsive Mutation asks for mana equal to the greatest power instead of countering outright', async () => {
    const r = await play('Repulsive Mutation', { stack: 'creature', targets: ['perm_p1_bf_creature', 'sweep_stack_b3'], payment: 'pay' });
    expect(r.payments.length, r.info).toBe(1);
    expect(r.payments[0][0], r.info).toBe('p2');
    // The targeted Grizzly Bears receives the counter; Sweep Marked has the greatest power (4).
    expect(r.perm('perm_p1_bf_creature')?.counters?.['+1/+1'], r.info).toBe(1);
    expect(r.payments[0][1], r.info).toBe('{4}');
    expect(r.stackIds, r.info).toEqual(['sweep_stack_b3']);
  });

  it('Forge Armor is seeded with an artifact that has a positive mana value', async () => {
    const r = await sweep('Forge Armor');
    const cast = r.result.phases.find((p) => p.phase === 'cast');
    expect(cast?.class, r.info).toBe('ok');
    expect(cast?.notes.some((n) => n.startsWith('artifact_mv_seeded:')), r.info).toBe(true);
    const sacrificed = (r.state.zones.p1.graveyard || []).filter((c: any) => String(c.id || '').startsWith('sweep_seed_artifact_'));
    expect(sacrificed, r.info).toHaveLength(1);
    const manaValue = Number(sacrificed[0].cmc);
    expect(manaValue, r.info).toBeGreaterThan(0);
    expect(r.state.battlefield.some((p: any) => Number(p.counters?.['+1/+1'] || 0) === manaValue), r.info).toBe(true);
  });

  for (const c of [
    { name: 'Essence Scatter', stack: 'creature' as const, countered: 'Grizzly Bears' },
    { name: 'Exclude', stack: 'creature' as const, countered: 'Grizzly Bears' },
    { name: 'Halt Order', stack: 'artifact' as const, countered: 'Sol Ring' },
    { name: 'Artifact Blast', stack: 'artifact' as const, countered: 'Sol Ring' },
  ]) {
    it(c.name + ' targets only matching spells on the stack', async () => {
      const r = await play(c.name, { stack: c.stack, extraStack: true, targets: ['sweep_stack_b3'] });
      const target = r.prompts.find((p) => p.type === 'target_selection');
      expect(target?.valid, r.info).toEqual(['sweep_stack_b3']);
      expect(r.stackIds, r.info).toEqual(['sweep_stack_b3_other']);
      expect(r.graveyard('p2'), r.info).toContain(c.countered);
    });
  }

  it('Flashfires destroys all Plains and no other lands', async () => {
    const r = await play('Flashfires');
    expect(r.s.battlefield.filter((p: any) => /\bPlains\b/.test(p.card?.type_line || '')), r.info).toEqual([]);
    expect(r.has('perm_p1_bf_land_4'), r.info).toBe(true);
    expect(r.has('perm_p1_bf_creature'), r.info).toBe(true);
  });

  it('Anarchy destroys white permanents on both sides only', async () => {
    const r = await play('Anarchy', { setup: ({ add }) => { add('Savannah Lions', 'p1', 'b3_white1'); add('Savannah Lions', 'p2', 'b3_white2'); } });
    expect(r.has('b3_white1'), r.info).toBe(false);
    expect(r.has('b3_white2'), r.info).toBe(false);
    expect(r.has('perm_p1_bf_creature'), r.info).toBe(true);
    expect(r.has('perm_p2_bf_creature'), r.info).toBe(true);
  });

  it('Damning Verdict destroys only creatures without counters', async () => {
    const r = await play('Damning Verdict', { setup: ({ s }) => { s.battlefield.find((p: any) => p.id === 'perm_p1_bf_creature').counters = { '+1/+1': 1 }; } });
    expect(r.has('perm_p1_bf_creature'), r.info).toBe(true);
    expect(r.has('perm_p2_bf_creature'), r.info).toBe(false);
    expect(r.has('perm_p1_bf_trinket'), r.info).toBe(true);
  });

  it('Reiver Demon requires every comma-separated restriction in "nonartifact, nonblack creatures"', async () => {
    const r = await play('Reiver Demon', { setup: ({ add }) => { add('Walking Corpse', 'p2', 'b3_black'); } });
    expect(r.has('perm_p1_bf_creature'), r.info).toBe(false);
    expect(r.has('perm_p2_bf_creature'), r.info).toBe(false);
    expect(r.has('b3_black'), r.info).toBe(true);
    expect(r.s.battlefield.filter((p: any) => p.card?.name === 'Memnite').length, r.info).toBe(2);
  });

  it('Soulscour destroys all nonartifact permanents', async () => {
    const r = await play('Soulscour');
    expect(r.s.battlefield.map((p: any) => p.card?.type_line).every((t: string) => /\bArtifact\b/.test(t)), r.info).toBe(true);
    expect(r.has('perm_p1_bf_trinket'), r.info).toBe(true);
    expect(r.has('perm_p1_bf_creature'), r.info).toBe(false);
  });

  it('Tranquil Domain destroys non-Aura enchantments only', async () => {
    const r = await play('Tranquil Domain');
    expect(r.has('perm_p1_bf_enchantment'), r.info).toBe(false);
    expect(r.has('perm_p2_bf_enchantment'), r.info).toBe(false);
    expect(r.has('perm_p1_bf_aura'), r.info).toBe(true);
    expect(r.has('perm_p2_bf_aura'), r.info).toBe(true);
  });

  it('Defile scales with the Swamps its controller controls', async () => {
    const r = await play('Defile', { targets: ['perm_p2_bf_creature'] });
    const p = r.perm('perm_p2_bf_creature');
    expect(p?.modifiers?.map((m: any) => [m.power, m.toughness]), r.info).toEqual([[-1, -1]]);
  });

  it('Mutilate applies its Swamp count to every creature', async () => {
    const r = await play('Mutilate', { setup: ({ add }) => { add('Swamp', 'p1', 'b3_swamp'); add('Swamp', 'p1', 'b3_swamp2'); } });
    expect(r.has('perm_p1_bf_creature'), r.info).toBe(false);
    expect(r.has('perm_p2_bf_creature'), r.info).toBe(false);
  });

  it('Might of the Nephilim counts the colors of the targeted creature', async () => {
    const r = await play('Might of the Nephilim', { targets: ['perm_p2_bf_creature'] });
    const p = r.perm('perm_p2_bf_creature');
    expect(p?.modifiers?.map((m: any) => [m.power, m.toughness]), r.info).toEqual([[2, 2]]);
  });

  it('Slumbering Keepguard counts enchantments its controller controls', async () => {
    const r = await play('Slumbering Keepguard', { activate: 0 });
    const p = r.s.battlefield.find((x: any) => x.card?.id === 'sweep_source');
    expect(p?.modifiers?.map((m: any) => [m.power, m.toughness]), r.info).toEqual([[2, 2]]);
  });

  it('Faerie Noble pumps only other Faerie creatures its controller controls', async () => {
    const r = await play('Faerie Noble', {
      activate: 0,
      setup: ({ add }) => {
        add('Fugitive Wizard', 'p1', 'b3_faerie').card.type_line = 'Creature — Faerie';
        add('Fugitive Wizard', 'p2', 'b3_enemy_faerie').card.type_line = 'Creature — Faerie';
      },
    });
    expect(r.perm('b3_faerie')?.modifiers?.map((m: any) => [m.power, m.toughness]), r.info).toEqual([[1, 0]]);
    expect(r.perm('b3_enemy_faerie')?.modifiers || [], r.info).toEqual([]);
    expect(r.perm('perm_p1_bf_creature')?.modifiers || [], r.info).toEqual([]);
    expect(r.s.battlefield.find((p: any) => p.card?.id === 'sweep_source')?.modifiers || [], r.info).toEqual([]);
  });

  it('Mutational Advantage grants abilities only to permanents with counters', async () => {
    const r = await play('Mutational Advantage', {
      setup: ({ s }) => { s.battlefield.find((p: any) => p.id === 'perm_p1_bf_creature').counters = { '+1/+1': 1 }; },
    });
    expect(r.perm('perm_p1_bf_creature')?.grantedAbilities || [], r.info).toEqual(expect.arrayContaining(['hexproof', 'indestructible']));
    expect(r.perm('perm_p1_bf_artifact')?.grantedAbilities || [], r.info).toEqual([]);
    expect(r.perm('perm_p1_bf_land_0')?.grantedAbilities || [], r.info).toEqual([]);
  });

  it('Hazardous Conditions affects only creatures without counters', async () => {
    const r = await play('Hazardous Conditions', {
      setup: ({ s }) => { s.battlefield.find((p: any) => p.id === 'perm_p1_bf_creature').counters = { '+1/+1': 1 }; },
    });
    expect(r.perm('perm_p1_bf_creature')?.modifiers || [], r.info).toEqual([]);
    expect(r.perm('perm_p2_bf_creature')?.modifiers?.map((m: any) => [m.power, m.toughness]), r.info).toEqual([[-2, -2]]);
  });
});
