import { describe, expect, it } from 'vitest';
import { parseTargetRequirements } from '../src/rules-engine/targeting.js';
import { buildActivatedAbilityValidTargets } from '../src/socket/resolutionActivatedAbilityTargetingUtils.js';

const JACE_MINUS_THREE = 'Exile another target planeswalker or creature you control. Reveal cards from the top of your library until you reveal a creature or planeswalker card.';

function game(): any {
  const perm = (id: string, controller: string, typeLine: string) => ({ id, controller, owner: controller, card: { id, name: id, type_line: typeLine } });
  return {
    state: {
      players: [{ id: 'p1', name: 'P1' }, { id: 'p2', name: 'P2' }],
      battlefield: [
        perm('jace', 'p1', 'Legendary Planeswalker \u2014 Jace'),
        perm('shark', 'p1', 'Token Creature \u2014 Shark'),
        perm('my_walker', 'p1', 'Legendary Planeswalker \u2014 Ajani'),
        perm('my_artifact', 'p1', 'Artifact'),
        perm('opp_bear', 'p2', 'Creature \u2014 Bear'),
        perm('opp_walker', 'p2', 'Legendary Planeswalker \u2014 Liliana'),
        perm('opp_artifact', 'p2', 'Artifact'),
      ],
      zones: {},
    },
  };
}

describe('activated ability target scope (multi-type lists, "another target")', () => {
  it('keeps "you control" on comma/or type lists', () => {
    const reqs = parseTargetRequirements(JACE_MINUS_THREE);
    expect(reqs.targetTypes).toEqual(['planeswalker', 'creature']);
    expect(reqs.targetControllerConstraint).toBe('you');
    expect(reqs.targetDescription).toBe('target planeswalker or creature you control');
  });

  it('reads Priest of Forgotten Gods as any number of target players', () => {
    const reqs = parseTargetRequirements(
      'Any number of target players each lose 2 life and sacrifice a creature of their choice. You create a Treasure token and draw a card.',
    );
    expect(reqs.needsTargets).toBe(true);
    expect(reqs.targetTypes).toEqual(['player']);
    expect(reqs.minTargets).toBe(0);
    expect(reqs.targetDescription).toBe('any number of target players');
  });

  it('keeps "an opponent controls" / "you don\'t control" on type lists and leaves unscoped lists alone', () => {
    expect(parseTargetRequirements('Destroy target artifact or enchantment an opponent controls.').targetControllerConstraint).toBe('opponent');
    expect(parseTargetRequirements("Exile target artifact or creature you don't control.").targetControllerConstraint).toBe('opponent');
    const unscoped = parseTargetRequirements('Destroy target artifact or enchantment.');
    expect(unscoped.targetTypes).toEqual(['artifact', 'enchantment']);
    expect(unscoped.targetControllerConstraint).toBeUndefined();
  });

  it('builds only other permanents you control for Jace -3', () => {
    const reqs = parseTargetRequirements(JACE_MINUS_THREE);
    const ids = buildActivatedAbilityValidTargets(game(), 'p1', reqs, { sourcePermanentId: 'jace', abilityText: JACE_MINUS_THREE })
      .map((target) => target.id)
      .sort();
    expect(ids).toEqual(['my_walker', 'shark']);
  });

  it('keeps the source when the text does not say "another"', () => {
    const text = 'Exile target planeswalker or creature you control.';
    const ids = buildActivatedAbilityValidTargets(game(), 'p1', parseTargetRequirements(text), { sourcePermanentId: 'jace', abilityText: text })
      .map((target) => target.id)
      .sort();
    expect(ids).toEqual(['jace', 'my_walker', 'shark']);
  });

  it('never offers the source itself for "attach to target creature" (reconfigure, CR 702.151a)', () => {
    const text = 'Reconfigure {2} ({2}: Attach to target creature you control; or unattach from a creature. Reconfigure only as a sorcery.)';
    const board = game();
    board.state.battlefield.push({ id: 'sash', controller: 'p1', owner: 'p1', card: { id: 'sash', name: 'Lion Sash', type_line: 'Artifact Creature \u2014 Equipment Cat' } });
    const ids = buildActivatedAbilityValidTargets(board, 'p1', parseTargetRequirements(text), { sourcePermanentId: 'sash', abilityText: text })
      .map((target) => target.id)
      .sort();
    expect(ids).toEqual(['shark']);
    const other = 'Attach target Aura you control to target creature.';
    expect(buildActivatedAbilityValidTargets(board, 'p1', parseTargetRequirements('Tap target creature you control.'), { sourcePermanentId: 'sash', abilityText: other })
      .map((target) => target.id).sort()).toEqual(['sash', 'shark']);
  });

  it('parses Swarmyard-style multi-subtype OR and lists every matching creature', () => {
    const text = '{T}: Regenerate target Insect, Rat, Spider, or Squirrel.';
    const reqs = parseTargetRequirements(text);
    expect(reqs.needsTargets).toBe(true);
    expect(reqs.targetTypes.map((t) => String(t).toLowerCase()).sort()).toEqual([
      'insect',
      'rat',
      'spider',
      'squirrel',
    ]);

    const board = game();
    board.state.battlefield.push(
      { id: 'rat', controller: 'p1', owner: 'p1', card: { id: 'rat', name: 'Pack Rat', type_line: 'Creature — Rat' } },
      { id: 'insect', controller: 'p1', owner: 'p1', card: { id: 'insect', name: 'Bug', type_line: 'Creature — Insect' } },
      { id: 'bear', controller: 'p1', owner: 'p1', card: { id: 'bear', name: 'Bear', type_line: 'Creature — Bear' } },
    );
    const ids = buildActivatedAbilityValidTargets(board, 'p1', reqs, { sourcePermanentId: 'yard', abilityText: text })
      .map((target) => target.id)
      .sort();
    expect(ids).toEqual(['insect', 'rat']);
  });

  it('lists creature subtypes such as Villain for activated targeting', () => {
    const text = '{3}, {T}: Target Villain you control connives.';
    const reqs = parseTargetRequirements(text);
    expect(reqs.targetTypes.map((t) => String(t).toLowerCase())).toEqual(['villain']);
    const board = game();
    board.state.battlefield.push(
      { id: 'villain', controller: 'p1', owner: 'p1', card: { id: 'v', name: 'Audit Villain', type_line: 'Creature — Human Villain' } },
    );
    const ids = buildActivatedAbilityValidTargets(board, 'p1', reqs, { sourcePermanentId: 'hideout', abilityText: text })
      .map((target) => target.id);
    expect(ids).toEqual(['villain']);
  });

  it('offers a spell or ability already on the stack', () => {
    const board = game();
    board.state.stack = [
      { id: 'spark', type: 'spell', controller: 'p2', canBeCountered: true, card: { name: 'Shock', type_line: 'Instant', mana_cost: '{R}' } },
      { id: 'trinket', type: 'activated_ability', controller: 'p2', sourceName: 'Trinket', description: 'Draw a card.' },
    ];
    const counter = 'Counter target instant or sorcery spell.';
    expect(buildActivatedAbilityValidTargets(board, 'p1', parseTargetRequirements(counter), { abilityText: counter }).map((target) => target.id)).toEqual(['spark']);
    const ability = 'Counter target activated ability.';
    expect(buildActivatedAbilityValidTargets(board, 'p1', parseTargetRequirements(ability), { abilityText: ability }).map((target) => target.id)).toEqual(['trinket']);
    const either = 'Copy target activated or triggered ability you control.';
    const eitherReqs = parseTargetRequirements(either);
    expect(eitherReqs.targetTypes).toEqual(['ability']);
    expect(eitherReqs.targetControllerConstraint).toBe('you');
    expect(buildActivatedAbilityValidTargets(board, 'p1', eitherReqs, { abilityText: either }).map((target) => target.id)).toEqual([]);
    board.state.stack.push({ id: 'yours', type: 'ability', controller: 'p1', sourceName: 'Trinket', description: 'Draw a card.' });
    expect(buildActivatedAbilityValidTargets(board, 'p1', eitherReqs, { abilityText: either }).map((target) => target.id)).toEqual(['yours']);
  });
});