import { describe, expect, it } from 'vitest';

import {
  normalizeAdditionalCostTypeFilter,
  parseSacrificeAdditionalCostFilter,
  permanentMatchesAdditionalCostTypeFilter,
  typeLineMatchesAdditionalCostFilter,
} from '../src/socket/additionalCostTypeFilter.js';
import { detectAdditionalCost } from '../src/socket/land-helpers.js';

describe('additional cost type filter', () => {
  it('matches artifact or creature as a disjunction', () => {
    expect(typeLineMatchesAdditionalCostFilter('Artifact', 'artifact or creature')).toBe(true);
    expect(typeLineMatchesAdditionalCostFilter('Creature - Bear', 'artifact or creature')).toBe(true);
    expect(typeLineMatchesAdditionalCostFilter('Enchantment', 'artifact or creature')).toBe(false);
  });

  it('treats nonland as any non-land permanent', () => {
    expect(typeLineMatchesAdditionalCostFilter('Creature - Human', 'nonland')).toBe(true);
    expect(typeLineMatchesAdditionalCostFilter('Artifact Creature - Construct', 'nonland')).toBe(true);
    expect(typeLineMatchesAdditionalCostFilter('Land', 'nonland')).toBe(false);
    expect(typeLineMatchesAdditionalCostFilter('Land Creature - Elemental', 'nonland')).toBe(false);
  });

  it('strips "or pay N life" from the type filter', () => {
    expect(normalizeAdditionalCostTypeFilter('creature or pay 4 life')).toBe('creature');
    expect(parseSacrificeAdditionalCostFilter('creature or pay 4 life')).toEqual({
      filter: 'creature',
      orPayLife: 4,
    });
    expect(typeLineMatchesAdditionalCostFilter('Creature - Zombie', 'creature or pay')).toBe(true);
    expect(typeLineMatchesAdditionalCostFilter('Artifact', 'creature or pay 1 life')).toBe(false);
  });

  it('parses Deadly Dispute, Rite of Oblivion, and Morkrut Behemoth additional costs', () => {
    const dispute = detectAdditionalCost('As an additional cost to cast this spell, sacrifice an artifact or creature.');
    expect(dispute).toMatchObject({ type: 'sacrifice', amount: 1, filter: 'artifact or creature' });
    expect(typeLineMatchesAdditionalCostFilter('Artifact - Treasure', dispute?.filter)).toBe(true);

    const rite = detectAdditionalCost('As an additional cost to cast this spell, sacrifice a nonland permanent.');
    expect(rite).toMatchObject({ type: 'sacrifice', amount: 1, filter: 'nonland' });
    expect(typeLineMatchesAdditionalCostFilter('Enchantment', rite?.filter)).toBe(true);
    expect(typeLineMatchesAdditionalCostFilter('Basic Land - Forest', rite?.filter)).toBe(false);

    const behemoth = detectAdditionalCost('As an additional cost to cast this spell, sacrifice a creature or pay {1}.');
    expect(behemoth?.type).toBe('sacrifice');
    expect(behemoth?.filter).toBe('creature');
    expect(behemoth?.orPayMana).toBe('{1}');
    expect(behemoth?.filter).not.toContain('pay');
  });

  it('matches a color word against the card colors', () => {
    const blue = { card: { type_line: 'Creature — Bird', colors: ['U'] } };
    const green = { card: { type_line: 'Creature — Bear', colors: ['G'] } };
    expect(permanentMatchesAdditionalCostTypeFilter(blue, 'blue')).toBe(true);
    expect(permanentMatchesAdditionalCostTypeFilter(green, 'blue')).toBe(false);
    expect(permanentMatchesAdditionalCostTypeFilter(blue, 'blue creature')).toBe(true);
    expect(permanentMatchesAdditionalCostTypeFilter(blue, 'blue artifact')).toBe(false);
  });

  it('does not turn an optional reveal or a behold reminder into a mandatory reveal', () => {
    const scorn = "As an additional cost to cast this spell, you may reveal a Dragon card from your hand.\nCounter target spell unless its controller pays {1}.";
    expect(detectAdditionalCost(scorn)).toBeNull();
    const exhale = "As an additional cost to cast this spell, you may behold a Dragon. (You may choose a Dragon you control or reveal a Dragon card from your hand.)\nCounter target spell unless its controller pays {2}.";
    expect(detectAdditionalCost(exhale)).toBeNull();
    const sculpt = "As an additional cost to cast this spell, behold a Jace or pay {1}. (To behold a Jace, choose a Jace you control or reveal a Jace card from your hand.)\nCounter target spell.";
    expect(detectAdditionalCost(sculpt)).toMatchObject({ type: 'reveal', filter: 'jace', orPayMana: '{1}' });
    const mandatory = 'As an additional cost to cast this spell, reveal a Dragon card from your hand.';
    expect(detectAdditionalCost(mandatory)).toMatchObject({ type: 'reveal', filter: 'dragon' });
  });

  it('detects discard X cards as a discard additional cost', () => {
    const firestorm = detectAdditionalCost('As an additional cost to cast this spell, discard X cards.\nFirestorm deals X damage to each of X targets.');
    expect(firestorm).toMatchObject({ type: 'discard', discardIsX: true, amount: 0 });
    const tide = detectAdditionalCost("As an additional cost to cast this spell, discard X creature cards.\nReturn X target creatures to their owners' hands.");
    expect(tide).toMatchObject({ type: 'discard', discardIsX: true, filter: 'creature' });
    const voice = detectAdditionalCost('As an additional cost to cast this spell, discard a card.\nDraw two cards.');
    expect(voice).toMatchObject({ type: 'discard', amount: 1 });
    expect(voice?.discardIsX).toBeUndefined();
  });

  it('detects exile a creature card from your graveyard', () => {
    const explosion = detectAdditionalCost('As an additional cost to cast this spell, exile a creature card from your graveyard.\nCorpse Explosion deals damage equal to the exiled card\'s power to each creature and each planeswalker.');
    expect(explosion).toMatchObject({ type: 'exile_graveyard', amount: 1, filter: 'creature' });
  });

  it('detects pay X life as a pay_life additional cost', () => {
    const hatred = detectAdditionalCost('As an additional cost to cast this spell, pay X life.\nTarget creature gets +X/+0 until end of turn.');
    expect(hatred).toMatchObject({ type: 'pay_life', payLifeIsX: true });
  });
});
