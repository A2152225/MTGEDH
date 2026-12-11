import { describe, expect, it } from 'vitest';
import { isRecognizedActivatedAbilityCostText } from '../../rules-engine/src/stationPermanentUtils.js';
import { activationXValue } from '../scripts/outcome-sweep/sweepZoneAbilities.js';
import {
  applyXValueToText,
  extractActivatedAbilitiesFromText,
} from '../src/socket/interaction-handlers/interactionActivateBattlefieldAbilityHelpers.js';

const JACE = [
  'Compleated ({U/P} can be paid with {U} or 2 life. If life was paid, this planeswalker enters with two fewer loyalty counters.)',
  '[+1]: Until your next turn, up to one target creature gets -3/-0.',
  '[\u22122]: Target player mills three cards. Then if a graveyard has twenty or more cards in it, you draw three cards. Otherwise, you draw a card.',
  '[\u2212X]: Target player mills three times X cards.',
].join('\n');

describe('loyalty ability lines', () => {
  it('splits each bracketed loyalty line into its own ability', () => {
    const abilities = extractActivatedAbilitiesFromText(JACE.toLowerCase());
    expect(abilities.map((ability) => ability.cost)).toEqual(['[+1]', '[\u22122]', '[\u2212x]']);
    expect(abilities[0].effect).not.toMatch(/mills/);
    expect(abilities[1].effect).toMatch(/mills three cards/);
    expect(abilities[1].effect).not.toMatch(/three times/);
    expect(abilities[2].effect).toMatch(/three times x/);
  });

  it('treats a loyalty X cost as a chosen X of 1 in the sweep', () => {
    expect(isRecognizedActivatedAbilityCostText('[+1]')).toBe(true);
    expect(isRecognizedActivatedAbilityCostText('\u22122')).toBe(true);
    expect(isRecognizedActivatedAbilityCostText('+1')).toBe(true);
    expect(activationXValue({ cost: '[\u2212X]' })).toEqual({ xValue: 1 });
    expect(activationXValue({ cost: '\u2212x' })).toEqual({ xValue: 1 });
    expect(activationXValue({ cost: '{X}' })).toEqual({ xValue: 1 });
    expect(activationXValue({ cost: '{T}' })).toEqual({});
  });

  it('leaves "times X" in the effect and still substitutes other X', () => {
    expect(applyXValueToText('Target player mills three times X cards.', 1))
      .toBe('Target player mills three times X cards.');
    expect(applyXValueToText('Add X mana', 2)).toBe('Add 2 mana');
  });
});
