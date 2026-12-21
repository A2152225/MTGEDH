// Extracted from oracleIRExecutorMainLoopCoinDieDrawSteps.ts.
// Cluster: apply a roll_die step, including "roll N dS and choose one result".
// Public entry: applyRollDieOracleStep.

import { applyDieRollAdvantage, countDieRollAdvantage } from './dieRollAdvantage';
import { sumManaValueOfReferencedCards } from './oracleIRExecutorReferencedCardsManaValue';
import { performDieRoll, performMultipleDieRolls } from './dieRoll';
import type { GameState, PlayerID } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import type { MainLoopSkipOptions } from './oracleIRExecutorMainLoopStepTypes';
import { applyEachPlayerRollDieStep } from './oracleIRExecutorEachPlayerDieRollAndHighestResult';

export type ApplyRollDieOracleStepResult = {
  readonly state: GameState;
  readonly log: string[];
  readonly applied: boolean;
  readonly reason?: string;
  readonly message?: string;
  readonly options?: MainLoopSkipOptions;
};

function readForcedDieResults(ctx: OracleIRExecutionContext | undefined): number[] {
  const raw = (ctx as any)?.dieRollResults
    ?? (ctx as any)?.selectorContext?.dieRollResults;
  if (!Array.isArray(raw)) return [];
  return raw.map((value) => Number(value)).filter((value) => Number.isFinite(value));
}

function resolveChosenDieIndex(results: readonly number[], ctx: OracleIRExecutionContext | undefined): number | null {
  if (results.length === 0) return null;
  if (results.every((value) => value === results[0])) return 0;
  const fromIndex = Number(
    (ctx as any)?.chosenDieRollIndex ?? (ctx as any)?.selectorContext?.chosenDieRollIndex,
  );
  if (Number.isInteger(fromIndex) && fromIndex >= 0 && fromIndex < results.length) {
    return fromIndex;
  }
  const fromValue = Number(
    (ctx as any)?.chosenDieResult ?? (ctx as any)?.selectorContext?.chosenDieResult,
  );
  if (Number.isFinite(fromValue)) {
    const match = results.findIndex((value) => value === fromValue);
    if (match >= 0) return match;
  }
  return null;
}

function stampDieRollRecord(
  state: GameState,
  playerId: PlayerID,
  record: {
    sides: number;
    count: number;
    result: number;
    results: number[];
    otherResult?: number;
    timestamp: number;
  },
): GameState {
  const next: any = state as any;
  next.lastDieRoll = { playerId, ...record };
  next.lastDieRollByPlayer = next.lastDieRollByPlayer || {};
  next.lastDieRollByPlayer[playerId] = { ...record };
  next.dieRollsThisTurn = next.dieRollsThisTurn || {};
  next.dieRollsThisTurn[playerId] = Array.isArray(next.dieRollsThisTurn[playerId])
    ? [...next.dieRollsThisTurn[playerId], record]
    : [record];
  if ('pendingChooseDieResult' in next) delete next.pendingChooseDieResult;
  return next as GameState;
}

export function applyRollDieOracleStep(
  state: GameState,
  step: Extract<OracleEffectStep, { kind: 'roll_die' }>,
  controllerId: PlayerID | undefined,
  ctx: OracleIRExecutionContext,
): ApplyRollDieOracleStepResult {
  const eachPlayerRoll = applyEachPlayerRollDieStep(state, step, controllerId, ctx);
  if (eachPlayerRoll) return eachPlayerRoll;
  const players = step.who.kind === 'you' && controllerId ? [controllerId] : [];
  if (players.length !== 1) {
    return {
      state,
      log: [],
      applied: false,
      reason: 'unsupported_player_selector',
      message: `Skipped roll die step (unsupported player selector): ${step.raw}`,
      options: { classification: 'ambiguous' },
    };
  }

  const playerId = players[0];
  const count = Math.max(1, Math.trunc(Number(step.count ?? 1)) || 1);
  const sides = Number(step.sides);
  const forcedList = readForcedDieResults(ctx);
  const forcedSingle = Number((ctx as any).dieRollResult);
  const hasForcedList = forcedList.length >= count;
  const hasForcedSingle = count === 1 && Number.isFinite(forcedSingle) && forcedSingle >= 1 && forcedSingle <= sides;
  const rolls =
    hasForcedList
      ? forcedList.slice(0, count).map((result) => ({ result }))
      : hasForcedSingle
        ? [{ result: forcedSingle }]
        : count === 1
          ? [performDieRoll(playerId, sides)]
          : [...performMultipleDieRolls(playerId, sides, count)];
  const baseResults = rolls.map((roll) => Number((roll as any).result)).filter((result) => Number.isFinite(result));
  const dieAdvantage = !hasForcedList && !hasForcedSingle && rolls.length === 1
    ? countDieRollAdvantage(state, playerId)
    : 0;
  const results = dieAdvantage > 0
    ? applyDieRollAdvantage(baseResults, dieAdvantage, () => Number((performDieRoll(playerId, sides) as any).result)).kept
    : baseResults;
  const total = results.reduce((sum, result) => sum + result, 0);
  const chooseOne = (step as any).chooseOneResult === true;
  const timestamp = Date.now();

  if (chooseOne) {
    const chosenIndex = resolveChosenDieIndex(results, ctx);
    if (chosenIndex === null) {
      const next: any = { ...(state as any) };
      next.pendingChooseDieResult = {
        playerId,
        sides,
        count,
        results,
        raw: step.raw,
        sourceName: ctx.sourceName,
        timestamp,
      };
      return {
        state: next as GameState,
        log: [`[oracle-ir] ${playerId} rolled ${count}d${sides}: ${results.join(', ')} (choose one result)`],
        applied: false,
        reason: 'player_choice_required',
        message: `Skipped roll die step (requires choosing one result): ${step.raw}`,
        options: {
          classification: 'player_choice',
          metadata: { sides, count, chooseOneResult: true },
        },
      };
    }
    const displayedResult = results[chosenIndex] ?? 0;
    const otherResult = results.length === 2 ? results[1 - chosenIndex] : undefined;
    const record = {
      sides,
      count,
      result: displayedResult,
      results,
      ...(otherResult !== undefined ? { otherResult } : {}),
      timestamp,
    };
    return {
      state: stampDieRollRecord({ ...(state as any) } as GameState, playerId, record),
      log: [
        `[oracle-ir] ${playerId} rolled ${count}d${sides}: ${results.join(', ')} (chose ${displayedResult}`
        + (otherResult !== undefined ? `, other ${otherResult}` : '')
        + ')',
      ],
      applied: true,
    };
  }

  const addedManaValue = (step as { addTotalManaValueOfChosenCards?: boolean }).addTotalManaValueOfChosenCards
    ? (sumManaValueOfReferencedCards(state, ctx) ?? 0)
    : 0;
  const naturalResult = count === 1 ? (results[0] ?? 0) : total;
  const displayedResult = naturalResult + addedManaValue;
  const record = { sides, count, result: displayedResult, results, timestamp };
  return {
    state: stampDieRollRecord({ ...(state as any) } as GameState, playerId, record),
    log: [
      addedManaValue > 0
        ? `[oracle-ir] ${playerId} rolled d${sides}: ${naturalResult} + ${addedManaValue} = ${displayedResult}`
        : count === 1
          ? `[oracle-ir] ${playerId} rolled d${sides}: ${displayedResult}`
          : `[oracle-ir] ${playerId} rolled ${count}d${sides}: ${results.join(', ')} (total ${total})`,
    ],
    applied: true,
  };
}
