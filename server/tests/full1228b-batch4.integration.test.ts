import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import { closeSweepTable, initOutcomeSweepHarness, installSweepConsoleCapture, openSweepTable, pendingSweepSteps, sweepTick } from '../scripts/outcome-sweep/sweepHarness.js';
import { answerSweepStep } from '../scripts/outcome-sweep/sweepResponder.js';
import { calibrateSweepNoise, sweepOneCard } from '../scripts/outcome-sweep/sweepDriver.js';

const cards = JSON.parse(fs.readFileSync('D:/tmp/mtgpatch/outcome-sweep/full_1228b/cards.json', 'utf8'));
function cardByName(name: string): any {
  const card = cards.find((entry: any) => entry.name === name);
  if (!card) throw new Error('missing card ' + name);
  return structuredClone(card);
}

let index = 820000;
const open: string[] = [];
afterEach(() => { while (open.length) closeSweepTable(open.pop()!); });

type Answers = { picks?: string[]; empty?: boolean; payments?: Array<'pay' | 'decline'>; payment?: any[]; direct?: boolean };

function table(name: string, onBoard = false) {
  const gameId = 'am82_batch4_' + (++index);
  open.push(gameId);
  const t: any = openSweepTable(gameId, cardByName(name), { placeOnBattlefield: onBoard });
  const s = t.game.state;
  s.stack = [];
  const prompts: any[] = [];
  const perm = (id: string) => s.battlefield.find((p: any) => p.id === id);
  const add = (cardName: string, pid: string, id: string) => {
    const c = cardByName(cardName);
    const p: any = { id, controller: pid, owner: pid, tapped: false, counters: {}, summoningSickness: false, card: { ...c, id: id + '_card', zone: 'battlefield' } };
    if (c.power !== undefined) p.basePower = Number(c.power);
    if (c.toughness !== undefined) p.baseToughness = Number(c.toughness);
    s.battlefield.push(p);
    return p;
  };
  const opponentSpell = (cardName: string, id: string) => {
    s.stack.push({ id: 'sweep_stack_' + id, type: 'spell', controller: 'p2', canBeCountered: true, card: { ...cardByName(cardName), id: id + '_card', zone: 'stack' } });
    return 'sweep_stack_' + id;
  };
  const submit = (st: any, selections: any) => t.handlers[st.playerId].submitResolutionResponse({ gameId, stepId: String(st.id), selections, cancelled: false });
  async function settle(a: Answers = {}) {
    const picks = [...(a.picks || [])];
    const payments = [...(a.payments || [])];
    const seen = new Map<string, number>();
    let idle = 0;
    for (let i = 0; i < 70; i++) {
      await sweepTick();
      const steps = pendingSweepSteps(gameId);
      if (steps.length) {
        const st: any = steps[0];
        const n = (seen.get(String(st.id)) || 0) + 1;
        seen.set(String(st.id), n);
        if (n > 3) throw new Error('repeated prompt: ' + st.type + ' ' + st.description);
        const valid = (st.validTargets || st.cards || []).map((v: any) => String(v?.id ?? v));
        prompts.push({ type: st.type, playerId: st.playerId, unless: st.oracleIrUnlessPayChoice === true, cost: st.optionalPaymentManaCost, valid, min: st.minTargets, max: st.maxTargets });
        const chosen = picks.filter((id) => valid.includes(id));
        if (st.oracleIrUnlessPayChoice) {
          await submit(st, [payments.shift() || 'decline']);
        } else if (st.type === 'mana_payment_choice' && a.payment) {
          await submit(st, { payment: a.payment });
        } else if (st.type !== 'proliferate' && chosen.length) {
          const take = chosen.slice(0, Math.max(1, Number(st.maxTargets || st.maxSelections || 1)));
          for (const id of take) picks.splice(picks.indexOf(id), 1);
          await submit(st, take);
        } else if (st.type === 'target_selection' && a.empty && Number(st.minTargets) === 0) {
          await submit(st, []);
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
    info.text = name + ' ' + JSON.stringify({ prompts, stack: (s.stack || []).map((x: any) => x.id), errors: t.emitted.filter((e: any) => e.event === 'error') });
  }
  const info = { text: name };
  const cast = async (a: Answers = {}) => {
    if (a.direct) await t.handlers.p1.castSpellFromHand({ gameId, cardId: 'sweep_source', payment: a.payment || [] });
    else await t.handlers.p1.requestCastSpell({ gameId, cardId: 'sweep_source' });
    await settle(a);
  };
  let extra = 0;
  const castExtra = async (cardName: string, a: Answers = {}) => {
    const id = 'b4_extra_' + (++extra);
    s.zones.p1.hand.push({ ...cardByName(cardName), id, zone: 'hand' });
    s.zones.p1.handCount = s.zones.p1.hand.length;
    await t.handlers.p1.requestCastSpell({ gameId, cardId: id });
    await settle(a);
  };
  const src = s.battlefield.find((p: any) => p.card?.id === 'sweep_source');
  if (src) { src.tapped = false; src.summoningSickness = false; }
  const activate = async (n: number, a: Answers = {}) => {
    await t.handlers.p1.activateBattlefieldAbility({ gameId, permanentId: src.id, abilityId: 'sweep_source-ability-' + n });
    await settle(a);
  };
  return {
    t, s, src, prompts, info, perm, add, opponentSpell, cast, castExtra, activate,
    has: (id: string) => Boolean(perm(id)),
    mods: (id: string) => (perm(id)?.modifiers || []).map((m: any) => [m.power, m.toughness]),
    stackIds: () => (s.stack || []).map((x: any) => x.id) as string[],
    payments: () => prompts.filter((p) => p.unless).map((p) => [p.playerId, p.cost]),
    graveyard: (pid: string): string[] => (s.zones[pid]?.graveyard || []).map((c: any) => c.name),
    creatures: () => s.battlefield.filter((p: any) => /Creature/.test(p.card?.type_line || '')),
  };
}
type Table = ReturnType<typeof table>;

function snowPayment(b: Table, snow: number, total = 6) {
  for (const k of Object.keys(b.s.manaPool.p1)) b.s.manaPool.p1[k] = 0;
  return Array.from({ length: total }, (_, i) => ({ permanentId: b.add(i < snow ? 'Snow-Covered Swamp' : 'Swamp', 'p1', 'b4_land_' + i).id, mana: 'B', count: 1 }));
}
const suspected = (b: Table) => b.s.battlefield.filter((p: any) => p.isSuspected || p.suspected).map((p: any) => p.id);
const shields = (b: Table) => (b.s.regenerationShields || []).filter((x: any) => !x.isUsed).map((x: any) => x.permanentId);
const damageOn = (p: any) => Number(p?.damage ?? p?.damageMarked ?? p?.markedDamage ?? 0);

beforeAll(async () => {
  process.env.SQLITE_FILE = ':memory:';
  installSweepConsoleCapture(false);
  await initOutcomeSweepHarness();
});

describe('full1228b batch 4', () => {
  it('Stronghold Overseer applies both coordinated pumps', async () => {
    const b = table('Stronghold Overseer', true);
    b.add('Dauthi Slayer', 'p2', 'b4_shadow');
    await b.activate(0);
    for (const id of [b.src.id, 'b4_shadow']) expect(b.mods(id), b.info.text).toEqual([[1, 0]]);
    for (const id of ['perm_p1_bf_creature', 'perm_p2_bf_creature']) expect(b.mods(id).map(([p, t]: number[]) => [p, t + 0]), b.info.text).toEqual([[-1, 0]]);
  });

  it('Zealous Persecution applies both coordinated pumps', async () => {
    const b = table('Zealous Persecution');
    await b.cast();
    expect(b.mods('perm_p1_bf_creature'), b.info.text).toEqual([[1, 1]]);
    expect(b.mods('perm_p2_bf_creature'), b.info.text).toEqual([[-1, -1]]);
  });

  it('Vicious Betrayal sacrifices any number as a cost and scales by that many', async () => {
    const b = table('Vicious Betrayal');
    b.add('Craw Wurm', 'p1', 'b4_wurm');
    await b.cast({ picks: ['b4_wurm', 'perm_p1_bf_creature', 'perm_p1_bf_artifact'] });
    expect(b.has('perm_p1_bf_creature'), b.info.text).toBe(false);
    expect(b.has('perm_p1_bf_artifact'), b.info.text).toBe(false);
    expect(b.mods('b4_wurm'), b.info.text).toEqual([[4, 4]]);
  });

  it('Vicious Betrayal can be cast sacrificing nothing', async () => {
    const b = table('Vicious Betrayal');
    await b.cast({ picks: ['perm_p1_bf_creature'], empty: true });
    expect(b.prompts.some((p) => p.type === 'target_selection' && p.min === 0), b.info.text).toBe(true);
    expect(b.has('perm_p1_bf_artifact'), b.info.text).toBe(true);
    expect(b.graveyard('p1'), b.info.text).toContain('Vicious Betrayal');
    expect(b.mods('perm_p1_bf_creature').filter(([p]: number[]) => p !== 0), b.info.text).toEqual([]);
  });

  it('Corpse Cobble sizes its token by the power of the sacrificed creatures', async () => {
    const b = table('Corpse Cobble');
    await b.cast({ picks: ['perm_p1_bf_creature', 'perm_p1_bf_artifact'] });
    const token = b.s.battlefield.find((p: any) => p.controller === 'p1' && /Zombie/.test(p.card?.type_line || ''));
    expect(Number(token?.basePower ?? token?.card?.power), b.info.text).toBe(3);
  });


  it('Oversimplify sizes each Fractal by the total power that player lost', async () => {
    const b = table('Oversimplify');
    b.add('Craw Wurm', 'p2', 'b4_wurm');
    await b.cast();
    const tokens = Object.fromEntries(b.creatures().map((p: any) => [p.controller, p.counters?.['+1/+1']]));
    expect(b.creatures().length, b.info.text).toBe(2);
    expect(tokens, b.info.text).toEqual({ p1: 3, p2: 10 });
  });

  it('Oversimplify uses current power', async () => {
    const b = table('Oversimplify');
    b.perm('perm_p1_bf_creature').counters = { '+1/+1': 2 };
    await b.cast();
    const token = b.creatures().find((p: any) => p.controller === 'p1');
    expect(token?.counters?.['+1/+1'], b.info.text).toBe(5);
  });

  it('Blood on the Snow returns a card up to the snow mana spent', async () => {
    const b = table('Blood on the Snow');
    b.s.zones.p1.graveyard.push({ ...cardByName('Hill Giant'), id: 'b4_gy_giant', zone: 'graveyard' });
    const payment = snowPayment(b, 2);
    await b.cast({ direct: true, payment, picks: ['p1_gy_0'] });
    const choice = b.prompts.find((p) => p.valid.includes('p1_gy_0'));
    expect(choice, b.info.text).toBeTruthy();
    expect(choice.valid, b.info.text).not.toContain('b4_gy_giant');
    expect(b.creatures().map((p: any) => p.card.name), b.info.text).toEqual(['Grizzly Bears']);
  });

  it('Blood on the Snow without snow mana only offers mana value 0', async () => {
    const b = table('Blood on the Snow');
    b.s.battlefield = b.s.battlefield.filter((p: any) => p.id !== 'perm_p1_bf_artifact');
    b.s.zones.p1.graveyard = b.s.zones.p1.graveyard.filter((c: any) => c.id !== 'p1_gy_3');
    await b.cast();
    expect(b.has('perm_p2_bf_creature'), b.info.text).toBe(false);
    expect(b.creatures(), b.info.text).toEqual([]);
    expect(b.graveyard('p1'), b.info.text).toContain('Blood on the Snow');
  });

  it('The Nipton Lottery steals the randomly chosen creature and destroys the rest', async () => {
    const b = table('The Nipton Lottery');
    b.s.battlefield = b.s.battlefield.filter((p: any) => !/Creature/.test(p.card.type_line) || p.id === 'perm_p2_bf_creature');
    b.perm('perm_p2_bf_creature').tapped = true;
    await b.cast();
    const giant = b.perm('perm_p2_bf_creature');
    expect(giant?.controller, b.info.text).toBe('p1');
    expect(giant.tapped, b.info.text).toBe(false);
    expect(JSON.stringify([giant.grantedAbilities, giant.temporaryEffects]), b.info.text).toMatch(/haste/i);
  });

  it('The Nipton Lottery leaves exactly one creature', async () => {
    const b = table('The Nipton Lottery');
    await b.cast();
    expect(b.creatures().map((p: any) => p.controller), b.info.text).toEqual(['p1']);
  });

  it('Fortunate Few keeps only the permanents chosen in turn', async () => {
    const b = table('Fortunate Few');
    await b.cast({ picks: ['perm_p2_bf_creature', 'perm_p1_bf_trinket'] });
    const choices = b.prompts.filter((p) => p.type === 'target_selection');
    expect(choices.map((p) => p.playerId), b.info.text).toEqual(['p1', 'p2']);
    expect(choices[0].valid, b.info.text).not.toContain('perm_p1_bf_creature');
    expect(choices[1].valid, b.info.text).not.toContain('perm_p2_bf_trinket');
    const left = b.s.battlefield.filter((p: any) => !/Land|Aura/.test(p.card.type_line)).map((p: any) => p.id).sort();
    expect(left, b.info.text).toEqual(['perm_p1_bf_trinket', 'perm_p2_bf_creature']);
    expect(b.has('perm_p1_bf_land_0'), b.info.text).toBe(true);
  });

  for (const pay of ['pay', 'decline'] as const) {
    it('Reasonable Doubt still suspects its creature after ' + pay, async () => {
      const b = table('Reasonable Doubt');
      const spell = b.opponentSpell('Hill Giant', 'a');
      await b.cast({ picks: [spell, 'perm_p2_bf_creature'], payments: [pay] });
      expect(b.payments(), b.info.text).toEqual([['p2', '{2}']]);
      expect(b.stackIds().includes(spell), b.info.text).toBe(pay === 'pay');
      expect(suspected(b), b.info.text).toEqual(['perm_p2_bf_creature']);
    });
  }

  it('Reasonable Doubt suspects nobody when no creature was targeted', async () => {
    const b = table('Reasonable Doubt');
    const spell = b.opponentSpell('Hill Giant', 'a');
    await b.cast({ picks: [spell], empty: true, payments: ['decline'] });
    expect(b.stackIds(), b.info.text).not.toContain(spell);
    expect(suspected(b), b.info.text).toEqual([]);
  });

  it('Whirlwind Denial asks once per opposing spell and applies each answer', async () => {
    const b = table('Whirlwind Denial');
    const one = b.opponentSpell('Hill Giant', 'a');
    const two = b.opponentSpell('Sol Ring', 'b');
    await b.cast({ payments: ['pay', 'decline'] });
    expect(b.payments(), b.info.text).toEqual([['p2', '{4}'], ['p2', '{4}']]);
    expect(b.stackIds().filter((id) => id === one || id === two).length, b.info.text).toBe(1);
    expect(b.stackIds().length, b.info.text).toBe(1);
  });

  it('Whirlwind Denial counters everything when declined', async () => {
    const b = table('Whirlwind Denial');
    b.opponentSpell('Hill Giant', 'a');
    b.opponentSpell('Sol Ring', 'b');
    await b.cast({ payments: ['decline', 'decline'] });
    expect(b.payments(), b.info.text).toEqual([['p2', '{4}'], ['p2', '{4}']]);
    expect(b.stackIds(), b.info.text).toEqual([]);
  });

  it('Whirlwind Denial counters abilities and never redirects from an uncounterable spell', async () => {
    const b = table('Whirlwind Denial');
    b.s.stack.push({ id: 'sweep_stack_mine', type: 'spell', controller: 'p1', canBeCountered: true, card: { ...cardByName('Sol Ring'), id: 'mine_card', zone: 'stack' } });
    b.opponentSpell('Supreme Verdict', 'hard');
    b.s.stack[1].canBeCountered = false;
    b.s.stack.push({ id: 'sweep_stack_ab', type: 'triggered_ability', controller: 'p2', source: 'perm_p2_bf_creature', permanentId: 'perm_p2_bf_creature', sourceName: 'Hill Giant', description: 'Draw a card.', effect: 'Draw a card.', triggerType: 'triggered_ability', mandatory: true, isManaAbility: false });
    await b.cast({ payments: ['decline', 'decline'] });
    expect(b.stackIds(), b.info.text).toEqual(['sweep_stack_mine', 'sweep_stack_hard']);
  });


  it('Reiver Demon ignores regeneration', async () => {
    const b = table('Reiver Demon');
    await b.castExtra('Wrap in Vigor');
    expect(shields(b), b.info.text).toContain('perm_p1_bf_creature');
    await b.cast();
    expect(b.has('perm_p1_bf_creature'), b.info.text).toBe(false);
  });

  it('Mutational Advantage prevents damage to the affected permanents', async () => {
    const b = table('Mutational Advantage');
    b.perm('perm_p1_bf_creature').counters = { '+1/+1': 1 };
    b.add('Craw Wurm', 'p2', 'b4_wurm');
    await b.cast();
    await b.castExtra('Pyroclasm');
    expect(b.graveyard('p1'), b.info.text).toContain('Pyroclasm');
    expect(damageOn(b.perm('b4_wurm')), b.info.text).toBe(2);
    expect(damageOn(b.perm('perm_p1_bf_creature')), b.info.text).toBe(0);
  });

  it('Lilting Refrain taxes by its verse counters', async () => {
    const b = table('Lilting Refrain', true);
    b.src.counters = { verse: 3 };
    const spell = b.opponentSpell('Hill Giant', 'a');
    await b.activate(0, { picks: [spell], payments: ['decline'] });
    expect(b.payments(), b.info.text).toEqual([['p2', '{3}']]);
    expect(b.stackIds(), b.info.text).not.toContain(spell);
  });

  it('Ezuri regenerates another target Elf', async () => {
    const b = table('Ezuri, Renegade Leader', true);
    b.add('Llanowar Elves', 'p1', 'b4_elf');
    await b.activate(0, { picks: ['b4_elf'] });
    expect(shields(b), b.info.text).toEqual(['b4_elf']);
    expect(b.prompts.flatMap((p) => p.valid), b.info.text).not.toContain(b.src.id);
  });

  it('Blessing of Frost distributes counters equal to the snow mana spent', async () => {
    const b = table('Blessing of Frost');
    for (const k of Object.keys(b.s.manaPool.p1)) b.s.manaPool.p1[k] = 0;
    const payment = Array.from({ length: 4 }, (_, i) => ({ permanentId: b.add(i < 3 ? 'Snow-Covered Forest' : 'Forest', 'p1', 'b4_land_' + i).id, mana: 'G', count: 1 }));
    await b.cast({ direct: true, payment });
    const total = b.creatures().reduce((sum: number, p: any) => sum + Number(p.counters?.['+1/+1'] || 0), 0);
    expect(total, b.info.text).toBe(3);
  });

  for (const [name, fixture] of [['Crisis of Conscience', 'token'], ['Crux of Fate', 'Dragon']] as const) {
    it(name + ' first mode destroys only the matching permanents', async () => {
      const b = table(name);
      const p = b.add(fixture === 'token' ? 'Grizzly Bears' : 'Shivan Dragon', 'p2', 'b4_match');
      if (fixture === 'token') { p.isToken = true; p.card.isToken = true; p.card.type_line = 'Token Creature \u2014 Bear'; }
      await b.cast();
      expect(b.has('b4_match'), b.info.text).toBe(false);
      expect(b.has('perm_p2_bf_creature'), b.info.text).toBe(true);
    });
  }
})

describe('full1228b batch 4 sweep seeds', () => {
  beforeAll(async () => { await calibrateSweepNoise(); });
  const sweep = (name: string) => sweepOneCard(cardByName(name), { index: ++index, timeoutMs: 20000 });

  it('seeds opposing stack objects for a for-each counter effect', async () => {
    const result = await sweep('Whirlwind Denial');
    const info = JSON.stringify(result.phases);
    expect(result.phases[0].notes.some((note) => note.startsWith('stack_seeded:')), info).toBe(true);
    expect(result.class, info).toBe('ok');
  });

  for (const name of ['Crisis of Conscience', 'Crux of Fate']) {
    it('seeds a matching permanent for ' + name, async () => {
      const result = await sweep(name);
      const info = JSON.stringify(result.phases);
      expect(result.phases[0].notes.some((note) => note.startsWith('mass_removal_seeded:')), info).toBe(true);
      expect(result.class, info).toBe('ok');
    });
  }

  it('leaves an ordinary board wipe unseeded', async () => {
    const result = await sweep('Wrath of God');
    expect(result.phases[0].notes.filter((note) => /seeded/.test(note)), JSON.stringify(result.phases)).toEqual([]);
  });
});
