import { describe, expect, it } from 'vitest';
import { inferTriggeredAbilityTargetMetadata } from '../src/state/modules/inferTriggeredAbilityTargetMetadata.js';

describe('inferTriggeredAbilityTargetMetadata: graveyard target vs graveyard count', () => {
  it('does not treat "number of creature cards in your graveyard" as a graveyard target', () => {
    const meta = inferTriggeredAbilityTargetMetadata(
      'When this creature enters, target creature gets +X/+X until end of turn, where X is the number of creature cards in your graveyard.',
    );
    expect(meta.requiresTarget).toBe(true);
    expect(meta.targetType).toBe('creature');
    expect(meta.targetZone).toBeUndefined();
  });

  it('still treats "target creature card from your graveyard" as a graveyard target', () => {
    const meta = inferTriggeredAbilityTargetMetadata(
      'When this creature enters, return target creature card from your graveyard to your hand.',
    );
    expect(meta.targetZone).toBe('graveyard');
    expect(meta.targetDestination).toBe('hand');
  });

  it('still treats "target creature card in your graveyard" as a graveyard target', () => {
    const meta = inferTriggeredAbilityTargetMetadata(
      'When this creature enters, return target creature card in your graveyard to the battlefield.',
    );
    expect(meta.targetZone).toBe('graveyard');
    expect(meta.targetDestination).toBe('battlefield');
  });

  it('does not treat "When you do, ... target ..." as a target of the original ETB', () => {
    const meta = inferTriggeredAbilityTargetMetadata(
      'When this creature enters, you may discard any number of cards. When you do, up to that many target creatures each get -2/-2 until end of turn.',
    );
    expect(meta.requiresTarget).toBe(false);
    expect(meta.targetType).toBeUndefined();
  });

  it('does not treat "When you discard ... this way, target ..." as a target of the original ETB', () => {
    const meta = inferTriggeredAbilityTargetMetadata(
      'When this creature enters, draw a card, then you may discard any number of land cards. When you discard one or more cards this way, target creature you control gets +X/+X until end of turn.',
    );
    expect(meta.requiresTarget).toBe(false);
  });

  it('treats a creature type mixed with instant or sorcery as any of those graveyard cards', () => {
    const meta = inferTriggeredAbilityTargetMetadata(
      'When this creature enters, return target Spirit, instant, or sorcery card from your graveyard to your hand.',
    );
    expect(meta.targetZone).toBe('graveyard');
    expect(meta.targetDestination).toBe('hand');
    expect(meta.targetFilterTypes).toEqual(['spirit', 'instant', 'sorcery']);
    expect(meta.targetFilterRequiredTypeWords).toBeUndefined();
    expect(meta.targetType).toBeUndefined();
  });

  it('still treats a target that precedes "If you do" as required', () => {
    const meta = inferTriggeredAbilityTargetMetadata(
      'When this creature enters, target creature gets +1/+1 until end of turn. If you do, draw a card.',
    );
    expect(meta.requiresTarget).toBe(true);
    expect(meta.targetType).toBe('creature');
  });
});
