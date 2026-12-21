// server/src/state/modules/oracleIrServerZoneSync-handlers/oracleIrServerExileFromHandDifferencePrompts.ts
// "If its controller has more than four cards in hand, they exile cards from their hand equal to the
// difference." (Isildur's Fateful Strike). The executor asks that player to choose the cards
// (player_choice_required); without a queued prompt the mandatory exile was dropped and the spell's
// all-or-nothing check failed. Queue an OPTION_CHOICE for the affected player; the answer resumes the IR
// exile step with the chosen hand cards.
// Public entry: queueExileFromHandDifferencePromptsFromOracleIRResult.

import type { PlayerID } from '../../../../../shared/src/index.js';
import type {
  OracleIRExecutionContext,
  OracleIRExecutionResult,
} from '../../../../../rules-engine/src/oracleIRExecutor.js';
import type { GameContext } from '../../context.js';
import { ResolutionQueueManager, ResolutionStepType } from '../../resolution/index.js';
import { attachOracleIrResumeMetadata, findSkippedOracleStep, isOracleIrPlayerChoiceGap } from '../oracleIrServerPromptResumeUtils.js';

const HAND_DIFFERENCE = /^if its controller has more than \w+ cards in hand, (?:they|that player) exiles? cards from their hand equal to the difference\.?$/i;

function readHand(state: any, playerId: string): any[] {
  const zoneHand = state?.zones?.[playerId]?.hand;
  const player = (Array.isArray(state?.players) ? state.players : [])
    .find((entry: any) => String(entry?.id || '') === playerId);
  const playerHand = player?.hand;
  if (Array.isArray(zoneHand) && zoneHand.length >= (Array.isArray(playerHand) ? playerHand.length : 0)) return zoneHand;
  return Array.isArray(playerHand) ? playerHand : [];
}

export function queueExileFromHandDifferencePromptsFromOracleIRResult(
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
  const sourceName = String(params.sourceName || 'Spell').trim() || 'Spell';
  const sourceId = String(params.sourceId || '').trim() || undefined;

  for (const gap of result.automationGaps || []) {
    if (!isOracleIrPlayerChoiceGap(gap)) continue;
    if (String(gap.stepKind || '') !== 'exile') continue;
    const step = findSkippedOracleStep(result, gap);
    if (!step || step.kind !== 'exile') continue;
    const raw = String((step as any).raw || '').replace(/\u2019/g, "'").replace(/\s+/g, ' ').trim();
    if (!HAND_DIFFERENCE.test(raw)) continue;
    const chooser = String((gap as any)?.metadata?.exileHandPlayerId || '').trim();
    const count = Math.max(0, Math.floor(Number((gap as any)?.metadata?.exileHandCount) || 0));
    if (!chooser || count <= 0) continue;
    if ((ResolutionQueueManager.getQueue(gameId).steps as any[]).some((s) => s.status !== 'completed'
      && String(s?.oracleIrExileHandDifferenceRaw || '') === raw)) continue;
    const options = readHand(state, chooser).map((card: any) => ({
      id: String(card?.id || ''),
      label: String(card?.name || 'Card'),
      description: String(card?.type_line || ''),
    })).filter((option) => Boolean(option.id));
    if (options.length <= count) continue;

    ResolutionQueueManager.addStep(gameId, attachOracleIrResumeMetadata({
      type: ResolutionStepType.OPTION_CHOICE,
      playerId: chooser as PlayerID,
      description: sourceName + ': Exile ' + count + ' card' + (count === 1 ? '' : 's') + ' from your hand.',
      mandatory: true,
      sourceId,
      sourceName,
      options,
      minSelections: count,
      maxSelections: count,
      oracleIrChoiceStepJson: JSON.stringify([step]),
      oracleIrControllerId: params.controller,
      oracleIrSourceId: sourceId,
      oracleIrSourceName: sourceName,
      oracleIrExileHandDifferenceRaw: raw,
    } as Record<string, unknown>, result, { ...params, sourceName, sourceId }) as any);
    return;
  }
}
