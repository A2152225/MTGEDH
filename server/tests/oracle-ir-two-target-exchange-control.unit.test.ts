import { describe, expect, it } from 'vitest';

import { inferTriggeredAbilityTargetMetadata } from '../src/state/modules/inferTriggeredAbilityTargetMetadata.js';
import { parseTargetRequirements } from '../src/rules-engine/targeting.js';

describe('two-target exchange_control target counts', () => {
  it('asks for two lands on Vedalken Plotter', () => {
    const text = 'When this creature enters, exchange control of target land you control and target land an opponent controls.';
    const meta = inferTriggeredAbilityTargetMetadata(text);
    expect(meta.requiresTarget).toBe(true);
    expect(meta.minTargets).toBe(2);
    expect(meta.maxTargets).toBe(2);
    expect(meta.targetType).toBe('land');
    expect(meta.targetConstraint).toBeUndefined();
    expect(meta.targetSlots).toEqual([
      { targetType: 'land', targetConstraint: 'you', description: 'target land you control' },
      { targetType: 'land', targetConstraint: 'opponent', description: 'target land an opponent controls' },
    ]);
  });

  it('asks for two other creatures on Kitsune', () => {
    const text = "Whenever Kitsune enters or deals combat damage to a player, you may exchange control of two other target creatures controlled by different players.";
    const meta = inferTriggeredAbilityTargetMetadata(text);
    expect(meta.requiresTarget).toBe(true);
    expect(meta.minTargets).toBe(2);
    expect(meta.maxTargets).toBe(2);
    expect(meta.targetType).toBe('creature');
    expect(meta.targetSlots).toEqual([
      { targetType: 'creature', description: 'another target creatures', excludeSource: true, differentPlayers: true },
      { targetType: 'creature', description: 'another target creatures', excludeSource: true, differentPlayers: true },
    ]);
    const parsed = parseTargetRequirements(text);
    expect(parsed.minTargets).toBe(2);
    expect(parsed.maxTargets).toBe(2);
  });
});
