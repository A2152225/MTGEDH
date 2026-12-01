import { describe, expect, it } from 'vitest';
import { buildSpellTargetListFromRequirements } from '../src/socket/game-actions-handlers/gameActionsSpellTargetSelection.js';
import { resolveCastSpellParsedTargeting } from '../src/socket/game-actions-handlers/gameActionsCastSpellParsedTargeting.js';

// CR 115.1 / 601.2c: "target A or B" is one target that is either A or B.
const perm = (id: string, controller: string, typeLine: string, colors: string[]) => ({
  id, controller, owner: controller, card: { id: `${id}_c`, name: id, type_line: typeLine, colors, power: '2', toughness: '2', oracle_text: '' },
});
const game: any = {
  state: {
    players: [{ id: 'p1', name: 'P1', life: 40 }, { id: 'p2', name: 'P2', life: 40 }],
    turnPlayer: 'p1', phase: 'precombatMain', stack: [],
    battlefield: [
      perm('green_bear', 'p2', 'Creature — Bear', ['G']),
      perm('black_rat', 'p2', 'Creature — Rat', ['B']),
      perm('golem', 'p2', 'Artifact Creature — Golem', []),
      perm('rock', 'p2', 'Artifact', []),
      perm('plains', 'p2', 'Basic Land — Plains', []),
      perm('island', 'p2', 'Basic Land — Island', []),
      perm('forest', 'p2', 'Basic Land — Forest', []),
      perm('red_walker', 'p2', 'Legendary Planeswalker — Chandra', ['R']),
      perm('red_goblin', 'p2', 'Creature — Goblin', ['R']),
    ],
  },
};
const ids = (list: any[]) => list.map((entry) => entry.id).sort();
const targetsFor = (cardName: string, oracleText: string) => {
  const { targetReqs } = resolveCastSpellParsedTargeting({ cardName, oracleText, gameState: game.state, controllerId: 'p1' });
  return { targetReqs, valid: ids(buildSpellTargetListFromRequirements(game, 'p1', targetReqs)) };
};

describe('cast target "A or B" alternatives', () => {
  it('Purge: artifact creature or black creature, not "target artifact"', () => {
    const { targetReqs, valid } = targetsFor('Purge', "Destroy target artifact creature or black creature. It can't be regenerated.");
    expect(targetReqs.maxTargets).toBe(1);
    expect(targetReqs.targetDescription).toBe('artifact creature or black creature');
    expect(valid).toEqual(['black_rat', 'golem']);
  });

  it('Cryoclasm: target Plains or Island gets a prompt with either land', () => {
    const { targetReqs, valid } = targetsFor('Cryoclasm', "Destroy target Plains or Island. Cryoclasm deals 3 damage to that land's controller.");
    expect(targetReqs.needsTargets).toBe(true);
    expect(valid).toEqual(['island', 'plains']);
  });

  it('keeps single-type and colour-pair controls', () => {
    expect(targetsFor('Shatter', 'Destroy target artifact.').valid).toEqual(['golem', 'rock']);
    expect(targetsFor('Test Dual', 'Destroy target red creature or red planeswalker.').valid).toEqual(['red_goblin', 'red_walker']);
    expect(targetsFor('Test Pair', 'Destroy target artifact or land.').valid).toEqual(['forest', 'golem', 'island', 'plains', 'rock']);
  });
});
