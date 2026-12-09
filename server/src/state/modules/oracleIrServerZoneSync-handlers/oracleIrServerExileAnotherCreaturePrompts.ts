// Origin: oracleIrServerHandCardToExilePrompts.ts
// Cluster: singular "exile another creature you control" (Yannik, Scavenging Sentinel).
// The executor halts when more than one other creature is legal. This queues the target
// prompt and replays the exile step plus the steps after it once a creature is chosen.
// Public entry: queueExileAnotherCreatureChoicePromptsFromOracleIRResult.

import type { PlayerID } from '../../../../../shared/src/index.js';
import type { OracleEffectStep } from '../../../../../rules-engine/src/oracleIR.js';
import type {
  OracleIRExecutionContext,
  OracleIRExecutionResult,
} from '../../../../../rules-engine/src/oracleIRExecutor.js';
import { normalizeExileTargetReferenceText } from '../../../../../rules-engine/src/oracleIRExecutorBattlefieldExileZoneHelpers.js';
import { getExecutorTypeLineLower } from '../../../../../rules-engine/src/oracleIRExecutorPermanentUtils.js';
import type { GameContext } from '../../context.js';
import { ResolutionQueueManager, ResolutionStepType } from '../../resolution/index.js';
import { isOracleIrPlayerChoiceGap } from '../oracleIrServerPromptResumeUtils.js';

function isAnotherCreatureExileStep(step: unknown): step is Extract<OracleEffectStep, { kind: 'exile' }> {
  const exileStep = step as Extract<OracleEffectStep, { kind: 'exile' }> | undefined;
  if (!exileStep || exileStep.kind !== 'exile') return false;
  const text = normalizeExileTargetReferenceText(
    String((exileStep.target as { text?: string } | undefined)?.text || exileStep.raw || ''),
  ).toLowerCase();
  return text === 'another creature you control';
}

export function queueExileAnotherCreatureChoicePromptsFromOracleIRResult(
  ctx: GameContext,
  state: any,
  result: OracleIRExecutionResult,
  params: {
    controller: PlayerID;
    sourceName?: string;
    sourceId?: string;
    irCtx: OracleIRExecutionContext;
  },
): void {
  const gameId = String((ctx as any).gameId || '').trim();
  if (!gameId || gameId === 'unknown' || (ctx as any).isReplaying) return;

  const controller = String(params.controller || '').trim();
  const sourceId = String(params.sourceId || '').trim();
  const sourceName = String(params.sourceName || 'Ability').trim() || 'Ability';
  if (!controller) return;

  const candidates = (Array.isArray(state?.battlefield) ? state.battlefield : []).filter((perm: any) => {
    const id = String(perm?.id || '').trim();
    if (!id || (sourceId && id === sourceId)) return false;
    const owner = String(perm?.controller || perm?.controllerId || '').trim();
    if (owner !== controller) return false;
    return /\bcreature\b/.test(getExecutorTypeLineLower(perm));
  });
  if (candidates.length < 2) return;

  const queued = new Set<string>();
  for (const step of result.skippedSteps || []) {
    if (!isAnotherCreatureExileStep(step)) continue;
    const raw = String(step.raw || '').trim();
    const isChoiceGap = (result.automationGaps || []).some((gap) =>
      String(gap.stepKind || '') === 'exile'
      && String(gap.raw || '').trim() === raw
      && isOracleIrPlayerChoiceGap(gap));
    if (!isChoiceGap || queued.has(raw)) continue;
    queued.add(raw);

    const tail = Array.isArray(result.pendingContinuationSteps) ? result.pendingContinuationSteps : [];
    const head = tail[0] as { kind?: string; raw?: string } | undefined;
    const choiceSteps = head && head.kind === 'exile' && String(head.raw || '').trim() === raw
      ? tail
      : [step, ...tail];

    ResolutionQueueManager.addStep(gameId, {
      type: ResolutionStepType.TARGET_SELECTION,
      playerId: controller as PlayerID,
      description: `${sourceName}: Exile another creature you control.`,
      mandatory: true,
      sourceId: sourceId || undefined,
      sourceName,
      validTargets: candidates.map((perm: any) => ({
        id: String(perm.id),
        name: String(perm.name || perm.card?.name || 'Creature'),
        type: 'creature',
        type_line: String(perm.type_line || perm.card?.type_line || 'Creature'),
        card: perm.card || { name: perm.name, type_line: perm.type_line || 'Creature' },
        controller,
      })),
      targetTypes: ['creature'],
      minTargets: 1,
      maxTargets: 1,
      targetDescription: 'another creature you control',
      oracleIrChoiceStepJson: JSON.stringify(choiceSteps),
      oracleIrControllerId: controller,
      oracleIrSourceId: sourceId || undefined,
      oracleIrSourceName: sourceName,
      oracleIrAnsweredGapRaws: [raw],
    } as any);
  }
}
