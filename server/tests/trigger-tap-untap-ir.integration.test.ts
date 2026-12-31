import { describe, expect, it } from 'vitest';

import type { PlayerID } from '../../shared/src/index.js';
import { createInitialGameState } from '../src/state/gameState.js';
import { executeTriggerEffect } from '../src/state/modules/stackExecuteTriggerEffectUtils.js';
import { ResolutionQueueManager, ResolutionStepType } from '../src/state/resolution/index.js';

describe('trigger tap and untap oracle IR fallback', () => {
  it('queues TAP_UNTAP_TARGET (0..2) when untapping up to two of three tapped lands', () => {
    const gameId = 'trigger_untap_lands_ir';
    const game = createInitialGameState(gameId);
    const p1 = 'p1' as PlayerID;

    game.applyEvent!({ type: 'join', playerId: p1, name: 'P1' } as any);

    (game.state as any).battlefield = [
      {
        id: 'land_1',
        controller: p1,
        owner: p1,
        tapped: true,
        card: { id: 'land_1_card', name: 'Forest', type_line: 'Land — Forest' },
      },
      {
        id: 'land_2',
        controller: p1,
        owner: p1,
        tapped: true,
        card: { id: 'land_2_card', name: 'Island', type_line: 'Land — Island' },
      },
      {
        id: 'land_3',
        controller: p1,
        owner: p1,
        tapped: true,
        card: { id: 'land_3_card', name: 'Mountain', type_line: 'Land — Mountain' },
      },
    ];

    ResolutionQueueManager.removeQueue(gameId);

    executeTriggerEffect(game as any, p1, 'Snap', 'Untap up to two lands.', {
      type: 'triggered_ability',
      controller: p1,
      sourceId: 'snap_source',
      id: 'snap_trigger',
    });

    // With 3 tapped lands and "Untap up to two lands", player chooses up to 2 via TAP_UNTAP_TARGET.
    const steps = ResolutionQueueManager.getStepsForPlayer(gameId, p1);
    const untapStep: any = steps.find(step => step.type === ResolutionStepType.TAP_UNTAP_TARGET);
    expect(untapStep).toBeTruthy();
    expect(untapStep.action).toBe('untap');
    expect(untapStep.targetCount).toBe(2);
    expect(untapStep.description).toContain('Untap up to two lands');
    expect(untapStep.targetFilter?.types).toContain('land');
  });

  it('queues tap target creature when multiple creatures are legal', () => {
    const gameId = 'trigger_tap_creature_ir';
    const game = createInitialGameState(gameId);
    const p1 = 'p1' as PlayerID;
    const p2 = 'p2' as PlayerID;

    game.applyEvent!({ type: 'join', playerId: p1, name: 'P1' } as any);
    game.applyEvent!({ type: 'join', playerId: p2, name: 'P2' } as any);

    (game.state as any).battlefield = [
      {
        id: 'bear_1',
        controller: p2,
        owner: p2,
        tapped: false,
        card: { id: 'bear_1_card', name: 'Bear', type_line: 'Creature — Bear', power: '2', toughness: '2' },
      },
      {
        id: 'bear_2',
        controller: p2,
        owner: p2,
        tapped: false,
        card: { id: 'bear_2_card', name: 'Bear', type_line: 'Creature — Bear', power: '2', toughness: '2' },
      },
    ];

    ResolutionQueueManager.removeQueue(gameId);

    executeTriggerEffect(game as any, p1, 'Dispatch', 'Tap target creature.', {
      type: 'triggered_ability',
      controller: p1,
      sourceId: 'dispatch_source',
      id: 'dispatch_trigger',
    });

    const steps = ResolutionQueueManager.getStepsForPlayer(gameId, p1);
    // Targeted tap/untap goes through the generic IR target prompt, which resumes the tap_or_untap step.
    const tapStep = steps.find(step => step.type === ResolutionStepType.TARGET_SELECTION);
    expect(tapStep).toBeTruthy();
    expect(JSON.parse(String((tapStep as any)?.oracleIrChoiceStepJson || '[]'))[0]).toMatchObject({ kind: 'tap_or_untap', mode: 'tap' });
    expect((tapStep as any)?.minTargets).toBe(1);
    expect((tapStep as any)?.maxTargets).toBe(1);
    expect(Boolean((game.state as any).battlefield[0]?.tapped)).toBe(false);
  });
});
