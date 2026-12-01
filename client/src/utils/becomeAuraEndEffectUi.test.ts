import { describe, expect, it, vi } from 'vitest';
import {
  BECOME_AURA_END_EFFECT_EVENT,
  BECOME_AURA_END_EFFECT_PREFIX,
  becomeAuraEndEffectDisabledReason,
  emitEndBecomeAuraEffect,
  findBecomeAuraEndEffectAction,
  normalizeBecomeAuraEndEffectAction,
  readBecomeAuraEndEffectActions,
} from './becomeAuraEndEffectUi';

const gliding = {
  playableId: BECOME_AURA_END_EFFECT_PREFIX + 'licid',
  permanentId: 'licid',
  playerId: 'p1',
  cardName: 'Gliding Licid',
  cost: '{U}',
  attachedTo: 'bear',
  label: 'Pay {U}: end effect',
  payable: true,
};

describe('becomeAuraEndEffectUi', () => {
  it('reads well-formed actions from the server game view and skips junk', () => {
    expect(readBecomeAuraEndEffectActions(undefined)).toEqual([]);
    expect(readBecomeAuraEndEffectActions({})).toEqual([]);
    expect(readBecomeAuraEndEffectActions({ becomeAuraEndEffectActions: 'nope' })).toEqual([]);
    const actions = readBecomeAuraEndEffectActions({
      becomeAuraEndEffectActions: [
        gliding,
        { permanentId: '', cost: '{U}' },
        { cost: '{G}' },
        { permanentId: 'nurture', cost: '{G}', payable: false, unpayableReason: 'no_priority' },
      ],
    });
    expect(actions).toHaveLength(2);
    expect(actions[0]).toMatchObject({ permanentId: 'licid', payable: true, label: 'Pay {U}: end effect' });
    expect(actions[1]).toMatchObject({
      permanentId: 'nurture',
      payable: false,
      unpayableReason: 'no_priority',
      playableId: BECOME_AURA_END_EFFECT_PREFIX + 'nurture',
      label: 'Pay {G}: end effect',
    });
  });

  it('finds the action for a permanent and formats disabled reasons for the button', () => {
    const payable = normalizeBecomeAuraEndEffectAction(gliding)!;
    const noPriority = normalizeBecomeAuraEndEffectAction({
      ...gliding,
      permanentId: 'a',
      payable: false,
      unpayableReason: 'no_priority',
    })!;
    const noMana = normalizeBecomeAuraEndEffectAction({
      ...gliding,
      permanentId: 'b',
      payable: false,
      unpayableReason: 'insufficient_mana',
    })!;
    const actions = [payable, noPriority, noMana];
    expect(findBecomeAuraEndEffectAction(actions, 'licid')).toEqual(payable);
    expect(findBecomeAuraEndEffectAction(actions, 'missing')).toBeUndefined();
    expect(becomeAuraEndEffectDisabledReason(payable)).toBeUndefined();
    expect(becomeAuraEndEffectDisabledReason(noPriority)).toBe("You don't have priority");
    expect(becomeAuraEndEffectDisabledReason(noMana)).toBe("Can't pay its cost right now");
  });

  it('emits endBecomeAuraEffect with gameId and permanentId, and refuses empty ids', () => {
    const emit = vi.fn();
    expect(emitEndBecomeAuraEffect(emit, 'game_1', 'licid')).toBe(true);
    expect(emit).toHaveBeenCalledWith(BECOME_AURA_END_EFFECT_EVENT, { gameId: 'game_1', permanentId: 'licid' });
    emit.mockClear();
    expect(emitEndBecomeAuraEffect(emit, '', 'licid')).toBe(false);
    expect(emitEndBecomeAuraEffect(emit, 'game_1', '  ')).toBe(false);
    expect(emit).not.toHaveBeenCalled();
  });
});