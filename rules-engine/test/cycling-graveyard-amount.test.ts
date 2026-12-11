import { describe, expect, it } from 'vitest';

import type { GameState, PlayerID } from '../../shared/src';
import { applyOracleIRStepsToGameState, buildOracleIRExecutionContext } from '../src/oracleIRExecutor.js';
import { collectOracleEffectSteps } from '../../server/src/state/modules/trigger-runtime-wiring.js';

const p1 = 'p1' as PlayerID;
const p2 = 'p2' as PlayerID;

const ZENITH =
  'Zenith Flare deals X damage to any target and you gain X life, where X is the number of cards with a cycling ability in your graveyard.';

function lifeOf(state: GameState, id: PlayerID): number {
  return Number((state.players || []).find((player) => player.id === id)?.life);
}

function board(graveyard: unknown[]): GameState {
  return {
    id: 'cycling-x',
    turnNumber: 1,
    players: [
      { id: p1, life: 40, hand: [], graveyard, exile: [] },
      { id: p2, life: 40, hand: [], graveyard: [], exile: [] },
    ],
    battlefield: [],
    stack: [],
  } as unknown as GameState;
}

describe('X from cards with a cycling ability', () => {
  it('deals and gains life equal to cycling and typecycling cards in your graveyard', () => {
    const steps = collectOracleEffectSteps(ZENITH, 'Zenith Flare');
    const graveyard = [
      { id: 'wraith', name: 'Street Wraith', keywords: ['Cycling'], oracle_text: 'Cycling—Pay 2 life.' },
      { id: 'meadow', name: 'Drifting Meadow', oracle_text: 'Plainscycling {2}' },
      { id: 'bolt', name: 'Lightning Bolt', oracle_text: 'Lightning Bolt deals 3 damage to any target.' },
      { id: 'flare', name: 'Zenith Flare', oracle_text: ZENITH },
    ];
    const result = applyOracleIRStepsToGameState(
      board(graveyard),
      steps,
      buildOracleIRExecutionContext({ controllerId: p1, sourceName: 'Zenith Flare' }, { targetOpponentId: p2 }),
    );
    expect((result.automationGaps || []).map((gap) => gap.reasonCode)).toEqual([]);
    expect(lifeOf(result.state, p2)).toBe(38);
    expect(lifeOf(result.state, p1)).toBe(42);

    const empty = applyOracleIRStepsToGameState(
      board([]),
      steps,
      buildOracleIRExecutionContext({ controllerId: p1, sourceName: 'Zenith Flare' }, { targetOpponentId: p2 }),
    );
    expect((empty.automationGaps || []).map((gap) => gap.reasonCode)).toEqual([]);
    expect(lifeOf(empty.state, p1)).toBe(40);
    expect(lifeOf(empty.state, p2)).toBe(40);
  });
});
