// Mass gain-control: "gain control of all nonland permanents", "each permanent with a corruption counter on it",
// "all commanders", and "them"/"those creatures" after a mass step (Insurrection) resolve through the shared mass
// selector and change control of each permanent through the single-permanent path (durations, timestamps).
// Public entry: tryApplyMassGainControlStep (used by oracleIRExecutorBattlefieldGainControlSteps.ts).

import type { GameState } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import { resolveMassBattlefieldSelector } from './oracleIRExecutorMassBattlefieldSelectorResolver';

type GainControlStep = Extract<OracleEffectStep, { kind: 'gain_control' }>;
type SingleGainControl = (state: GameState, step: GainControlStep, ctx: OracleIRExecutionContext) => any;

const MASS_WHAT = /^(?:all|each)\s/i;
const ANTECEDENT_WHAT = /^(?:them|those (?:creatures|permanents|artifacts|lands|enchantments))$/i;
const PER_OPPONENT_WHAT = /\bfor which\b|^each of those\b/i;

function antecedentIds(ctx: OracleIRExecutionContext): string[] {
  const ids = [
    ...(Array.isArray(ctx.lastAntecedentBattlefieldPermanentIds) ? ctx.lastAntecedentBattlefieldPermanentIds : []),
    ...(Array.isArray((ctx.selectorContext as any)?.lastAntecedentBattlefieldPermanentIds)
      ? (ctx.selectorContext as any).lastAntecedentBattlefieldPermanentIds
      : []),
  ].map((id: unknown) => String(id || '').trim()).filter(Boolean);
  return Array.from(new Set(ids));
}

export function tryApplyMassGainControlStep(
  state: GameState,
  step: GainControlStep,
  ctx: OracleIRExecutionContext,
  applySingle: SingleGainControl,
): any | null {
  if ((step.what as any)?.kind !== 'raw') return null;
  const whatText = String((step.what as any).text || '').trim().replace(/[.]+$/, '');
  let ids: string[];
  if (MASS_WHAT.test(whatText) && !PER_OPPONENT_WHAT.test(whatText)) {
    const resolved = resolveMassBattlefieldSelector(state, whatText, ctx);
    if (!resolved) return null;
    ids = Array.from(new Set(resolved.map((perm: any) => String(perm?.id || '').trim()).filter(Boolean)));
  } else if (ANTECEDENT_WHAT.test(whatText)) {
    ids = antecedentIds(ctx);
    if (ids.length === 0) return null;
  } else {
    return null;
  }

  if (ids.length === 0) {
    return { applied: true, state, log: [`No permanents to gain control of: ${step.raw}`], lastAntecedentBattlefieldPermanentIds: [] };
  }

  let next = state;
  const log: string[] = [];
  for (const id of ids) {
    const single = applySingle(
      next,
      { ...step, what: { kind: 'raw', text: 'that permanent' } } as GainControlStep,
      {
        ...ctx,
        targetPermanentId: id,
        targetCreatureId: undefined,
        selectorContext: { ...((ctx.selectorContext || {}) as any), targetPermanentId: id, targetCreatureId: undefined },
      } as OracleIRExecutionContext,
    );
    if (single?.applied && single.state) {
      next = single.state;
      log.push(...(Array.isArray(single.log) ? single.log : []));
    }
  }
  return {
    applied: true,
    state: next,
    log: log.length > 0 ? log : [`Gained control of no new permanents: ${step.raw}`],
    lastAntecedentBattlefieldPermanentIds: ids,
  };
}
