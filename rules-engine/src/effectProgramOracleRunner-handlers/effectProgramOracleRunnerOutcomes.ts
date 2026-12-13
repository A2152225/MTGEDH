// Origin: effectProgramOracleRunner. Project committed command outputs into an
// IR block (withProgramOutcomes) and publish only this command (bindProgramOutcome).
import type { GameState } from '../../../shared/src';
import type { EffectProgramRuntime } from '../effectProgram';
import type { OracleEffectStep } from '../oracleIR';
import type { OracleIRExecutionContext, OracleIRExecutionResult } from '../oracleIRExecutionTypes';
import type { OracleIRScalarOutcome, RuntimeObjectSnapshot } from '../oracleIRTransitionTypes';

export const PROGRAM_OUTCOMES = 'oracleIR:committedOutcomes';
type Runtime = EffectProgramRuntime<GameState>;
interface CommandOutcome {
  readonly cursor: number;
  readonly kind: OracleEffectStep['kind'];
  readonly subjects?: readonly RuntimeObjectSnapshot[];
  readonly scalar?: OracleIRScalarOutcome;
}

function outcomes(runtime: Runtime): readonly CommandOutcome[] {
  const frame = runtime.bindings[PROGRAM_OUTCOMES] as {
    programId: string; entries: readonly CommandOutcome[];
  } | undefined;
  return frame?.programId === runtime.program.id ? frame.entries : [];
}

// Choices, guards and notes consume cursors, not Oracle ordinals. A branch
// starts at the wrapper's index, just as in a recursive direct IR invocation.
function address(runtime: Runtime, cursor: number) {
  const clause = runtime.program.steps[cursor]?.clause;
  return [clause?.clauseIndex ?? cursor, ...(clause?.branchPath ?? [])];
}

export function withProgramOutcomes(ctx: OracleIRExecutionContext, runtime: Runtime): OracleIRExecutionContext {
  const path = address(runtime, runtime.cursor);
  const base = ctx.currentStepIndex ?? 0;
  const stepLedger = new Map(ctx.stepLedger);
  const appliedStepKinds = new Map(ctx.appliedStepKinds);
  const scalarOutcomes = { ...ctx.scalarOutcomes };
  for (const entry of outcomes(runtime)) {
    if (entry.cursor >= runtime.cursor) continue;
    const prior = address(runtime, entry.cursor);
    const depth = prior.length - 1;
    if (depth >= path.length || prior[depth] >= path[depth]
      || prior.slice(0, depth).some((ordinal, i) => ordinal !== path[i])) continue;
    const index = prior.reduce((a, b) => a + b, base);
    appliedStepKinds.set(index, entry.kind);
    if (entry.subjects) stepLedger.set(index, entry.subjects);
    if (entry.scalar) scalarOutcomes[index] = entry.scalar;
  }
  return { ...ctx, stepLedger, appliedStepKinds, scalarOutcomes,
    currentStepIndex: path.reduce((a, b) => a + b, base) };
}

/** Explicit indices in independently compiled children are local to that block. */
export function programAntecedent(runtime: Runtime, index?: number) {
  if (index === undefined) return;
  const path = address(runtime, runtime.cursor);
  // A reference from the first child (or beyond the preceding siblings)
  // can only point into the enclosing block, e.g. a compiled filter arm.
  if (path.length === 1 || index >= path[path.length - 1]) return index;
  return path.slice(0, -1).reduce((a, b) => a + b, index);
}

export function bindProgramOutcome(
  runtime: Runtime, ctx: OracleIRExecutionContext, step: OracleEffectStep, result: OracleIRExecutionResult,
): Record<string, unknown> {
  const index = ctx.currentStepIndex ?? 0;
  const subjects = ctx.stepLedger?.get(index);
  const scalar = result.scalarOutcomes?.[index];
  const previous = outcomes(runtime);
  const entries = previous.filter(entry => entry.cursor < runtime.cursor);
  if ((subjects || scalar) && result.appliedSteps.some(applied => applied.kind === step.kind)) {
    entries.push({ cursor: runtime.cursor, kind: step.kind, subjects, scalar });
  } else if (entries.length === previous.length) return {};
  return { [PROGRAM_OUTCOMES]: { programId: runtime.program.id, entries } };
}
