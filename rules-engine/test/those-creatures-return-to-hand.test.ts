import { describe, expect, it } from 'vitest';

import type { GameState, PlayerID } from '../../shared/src';
import { applyOracleIRStepsToGameState, buildOracleIRExecutionContext } from '../src/oracleIRExecutor.js';
import { collectOracleEffectSteps } from '../../server/src/state/modules/trigger-runtime-wiring.js';
import { parseTargetRequirements } from '../../server/src/rules-engine/targeting.js';

const p1 = 'p1' as PlayerID;
const p2 = 'p2' as PlayerID;

function board(): GameState {
  return {
    id: 'those-creatures',
    turnNumber: 1,
    players: [
      { id: p1, life: 40, hand: [], graveyard: [], exile: [], library: [] },
      { id: p2, life: 40, hand: [], graveyard: [], exile: [], library: [] },
    ],
    battlefield: [
      { id: 'bear', owner: p1, controller: p1, card: { name: 'Grizzly Bears', type_line: 'Creature — Bear', power: '2', toughness: '2' } },
      { id: 'giant', owner: p2, controller: p2, card: { name: 'Hill Giant', type_line: 'Creature — Giant', power: '3', toughness: '3' } },
      { id: 'wall', owner: p1, controller: p1, card: { name: 'Wall of Wood', type_line: 'Creature — Wall', power: '0', toughness: '3' } },
      { id: 'glow', owner: p1, controller: p1, card: { name: 'Glorious Anthem', type_line: 'Enchantment', mana_cost: '{1}{W}' } },
    ],
    stack: [],
  } as unknown as GameState;
}

function namesInHand(state: GameState, playerId: PlayerID): string[] {
  const player = (state.players || []).find((entry) => entry.id === playerId) as { hand?: Array<{ name?: string }> } | undefined;
  return (player?.hand || []).map((card) => String(card?.name || ''));
}

describe('those creatures return to their owners hands', () => {
  it('returns only the two chosen creatures, one to each owner', () => {
    const requirements = parseTargetRequirements(
      "Choose two target creatures controlled by different players. Return those creatures to their owners' hands.",
    );
    expect(requirements?.targetTypes).toEqual(['creature']);
    expect(requirements?.minTargets).toBe(2);
    expect(requirements?.maxTargets).toBe(2);

    const steps = collectOracleEffectSteps(
      "Choose two target creatures controlled by different players. Return those creatures to their owners' hands.",
      'Run Away Together',
    );
    const result = applyOracleIRStepsToGameState(
      board(),
      steps,
      buildOracleIRExecutionContext(
        { controllerId: p1, sourceName: 'Run Away Together' },
        { chosenObjectIds: ['bear', 'giant', 'glow'] },
      ),
    );
    expect((result.automationGaps || []).map((gap) => gap.reasonCode)).toEqual([]);
    const ids = (result.state.battlefield || []).map((permanent) => permanent.id);
    expect(ids).toEqual(expect.arrayContaining(['wall', 'glow']));
    expect(ids).not.toContain('bear');
    expect(ids).not.toContain('giant');
    expect(namesInHand(result.state, p1)).toContain('Grizzly Bears');
    expect(namesInHand(result.state, p2)).toContain('Hill Giant');
    expect(namesInHand(result.state, p1)).not.toContain('Glorious Anthem');
  });
});
