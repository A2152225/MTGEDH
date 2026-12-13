import type { GameState } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR.js';
import type {
  OracleIRExecutionContext,
  OracleIRExecutionOptions,
  OracleIRExecutionResult,
} from './oracleIRExecutionTypes.js';
import { collectBoundBattlefieldIds } from './oracleIRExecutorBattlefieldBoundIds.js';
import type { OracleIRReplayMutation } from './oracleIRReplayMutations.js';

export type ChooseModeNestedApply = (
  state: GameState,
  steps: readonly OracleEffectStep[],
  ctx: OracleIRExecutionContext,
  options?: OracleIRExecutionOptions,
) => OracleIRExecutionResult;

function trimPlayerId(value: unknown): string {
  return String(value || '').trim();
}

function resolveApnapPlayerIds(state: GameState, fallbackControllerId: string): string[] {
  const players = (state.players || [])
    .map((player: any) => trimPlayerId(player?.id))
    .filter(Boolean);
  const turnOrder = (
    Array.isArray((state as any).turnOrder) && (state as any).turnOrder.length > 0
      ? (state as any).turnOrder
      : players
  )
    .map((id: unknown) => trimPlayerId(id))
    .filter(Boolean);
  if (turnOrder.length === 0) {
    const fallback = trimPlayerId(fallbackControllerId);
    return fallback ? [fallback] : [];
  }
  const activeIndexRaw = Number((state as any).activePlayerIndex);
  const fallbackIndex = turnOrder.indexOf(trimPlayerId(fallbackControllerId));
  const start =
    Number.isFinite(activeIndexRaw) && activeIndexRaw >= 0 && activeIndexRaw < turnOrder.length
      ? Math.floor(activeIndexRaw)
      : fallbackIndex >= 0
        ? fallbackIndex
        : 0;
  return [...turnOrder.slice(start), ...turnOrder.slice(0, start)];
}


export type ChooseModePerTargetApplyResult = {
  readonly state: GameState;
  readonly log: string[];
  readonly appliedSteps: OracleEffectStep[];
  readonly skippedSteps: OracleEffectStep[];
  readonly automationGaps: OracleIRExecutionResult['automationGaps'];
  readonly pendingOptionalSteps: OracleEffectStep[];
  /** Replay mutations the nested mode steps produced; the caller must absorb them or a reload loses the effect. */
  readonly replayMutations: OracleIRReplayMutation[];
};

function controllerOfPermanent(state: GameState, permanentId: string): string {
  const battlefield = Array.isArray((state as any)?.battlefield) ? (state as any).battlefield : [];
  const permanent = battlefield.find((entry: any) => String(entry?.id || '').trim() === permanentId);
  return String(permanent?.controller || permanent?.card?.controller || '').trim();
}

export function sortBoundIdsInApnapOrder(
  state: GameState,
  ids: readonly string[],
  fallbackControllerId: string,
): string[] {
  if (ids.length <= 1) return [...ids];
  const order = resolveApnapPlayerIds(state, fallbackControllerId);
  return [...ids].sort((left, right) => {
    const leftRank = order.indexOf(controllerOfPermanent(state, left));
    const rightRank = order.indexOf(controllerOfPermanent(state, right));
    const leftOrder = leftRank >= 0 ? leftRank : order.length;
    const rightOrder = rightRank >= 0 ? rightRank : order.length;
    if (leftOrder !== rightOrder) return leftOrder - rightOrder;
    return ids.indexOf(left) - ids.indexOf(right);
  });
}

export function narrowExecutionContextToPermanent(
  ctx: OracleIRExecutionContext,
  permanentId: string,
): OracleIRExecutionContext {
  const id = String(permanentId || '').trim();
  return {
    ...ctx,
    targetPermanentId: id,
    targetCreatureId: id,
    chosenObjectIds: [id],
    selectorContext: {
      ...(ctx.selectorContext || {}),
      targetPermanentId: id,
      targetCreatureId: id,
      chosenObjectIds: [id],
    },
  } as OracleIRExecutionContext;
}

export function applyChooseModePerTargetBranches(args: {
  readonly state: GameState;
  readonly step: OracleEffectStep;
  readonly ctx: OracleIRExecutionContext;
  readonly options: OracleIRExecutionOptions;
  readonly applyNestedSteps: ChooseModeNestedApply;
  readonly modeById: Map<string, { label: string; steps: readonly OracleEffectStep[] }>;
}): ChooseModePerTargetApplyResult | null {
  const choices = args.options.villainousPerTargetChoices;
  if (!Boolean((args.step as any)?.perTarget) || !choices || Object.keys(choices).length === 0) {
    return null;
  }

  const boundIds = sortBoundIdsInApnapOrder(
    args.state,
    collectBoundBattlefieldIds(args.ctx),
    String(args.ctx.controllerId || ''),
  );
  const targetIds = boundIds.length > 0 ? boundIds : Object.keys(choices);
  let nextState = args.state;
  const log: string[] = [
    `Resolved per-target choose_mode for ${targetIds.length} creature(s)`,
  ];
  const appliedSteps: OracleEffectStep[] = [args.step];
  const skippedSteps: OracleEffectStep[] = [];
  const automationGaps: OracleIRExecutionResult['automationGaps'][number][] = [];
  const pendingOptionalSteps: OracleEffectStep[] = [];
  const replayMutations: OracleIRReplayMutation[] = [];

  for (const targetId of targetIds) {
    const modeId = String(choices[targetId] || '').trim();
    const mode = modeId ? args.modeById.get(modeId) : undefined;
    if (!mode) {
      log.push(`Missing per-target mode for ${targetId}`);
      continue;
    }
    const modeResult = args.applyNestedSteps(
      nextState,
      mode.steps,
      narrowExecutionContextToPermanent(args.ctx, targetId),
      { ...args.options, selectedModeIds: undefined, villainousPerTargetChoices: undefined },
    );
    nextState = modeResult.state;
    log.push(`Resolved mode "${mode.label}" for ${targetId}`);
    log.push(...modeResult.log);
    appliedSteps.push(...modeResult.appliedSteps);
    skippedSteps.push(...modeResult.skippedSteps);
    automationGaps.push(...modeResult.automationGaps);
    pendingOptionalSteps.push(...modeResult.pendingOptionalSteps);
    replayMutations.push(...(modeResult.replayMutations || []));
  }

  return {
    state: nextState,
    log,
    appliedSteps,
    skippedSteps,
    automationGaps,
    pendingOptionalSteps,
    replayMutations,
  };
}
