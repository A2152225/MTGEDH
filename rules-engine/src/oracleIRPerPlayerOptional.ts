import type { OracleEffectStep } from './oracleIR.js';
import {
  isEachPlayerMayPutCountersOnCreatureTheyControlStep,
  isEachPlayerMayPutCountersOnCreatureTheyControlText,
} from './oracleIRCounterPlacement.js';

export function normalizePerPlayerOptionalText(text: string): string {
  return String(text || '').replace(/\u2019/g, "'").trim();
}

const PER_PLAYER_OPTIONAL_EFFECT_PATTERNS: readonly RegExp[] = [
  /\beach player may\b/i,
  /\beach other player may\b/i,
  /\beach opponent may\b/i,
  /\bstarting with you, each player may\b/i,
  /\bin turn order, each player may\b/i,
  /\byou and (?:that player|target player) may each\b/i,
];

/**
 * Effect text that resolves with per-player choices (APNAP), not a single controller yes/no.
 * Examples: Orzhov Advokist, Agitator Ant, Kynaios land/draw, Join Forces, Hypergenesis.
 */
export function isPerPlayerOptionalEffectText(effectText: string): boolean {
  const normalized = normalizePerPlayerOptionalText(effectText);
  if (!normalized || !/\bmay\b/i.test(normalized)) return false;
  if (isEachPlayerMayPutCountersOnCreatureTheyControlText(normalized)) return true;
  return PER_PLAYER_OPTIONAL_EFFECT_PATTERNS.some((pattern) => pattern.test(normalized));
}

/**
 * Controller may decline the entire triggered ability (Rule 603.4 optional).
 * Per-player "each player may …" effects are mandatory at trigger time.
 * Opponent-tax "you may … unless that player pays" is not a controller Yes/No.
 *
 * Only the *leading* effect clause decides this. "Mill five cards. You may put …"
 * is a mandatory trigger with an optional resolution step — not a whole-ability Yes/No.
 */
export function isControllerOptionalTriggeredAbilityEffectText(effectText: string): boolean {
  const lower = normalizePerPlayerOptionalText(effectText).toLowerCase();
  if (!lower) return false;
  if (isPerPlayerOptionalEffectText(effectText)) return false;
  if (/\bunless\b[\s\S]*\b(?:that player|that opponent|its controller|they)\b[\s\S]*\bpays?\b/.test(lower)) {
    return false;
  }
  // Strip event prefixes so "Whenever …, you may …" still counts as fully optional.
  const withoutEventPrefix = lower
    .replace(/^(?:whenever|when|at the beginning of)[\s\S]*?,\s*/i, '')
    // Leading intervening-if ("if this card is in your graveyard and it's your turn, you may cast it ...").
    .replace(/^if\b[^,]*,\s*(?=you may\b)/i, '')
    .trim();
  return /^you may\b/.test(withoutEventPrefix);
}

export function isEachPlayerMayPutLandFromHandOracleStep(step: OracleEffectStep): boolean {
  if (step.kind !== 'move_zone') return false;
  if ((step as { optional?: boolean }).optional !== true) return false;
  const raw = normalizePerPlayerOptionalText(String(step.raw || ''));
  return /^each player may put a land card from their hand onto the battlefield$/i.test(raw);
}

function normalizeControllerLandPlayStepRaw(raw: string): string {
  return normalizePerPlayerOptionalText(raw)
    .replace(/^then,?\s+/i, '')
    .trim();
}

export function isControllerMayPutLandFromHandOracleStep(step: OracleEffectStep): boolean {
  if (step.kind !== 'move_zone') return false;
  if ((step as { optional?: boolean }).optional !== true) return false;
  const raw = normalizeControllerLandPlayStepRaw(String(step.raw || ''));
  return /^you may put a land card from your hand onto the battlefield$/i.test(raw);
}

export function isBothPlayersMayPutPermanentFromHandOracleStep(step: OracleEffectStep): boolean {
  if (step.kind !== 'move_zone') return false;
  if ((step as { optional?: boolean }).optional !== true) return false;
  const raw = normalizePerPlayerOptionalText(String(step.raw || ''));
  return /^you and that player may each put a permanent card from your hand onto the battlefield$/i.test(raw);
}

export function isStartingWithYouEachPlayerMayPutFromHandOracleStep(step: OracleEffectStep): boolean {
  if (step.kind !== 'move_zone') return false;
  if ((step as { optional?: boolean }).optional !== true) return false;
  const raw = normalizePerPlayerOptionalText(String(step.raw || ''));
  return /^starting with you, each player may put /i.test(raw);
}

export function isEachPlayerMaySacrificeOracleStep(step: OracleEffectStep): boolean {
  if (step.kind !== 'sacrifice') return false;
  if ((step as { optional?: boolean }).optional !== true) return false;
  const raw = normalizePerPlayerOptionalText(String(step.raw || ''));
  return /^(?:each player|each opponent|each other player) may sacrifice\b/i.test(raw);
}

export function isEachPlayerMayPutFromHandOracleStep(step: OracleEffectStep): boolean {
  if (step.kind !== 'move_zone') return false;
  if ((step as { optional?: boolean }).optional !== true) return false;
  if (step.to !== 'battlefield') return false;
  const raw = normalizePerPlayerOptionalText(String(step.raw || ''));
  return /^(?:starting with you, )?(?:each player|each opponent|each other player) may put .+(?:\bfrom (?:their|your) hand onto the battlefield|\bonto the battlefield from (?:their|your) hand)/i.test(raw);
}

/** Optional IR steps that must defer to server per-player prompts instead of auto-applying. */
export function isPerPlayerOptionalOracleStep(step: OracleEffectStep): boolean {
  if ((step as { optional?: boolean }).optional !== true) return false;
  return (
    isEachPlayerMayPutCountersOnCreatureTheyControlStep(step)
    || isEachPlayerMayPutLandFromHandOracleStep(step)
    || isBothPlayersMayPutPermanentFromHandOracleStep(step)
    || isStartingWithYouEachPlayerMayPutFromHandOracleStep(step)
    || isEachPlayerMayPutFromHandOracleStep(step)
    || isEachPlayerMaySacrificeOracleStep(step)
  );
}

/** Repeat-until wrappers stay on the resume list so the next iteration can re-prompt. */
export function appendRepeatUntilContinuation(
  step: OracleEffectStep,
  rest: readonly OracleEffectStep[],
): OracleEffectStep[] {
  const raw = String(step.raw || '');
  if (/repeat the following process x times/i.test(raw) || /repeat the following process for each blight counter on it/i.test(raw)) {
    const remaining = Number((step as { remainingRepeats?: number }).remainingRepeats);
    if (!Number.isFinite(remaining) || remaining <= 1) return [...rest];
    return [{ ...(step as object), remainingRepeats: remaining - 1 } as unknown as OracleEffectStep, ...rest];
  }
  if (/repeat this process until/i.test(raw)) return [step, ...rest];
  if (/you may repeat this process/i.test(raw)) return [step, ...rest];
  return [...rest];
}

/** Resume with bound chosenObjectIds must apply, not re-queue the same per-player prompt. */
export function shouldDeferPerPlayerOptionalOracleStep(
  step: OracleEffectStep,
  ctx: { interactivePlayerChoices?: boolean; deferOptionalPerPlayerChoices?: boolean; selectorContext?: { chosenObjectIds?: unknown } },
): boolean {
  if ((step as { optional?: boolean }).optional !== true) return false;
  if (ctx.interactivePlayerChoices !== true || ctx.deferOptionalPerPlayerChoices !== true) return false;
  if (!isPerPlayerOptionalOracleStep(step)) return false;
  return !Array.isArray(ctx.selectorContext?.chosenObjectIds);
}

/**
 * Optional IR steps whose prompts are bridged to dedicated server resolution flows
 * (per-player APNAP batches, Kynaios land/draw, counter placement, controller
 * land-from-hand, etc.). The generic OPTION_CHOICE bridge must skip these — otherwise
 * duplicate prompts recurse through Oracle IR resume and can blow the stack.
 *
 * Keep in sync with queue*PromptsFromOracleIRResult in oracleIrServerZoneSync.ts.
 */
export function isOracleIrOptionalStepBridgedToDedicatedResolutionPrompt(
  step: OracleEffectStep,
): boolean {
  if (isPerPlayerOptionalOracleStep(step)) return true;
  if (isControllerMayPutLandFromHandOracleStep(step)) return true;
  // Mill-from-among free-cast queues GRAVEYARD_SELECTION, not generic Yes/No.
  if (String(step.kind || '') === 'may_cast_from_among') return true;
  // Opponent free-cast from hand → copy or draw (Troi) queues hand selection, not Yes/No.
  if (String(step.kind || '') === 'opponent_may_cast_from_hand_copy_or_draw') return true;
  // "Copy it. You may cast the copy": the copy is made unconditionally and the cast-from-exile
  // prompt (cast / decline, copy ceases to exist) is the may; a Yes/No before it would also gate
  // the mandatory steps of the same clause (Narset, Enlightened Exile).
  if (String(step.kind || '') === 'copy_spell' && (step as { optional?: boolean }).optional === true) return true;
  // Revealed-library during-resolution may-cast (Descendants' Path family).
  if (
    String(step.kind || '') === 'grant_exile_permission' &&
    String((step as { duration?: string }).duration || '') === 'during_resolution'
  ) {
    return true;
  }
  // During-resolution free cast from hand (Omnispell Adept, Lady Octopus family).
  if (
    String(step.kind || '') === 'grant_cast_permission' &&
    String((step as { duration?: string }).duration || '') === 'during_resolution' &&
    /\bfrom your hand\b/i.test(String(step.raw || ''))
  ) {
    return true;
  }
  return false;
}
