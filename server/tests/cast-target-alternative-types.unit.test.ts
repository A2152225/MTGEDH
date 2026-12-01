import { describe, expect, it } from 'vitest';

import {
  augmentCastTargetRequirements,
  permanentMatchesCastTargetPatternExtras,
} from '../src/socket/game-actions-handlers/castSpellTargetPatternFallbacks.js';
import { parseAlternativeTypeTarget } from '../src/socket/game-actions-handlers/castSpellTargetAlternativeTypes.js';

function perm(id: string, typeLine: string, colors: string[]) {
  return { id, controller: 'p1', owner: 'p1', tapped: false, counters: {}, card: { id: `${id}_c`, name: id, type_line: typeLine, colors, oracle_text: '' } };
}

const EMPTY: Record<string, unknown> = { needsTargets: false, targetTypes: [], minTargets: 0, maxTargets: 0, targetDescription: '' };

describe('cast targets for "target A or B" phrases the parser leaves empty', () => {
  it('Drill Too Deep mode 1: "target Spacecraft or Planet you control"', () => {
    const reqs = augmentCastTargetRequirements('Put five charge counters on target Spacecraft or Planet you control.', { ...EMPTY });
    expect(reqs).toMatchObject({ needsTargets: true, targetTypes: ['permanent'], minTargets: 1, maxTargets: 1, castTargetTypeEntryAny: ['spacecraft', 'planet'], targetControllerConstraint: 'you' });
    expect(permanentMatchesCastTargetPatternExtras(perm('ship', 'Artifact — Spacecraft', []), reqs)).toBe(true);
    expect(permanentMatchesCastTargetPatternExtras(perm('world', 'Artifact — Planet', []), reqs)).toBe(true);
    expect(permanentMatchesCastTargetPatternExtras(perm('orb', 'Artifact', []), reqs)).toBe(false);
  });

  it('Display of Dominance mode 1: "target blue or black noncreature permanent"', () => {
    const reqs = augmentCastTargetRequirements('Destroy target blue or black noncreature permanent.', { ...EMPTY });
    expect(reqs).toMatchObject({ needsTargets: true, targetTypes: ['permanent'], castTargetTypeEntryAny: ['blue noncreature permanent', 'black noncreature permanent'] });
    expect(permanentMatchesCastTargetPatternExtras(perm('orb', 'Artifact', ['U']), reqs)).toBe(true);
    expect(permanentMatchesCastTargetPatternExtras(perm('idol', 'Enchantment', ['B']), reqs)).toBe(true);
    expect(permanentMatchesCastTargetPatternExtras(perm('drake', 'Creature — Drake', ['U']), reqs)).toBe(false);
    expect(permanentMatchesCastTargetPatternExtras(perm('rock', 'Artifact', ['R']), reqs)).toBe(false);
  });

  it('Sublime Epiphany mode 2: "target activated or triggered ability" is a stack-ability target', () => {
    const reqs = augmentCastTargetRequirements('Counter target activated or triggered ability.', { ...EMPTY });
    expect(reqs).toMatchObject({ needsTargets: true, targetTypes: ['ability'], minTargets: 1, maxTargets: 1 });
  });

  it('leaves graveyard cards, spells, players and counted targets to the parser', () => {
    expect(parseAlternativeTypeTarget('return target instant or sorcery card from your graveyard to your hand.')).toBeNull();
    expect(parseAlternativeTypeTarget('counter target instant or sorcery spell.')).toBeNull();
    expect(parseAlternativeTypeTarget('deals 3 damage to target player or planeswalker.')).toBeNull();
    expect(parseAlternativeTypeTarget('destroy two target artifacts or enchantments.')).toBeNull();
    expect(parseAlternativeTypeTarget('destroy target tapped or attacking creature.')).toBeNull();
  });
});
