/**
 * Extracted from oracleIrServerZoneSync.ts.
 * Shared resume-metadata and player-choice-gap helpers for IR resolution prompts.
 * Entries: attachOracleIrResumeMetadata, findSkippedOracleStep,
 * isOracleIrPlayerChoiceGap, normalizeTopLibraryPromptCard.
 */
import type { PlayerID } from '../../../../shared/src/index.js';
import { isCounterUnlessPaysStep } from '../../../../rules-engine/src/oracleIRExecutorCounterUnlessPaysPayer.js';
import type { OracleEffectStep } from '../../../../rules-engine/src/oracleIR.js';
import type {
  OracleIRExecutionContext,
  OracleIRExecutionResult,
} from '../../../../rules-engine/src/oracleIRExecutor.js';

export function normalizeTopLibraryPromptCard(card: any): Record<string, unknown> {
  // Preserve Scryfall image fields the client LibrarySearchModal expects (image_uris),
  // matching enqueueLibrarySearchStep / toAvailableLibraryCard. imageUrl alone is not enough —
  // IR tutors (e.g. Sword of the Animist) otherwise render as blank/black card backs while
  // fetchlands (Terramorphic) that keep image_uris show real land art.
  const nested = card?.card && typeof card.card === 'object' ? card.card : null;
  const imageUris = card?.image_uris || nested?.image_uris || undefined;
  const imageUrl =
    imageUris?.normal
    || imageUris?.small
    || card?.imageUrl
    || nested?.imageUrl
    || undefined;
  return {
    id: String(card?.id || ''),
    name: String(card?.name || nested?.name || card?.id || 'Unknown Card'),
    type_line: card?.type_line || nested?.type_line,
    oracle_text: card?.oracle_text || nested?.oracle_text,
    ...(imageUris ? { image_uris: imageUris } : {}),
    ...(imageUrl
      ? {
          imageUrl,
          ...(!imageUris ? { image_uris: { normal: imageUrl, small: imageUrl } } : {}),
        }
      : {}),
    mana_cost: card?.mana_cost || nested?.mana_cost,
    cmc: card?.cmc ?? nested?.cmc,
  };
}

function filterNonExecutableOracleIrResumeSteps(steps: readonly OracleEffectStep[]): OracleEffectStep[] {
  return steps.filter((step) => {
    if (step.kind !== 'grant_static_ability') return true;
    const targetText = String((step.target as any)?.text || '').trim();
    if (targetText !== 'pass36 residual') return true;
    return !/^if x is \d+ or more, instead put the chosen cards/i.test(String(step.raw || '').trim());
  });
}

export function unwrapYouDoResumeSteps(steps: readonly OracleEffectStep[]): OracleEffectStep[] {
  const unwrapped = (() => {
    if (steps.length === 1 && steps[0]?.kind === 'conditional') {
      const conditionRaw = String((steps[0] as any)?.condition?.raw || '')
        .replace(/\u2019/g, "'")
        .trim()
        .toLowerCase();
      if (conditionRaw === 'you do' || conditionRaw.startsWith('you do,')) {
        const nested = (steps[0] as any)?.steps;
        if (Array.isArray(nested) && nested.length > 0) {
          return nested as OracleEffectStep[];
        }
      }
    }
    return [...steps];
  })();
  return filterNonExecutableOracleIrResumeSteps(unwrapped);
}

export function attachOracleIrResumeMetadata(
  payload: Record<string, unknown>,
  result: OracleIRExecutionResult,
  params: {
    controller: PlayerID;
    sourceId?: string;
    sourceName?: string;
    irCtx?: OracleIRExecutionContext;
  },
): Record<string, unknown> {
  const xValue = Number(params.irCtx?.xValue);
  const xValuePayload = Number.isFinite(xValue) ? { oracleIrXValue: xValue } : {};
  const referenceAmount = Number(params.irCtx?.referenceAmount ?? payload.oracleIrReferenceAmount);
  const referencePayload = Number.isFinite(referenceAmount)
    ? { oracleIrReferenceAmount: Math.max(0, Math.floor(referenceAmount)) }
    : {};
  const lastSacrificed = Array.isArray((params.irCtx as any)?.lastSacrificedPermanents)
    ? (params.irCtx as any).lastSacrificedPermanents
    : [];
  const lastSacrificedPayload = lastSacrificed.length > 0
    ? { oracleIrLastSacrificedPermanentsJson: JSON.stringify(lastSacrificed) }
    : {};
  const pending = result.pendingContinuationSteps;
  if (!Array.isArray(pending) || pending.length === 0) {
    return {
      ...payload,
      ...xValuePayload,
      ...referencePayload,
      ...lastSacrificedPayload,
    };
  }

  const sourceObjectType = params.irCtx?.sourceObjectType === 'spell' || params.irCtx?.sourceObjectType === 'ability'
    ? params.irCtx.sourceObjectType
    : undefined;
  const alternateCostPaid = params.irCtx?.alternateCostPaid;
  const paidAlternateCostRaw = String(params.irCtx?.paidAlternateCostRaw || '').trim();
  const chosenObjectIds = [...new Set([
    params.irCtx?.targetPermanentId,
    params.irCtx?.targetCreatureId,
    params.irCtx?.selectorContext?.targetPermanentId,
    ...(Array.isArray(params.irCtx?.selectorContext?.chosenObjectIds) ? params.irCtx.selectorContext.chosenObjectIds : []),
  ].map((id) => String(id || '').trim()).filter(Boolean))];
  const targetPermanentId = String(params.irCtx?.targetPermanentId || params.irCtx?.selectorContext?.targetPermanentId || '').trim();
  return {
    ...payload,
    ...xValuePayload,
    ...referencePayload,
    ...lastSacrificedPayload,
    oracleIrResumeStepsJson: JSON.stringify(unwrapYouDoResumeSteps(pending)),
    oracleIrControllerId: params.controller,
    oracleIrSourceId: params.sourceId,
    oracleIrSourceName: params.sourceName,
    ...(sourceObjectType ? { oracleIrSourceObjectType: sourceObjectType } : {}),
    ...(typeof alternateCostPaid === 'boolean' ? { oracleIrAlternateCostPaid: alternateCostPaid } : {}),
    ...(paidAlternateCostRaw ? { oracleIrPaidAlternateCostRaw: paidAlternateCostRaw } : {}),
    ...(chosenObjectIds.length > 0 ? { oracleIrChosenObjectIds: chosenObjectIds } : {}),
    ...(targetPermanentId ? { oracleIrTargetPermanentId: targetPermanentId } : {}),
  };
}

// A discard, reveal, or other choice replaces chosenObjectIds on resume. Keep the
// spell target announced on cast for the later "counter ... unless its controller pays".
export function resumeCounterTargetSpellId(state: any, step: any, remainingSteps: readonly OracleEffectStep[]): string | undefined {
  const explicit = String(step?.oracleIrTargetSpellId || step?.copyTriggeredAbilityTriggeringStackItemId || '').trim();
  if (explicit) return explicit;
  const counter = remainingSteps.find((entry) => isCounterUnlessPaysStep(entry));
  if (!counter || (counter as any).who?.kind !== 'controller_of_referenced_object' || !state) return undefined;
  const carried = Array.isArray(step?.oracleIrChosenObjectIds) ? step.oracleIrChosenObjectIds.map((id: unknown) => String(id || '').trim()) : [];
  const sourceId = String(step?.oracleIrSourceId || step?.sourceId || '').trim();
  const matches = ((state.stack || []) as any[]).filter((item) =>
    String(item?.id || '') !== sourceId
    && (carried.includes(String(item?.id || '')) || (item?.card?.id && carried.includes(String(item.card.id))))
  );
  return matches.length === 1 ? String(matches[0].id) : undefined;
}

export function findSkippedOracleStep(
  result: OracleIRExecutionResult,
  gap: { readonly stepKind?: string; readonly raw?: string },
): OracleEffectStep | undefined {
  return (result.skippedSteps || []).find(
    (candidate) =>
      String(candidate.kind || '') === String(gap.stepKind || '') &&
      String((candidate as any).raw || '') === String(gap.raw || ''),
  ) as OracleEffectStep | undefined;
}

export function isOracleIrPlayerChoiceGap(gap: { reasonCode?: string }): boolean {
  const reason = String(gap.reasonCode || '');
  return reason === 'player_choice_required' || reason === 'optional_step_requires_player_choice';
}

function normalizeIdList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((entry) => {
      if (typeof entry === 'string') return entry.trim();
      if (entry && typeof entry === 'object') {
        return String((entry as { id?: string }).id || '').trim();
      }
      return '';
    })
    .filter(Boolean);
}

/** Scry/surveil answers replace the selector context. Keep the cast targets that were stored on the prompt. */
export function scrySurveilResumeSelection(
  stepKind: 'scry' | 'surveil',
  selections: unknown,
  carriedChosenObjectIds: unknown,
): { readonly selectorContext: Record<string, unknown>; readonly chosenObjectIds?: string[] } | null {
  if (!selections || typeof selections !== 'object' || Array.isArray(selections)) return null;
  const record = selections as Record<string, unknown>;
  const keepTopOrder = normalizeIdList(record.keepTopOrder);
  let ordering: Record<string, unknown> | null = null;
  if (stepKind === 'scry') {
    const bottomOrder = normalizeIdList(record.bottomOrder);
    if (keepTopOrder.length + bottomOrder.length === 0) return null;
    ordering = { keepTopOrder, bottomOrder, scryResolutionComplete: true };
  } else {
    const toGraveyard = normalizeIdList(record.toGraveyard);
    if (keepTopOrder.length + toGraveyard.length === 0) return null;
    ordering = { keepTopOrder, toGraveyard, surveilResolutionComplete: true };
  }
  const carried = normalizeIdList(carriedChosenObjectIds);
  return {
    selectorContext: {
      ...ordering,
      ...(carried.length > 0 ? { chosenObjectIds: carried } : {}),
    },
    ...(carried.length > 0 ? { chosenObjectIds: carried } : {}),
  };
}
