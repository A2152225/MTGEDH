// Effect Programs run each Oracle clause in its own executor call, so pronoun riders after
// "If you do, return a ... card from your graveyard to the battlefield." lost the permanent that
// entered. Carry that permanent across commands and bind the riders to it.
// Public: prepareProgramEntryRider, bindProgramEntry.
import type { GameState } from '../../../shared/src';
import type { EffectProgramCommandStep, EffectProgramRuntime } from '../effectProgram';
import type { OracleEffectStep } from '../oracleIR';
import type { OracleIRExecutionContext } from '../oracleIRExecutionTypes';
import { asEntryRider, isEntryRider, isGraveyardEntry } from '../oracleIRConditionalEntryRiders';

const KEY = 'oracleIR:conditionalEntry';
type Runtime = EffectProgramRuntime<GameState>;
const boardIds = (state: GameState) => ((state.battlefield || []) as any[]).map((p) => String(p?.id || ''));
const oracleStep = (step: any): any => (step?.kind === 'command' && step.command?.kind === 'oracle_ir_step' ? step.command.step : undefined);

/** The move command is the last instruction of a top-level conditional with no else branch. */
function isConditionalEntry(runtime: Runtime, cursor: number): boolean {
  const steps = runtime.program.steps as readonly any[];
  const step = steps[cursor];
  if (!isGraveyardEntry(oracleStep(step)) || step.clause?.branchPath?.length !== 1) return false;
  const base = String(step.id).match(/^(.*):then-\d+/)?.[1];
  if (!base) return false;
  const condition = steps.find((s) => s.id === base + ':condition');
  const exit = condition?.onFalse?.stepId;
  return Boolean(exit) && !String(exit).startsWith(base + ':else-');
}

/** undefined: not linked. 'skip': nothing entered, so the rider has no subject. */
export function prepareProgramEntryRider(
  runtime: Runtime, step: OracleEffectStep, ctx: OracleIRExecutionContext,
): { step: OracleEffectStep; ctx: OracleIRExecutionContext } | 'skip' | undefined {
  if (!isEntryRider(step) || runtime.program.steps[runtime.cursor]?.clause?.branchPath?.length) return undefined;
  const steps = runtime.program.steps as readonly any[];
  for (let i = runtime.cursor - 1; i >= 0; i -= 1) {
    const prior = steps[i];
    if (prior.kind === 'note') continue;
    if (prior.kind !== 'command') return undefined;
    if (isEntryRider(oracleStep(prior)) && !prior.clause?.branchPath?.length) continue;
    if (!isConditionalEntry(runtime, i)) return undefined;
    const link = runtime.bindings[KEY] as { id: string; entered: string[] } | undefined;
    const entered = link?.id === prior.id ? link.entered : [];
    if (entered.length === 0) return 'skip';
    if (entered.length !== 1) return undefined;
    return { step: asEntryRider(step), ctx: { ...ctx, lastMovedBattlefieldPermanentIds: [...entered] } };
  }
  return undefined;
}

export function bindProgramEntry(runtime: Runtime, step: EffectProgramCommandStep, before: GameState, after: GameState): Record<string, unknown> {
  if (!isConditionalEntry(runtime, runtime.cursor)) return {};
  const old = new Set(boardIds(before));
  return { [KEY]: { id: step.id, entered: boardIds(after).filter((id) => !old.has(id)) } };
}
