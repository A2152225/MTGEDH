import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { seedSituationStack } from '../scripts/outcome-sweep/sweepBoard.js';
import { needsStackTarget } from '../scripts/outcome-sweep/sweepFamilies.js';
import { calibrateSweepNoise, sweepOneCard } from '../scripts/outcome-sweep/sweepDriver.js';
import { initOutcomeSweepHarness } from '../scripts/outcome-sweep/sweepHarness.js';

// The sweep collects hook failures itself, so opt out of the global vitest afterEach hook-failure check.
process.env.MTGEDH_SKIP_HOOK_FAILURE_CHECK = '1';

type Seeded = { state: any; ids: string[]; items: any[] };

function seed(text: string, battlefield: any[] = []): Seeded {
  const state: any = { stack: [], battlefield };
  const ids = seedSituationStack(state, text) as unknown as string[];
  return { state, ids, items: state.stack };
}

describe('outcome sweep stack seeding: which text needs a stack target', () => {
  it('seeds for spell and ability targets even next to battlefield targets, but not for "can\'t be the target of spells"', () => {
    expect(needsStackTarget('Counter target spell. Destroy target creature.')).toBe(true);
    expect(needsStackTarget('Choose one \u2014\n\u2022 Counter target artifact spell.\n\u2022 Return target artifact to its owner\'s hand.')).toBe(true);
    expect(needsStackTarget('{T}: Copy target activated or triggered ability you control from a creature source.')).toBe(true);
    expect(needsStackTarget('Counter target spell or ability.')).toBe(true);
    expect(needsStackTarget('Put target spell or nonland permanent into its owner\'s library second from the top.')).toBe(true);
    expect(needsStackTarget('Change the target of target spell or ability that targets only this creature.')).toBe(true);
    expect(needsStackTarget('Target creature gets +2/+2 and gains hexproof until end of turn.')).toBe(false);
    expect(needsStackTarget('Target creature can\'t be the target of spells or abilities your opponents control.')).toBe(false);
    expect(needsStackTarget('Target player can\'t cast spells this turn. Activated abilities of target creature\'s controller cost more.')).toBe(false);
    expect(needsStackTarget('Destroy target artifact.')).toBe(false);
  });

  it('parses the controller, plural and ability-kind qualifiers of each target phrase', async () => {
    const { stackTargetSpecs } = await import('../scripts/outcome-sweep/sweepStackSeeding.js');
    const spec = (text: string) => stackTargetSpecs(text);
    expect(spec('Copy target instant or sorcery spell you control.')[0]).toMatchObject({ kind: 'spell', control: 'you', plural: false });
    expect(spec('Exile target spell an opponent controls.')[0]).toMatchObject({ kind: 'spell', control: 'opponent' });
    expect(spec('Counter target spell.')[0]).toMatchObject({ kind: 'spell', control: 'any' });
    expect(spec('Copy any number of target instant and/or sorcery spells.')[0]).toMatchObject({ kind: 'spell', plural: true });
    expect(spec('Counter target triggered ability.')[0]).toMatchObject({ kind: 'ability', abilityKinds: ['triggered'] });
    expect(spec('Counter target activated ability from an artifact source.')[0]).toMatchObject({ kind: 'ability', abilityKinds: ['activated'], sourceType: 'artifact' });
    expect(spec('Counter target activated or triggered ability.')[0].abilityKinds).toEqual(['activated', 'triggered']);
    expect(spec('Counter up to four target spells and/or abilities.').map((entry) => entry.kind)).toEqual(['spell', 'ability']);
    expect(spec('Counter target instant spell, sorcery spell, activated ability, or triggered ability.').map((entry) => entry.kind)).toEqual(['spell', 'ability']);
    expect(spec('Change the target of target spell with a single target.')).toHaveLength(1);
    expect(spec('Target creature can\'t be the target of spells or abilities your opponents control.')).toEqual([]);
  });
});

describe('outcome sweep stack seeding: what gets put on the stack', () => {
  it('seeds spells for the right controller: you control = p1, an opponent controls or unqualified = p2 first', () => {
    const mine = seed('Copy target instant or sorcery spell you control. You may choose new targets for the copy.');
    expect(mine.items.map((item) => item.controller)).toEqual(['p1']);
    expect(mine.items[0].card.type_line).toBe('Instant');
    expect(mine.ids).toEqual(mine.items.map((item) => item.id));
    const theirs = seed('Exile target spell an opponent controls.');
    expect(new Set(theirs.items.map((item) => item.controller))).toEqual(new Set(['p2']));
    const plain = seed('Counter target spell.');
    expect(plain.items[0].controller).toBe('p2');
    expect(plain.items.map((item) => item.card.type_line).sort()).toEqual(['Creature \u2014 Bear', 'Instant', 'Instant']);
  });

  it('seeds two spells for plural targets and honors type, color and mana value qualifiers', () => {
    const plural = seed('Copy any number of target instant and/or sorcery spells. You may choose new targets for the copies.');
    expect(plural.items).toHaveLength(2);
    expect(plural.items.every((item) => item.type === 'spell' && item.card.type_line === 'Instant')).toBe(true);
    const small = seed('Exile target spell with mana value 4 or less.');
    expect(small.items.every((item) => item.card.cmc <= 4)).toBe(true);
    const big = seed('Counter target spell with mana value 3 or greater.');
    expect(big.items.every((item) => item.card.cmc >= 3)).toBe(true);
    const permanentSpell = seed('{4}, {T}: Copy target permanent spell you control.');
    expect(permanentSpell.items).toHaveLength(1);
    expect(permanentSpell.items[0].card.type_line).toMatch(/Creature/);
    expect(permanentSpell.items[0].controller).toBe('p1');
    const nonRed = seed('Counter target non-red spell.');
    expect(nonRed.items[0].card.colors).not.toContain('R');
  });

  it('seeds the single target a spell must already have ("targets only this creature", "targets only a creature", "targets you")', () => {
    const creature = { id: 'perm_p2_bear', controller: 'p2', card: { type_line: 'Creature \u2014 Bear' } };
    const onCreature = seed('When this creature enters, change the target of target spell that targets only a single creature to this creature.', [creature]);
    expect(onCreature.items[0].targets).toEqual([{ id: 'perm_p2_bear', type: 'permanent' }]);
    const onSelf = seed('{U}: Change the target of target spell or ability that targets only this creature. The new target must be a creature.');
    expect(onSelf.items.every((item) => item.targets?.[0]?.id === 'perm_sweep_source')).toBe(true);
    expect(onSelf.items.some((item) => item.type === 'spell')).toBe(true);
    expect(onSelf.items.some((item) => item.type === 'ability')).toBe(true);
    const onPlayer = seed('Change the target of target spell that targets only a player. The new target must be a player.');
    expect(onPlayer.items.every((item) => item.targets?.[0]?.id === 'p1')).toBe(true);
  });

  it('seeds activated and triggered ability items from a real permanent of the named source type', () => {
    const activated = seed('Counter target activated ability from an artifact source.');
    expect(activated.items.map((item) => item.type)).toEqual(['ability']);
    const source = activated.state.battlefield.find((perm: any) => perm.id === activated.items[0].source);
    expect(source?.card.type_line).toBe('Artifact');
    expect(source?.controller).toBe(activated.items[0].controller);
    expect(activated.items[0].description).toBeTruthy();
    const triggered = seed('Counter target triggered ability.');
    expect(triggered.items.map((item) => item.type)).toEqual(['triggered_ability']);
    const both = seed('Counter target activated or triggered ability.');
    expect(both.items.map((item) => item.type).sort()).toEqual(['ability', 'triggered_ability']);
    const mine = seed('{T}: Copy target activated or triggered ability you control from a creature source. You may choose new targets for the copy.');
    expect(mine.items.map((item) => item.controller)).toEqual(['p1', 'p1']);
    expect(mine.state.battlefield.every((perm: any) => /Creature/.test(perm.card.type_line) && perm.controller === 'p1')).toBe(true);
    const mixed = seed('Counter target spell or ability.');
    expect(mixed.items.some((item) => item.type === 'spell')).toBe(true);
    expect(mixed.items.some((item) => item.type === 'ability' || item.type === 'triggered_ability')).toBe(true);
    const many = seed('Counter up to four target spells and/or abilities.');
    expect(many.items.filter((item) => item.type === 'spell').length).toBeGreaterThanOrEqual(2);
    expect(many.items.some((item) => item.type === 'ability')).toBe(true);
  });

  it('seeds deterministically and never twice', () => {
    const text = 'Counter target spell or ability. Return target nonland permanent to its owner\'s hand.';
    const a = seed(text);
    const b = seed(text);
    expect(JSON.stringify(a.state)).toBe(JSON.stringify(b.state));
    const again = seedSituationStack(a.state, text) as unknown as string[];
    expect(again).toEqual([]);
    expect(a.state.stack).toHaveLength(b.state.stack.length);
    expect(seed('Draw a card.').ids).toEqual([]);
  });
});

describe.each([['Oracle IR primary', '1'], ['legacy', '0']])('outcome sweep stack seeding through the live socket paths (%s)', (_label, irPrimary) => {
  beforeAll(async () => {
    process.env.ORACLE_IR_SPELL_PRIMARY = irPrimary;
    process.env.ORACLE_IR_TRIGGER_PRIMARY = irPrimary;
    await initOutcomeSweepHarness();
    await calibrateSweepNoise();
  });

  beforeEach(() => {
    process.env.ORACLE_IR_SPELL_PRIMARY = irPrimary;
    process.env.ORACLE_IR_TRIGGER_PRIMARY = irPrimary;
  });

  it('counts the countered seeded spell and leaves the rest of the seeded stack unresolved', async () => {
    const outcome = await sweepOneCard({ name: 'Sweep Cancel', type_line: 'Instant', mana_cost: '{U}{U}', cmc: 2, colors: ['U'], oracle_text: 'Counter target spell.' }, { index: 9101 });
    const cast = outcome.phases.find((entry) => entry.phase === 'cast');
    expect(cast?.notes.some((note) => note.startsWith('stack_seeded:'))).toBe(true);
    expect(cast?.notes).not.toContain('forced_resolve');
    expect(cast?.class).toBe('ok');
    // Exactly one seeded spell moved (the countered one); the other seeded spells were not resolved to the graveyard.
    const graveyardMoves = (cast?.changes || []).filter((change) => /^zone:p[12]\.graveyard /.test(change));
    expect(graveyardMoves).toHaveLength(1);
  }, 60000);

  it('seeds the stack for a permanent whose enter trigger targets a spell', async () => {
    const outcome = await sweepOneCard({
      name: 'Sweep Snake', type_line: 'Creature \u2014 Snake', mana_cost: '{1}{U}{U}', cmc: 3, colors: ['U'], power: '2', toughness: '2',
      oracle_text: 'Flash\nWhen this creature enters, counter target spell.',
    }, { index: 9102 });
    const cast = outcome.phases.find((entry) => entry.phase === 'cast');
    const etb = outcome.phases.find((entry) => entry.phase === 'etb');
    expect(cast?.notes.some((note) => note.startsWith('stack_seeded:'))).toBe(true);
    expect(etb?.notes.some((note) => note.startsWith('stack_seeded:'))).toBe(true);
    expect(cast?.class).toBe('ok');
    // Whether the engine counters the seeded spell is the sweep's verdict on the card, not this harness test's.
    expect(etb?.class).not.toBe('skipped');
  }, 60000);

  it('casts a sorcery-speed permanent over the seeded stack and records the timing bypass', async () => {
    const outcome = await sweepOneCard({
      name: 'Sweep Drubb', type_line: 'Creature \u2014 Frog', mana_cost: '{2}{U}', cmc: 3, colors: ['U'], power: '2', toughness: '2',
      oracle_text: 'When this creature enters, exile target spell.',
    }, { index: 9103 });
    const cast = outcome.phases.find((entry) => entry.phase === 'cast');
    expect(cast?.class).not.toBe('throw');
    expect(cast?.detail || '').not.toMatch(/rejected:SORCERY_TIMING/);
    expect(cast?.notes).toContain('timing_bypass:seeded_stack');
    expect(cast?.notes.some((note) => note.startsWith('stack_seeded:'))).toBe(true);
  }, 60000);

  it('sees a countered seeded ability (the stack item vanishing is the change)', async () => {
    const outcome = await sweepOneCard({ name: 'Sweep Stifler', type_line: 'Artifact', mana_cost: '{2}', cmc: 2, colors: [], oracle_text: '{1}: Counter target activated ability.' }, { index: 9104 });
    const activate = outcome.phases.find((entry) => entry.phase === 'activate');
    expect(activate?.notes.some((note) => note.startsWith('stack_seeded:'))).toBe(true);
    expect(activate?.class).toBe('ok');
  }, 60000);

  it('leaves cards without a spell or ability target alone', async () => {
    const outcome = await sweepOneCard({ name: 'Sweep Insight', type_line: 'Sorcery', mana_cost: '{2}{U}', cmc: 3, colors: ['U'], oracle_text: 'Draw two cards.' }, { index: 9105 });
    for (const entry of outcome.phases) expect(entry.notes.some((note) => note.startsWith('stack_seeded:') || note.startsWith('timing_bypass:'))).toBe(false);
  }, 60000);
});
