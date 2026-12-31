import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { calibrateSweepNoise, sweepActivatingPlayer, sweepOneCard } from '../scripts/outcome-sweep/sweepDriver.js';
import { initOutcomeSweepHarness, markSweepErrors, sweepErrorsSince } from '../scripts/outcome-sweep/sweepHarness.js';
import { reportHookFailure, resetHookFailures } from '../../shared/src/hookFailureReporter.js';
import { diffSweepSnapshots, takeSweepSnapshot } from '../scripts/outcome-sweep/sweepSnapshot.js';
import {
  diesTriggerLine, errorFamily, etbTriggerLine, zoneOnlyAbility, needsStackTarget, oracleFamily, untestedTriggerKinds,
} from '../scripts/outcome-sweep/sweepFamilies.js';
import { buildSweepSummary } from '../scripts/outcome-sweep/sweepReport.js';
import { compareSweepRuns } from '../scripts/outcome-sweep/sweepCompare.js';
import { parseSweepArgs } from '../scripts/outcome-sweep/sweepSelect.js';
import { activationXValue, findZoneAbilities } from '../scripts/outcome-sweep/sweepZoneAbilities.js';
import { applySourceSituationCounters, seedCardResourceNeeds, seedCardTargetNeeds, seedSituationStack, sourcePermanent, sourceSituationCounters } from '../scripts/outcome-sweep/sweepBoard.js';
import { changeVerdict } from '../scripts/outcome-sweep/sweepPhaseCore.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// The sweep collects hook failures itself (and classifies them as throw), so opt out of the
// global vitest afterEach hook-failure check for this file.
process.env.MTGEDH_SKIP_HOOK_FAILURE_CHECK = '1';

describe('outcome sweep hook failure capture', () => {
  it('collects tripwire hook failures since a mark and groups them by tag', () => {
    const previousStrict = process.env.MTGEDH_STRICT_HOOKS;
    delete process.env.MTGEDH_STRICT_HOOKS;
    try {
      reportHookFailure('sweep.before_mark', new Error('earlier'));
      const mark = markSweepErrors();
      reportHookFailure('sweep.test_hook', new Error('boom'), { cardName: 'Sweep Card' });
      const errors = sweepErrorsSince(mark);
      expect(errors.filter((line) => line.startsWith('[hook-failure]'))).toHaveLength(1);
      expect(errors[0]).toMatch(/tag=sweep\.test_hook card=Sweep Card Error: boom/);
      expect(errorFamily(errors[0])).toBe('hook_failure:sweep.test_hook');
    } finally {
      if (previousStrict === undefined) delete process.env.MTGEDH_STRICT_HOOKS;
      else process.env.MTGEDH_STRICT_HOOKS = previousStrict;
      resetHookFailures();
    }
  });
});

describe('outcome sweep harness gaps', () => {
  it('sweeps cycling only for a cycling keyword with a cost, not text that mentions cycling', () => {
    const ids = (oracle_text: string) => findZoneAbilities({ name: 'Sweep Cycler', type_line: 'Artifact', oracle_text } as any).map((entry) => entry.abilityId);
    expect(ids('You may cast spells that have a cycling ability from your graveyard.')).toEqual([]);
    expect(ids('Cycling abilities you activate cost up to {2} less to activate.')).toEqual([]);
    expect(ids('Cycling {2} ({2}, Discard this card: Draw a card.)')).toEqual(['sweep_source-cycling-0']);
    expect(ids('Basic landcycling {1}{G}')).toEqual(['sweep_source-cycling-0']);
  });

  it('seeds energy, max speed and power-N sacrifice fodder only for cards that need them', () => {
    const state: any = { battlefield: [] };
    seedCardResourceNeeds(state, { name: 'Sweep Plain', oracle_text: 'Draw a card.' } as any);
    expect(state).toEqual({ battlefield: [] });
    seedCardResourceNeeds(state, { name: 'Sweep Engine', oracle_text: 'Max speed \u2014 {T}, Pay {E}{E}: Draw a card.\nAs an additional cost to cast this spell, sacrifice a creature with power 4 or greater.' } as any);
    expect(state.energy.p1).toBeGreaterThanOrEqual(50);
    expect(state.speed.p1).toBe(4);
    expect(state.battlefield[0].card.power).toBe('4');
  });

  it('seeds per-card legal targets only for cards whose text needs them', () => {
    const fresh = () => ({ battlefield: [] as any[], zones: { p1: { hand: [], handCount: 0 }, p2: { hand: [], handCount: 0 } } });
    const plain = fresh();
    seedCardTargetNeeds(plain, 'destroy target creature. draw a card.');
    expect(plain.battlefield).toEqual([]);
    const s = fresh();
    seedCardTargetNeeds(s, 'destroy target white creature. exile target nonbasic land. destroy target tapped creature. exile target nonwhite attacking creature.');
    const byId = (id: string) => s.battlefield.find((p: any) => p.id === 'perm_' + id);
    expect(byId('p2_bf_white')?.card.colors).toEqual(['W']);
    expect(byId('p2_bf_nonbasic_1')?.card.type_line).toBe('Land');
    expect(byId('p2_bf_tapped')?.tapped).toBe(true);
    expect(byId('p2_bf_attacker')?.attacking).toBe('p1');
    const h = fresh();
    seedCardTargetNeeds(h, 'target player reveals their hand. you choose a spirit or arcane card from it. that player discards that card. create x tokens that are copies of target token you control.');
    expect(h.zones.p2.hand.map((c: any) => c.type_line)).toEqual(['Creature \u2014 Spirit', 'Instant \u2014 Arcane']);
    expect(h.zones.p2.handCount).toBe(2);
    expect(h.battlefield[0].isToken).toBe(true);
    expect(h.battlefield[0].controller).toBe('p1');
  });

  it('seeds a tapped permanent for untap-target abilities and a nonland library top for nonland reveals', () => {
    const fresh = () => ({ battlefield: [] as any[], zones: { p1: { hand: [], handCount: 0, library: [{ id: 'l0', type_line: 'Basic Land \u2014 Plains' }, { id: 'l1', type_line: 'Creature \u2014 Bear' }] }, p2: { hand: [], handCount: 0 } } });
    const key = fresh();
    seedCardTargetNeeds(key, '{1}, {t}: untap target artifact.');
    expect(key.battlefield.map((p: any) => [p.card.type_line, p.tapped])).toEqual([['Artifact', true]]);
    const seeker = fresh();
    seedCardTargetNeeds(seeker, '{t}: untap target creature.');
    expect(seeker.battlefield[0].tapped).toBe(true);
    expect(seeker.battlefield[0].card.type_line).toMatch(/^Creature/);
    const land = fresh();
    seedCardTargetNeeds(land, '{t}: untap target land.');
    expect(land.battlefield).toEqual([]);
    const wand = fresh();
    seedCardTargetNeeds(wand, "{t}: look at the top card of target player's library. if it's a nonland card, you may pay 2 life.");
    expect(wand.zones.p1.library.map((c: any) => c.id)).toEqual(['l1', 'l0']);
  });

  it('seeds situation boards only when the oracle text asks for them', () => {
    const fresh = () => ({ battlefield: [] as any[], zones: { p1: { exile: [], exileCount: 0 }, p2: { exile: [], exileCount: 0 } }, stack: [] as any[] });
    const plain = fresh();
    seedCardTargetNeeds(plain, 'destroy target creature. draw a card.');
    expect(plain.battlefield).toEqual([]);
    expect(plain.zones.p2.exile).toEqual([]);

    const flying = fresh();
    seedCardTargetNeeds(flying, 'destroy target creature with flying. target goblin you control. target blocking creature.');
    expect(flying.battlefield.find((perm: any) => perm.card.name === 'Sweep Falcon')?.card.keywords).toEqual(['flying']);
    expect(flying.battlefield.find((perm: any) => perm.card.type_line === 'Creature — Goblin')?.controller).toBe('p1');
    expect(flying.battlefield.find((perm: any) => perm.card.name === 'Sweep Blocker')?.blocking).toBe(true);

    const counters = fresh();
    seedCardTargetNeeds(counters, 'double the number of +1/+1 counters on target creature. exile target card from exile.');
    expect(counters.battlefield.find((perm: any) => perm.card.name === 'Sweep Marked')?.counters['+1/+1']).toBe(2);
    expect(counters.zones.p2.exile.map((card: any) => card.type_line)).toEqual(['Creature — Bear', 'Instant']);

    const crew = fresh();
    seedCardTargetNeeds(crew, 'crew 6');
    expect(crew.battlefield[0].card.power).toBe('6');
    const sunburst = { counters: { '+1/+1': 1 } };
    applySourceSituationCounters(sunburst, 'Remove a +1/+1 counter from this creature: Destroy target creature.');
    expect(sunburst.counters['+1/+1']).toBe(2);
    const auraHand = { battlefield: [] as any[], zones: { p1: { hand: [] as any[] } } };
    seedCardTargetNeeds(auraHand, 'enchant creature\naura swap {2}{u}');
    expect(auraHand.zones.p1.hand.some((card: any) => /aura/i.test(String(card.type_line || '')))).toBe(true);
    expect(sourceSituationCounters('Remove an oil counter from this creature: Draw a card.')).toEqual({ oil: 2 });
    expect(sourceSituationCounters('Remove five charge counters from this artifact: It deals 5 damage to any target.')).toEqual({ charge: 5 });
    expect(sourceSituationCounters('Remove one or more +1/+1 counters from Arcee: It deals that much damage.', 'Arcee, Sharpshooter')).toEqual({ '+1/+1': 2 });
    expect(sourceSituationCounters('{2}{W}: Adapt 1. (If this creature has no +1/+1 counters on it, put a +1/+1 counter on it.)\nWhenever one or more +1/+1 counters are put on this creature, it gains double strike until end of turn.')).toBeUndefined();
    expect(sourcePermanent({ name: 'Sweep Vat', type_line: 'Artifact', oracle_text: 'Remove a +1/+1 counter from this artifact: Draw a card.' } as any).counters).toEqual({ '+1/+1': 2 });

    const stack = { stack: [] as any[] };
    seedSituationStack(stack, 'Counter target spell.');
    expect(stack.stack.map((item: any) => item.card?.type_line || item.type).sort()).toEqual(['Creature — Bear', 'Instant', 'Instant']);
    const green = { stack: [] as any[] };
    seedSituationStack(green, 'Counter target green spell.');
    expect(green.stack).toHaveLength(1);
    expect(green.stack[0].card.mana_cost).toBe('{G}');
    const colorless = { stack: [] as any[] };
    seedSituationStack(colorless, 'Counter target colorless spell.');
    expect(colorless.stack).toHaveLength(1);
    expect(colorless.stack[0].card.mana_cost).toBe('{1}');
    const gold = { stack: [] as any[] };
    seedSituationStack(gold, 'Counter target multicolored spell.');
    expect(gold.stack).toHaveLength(1);
    expect(gold.stack[0].card.mana_cost).toBe('{W}{U}');
    const spirit = { stack: [] as any[] };
    seedSituationStack(spirit, 'Counter target Spirit or Arcane spell.');
    expect(spirit.stack).toHaveLength(1);
    expect(spirit.stack[0].card.type_line).toBe('Instant — Spirit');
    const sorcery = { stack: [] as any[] };
    seedSituationStack(sorcery, 'Counter target sorcery spell.');
    expect(sorcery.stack).toHaveLength(1);
    expect(sorcery.stack[0].card.type_line).toBe('Sorcery');
    const single = { stack: [] as any[] };
    seedSituationStack(single, 'Change the target of target spell with a single target.');
    expect(single.stack.length).toBeGreaterThan(0);
    expect(single.stack.every((item: any) => Array.isArray(item.targets) && item.targets.length === 1)).toBe(true);
    const ability = { stack: [] as any[] };
    seedSituationStack(ability, 'Counter target activated ability.');
    expect(ability.stack.map((item: any) => item.type)).toEqual(['ability']);
  });

  it('seeds counted sacrifices, typed zones, tap kinds, and off-source counters from the card text', () => {
    const board = () => ({
      battlefield: [
        { id: 'perm_p1_bf_creature', controller: 'p1', tapped: false, card: { type_line: 'Creature — Bear', colors: ['G'] } },
        { id: 'perm_p1_bf_artifact', controller: 'p1', tapped: false, card: { type_line: 'Artifact Creature — Construct', colors: [] } },
      ],
      zones: {
        p1: {
          hand: [{ id: 'h0', type_line: 'Instant' }],
          handCount: 1,
          graveyard: [
            { id: 'g0', type_line: 'Creature — Bear' },
            { id: 'g1', type_line: 'Instant' },
            { id: 'g2', type_line: 'Land' },
            { id: 'g3', type_line: 'Artifact Creature — Construct' },
          ],
          graveyardCount: 4,
        },
        p2: { hand: [], handCount: 0, graveyard: [], graveyardCount: 0 },
      },
    });
    const counted = board();
    seedCardTargetNeeds(counted, 'sacrifice three other creatures: draw a card.');
    expect(counted.battlefield.filter((perm: any) => String(perm.card?.type_line || '').toLowerCase().includes('creature') && perm.controller === 'p1')).toHaveLength(3);

    const food = board();
    seedCardTargetNeeds(food, 'sacrifice a food: draw a card.');
    expect(food.battlefield.some((perm: any) => perm.isToken && /food/i.test(String(perm.card?.type_line || '')))).toBe(true);

    const plain = board();
    seedCardTargetNeeds(plain, 'destroy target creature. draw a card.');
    expect(plain.battlefield).toHaveLength(2);
    expect(plain.zones.p1.graveyard).toHaveLength(4);

    const exile = board();
    seedCardTargetNeeds(exile, 'exile seven cards from your graveyard: add {u}.');
    expect(exile.zones.p1.graveyard).toHaveLength(7);
    const legendary = board();
    seedCardTargetNeeds(legendary, 'exile two legendary cards from your graveyard: draw a card.');
    expect(legendary.zones.p1.graveyard.filter((card: any) => /legendary/i.test(card.type_line))).toHaveLength(2);

    const discard = board();
    seedCardTargetNeeds(discard, 'discard an artifact card: draw a card.');
    expect(discard.zones.p1.hand.some((card: any) => /artifact/i.test(card.type_line))).toBe(true);

    const marked = board();
    seedCardTargetNeeds(marked, 'remove a +1/+1 counter from a creature you control: this creature deals 2 damage to any target.');
    expect((marked.battlefield.find((perm: any) => perm.id === 'perm_p1_bf_creature') as any)?.counters['+1/+1']).toBe(2);

    const tapped = { battlefield: [] as any[], type_line: 'Creature — Human' };
    seedCardResourceNeeds(tapped as any, { name: 'Baylen', type_line: 'Creature — Human', oracle_text: 'Tap X untapped tokens you control: Add one mana of any color.' } as any);
    expect(tapped.battlefield.filter((perm: any) => perm.isToken).length).toBeGreaterThanOrEqual(2);
    const foods = { battlefield: [] as any[] };
    seedCardResourceNeeds(foods as any, { name: 'Apothecary', type_line: 'Creature — Human', oracle_text: 'Tap X untapped Foods you control: Create X tokens.' } as any);
    expect(foods.battlefield.filter((perm: any) => /food/i.test(String(perm.card?.type_line || '')))).toHaveLength(2);
  });

  it('downgrades ok to noop when the action recorded an automation gap (sweep false-ok)', () => {
    const diff = (strong: string[], weak: string[]) => ({ strong, weak, ignored: [], manaGain: false });
    const GAP = 'state:oracleAutomationGaps';
    expect(changeVerdict(diff(['perm:-Hill Giant'], []), [])).toEqual({ cls: 'ok' });
    expect(changeVerdict(diff(['life:p1 40->38'], [GAP]), [])).toEqual({ cls: 'noop', detail: 'automation_gap_partial' });
    expect(changeVerdict(diff([], [GAP]), ['option_choice'])).toEqual({ cls: 'noop', detail: 'automation_gap' });
    expect(changeVerdict(diff([], [GAP]), [])).toEqual({ cls: 'noop', detail: 'no_state_change' });
    expect(changeVerdict({ strong: [], weak: [GAP], ignored: [], manaGain: true }, [])).toEqual({ cls: 'noop', detail: 'automation_gap_partial' });
  });

  it('activates abilities as the source permanent\'s current controller', () => {
    const table = { handlers: { p1: {}, p2: {} } } as any;
    expect(sweepActivatingPlayer(table, { controller: 'p2' })).toBe('p2');
    expect(sweepActivatingPlayer(table, { controller: 'p1' })).toBe('p1');
    expect(sweepActivatingPlayer(table, { controller: 'p9' })).toBe('p1');
    expect(sweepActivatingPlayer(table, {})).toBe('p1');
  });

  it('treats turned-face-up triggers as untested, not ETB, and finds zone-only abilities', () => {
    expect(etbTriggerLine('Morph {2}{U}\nWhen Sweep Thing is turned face up, draw a card.', 'Sweep Thing')).toBeUndefined();
    expect(untestedTriggerKinds('When Sweep Thing is turned face up, draw a card.', 'Sweep Thing')).toContain('turned_face_up');
    expect(zoneOnlyAbility('mountaincycling {2} (discard this card: search your library for a mountain card.)')).toBe('hand');
    expect(zoneOnlyAbility('renew \u2014 {4}{g}, exile this card from your graveyard: put two +1/+1 counters on target creature.')).toBe('graveyard');
    expect(zoneOnlyAbility('{t}: add {g}.')).toBeUndefined();
    expect(zoneOnlyAbility('{2}, {t}: return target creature card from your graveyard to your hand.')).toBeUndefined();
    expect(activationXValue({ cost: '{x}, {t}', fullText: '{x}, {t}: target player mills x cards.' })).toEqual({ xValue: 1 });
    expect(activationXValue({ cost: '{t}', fullText: '{t}: draw a card.' })).toEqual({});
    const zones = findZoneAbilities({ name: 'Sweep Cycler', type_line: 'Creature', oracle_text: 'Unearth {B}\nCycling {2} ({2}, Discard this card: Draw a card.)' });
    expect(zones.map((entry) => `${entry.zone}:${entry.abilityId}`)).toEqual(['graveyard:unearth', 'hand:sweep_source-cycling-0']);
  });

  it('parses | separated names and compares two runs per card', () => {
    expect(parseSweepArgs(['--name', 'Kai Winn, Faithless Leader|Opt']).names).toEqual(['kai winn, faithless leader', 'opt']);
    expect(parseSweepArgs(['--name', 'opt,shock']).names).toEqual(['opt', 'shock']);
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'osweep-compare-'));
    const prev = path.join(root, 'prev');
    const cur = path.join(root, 'cur');
    fs.mkdirSync(prev);
    fs.mkdirSync(cur);
    const line = (name: string, cls: string, detail?: string) => JSON.stringify({ name, typeLine: 'Instant', class: cls, detail, phases: [], telemetry: [], untestedTriggers: [], ms: 1 });
    fs.writeFileSync(path.join(prev, 'results.0.jsonl'), [line('A', 'noop', 'cast:x'), line('B', 'ok'), line('C', 'throw', 'cast:y'), line('D', 'stuck', 'cast:z')].join('\n'));
    fs.writeFileSync(path.join(cur, 'results.0.jsonl'), [line('A', 'ok'), line('B', 'noop', 'cast:x'), line('C', 'throw', 'cast:y'), line('E', 'ok')].join('\n'));
    try {
      const comparison = compareSweepRuns(prev, cur);
      expect(comparison.groups.newly_ok.map((entry) => entry.name)).toEqual(['A']);
      expect(comparison.groups.newly_broken.map((entry) => entry.name)).toEqual(['B']);
      expect(comparison.groups.unchanged_failure.map((entry) => entry.name)).toEqual(['C']);
      expect(comparison.groups.only_prev.map((entry) => entry.name)).toEqual(['D']);
      expect(comparison.groups.only_cur.map((entry) => entry.name)).toEqual(['E']);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('outcome sweep text helpers', () => {
  it('assigns oracle families and finds self ETB / dies triggers', () => {
    expect(oracleFamily('Draw two cards.')).toBe('draw');
    expect(oracleFamily('Destroy target creature.')).toBe('destroy');
    expect(oracleFamily('Create a 1/1 white Soldier creature token.')).toBe('token');
    expect(etbTriggerLine('Flying\nWhen Sweep Healer enters, you gain 3 life.', 'Sweep Healer')).toMatch(/gain 3 life/);
    expect(diesTriggerLine('When this creature dies, draw a card.', 'Sweep Thing')).toMatch(/draw a card/);
    expect(untestedTriggerKinds('Whenever Sweep Thing attacks, it gets +1/+0.', 'Sweep Thing')).toEqual(['attack']);
    expect(needsStackTarget('Counter target spell.')).toBe(true);
    // Spell and ability targets are seeded even when the card also has battlefield targets (AM-31).
    expect(needsStackTarget('Counter target spell. Destroy target creature.')).toBe(true);
  });

  it('diffs snapshots and ignores the swept card moving zones', () => {
    const game: any = {
      state: {
        players: [{ id: 'p1', life: 40 }, { id: 'p2', life: 40 }],
        life: { p1: 40, p2: 40 },
        battlefield: [],
        zones: { p1: { hand: [{ id: 'sweep_source' }], graveyard: [] }, p2: { hand: [], graveyard: [] } },
        manaPool: { p1: { white: 0 } },
      },
    };
    const before = takeSweepSnapshot(game);
    game.state.zones.p1.hand = [];
    game.state.zones.p1.graveyard = [{ id: 'sweep_source' }];
    expect(diffSweepSnapshots(before, takeSweepSnapshot(game), { ignoreCardIds: ['sweep_source'] }).strong).toEqual([]);
    game.state.life.p2 = 37;
    expect(diffSweepSnapshots(before, takeSweepSnapshot(game), { ignoreCardIds: ['sweep_source'] }).strong).toEqual(['life:p2 40->37']);
  });

  it('records additional land plays this turn as a weak change while ignoring other per-turn trackers', () => {
    const game: any = { state: { players: [{ id: 'p1', life: 40 }], life: { p1: 40 }, battlefield: [], zones: {}, manaPool: {} } };
    const before = takeSweepSnapshot(game);
    game.state.additionalLandsThisTurn = { p1: 3 };
    game.state.additionalLandsThisTurnTracker = { p1: 3 };
    game.state.cardsPutIntoYourGraveyardThisTurn = { p1: 1 };
    const diff = diffSweepSnapshots(before, takeSweepSnapshot(game));
    expect(diff.strong).toEqual([]);
    expect(diff.weak).toEqual(['state:additionalLandsThisTurn']);
    expect(diff.ignored).toEqual(['state:additionalLandsThisTurnTracker', 'state:cardsPutIntoYourGraveyardThisTurn']);
    expect(changeVerdict(diff, [])).toEqual({ cls: 'ok', detail: 'weak:state:additionalLandsThisTurn' });
  });

  it('summarizes classes and groups failures by phase:family', () => {
    const summary = buildSweepSummary([
      { name: 'A', typeLine: 'Sorcery', class: 'ok', phases: [{ phase: 'cast', label: 'spell', text: '', family: 'draw', conditional: false, class: 'ok', changes: [], weak: [], castPrompts: [], prompts: [], notes: [], errors: [] }], telemetry: [], untestedTriggers: [], ms: 10 },
      { name: 'B', typeLine: 'Sorcery', class: 'noop', phases: [{ phase: 'cast', label: 'spell', text: '', family: 'draw', conditional: false, class: 'noop', detail: 'no_state_change', changes: [], weak: [], castPrompts: [], prompts: [], notes: [], errors: [] }], telemetry: [], untestedTriggers: [], ms: 30 },
    ] as any);
    expect(summary.classes).toMatchObject({ ok: 1, noop: 1 });
    expect(summary.noopFamilies[0]).toMatchObject({ key: 'cast:draw', count: 1 });
  });
});

describe('outcome sweep live socket paths', () => {
  beforeAll(async () => {
    process.env.ORACLE_IR_SPELL_PRIMARY = '1';
    process.env.ORACLE_IR_TRIGGER_PRIMARY = '1';
    await initOutcomeSweepHarness();
    await calibrateSweepNoise();
  });

  beforeEach(() => {
    // The sweep runs with production defaults (Oracle IR primary on); vitest.setup defaults them off.
    process.env.ORACLE_IR_SPELL_PRIMARY = '1';
    process.env.ORACLE_IR_TRIGGER_PRIMARY = '1';
  });

  it('casts a draw sorcery through requestCastSpell and sees the hand change', async () => {
    const outcome = await sweepOneCard({ name: 'Sweep Insight', type_line: 'Sorcery', mana_cost: '{2}{U}', cmc: 3, colors: ['U'], oracle_text: 'Draw two cards.' }, { index: 9001 });
    const cast = outcome.phases.find((entry) => entry.phase === 'cast');
    expect(cast?.class).toBe('ok');
    expect((cast?.changes || []).some((change) => change.startsWith('zone:p1.hand'))).toBe(true);
  }, 60000);

  it('casts a creature, resolves its ETB life gain, and taps it for mana', async () => {
    const outcome = await sweepOneCard({
      name: 'Sweep Healer', type_line: 'Creature \u2014 Elf Cleric', mana_cost: '{1}{G}', cmc: 2, colors: ['G'], power: '1', toughness: '1',
      oracle_text: 'When this creature enters, you gain 3 life.\n{T}: Add {G}.',
    }, { index: 9002 });
    expect(outcome.phases.find((entry) => entry.phase === 'cast')?.class).toBe('ok');
    const etb = outcome.phases.find((entry) => entry.phase === 'etb');
    expect(etb?.class).toBe('ok');
    expect(etb?.changes).toContain('life:p1 40->43');
    expect(outcome.phases.find((entry) => entry.phase === 'activate')?.class).toBe('ok');
  }, 60000);

  it('flags a spell whose text the engine cannot act on as noop', async () => {
    const outcome = await sweepOneCard({ name: 'Sweep Blank', type_line: 'Sorcery', mana_cost: '{1}', cmc: 1, colors: [], oracle_text: 'Nothing of note occurs.' }, { index: 9003 });
    expect(outcome.phases.find((entry) => entry.phase === 'cast')?.class).toBe('noop');
    expect(outcome.telemetry.some((line) => line.startsWith('all_or_nothing_failure'))).toBe(true);
  }, 60000);

  it('activates a permanent that entered under an opponent\'s control as that opponent', async () => {
    const outcome = await sweepOneCard({
      name: 'Pendant of Prosperity', type_line: 'Legendary Artifact', mana_cost: '{3}', cmc: 3, colors: [],
      oracle_text: 'Pendant of Prosperity enters under the control of an opponent of your choice.\n{2}, {T}: Draw a card, then you may put a land card from your hand onto the battlefield. If you put a land card onto the battlefield this way, Pendant of Prosperity\'s owner draws a card.',
    }, { index: 9004 });
    const activate = outcome.phases.find((entry) => entry.phase === 'activate');
    expect(activate?.notes).toContain('activated_as:p2');
    expect(activate?.class).not.toBe('throw');
  }, 60000);

  it('activates an upkeep-only ability during upkeep', async () => {
    const outcome = await sweepOneCard({
      name: 'Sweep Augur', type_line: 'Creature — Human Cleric', mana_cost: '{W}', cmc: 1, colors: ['W'], power: '1', toughness: '1',
      oracle_text: '{T}: You gain 1 life. Activate only during your upkeep.',
    }, { index: 9005 });
    const activate = outcome.phases.find((entry) => entry.phase === 'activate');
    expect(activate?.class).toBe('ok');
    expect(activate?.detail).not.toBe('rejected:ACTIVATION_TIMING');
    expect((activate?.changes || []).some((change) => change.startsWith('life:p1'))).toBe(true);
  }, 60000);

  it('casts a counterspell against a spell seeded on the stack', async () => {
    const outcome = await sweepOneCard({
      name: 'Sweep Cancel', type_line: 'Instant', mana_cost: '{U}{U}', cmc: 2, colors: ['U'],
      oracle_text: 'Counter target spell.',
    }, { index: 9006 });
    const cast = outcome.phases.find((entry) => entry.phase === 'cast');
    expect(cast?.class).not.toBe('skipped');
    expect(cast?.detail).not.toBe('needs_stack_target');
  }, 60000);
});
