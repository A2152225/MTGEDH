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

let index = 840000;
const open: string[] = [];
afterEach(() => { while (open.length) closeSweepTable(open.pop()!); });

type Answers = { picks?: string[]; empty?: boolean; payments?: Array<'pay' | 'decline'>; payment?: any[]; direct?: boolean; targets?: string[] };

function table(name: string, onBoard = false, text?: string) {
  const gameId = 'am84_batch5_' + (++index);
  open.push(gameId);
  const t: any = openSweepTable(gameId, text ? { ...cardByName(name), oracle_text: text } : cardByName(name), { placeOnBattlefield: onBoard });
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
    if (a.direct) await t.handlers.p1.castSpellFromHand({ gameId, cardId: 'sweep_source', payment: a.payment || [], ...(a.targets ? { targets: a.targets } : {}) });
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

function snowPayment(b: Table, snow: number, total: number, land: string, mana: string) {
  for (const k of Object.keys(b.s.manaPool.p1)) b.s.manaPool.p1[k] = 0;
  return Array.from({ length: total }, (_, i) => ({ permanentId: b.add((i < snow ? 'Snow-Covered ' : '') + land, 'p1', 'b5_land_' + i).id, mana, count: 1 }));
}
const BEARS = 'perm_p1_bf_creature';
const GIANT = 'perm_p2_bf_creature';
const counters = (b: Table, id: string, n: number) => { b.perm(id).counters = { '+1/+1': n }; };
const exiled = (b: Table, pid: string): string[] => (b.s.zones[pid]?.exile || []).map((c: any) => c.name);
const offered = (b: Table) => b.prompts.filter((p) => p.type === 'target_selection').flatMap((p) => p.valid);
const ability = (b: Table) => b.s.stack.push({ id: 'sweep_stack_ab', type: 'triggered_ability', controller: 'p2', source: GIANT, permanentId: GIANT, sourceName: 'Hill Giant', description: 'Draw a card.', effect: 'Draw a card.', triggerType: 'triggered_ability', mandatory: true, isManaAbility: false });
const gaps = (b: Table) => (b.s.oracleAutomationGaps || []).map((g: any) => g.stepKind + ':' + g.reasonCode);

beforeAll(async () => {
  process.env.SQLITE_FILE = ':memory:';
  installSweepConsoleCapture(false);
  await initOutcomeSweepHarness();
});

describe('full1228b batch 5 effective power and toughness', () => {
  it('Blessing of Frost draws for a creature its counters raised to 4 power', async () => {
    const b = table('Blessing of Frost');
    b.s.battlefield = b.s.battlefield.filter((p: any) => p.id !== 'perm_p1_bf_artifact');
    const payment = snowPayment(b, 2, 4, 'Forest', 'G');
    const before = b.s.zones.p1.hand.length;
    await b.cast({ direct: true, payment, picks: [BEARS] });
    expect(b.perm(BEARS).counters?.['+1/+1'], b.info.text).toBe(2);
    expect(b.s.zones.p1.hand.length, b.info.text).toBe(before);
  });

  it('Become the Avalanche counts creatures pumped earlier', async () => {
    const b = table('Become the Avalanche');
    await b.castExtra('Giant Growth', { picks: [BEARS] });
    const before = b.s.zones.p1.hand.length;
    await b.cast();
    expect(b.s.zones.p1.hand.length, b.info.text).toBe(before);
  });

  it('Shamanic Revelation counts anthems toward the power threshold', async () => {
    const b = table('Shamanic Revelation');
    b.add('Hill Giant', 'p1', 'b5_giant');
    b.add('Glorious Anthem', 'p1', 'b5_anthem');
    await b.cast();
    expect(b.s.life.p1, b.info.text).toBe(44);
  });

  it('Retribution of the Meek destroys a creature with 4 power from counters', async () => {
    const b = table('Retribution of the Meek');
    counters(b, GIANT, 1);
    await b.cast();
    expect(b.has(GIANT), b.info.text).toBe(false);
    expect(b.has(BEARS), b.info.text).toBe(true);
  });

  it('The Battle of Bywater counts an anthem', async () => {
    const b = table('The Battle of Bywater');
    b.add('Glorious Anthem', 'p1', 'b5_anthem');
    await b.cast();
    expect(b.has(BEARS), b.info.text).toBe(false);
    expect(b.has('perm_p1_bf_artifact'), b.info.text).toBe(true);
  });

  it('Citywide Bust destroys a creature with 4 toughness from counters', async () => {
    const b = table('Citywide Bust');
    counters(b, GIANT, 1);
    await b.cast();
    expect(b.has(GIANT), b.info.text).toBe(false);
    expect(b.has(BEARS), b.info.text).toBe(true);
  });

  it('a filtered mass destroy descriptor counts anthems', async () => {
    const b = table('Citywide Bust', false, 'Destroy all nonland permanents with power 4 or greater.');
    b.add('Glorious Anthem', 'p2', 'b5_anthem');
    await b.cast();
    expect(b.has(GIANT), b.info.text).toBe(false);
    expect(b.has(BEARS), b.info.text).toBe(true);
  });

  it('Mob Rule steals creatures that reach 4 power through counters', async () => {
    const b = table('Mob Rule');
    counters(b, GIANT, 1);
    await b.cast();
    expect(b.perm(GIANT)?.controller, b.info.text).toBe('p1');
  });

  it('Smite the Monstrous can target a creature with 4 power from counters', async () => {
    const b = table('Smite the Monstrous');
    counters(b, GIANT, 1);
    await b.cast({ picks: [GIANT] });
    expect(b.has(GIANT), b.info.text).toBe(false);
  });

  it('Defeat cannot target a creature pumped above 2 power', async () => {
    const b = table('Defeat');
    counters(b, 'perm_p2_bf_artifact', 2);
    await b.cast({ picks: [BEARS] });
    expect(offered(b), b.info.text).toContain(BEARS);
    expect(offered(b), b.info.text).not.toContain('perm_p2_bf_artifact');
  });

  it('Sungold Barrage reads toughness including an anthem', async () => {
    const b = table('Sungold Barrage');
    b.add('Glorious Anthem', 'p2', 'b5_anthem');
    await b.cast({ picks: [GIANT] });
    expect(b.has(GIANT), b.info.text).toBe(false);
  });

  it('Exorcise offers a creature whose anthem brings it to 4 power', async () => {
    const b = table('Exorcise');
    b.add('Glorious Anthem', 'p2', 'b5_anthem');
    await b.cast({ picks: [GIANT] });
    expect(offered(b), b.info.text).toContain(GIANT);
    expect(b.has(GIANT), b.info.text).toBe(false);
  });

  it('Undercity\'s Embrace sees a creature pumped to 4 power', async () => {
    const b = table("Undercity's Embrace");
    await b.castExtra('Giant Growth', { picks: [BEARS] });
    await b.cast({ picks: ['p2'] });
    expect(b.s.life.p1, b.info.text).toBe(44);
  });

  it('an activated ability target filter reads current power', async () => {
    const b = table('Prodigal Pyromancer', true, '{T}: Destroy target creature with power 4 or greater.');
    counters(b, GIANT, 1);
    await b.activate(0, { picks: [GIANT] });
    expect(offered(b), b.info.text).toEqual([GIANT, 'perm_p2_bf_power_4']);
    expect(b.has(GIANT), b.info.text).toBe(false);
  });
});

describe('full1228b batch 5 choose and destroy the rest', () => {
  it('Divine Reckoning keeps each chosen creature and leaves no gap', async () => {
    const b = table('Divine Reckoning');
    await b.cast({ picks: ['perm_p1_bf_artifact', GIANT] });
    expect(b.creatures().map((p: any) => p.id).sort(), b.info.text).toEqual(['perm_p1_bf_artifact', GIANT]);
    expect(gaps(b), b.info.text).toEqual([]);
  });

  it('the same pattern works for another permanent type', async () => {
    const b = table('Divine Reckoning', false, 'Each player chooses an artifact they control. Destroy the rest.');
    await b.cast({ picks: ['perm_p1_bf_trinket', 'perm_p2_bf_artifact'] });
    expect(b.prompts.filter((p) => p.type === 'target_selection').map((p) => p.playerId), b.info.text).toEqual(['p1', 'p2']);
    expect(['perm_p1_bf_trinket', 'perm_p1_bf_artifact', 'perm_p2_bf_trinket', 'perm_p2_bf_artifact'].map(b.has), b.info.text).toEqual([true, false, false, true]);
    expect(b.has(BEARS), b.info.text).toBe(true);
  });

  it('the ", then destroy the rest" wording works', async () => {
    const b = table('Divine Reckoning', false, 'Each player chooses a creature they control, then destroy the rest.');
    await b.cast({ picks: ['perm_p1_bf_artifact', 'perm_p2_bf_artifact'] });
    expect(b.creatures().map((p: any) => p.id).sort(), b.info.text).toEqual(['perm_p1_bf_artifact', 'perm_p2_bf_artifact']);
  });

  it('Duneblast keeps the chosen creature', async () => {
    const b = table('Duneblast');
    await b.cast({ picks: [GIANT] });
    expect(b.creatures().map((p: any) => p.id), b.info.text).toEqual([GIANT]);
  });

  it('Duneblast destroys everything when nothing is chosen', async () => {
    const b = table('Duneblast');
    await b.cast({ empty: true });
    expect(b.prompts.some((p) => p.type === 'target_selection' && p.min === 0), b.info.text).toBe(true);
    expect(b.creatures(), b.info.text).toEqual([]);
  });
});

describe('full1228b batch 5 stack and snow', () => {
  it('Summary Dismissal exiles spells, even uncounterable ones, and counters abilities', async () => {
    const b = table('Summary Dismissal');
    b.opponentSpell('Sol Ring', 'a');
    b.opponentSpell('Supreme Verdict', 'hard');
    b.s.stack[1].canBeCountered = false;
    ability(b);
    await b.cast();
    expect(b.stackIds(), b.info.text).toEqual([]);
    expect(exiled(b, 'p2').sort(), b.info.text).toEqual(['Sol Ring', 'Supreme Verdict']);
    expect(b.graveyard('p1'), b.info.text).toContain('Summary Dismissal');
  });

  it('Tundra Fumarole adds {C} for each {S} spent', async () => {
    const b = table('Tundra Fumarole');
    const payment = snowPayment(b, 2, 3, 'Mountain', 'R');
    await b.cast({ direct: true, payment, targets: [GIANT] });
    expect(b.has(GIANT), b.info.text).toBe(false);
    expect(Number(b.s.manaPool.p1.colorless || 0), b.info.text).toBe(2);
  });

  it('Tundra Fumarole adds nothing without snow mana', async () => {
    const b = table('Tundra Fumarole');
    const payment = snowPayment(b, 0, 3, 'Mountain', 'R');
    await b.cast({ direct: true, payment, targets: [GIANT] });
    expect(b.has(GIANT), b.info.text).toBe(false);
    expect(Number(b.s.manaPool.p1.colorless || 0), b.info.text).toBe(0);
  });
});

describe('full1228b batch 5 triaged gaps', () => {
  it('Huatli puts counters on a Dinosaur you control', async () => {
    const b = table('Huatli, Dinosaur Knight', true);
    b.s.battlefield = b.s.battlefield.filter((p: any) => !/kind_/.test(p.id));
    b.add('Colossal Dreadmaw', 'p1', 'b5_dino');
    b.add('Colossal Dreadmaw', 'p2', 'b5_other');
    await b.activate(0, { picks: ['b5_dino'] });
    expect(offered(b), b.info.text).toEqual(['b5_dino']);
    expect(b.perm('b5_dino').counters?.['+1/+1'], b.info.text).toBe(2);
  });

  it('Angrath returns a Pirate card from the graveyard', async () => {
    const b = table('Angrath, Minotaur Pirate', true);
    b.s.zones.p1.graveyard.push({ ...cardByName('Swab Goblin'), id: 'b5_pirate', zone: 'graveyard' });
    await b.activate(1, { picks: ['b5_pirate'] });
    expect(b.creatures().some((p: any) => p.card.name === 'Swab Goblin' && p.controller === 'p1'), b.info.text).toBe(true);
  });

  it('Angrath deals damage equal to the total power of the destroyed creatures', async () => {
    const b = table('Angrath, Minotaur Pirate', true);
    b.s.battlefield = b.s.battlefield.filter((p: any) => !/kind_/.test(p.id));
    b.src.counters = { loyalty: 12 };
    b.src.loyalty = 12;
    counters(b, GIANT, 1);
    await b.activate(2, { picks: ['p2'] });
    expect(b.has(GIANT), b.info.text).toBe(false);
    expect(b.s.life.p2, b.info.text).toBe(35);
  });

  it('Thought Distortion exiles noncreature, nonland cards from hand and graveyard', async () => {
    const b = table('Thought Distortion');
    b.s.zones.p2.hand.push({ ...cardByName('Sol Ring'), id: 'b5_ring', zone: 'hand' });
    await b.cast({ picks: ['p2'] });
    expect(exiled(b, 'p2').sort(), b.info.text).toEqual(['Lightning Bolt', 'Lightning Bolt', 'Sol Ring']);
    expect(b.graveyard('p2'), b.info.text).toContain('Forest');
    expect(exiled(b, 'p1'), b.info.text).toEqual([]);
  });

  it('Faerie Noble pumps other Faeries you control', async () => {
    const b = table('Faerie Noble', true);
    b.add('Zephyr Sprite', 'p1', 'b5_faerie');
    await b.activate(0);
    expect(b.mods('b5_faerie'), b.info.text).toEqual([[1, 0]]);
    expect(b.mods(BEARS), b.info.text).toEqual([]);
  });

  it('Deathbringer Regent destroys all other creatures with five or more', async () => {
    const b = table('Deathbringer Regent');
    b.add('Grizzly Bears', 'p2', 'b5_fifth');
    await b.cast();
    expect(b.creatures().map((p: any) => p.card.name), b.info.text).toEqual(['Deathbringer Regent']);
  });

  it('Deathbringer Regent does nothing with four other creatures', async () => {
    const b = table('Deathbringer Regent');
    await b.cast();
    expect(b.creatures().length, b.info.text).toBe(5);
  });

  it('End Hostilities destroys creatures and what is attached to them', async () => {
    const b = table('End Hostilities');
    b.add('Bonesplitter', 'p2', 'b5_eq').attachedTo = GIANT;
    b.add('Bonesplitter', 'p2', 'b5_loose');
    await b.cast();
    expect(b.creatures(), b.info.text).toEqual([]);
    expect(b.has('b5_eq'), b.info.text).toBe(false);
    expect(b.has('b5_loose'), b.info.text).toBe(true);
  });

  it('Dragonspark Reactor deals its charge counters to a player and a creature', async () => {
    const b = table('Dragonspark Reactor', true);
    b.src.counters = { charge: 3 };
    await b.activate(0, { picks: ['p2', GIANT] });
    expect(b.s.life.p2, b.info.text).toBe(37);
    expect(b.has(GIANT), b.info.text).toBe(false);
  });
});

describe('full1228b batch 5 sweep seeds', () => {
  beforeAll(async () => { await calibrateSweepNoise(); });
  const sweep = (name: string) => sweepOneCard(cardByName(name), { index: ++index, timeoutMs: 20000 });

  for (const [name, note] of [['Summary Dismissal', 'stack_seeded:'], ['Faerie Noble', 'condition_seeded:'], ['Deathbringer Regent', 'condition_seeded:'], ['Angrath, Minotaur Pirate', 'condition_seeded:']]) {
    it('seeds what ' + name + ' needs', async () => {
      const result = await sweep(name);
      const info = JSON.stringify(result.phases);
      expect(result.phases.some((p) => p.notes.some((n) => n.startsWith(note))), info).toBe(true);
      expect(result.class, info).toBe('ok');
    });
  }
});
