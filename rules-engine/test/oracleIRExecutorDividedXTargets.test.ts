import { describe, expect, it } from 'vitest';
import type { BattlefieldPermanent, GameState, PlayerID } from '../../shared/src';
import { parseOracleTextToIR } from '../src/oracleIRParser';
import { applyOracleIRStepsToGameState, buildOracleIRExecutionContext } from '../src/oracleIRExecutor';
import { resolveLooseBoundTargetPermanents } from '../src/oracleIRExecutorBoundTargetLooseFilter';
import type { OracleIRExecutionContext } from '../src/oracleIRExecutionTypes';

const p1 = 'p1' as PlayerID;
const p2 = 'p2' as PlayerID;
const METEOR = 'Meteor Swarm deals 8 damage divided as you choose among X target creatures and/or planeswalkers.';

function permanent(id: string, controller: PlayerID, typeLine: string, colors: string[], extra: Record<string, unknown> = {}): BattlefieldPermanent {
  return {
    id, controller, owner: controller, tapped: false, counters: {}, ...extra,
    card: { id: `${id}_card`, name: id, type_line: typeLine, colors, mana_cost: '{2}', oracle_text: '' },
  } as unknown as BattlefieldPermanent;
}

function board(): GameState {
  return {
    players: [{ id: p1, name: 'P1', life: 40 }, { id: p2, name: 'P2', life: 40 }],
    life: { [p1]: 40, [p2]: 40 },
    battlefield: [
      permanent('giant', p2, 'Creature — Giant', ['R'], { basePower: 3, baseToughness: 3 }),
      permanent('wurm', p2, 'Creature — Wurm', ['G'], { basePower: 6, baseToughness: 4 }),
      permanent('walker', p2, 'Legendary Planeswalker — Sweep', ['U'], { counters: { loyalty: 5 } }),
      permanent('orb', p2, 'Artifact', ['U']),
    ],
    stack: [],
  } as unknown as GameState;
}

function ctx(xValue: number, chosenObjectIds: readonly string[]): OracleIRExecutionContext {
  return buildOracleIRExecutionContext({
    controllerId: p1,
    sourceName: 'Meteor Swarm',
    sourceId: 'meteor_spell',
    sourceObjectType: 'spell',
    xValue,
    selectorContext: { chosenObjectIds },
  });
}

function stepsFor(text: string) {
  return (parseOracleTextToIR(text, 'Meteor Swarm').abilities || []).flatMap((ability) => ability.steps || []);
}

function find(state: GameState, id: string): Record<string, unknown> | undefined {
  return (state.battlefield || []).find((perm) => perm.id === id) as unknown as Record<string, unknown> | undefined;
}

function damageOf(state: GameState, id: string): number {
  const perm = find(state, id);
  return Number(perm?.damageMarked ?? perm?.damage ?? 0);
}

function loyaltyOf(state: GameState, id: string): number {
  const counters = (find(state, id)?.counters || {}) as Record<string, number>;
  return Number(counters.loyalty ?? 0);
}

describe('divided damage among "X target ..." (Meteor Swarm)', () => {
  it('X = 1: the single planeswalker target takes all 8 damage', () => {
    const result = applyOracleIRStepsToGameState(board(), stepsFor(METEOR), ctx(1, ['walker']));
    expect(result.skippedSteps).toEqual([]);
    const walkerGone = !find(result.state, 'walker');
    expect(walkerGone || loyaltyOf(result.state, 'walker') <= 0).toBe(true);
    expect(damageOf(result.state, 'giant')).toBe(0);
  });

  it('X = 2: splits 8 damage between a creature and a creature, untargeted ones untouched', () => {
    const result = applyOracleIRStepsToGameState(board(), stepsFor(METEOR), ctx(2, ['giant', 'wurm']));
    expect(result.skippedSteps).toEqual([]);
    expect(damageOf(result.state, 'giant')).toBe(4);
    expect(damageOf(result.state, 'wurm')).toBe(4);
    expect(loyaltyOf(result.state, 'walker')).toBe(5);
  });

  it.each([true, false])('does not redistribute an illegal position (explicit split: %s)', explicit => {
    const result = applyOracleIRStepsToGameState(board(), stepsFor(METEOR), {
      ...ctx(2, ['wurm']),
      resolutionInputs: {
        frameId: 'cast', slots: [{ kind: 'target', status: 'bound', stepIndex: 0, group: 'targets', ids: ['gone', 'wurm'] }],
        targets: [
          { id: 'gone', group: 'targets', share: explicit ? 7 : undefined },
          { id: 'wurm', group: 'targets', share: explicit ? 1 : undefined },
        ],
      },
    });
    expect(result.skippedSteps).toEqual([]);
    expect(damageOf(result.state, 'wurm')).toBe(explicit ? 1 : 4);
  });
});

describe('loose bound target colour pairs', () => {
  it('"target blue or black noncreature permanent" keeps the noun phrase on both colours', () => {
    const state = board();
    const bind = (id: string) => resolveLooseBoundTargetPermanents(state.battlefield || [], 'target blue or black noncreature permanent', ctx(0, [id]));
    expect(bind('orb')?.map((perm) => perm.id)).toEqual(['orb']);
    // Red creature: neither blue nor a noncreature permanent.
    expect(bind('giant')).toBeNull();
  });
});
