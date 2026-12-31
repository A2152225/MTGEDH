// Sequential "choose a permanent, then each other player chooses ..." prompts for
// oracleIRChoosePermanentKeeper. Each chooser answers a TARGET_SELECTION; the answer is written
// onto the parked step and the rest of the resolution continues.
// Public: queueKeeperChoicePromptFromOracleIRResult, applyKeeperChoiceFromResolution.
import type { PlayerID } from '../../../../../shared/src/index.js';
import type { OracleEffectStep } from '../../../../../rules-engine/src/oracleIR.js';
import type { OracleIRExecutionResult } from '../../../../../rules-engine/src/oracleIRExecutor.js';
import { answerKeeperChoice } from '../../../../../rules-engine/src/oracleIRChoosePermanentKeeper.js';
import type { GameContext } from '../../context.js';
import { ResolutionQueueManager, ResolutionStepType } from '../../resolution/index.js';

export function queueKeeperChoicePromptFromOracleIRResult(
  gameId: string,
  state: any,
  result: OracleIRExecutionResult,
  params: { controller: PlayerID; sourceName: string; sourceId?: string },
): boolean {
  const parked: any = (result.skippedSteps || []).find((step: any) => step?.keeperPending);
  if (!parked) return false;
  const pending = parked.keeperPending;
  const wanted = new Set<string>(pending.options);
  const chooser = String(pending.chooser);
  ResolutionQueueManager.addStep(gameId, {
    type: ResolutionStepType.TARGET_SELECTION,
    playerId: chooser as PlayerID,
    mandatory: !pending.optional,
    sourceId: params.sourceId,
    sourceName: params.sourceName,
    description: params.sourceName + ': choose ' + (pending.optional ? 'up to one ' : 'a ') + pending.kind + ' to keep. The rest will be destroyed.',
    validTargets: ((state?.battlefield || []) as any[]).filter((perm) => wanted.has(String(perm?.id))).map((perm) => ({
      id: String(perm.id),
      name: String(perm.card?.name || perm.id),
      label: String(perm.card?.name || perm.id),
      description: String(perm.card?.type_line || 'permanent'),
      type: 'permanent',
      controller: String(perm.controller || ''),
      isOpponent: String(perm.controller || '') !== chooser,
      imageUrl: perm.card?.image_uris?.small || perm.card?.image_uris?.normal,
    })),
    targetTypes: ['permanent'],
    minTargets: pending.optional ? 0 : 1,
    maxTargets: 1,
    targetDescription: pending.kind,
    oracleIrKeeperChoice: true,
    oracleIrAnsweredGapRaws: [String(parked.raw || '')],
    oracleIrChoiceStepJson: JSON.stringify([parked]),
    oracleIrControllerId: params.controller,
    oracleIrSourceId: params.sourceId,
    oracleIrSourceName: params.sourceName,
  } as any);
  return true;
}

/** undefined when the step is not a keeper choice. */
export function applyKeeperChoiceFromResolution(
  ctx: GameContext,
  step: any,
  ids: readonly string[],
  resume: (ctx: GameContext, params: any) => OracleIRExecutionResult | null,
): OracleIRExecutionResult | null | undefined {
  if (step?.oracleIrKeeperChoice !== true) return undefined;
  let parked: any = null;
  try { parked = JSON.parse(String(step.oracleIrChoiceStepJson || '[]'))[0]; } catch { parked = null; }
  const answered: any = answerKeeperChoice(parked, String(ids[0] || ''));
  if (!answered) return null;
  const rest: OracleEffectStep[] = answered.keeperPlan.rest || [];
  return resume(ctx, {
    controller: String(step.oracleIrControllerId || step.playerId) as PlayerID,
    sourceId: String(step.oracleIrSourceId || '').trim() || undefined,
    sourceName: String(step.oracleIrSourceName || '').trim() || undefined,
    steps: [answered, ...rest],
  });
}
