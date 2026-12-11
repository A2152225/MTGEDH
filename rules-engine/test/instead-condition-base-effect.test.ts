import { describe, expect, it } from 'vitest';

import type { GameState, PlayerID } from '../../shared/src';
import { applyOracleIRStepsToGameState, buildOracleIRExecutionContext } from '../src/oracleIRExecutor.js';
import { collectOracleEffectSteps } from '../../server/src/state/modules/trigger-runtime-wiring.js';

const p1 = 'p1' as PlayerID;

function board(extra: Partial<GameState> = {}): GameState {
  return {
    id: 'instead-base',
    turnNumber: 1,
    players: [{ id: p1, life: 40, hand: [], graveyard: [], exile: [] }],
    battlefield: [
      { id: 'bear', controller: p1, card: { name: 'Grizzly Bears', type_line: 'Creature — Bear', power: '2', toughness: '2' } },
    ],
    stack: [],
    ...extra,
  } as unknown as GameState;
}

function run(oracle: string, name: string, extra: Partial<GameState> = {}) {
  const steps = collectOracleEffectSteps(oracle, name);
  return applyOracleIRStepsToGameState(
    board(extra),
    steps,
    buildOracleIRExecutionContext({ controllerId: p1, sourceName: name }, { targetCreatureId: 'bear' }),
  );
}

function bear(result: { state: GameState }): any {
  return (result.state.battlefield || []).find((permanent) => permanent.id === 'bear');
}

function pt(permanent: any): { power: number; toughness: number } {
  const modifiers = Array.isArray(permanent?.modifiers) ? permanent.modifiers : [];
  return modifiers
    .filter((entry: any) => entry?.type === 'powerToughness')
    .reduce(
      (sum: { power: number; toughness: number }, entry: any) => ({
        power: sum.power + Number(entry.power || 0),
        toughness: sum.toughness + Number(entry.toughness || 0),
      }),
      { power: 0, toughness: 0 },
    );
}

describe('an instead-clause replaces the base effect', () => {
  const galvanize = "Galvanize deals 3 damage to target creature. If you've drawn two or more cards this turn, Galvanize deals 5 damage to that creature instead.";
  const olivia = "Target creature gets -2/-2 until end of turn. If it's night, that creature gets -13/-13 until end of turn instead.";

  it('deals the base 3 when fewer than two cards were drawn, and 5 when two were drawn', () => {
    const quiet = run(galvanize, 'Galvanize');
    expect((quiet.automationGaps || []).map((gap) => gap.reasonCode)).toEqual([]);
    const marked = Number(bear(quiet)?.damage ?? bear(quiet)?.markedDamage ?? bear(quiet)?.damageMarked ?? 0);
    expect(marked).toBe(3);

    const drawn = run(galvanize, 'Galvanize', { cardsDrawnThisTurn: { [p1]: 2 } } as Partial<GameState>);
    expect((drawn.automationGaps || []).map((gap) => gap.reasonCode)).toEqual([]);
    const markedDrawn = Number(bear(drawn)?.damage ?? bear(drawn)?.markedDamage ?? bear(drawn)?.damageMarked ?? 0);
    expect(markedDrawn).toBe(5);
  });

  it('applies -2/-2 when it is not night, and only -13/-13 when it is night', () => {
    const day = run(olivia, "Olivia's Midnight Ambush");
    expect((day.automationGaps || []).map((gap) => gap.reasonCode)).toEqual([]);
    expect(pt(bear(day))).toEqual({ power: -2, toughness: -2 });

    const night = run(olivia, "Olivia's Midnight Ambush", { dayNight: 'night' } as Partial<GameState>);
    expect((night.automationGaps || []).map((gap) => gap.reasonCode)).toEqual([]);
    expect(pt(bear(night))).toEqual({ power: -13, toughness: -13 });
  });
});
