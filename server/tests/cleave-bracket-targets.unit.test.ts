import { describe, expect, it } from 'vitest';

import type { PlayerID } from '../../shared/src/index.js';
import { createInitialGameState } from '../src/state/gameState.js';
import { resolveCastSpellParsedTargeting } from '../src/socket/game-actions-handlers/gameActionsCastSpellParsedTargeting.js';
import { buildSpellTargetListFromRequirements } from '../src/socket/game-actions-handlers/gameActionsSpellTargetSelection.js';

const FIERCE =
  'Cleave {5}{W} (You may cast this spell for its cleave cost. If you do, remove the words in square brackets.)\nDestroy target [attacking] creature.';
const GRASP =
  'Cleave {1}{B}{B} (You may cast this spell for its cleave cost. If you do, remove the words in square brackets.)\nParasitic Grasp deals 3 damage to target [Human] creature. You gain 3 life.';

function board(battlefield: unknown[]) {
  const game = createInitialGameState('cleave_brackets');
  const p1 = 'p1' as PlayerID;
  const p2 = 'p2' as PlayerID;
  game.applyEvent({ type: 'join', playerId: p1, name: 'P1' });
  game.applyEvent({ type: 'join', playerId: p2, name: 'P2' });
  (game.state as { battlefield: unknown[] }).battlefield = battlefield;
  return game;
}

describe('unpaid cleave brackets are part of the cast target', () => {
  it('offers only an attacking creature for Fierce Retribution', () => {
    const targeting = resolveCastSpellParsedTargeting({ cardName: 'Fierce Retribution', oracleText: FIERCE });
    expect(targeting.targetReqs).toMatchObject({
      needsTargets: true,
      targetTypes: ['creature'],
      targetRestriction: { type: 'attacked_this_turn' },
    });
    const game = board([
      { id: 'bear', controller: 'p2', card: { name: 'Grizzly Bears', type_line: 'Creature — Bear' } },
      { id: 'raider', controller: 'p2', attacking: 'p1', card: { name: 'Sweep Raider', type_line: 'Creature — Human' } },
    ]);
    expect(buildSpellTargetListFromRequirements(game, 'p1', targeting.targetReqs).map((target) => target.id)).toEqual(['raider']);
  });

  it('offers only a Human for Parasitic Grasp', () => {
    const targeting = resolveCastSpellParsedTargeting({ cardName: 'Parasitic Grasp', oracleText: GRASP });
    expect(targeting.targetReqs).toMatchObject({
      needsTargets: true,
      targetTypes: ['human'],
    });
    const game = board([
      { id: 'bear', controller: 'p2', card: { name: 'Grizzly Bears', type_line: 'Creature — Bear' } },
      { id: 'soldier', controller: 'p2', card: { name: 'Sweep Human', type_line: 'Creature — Human' } },
    ]);
    expect(buildSpellTargetListFromRequirements(game, 'p1', targeting.targetReqs).map((target) => target.id)).toEqual(['soldier']);
  });
});
