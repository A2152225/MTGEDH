import type { BattlefieldPermanent, GameState, PlayerID } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import { applyGoadToCreatures, resolveGoadTargetCreatureIds } from './oracleIRExecutorCreatureStepUtils';

type StepApplyResult = {
  readonly applied: true;
  readonly state: GameState;
  readonly log: readonly string[];
  readonly lastGoadedCreatures: readonly BattlefieldPermanent[];
};

type StepSkipResult = {
  readonly applied: false;
  readonly message: string;
  readonly reason: 'no_deterministic_target' | 'failed_to_apply';
};

export type GoadStepHandlerResult = StepApplyResult | StepSkipResult;

export function applyGoadStep(
  state: GameState,
  step: Extract<OracleEffectStep, { kind: 'goad' }>,
  ctx: OracleIRExecutionContext,
  controllerId: PlayerID
): GoadStepHandlerResult {
  const targetText = String((step.target as any)?.text || '').trim().toLowerCase();
  const isChosenCreaturesTarget = /^the chosen creatures?$/i.test(targetText);
  let targetCreatureIds: string[];
  if (isChosenCreaturesTarget) {
    const rawChosen = [
      ...(Array.isArray(ctx.selectorContext?.chosenObjectIds) ? ctx.selectorContext.chosenObjectIds : []),
      ...(Array.isArray(ctx.lastAntecedentBattlefieldPermanentIds) ? ctx.lastAntecedentBattlefieldPermanentIds : []),
      ...(Array.isArray(ctx.lastMovedBattlefieldPermanentIds) ? ctx.lastMovedBattlefieldPermanentIds : []),
    ]
      .map((id) => String(id || '').trim())
      .filter(Boolean);
    const bfIds = new Set(((state.battlefield || []) as any[]).map((p) => String(p?.id || '').trim()).filter(Boolean));
    targetCreatureIds = [...new Set(rawChosen.filter((id) => bfIds.has(id)))];
    if (targetCreatureIds.length === 0) {
      targetCreatureIds = resolveGoadTargetCreatureIds(state, step.target, ctx);
    }
  } else {
    targetCreatureIds = resolveGoadTargetCreatureIds(state, step.target, ctx);
  }
  if (targetCreatureIds.length === 0) {
    if (isChosenCreaturesTarget) {
      return { applied: true, state, log: ['No chosen creatures to goad'], lastGoadedCreatures: [] };
    }
    return {
      applied: false,
      message: `Skipped goad (no deterministic creature targets): ${step.raw}`,
      reason: 'no_deterministic_target',
    };
  }

  const duration = step.duration === 'rest_of_game' ? 'rest_of_game' as const : 'until_your_next_turn' as const;
  const nextState = applyGoadToCreatures(state, targetCreatureIds, controllerId, duration);
  if (!nextState) {
    return {
      applied: false,
      message: `Skipped goad (failed to apply): ${step.raw}`,
      reason: 'failed_to_apply',
    };
  }

  const goadedSet = new Set(targetCreatureIds);
  const lastGoadedCreatures = (((nextState as any).battlefield || []) as BattlefieldPermanent[]).filter(permanent =>
    goadedSet.has(String((permanent as any)?.id || '').trim())
  );

  return {
    applied: true,
    state: nextState,
    log: [`Goaded ${targetCreatureIds.length} creature(s)`],
    lastGoadedCreatures,
  };
}
