// server/src/state/modules/oracleIrServerZoneSync-handlers/oracleIrServerExilePermissionCastPrompts.ts
// Origin parent: oracleIrServerOptionalStepChoicePrompts.ts (queueOptionalStepChoicePromptsFromOracleIRResult).
//
// "You may cast that card without paying its mana cost" (Bring to Light, Planetarium of Wan Shi Tong) /
// "You may cast the exiled card" (Evolving Door) / "You may cast those cards ..." (Jace, Architect of Thought):
// an optional cast-now permission on cards this resolution exiled. The executor stops at the "you may" with
// optional_step_requires_player_choice; this queues the shared cast-from-exile OPTION_CHOICE (castFromExileCardId,
// handled by handleCastFromExilePromptChoice and answered by the AI's free-cast chooser) for each exiled card.
//
// Public entry symbols: queueExilePermissionCastPrompt

import type { PlayerID } from '../../../../../shared/src/index.js';
import type {
  OracleIRExecutionContext,
  OracleIRExecutionResult,
} from '../../../../../rules-engine/src/oracleIRExecutor.js';
import type { GameContext } from '../../context.js';
import { ResolutionQueueManager, ResolutionStepType } from '../../resolution/index.js';
import { appendQueuedResolutionPromptEvent } from '../resolutionPromptEvents.js';
import { attachOracleIrResumeMetadata, findSkippedOracleStep } from '../oracleIrServerPromptResumeUtils.js';

function idOf(value: unknown): string {
  return String((value && typeof value === 'object' ? (value as any).id : value) ?? '').trim();
}

/** Ids of the cards this resolution exiled (or bound), newest information first. */
function exiledCandidateIds(result: OracleIRExecutionResult, irCtx?: OracleIRExecutionContext): string[] {
  const lists: unknown[] = [
    (result as any).lastExiledCards,
    (result as any).lastMovedCards,
    (irCtx as any)?.lastExiledCards,
    (irCtx as any)?.lastMovedCards,
    (irCtx?.selectorContext as any)?.chosenObjectIds,
    (irCtx as any)?.chosenObjectIds,
  ];
  for (const list of lists) {
    const ids = Array.isArray(list) ? list.map(idOf).filter(Boolean) : [];
    if (ids.length > 0) return Array.from(new Set(ids));
  }
  return [];
}

function findExiledCards(state: any, ids: readonly string[]): { card: any; ownerId: string }[] {
  const found: { card: any; ownerId: string }[] = [];
  for (const id of ids) {
    for (const [ownerId, zones] of Object.entries((state?.zones || {}) as Record<string, any>)) {
      const card = (Array.isArray(zones?.exile) ? zones.exile : []).find((entry: any) => idOf(entry) === id);
      if (card) {
        found.push({ card, ownerId });
        break;
      }
    }
  }
  return found;
}

/**
 * Queues the cast-from-exile prompt for an optional during-resolution exile permission gap. Returns true when a
 * prompt was queued (or one for the same step already was).
 */
export function queueExilePermissionCastPrompt(
  ctx: GameContext,
  state: any,
  result: OracleIRExecutionResult,
  gap: any,
  params: { controller: PlayerID; sourceName: string; sourceId?: string; irCtx?: OracleIRExecutionContext },
  queuedKeys: Set<string>,
): boolean {
  const gameId = String((ctx as any).gameId || '').trim();
  const step = findSkippedOracleStep(result, gap) as any;
  if (!gameId || !step || step.kind !== 'grant_exile_permission') return false;
  if (String(step.duration || '') !== 'during_resolution') return false;
  if (String(step.permission || 'cast').toLowerCase() !== 'cast') return false;
  const queueKey = 'grant_exile_permission:' + String(step.raw || '');
  if (queuedKeys.has(queueKey)) return true;

  const cards = findExiledCards(state, exiledCandidateIds(result, params.irCtx))
    .filter(({ card }) => !/\bland\b/i.test(String(card?.type_line || card?.card?.type_line || '')));
  if (cards.length === 0) return false;
  queuedKeys.add(queueKey);

  const free = /without paying (?:its|their) mana costs?/i.test(String(step.raw || ''));
  const first = cards[0]!.card;
  const firstName = String(first?.name || 'that card').trim() || 'that card';
  const queuedStep = ResolutionQueueManager.addStep(gameId, attachOracleIrResumeMetadata({
    type: ResolutionStepType.OPTION_CHOICE,
    playerId: params.controller,
    sourceId: params.sourceId,
    sourceName: params.sourceName,
    description: params.sourceName + ': You may cast ' + firstName + ' from exile' + (free ? ' without paying its mana cost.' : '.'),
    mandatory: false,
    options: [
      { id: 'cast', label: 'Cast ' + firstName },
      { id: 'decline', label: 'Decline' },
    ],
    minSelections: 1,
    maxSelections: 1,
    castFromExileCardId: idOf(first),
    castFromExileCard: first,
    castFromExileDeclineDestination: 'exile',
    castFromExileCastWithoutPayingManaCost: free,
    ...(cards.length > 1
      ? {
          castFromExileQueueCardIds: cards.map(({ card }) => idOf(card)),
          castFromExileQueueCards: cards.map(({ card }) => card),
          castFromExileQueueIndex: 0,
        }
      : {}),
    oracleIrAnsweredGapRaws: [String(step.raw || '').trim()].filter(Boolean),
    oracleIrControllerId: params.controller,
    oracleIrSourceId: params.sourceId,
    oracleIrSourceName: params.sourceName,
  } as any, result, params as any) as any);
  appendQueuedResolutionPromptEvent(ctx, {
    playerId: params.controller,
    sourceId: params.sourceId,
    queuedResolutionStep: queuedStep,
  });
  return true;
}
