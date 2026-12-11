import { describe, expect, it } from 'vitest';

import type { GameState, PlayerID } from '../../shared/src';
import { applyOracleIRStepsToGameState, buildOracleIRExecutionContext } from '../src/oracleIRExecutor.js';
import { collectOracleEffectSteps } from '../../server/src/state/modules/trigger-runtime-wiring.js';

const p1 = 'p1' as PlayerID;

const EFFECT =
  'When this enchantment enters, it becomes an Aura with enchant creature. Manifest the top card of your library and attach this enchantment to it.';

describe('becomes an Aura, then manifests and attaches', () => {
  it('attaches Cloudform to the manifested card, not a creature already on the battlefield', () => {
    const steps = collectOracleEffectSteps(EFFECT, 'Cloudform');
    expect(steps.map((step) => step.kind)).toEqual(['become_aura', 'move_zone', 'attach']);
    const state = {
      id: 'cloudform',
      turnNumber: 1,
      players: [
        {
          id: p1,
          life: 40,
          hand: [],
          graveyard: [],
          exile: [],
          library: [{ id: 'lib-top', name: 'Forest', type_line: 'Basic Land — Forest' }],
        },
      ],
      battlefield: [
        {
          id: 'cloud',
          name: 'Cloudform',
          controller: p1,
          owner: p1,
          type_line: 'Enchantment',
          card: { id: 'cloud-card', name: 'Cloudform', type_line: 'Enchantment' },
        },
        {
          id: 'bear',
          name: 'Grizzly Bears',
          controller: p1,
          owner: p1,
          type_line: 'Creature — Bear',
          card: { id: 'bear-card', name: 'Grizzly Bears', type_line: 'Creature — Bear' },
        },
      ],
      stack: [],
    } as unknown as GameState;
    const result = applyOracleIRStepsToGameState(
      state,
      steps,
      buildOracleIRExecutionContext({ controllerId: p1, sourceId: 'cloud', sourceName: 'Cloudform' }),
    );
    expect((result.automationGaps || []).map((gap) => `${gap.reasonCode}:${gap.message || ''}`)).toEqual([]);
    const battlefield = (result.state.battlefield || []) as Array<{
      id?: string;
      attachedTo?: string;
      attachments?: string[];
      type_line?: string;
      faceDown?: boolean;
      isFaceDown?: boolean;
      card?: { type_line?: string; name?: string };
    }>;
    const cloud = battlefield.find((perm) => perm.id === 'cloud');
    const bear = battlefield.find((perm) => perm.id === 'bear');
    const manifested = battlefield.find((perm) => perm.id !== 'cloud' && perm.id !== 'bear');
    expect(String(cloud?.type_line || cloud?.card?.type_line || '')).toMatch(/aura/i);
    expect(manifested?.id).toBeTruthy();
    expect(cloud?.attachedTo).toBe(manifested?.id);
    expect(bear?.attachments || []).not.toContain('cloud');
    expect((result.state.players || []).find((player) => player.id === p1)?.library || []).toEqual([]);
  });
});
