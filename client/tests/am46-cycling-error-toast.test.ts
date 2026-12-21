import { describe, expect, it } from 'vitest';
import { describeGameRuleError } from '../src/utils/gameRuleErrorToast';

describe('cycling rejection errors are shown to the player (AM-46)', () => {
  it('shows the insufficient-mana rejection cycling sends when the pool cannot pay', () => {
    const text = describeGameRuleError({ code: 'INSUFFICIENT_MANA', message: 'Insufficient mana. Missing 2 generic mana.' });
    expect(text).toBeTruthy();
    expect(text).toContain('Missing 2 generic mana');
  });

  it.each([
    ['CARD_NOT_IN_HAND', 'Card not found in hand'],
    ['NO_CYCLING', 'Pest Control does not have cycling'],
    ['INVALID_ABILITY_ID', 'foo is not a cycling ability for Pest Control'],
    ['CYCLING_PROHIBITED', "Players can't cycle cards."],
    ['NO_HAND', 'You have no hand to cycle from'],
    ['SPLIT_SECOND_LOCK', "Can't activate abilities while a spell with split second is on the stack."],
  ])('shows %s', (code, message) => {
    const text = describeGameRuleError({ code, message });
    expect(text).toBeTruthy();
    expect(text).toContain(message);
  });

  it('still ignores codes that are not rule rejections we toast', () => {
    expect(describeGameRuleError({ code: 'SOME_OTHER_CODE', message: 'x' })).toBeNull();
  });
});
