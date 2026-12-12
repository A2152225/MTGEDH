import { describe, expect, it } from 'vitest';
import { trySpecialRegenerateStep } from '../src/oracleIRExecutorSpecialTargetRegenerateDamageHandlers';

const step = {
  kind: 'regenerate',
  target: { kind: 'raw', text: 'enchanted creature' },
  raw: 'Regenerate enchanted creature',
} as any;

function bearAndAura(attached: boolean) {
  return {
    battlefield: [
      {
        id: 'aura',
        controller: 'p1',
        ...(attached ? { attachedTo: 'bear' } : {}),
        card: { name: 'Carapace', type_line: 'Enchantment — Aura' },
      },
      {
        id: 'bear',
        controller: 'p1',
        card: { name: 'Grizzly Bears', type_line: 'Creature — Bear' },
      },
    ],
  } as any;
}

describe('regenerate enchanted creature', () => {
  it('shields the creature the aura is attached to', () => {
    const result = trySpecialRegenerateStep(bearAndAura(true), step, { controllerId: 'p1', sourceId: 'aura' } as any);
    expect(result?.applied).toBe(true);
    expect(result && 'state' in result ? (result.state as any).regenerationShields?.[0]?.permanentId : undefined).toBe('bear');
  });

  it('shields the creature the sacrificed aura was attached to', () => {
    const state = bearAndAura(false);
    state.battlefield = state.battlefield.filter((perm: any) => perm.id !== 'aura');
    const result = trySpecialRegenerateStep(state, step, {
      controllerId: 'p1',
      sourceId: 'aura',
      sourceLastKnownPermanent: { id: 'aura', attachedTo: 'bear' },
    } as any);
    expect(result?.applied).toBe(true);
    expect(result && 'state' in result ? (result.state as any).regenerationShields?.[0]?.permanentId : undefined).toBe('bear');
  });
});
