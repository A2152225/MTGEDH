import type { OracleEffectStep } from '../../../../rules-engine/src/oracleIR.js';
import type { OracleIRExecutionResult } from '../../../../rules-engine/src/oracleIRExecutionTypes.js';
import { debugWarn } from '../../utils/debug.js';
import { recordOracleIrGapTelemetry } from './oracleIrGapTelemetry.js';
import { isSupportedCopyPermanentTriggerPattern } from './trigger-copy-permanent.js';
import {
  ORACLE_IR_FALLBACK_STEP_KINDS,
  TRIGGER_OPTIONAL_RUNTIME_STEP_KINDS,
} from './trigger-runtime-wiring.js';
import { isOracleIrContinuationBridged } from './oracleIrContinuationBridge.js';

/**
 * Step kinds supported for activated abilities but not yet in the shared fallback set.
 * Kept explicit so new activated-only kinds are reviewed alongside ACTIVATED wiring.
 */
export const ORACLE_IR_ACTIVATED_ONLY_STEP_KINDS = new Set<string>([
  // roll_die / die_roll_results / pay_energy live in ORACLE_IR_FALLBACK_STEP_KINDS
  // (triggers + activated share the same executor / prompt bridges).
  'copy_spell',
  'opponent_may_cast_from_hand_copy_or_draw',
  'grant_cast_permission',
  'choose_mode',
  'player_choice',
  'fight',
  'open_attraction',
  'roll_visit_attractions',
  // Class enchantment level abilities: "{W}: Level 2" / "{3}{W}: Level 3"
  'gain_class_level',
  // "{3}{B}{B}: Monstrosity 3": counters and the monstrous flag, once.
  'monstrosity',
  // Licids: "{U}, {T}: ~ loses this ability and becomes an Aura enchantment ... Attach it to target creature."
  'become_aura',
  // "Two target players exchange life totals."
  'exchange_life',
  'double_life',
  'triple_life',
  // "Harness The Mind Stone" / "Harness this permanent."
  'harness',
]);

/** Union used by tryApplyOracleIRToActivatedAbility — must be fully wired before IR runs. */
export const ORACLE_IR_ACTIVATED_STEP_KINDS = new Set<string>([
  ...ORACLE_IR_FALLBACK_STEP_KINDS,
  ...TRIGGER_OPTIONAL_RUNTIME_STEP_KINDS,
  ...ORACLE_IR_ACTIVATED_ONLY_STEP_KINDS,
]);

export function isOptionalOracleEffectStep(step: OracleEffectStep): boolean {
  if (Boolean((step as { optional?: boolean }).optional)) return true;
  return /^you may\b/i.test(String(step.raw || '').trim());
}

export function oracleEffectStepFingerprint(step: OracleEffectStep): string {
  return `${String(step.kind || '')}::${String(step.raw || '').trim().toLowerCase()}`;
}

function getOracleEffectStepThenBranch(step: OracleEffectStep): readonly OracleEffectStep[] {
  if (!step || typeof step !== 'object') return [];
  const kind = String(step.kind || '');
  if (
    kind !== 'conditional'
    && kind !== 'unless_pays_mana'
    && kind !== 'unless_pays_life'
    && kind !== 'unless_discards'
    && kind !== 'unless_sacrifices'
    && kind !== 'any_player_may'
  ) {
    return [];
  }
  const nested = (step as { steps?: readonly OracleEffectStep[] }).steps;
  return Array.isArray(nested) ? nested : [];
}

/** True when this parsed step, or every mandatory then-branch step, is in applied/continuation. */
export function isOracleEffectStepCoveredByApplied(
  step: OracleEffectStep,
  appliedFingerprints: ReadonlySet<string>,
  continuationFingerprints: ReadonlySet<string> = new Set(),
): boolean {
  const fingerprint = oracleEffectStepFingerprint(step);
  if (appliedFingerprints.has(fingerprint) || continuationFingerprints.has(fingerprint)) {
    return true;
  }
  const nested = getOracleEffectStepThenBranch(step);
  // "If X, do A instead" (Surtland Flinger Giant doubling): when the condition is false the else branch
  // is what ran, so the wrapper is complete once every mandatory else step is applied.
  // Unless-clauses rewritten as empty then-branch + else (Bellowing Saddlebrute) must use the same check.
  const elseBranch = (step as { elseSteps?: readonly OracleEffectStep[] }).elseSteps;
  if (Array.isArray(elseBranch) && elseBranch.length > 0) {
    const mandatoryElse = elseBranch.filter((inner) => !isOptionalOracleEffectStep(inner));
    if (
      mandatoryElse.length > 0
      && mandatoryElse.every((inner) =>
        isOracleEffectStepCoveredByApplied(inner, appliedFingerprints, continuationFingerprints))
    ) {
      return true;
    }
  }
  if (nested.length === 0) return false;
  const mandatoryNested = nested.filter((inner) => !isOptionalOracleEffectStep(inner));
  // May-only then-branch (Sevinne GY copy, etc.): the wrapper is mandatory in the
  // parse, but it has no mandatory work. A false condition, declined may, or
  // deferred optional copy is complete. Halt-before-wrapper still fails via
  // pendingContinuation without a queue bridge.
  if (mandatoryNested.length === 0) return true;
  return mandatoryNested.every((inner) =>
    isOracleEffectStepCoveredByApplied(inner, appliedFingerprints, continuationFingerprints),
  );
}

export function isOracleEffectStepRuntimeWired(step: OracleEffectStep): boolean {
  if (!step || step.kind === 'unknown') return false;

  if (step.kind === 'copy_permanent') {
    return isSupportedCopyPermanentTriggerPattern(step);
  }

  if (isOptionalOracleEffectStep(step)) {
    return (
      TRIGGER_OPTIONAL_RUNTIME_STEP_KINDS.has(String(step.kind))
      || ORACLE_IR_FALLBACK_STEP_KINDS.has(String(step.kind))
      || ORACLE_IR_ACTIVATED_ONLY_STEP_KINDS.has(String(step.kind))
    );
  }

  return (
    ORACLE_IR_FALLBACK_STEP_KINDS.has(String(step.kind))
    || ORACLE_IR_ACTIVATED_ONLY_STEP_KINDS.has(String(step.kind))
  );
}

export function areAllOracleEffectStepsRuntimeWired(steps: readonly OracleEffectStep[]): boolean {
  if (steps.length === 0) return false;
  if (steps.some((step) => step.kind === 'unknown')) return false;
  return steps.every((step) => isOracleEffectStepRuntimeWired(step));
}

export function getUnwiredOracleEffectStepKinds(steps: readonly OracleEffectStep[]): string[] {
  const kinds: string[] = [];
  for (const step of steps) {
    if (step.kind === 'unknown') {
      kinds.push('unknown');
      continue;
    }
    if (isOracleEffectStepRuntimeWired(step)) continue;
    const optionalSuffix = isOptionalOracleEffectStep(step) ? ' (optional)' : '';
    kinds.push(`${String(step.kind || 'unknown')}${optionalSuffix}`);
  }
  return kinds;
}

export function isActivatedAbilityEffectFullyWired(steps: readonly OracleEffectStep[]): boolean {
  return areAllOracleEffectStepsRuntimeWired(steps);
}

export function hasUnqueuedPlayerChoiceGap(
  result: OracleIRExecutionResult,
  continuationBridged: boolean,
  state?: any,
): boolean {
  const hasGap = (result.automationGaps || []).some((gap) => {
    if (gap.reasonCode !== 'player_choice_required') return false;
    if (String(gap.stepKind || '') === 'discard' && hasPendingDiscardBridge(state)) {
      return false;
    }
    return true;
  });
  if (!hasGap) return false;
  if (continuationBridged) return false;
  // Shock / as-enters prompts grow the queue without owning leftover IR steps.
  if ((result.pendingContinuationSteps || []).length > 0) return true;
  return false;
}

function hasPendingDiscardBridge(state: any): boolean {
  const pending = state?.pendingDiscard;
  if (!pending || typeof pending !== 'object') return false;
  return Object.values(pending).some((entry: any) => Number(entry?.count || 0) > 0);
}

export type OracleIrAllOrNothingScope = 'spell' | 'trigger' | 'activated' | 'fallback';

function summarizeOracleIrStep(step: OracleEffectStep): string {
  const kind = String(step.kind || 'unknown');
  const raw = String(step.raw || '').trim();
  if (!raw) return kind;
  const snippet = raw.length > 100 ? `${raw.slice(0, 97)}...` : raw;
  return `${kind} — "${snippet}"`;
}

function appendUnqueuedPlayerChoiceReasons(
  reasons: string[],
  result: OracleIRExecutionResult,
  continuationBridged: boolean,
  state?: any,
): void {
  if (!hasUnqueuedPlayerChoiceGap(result, continuationBridged, state)) return;
  for (const gap of result.automationGaps || []) {
    if (gap.reasonCode !== 'player_choice_required') continue;
    const stepHint = gap.stepKind
      ? `${gap.stepKind}${gap.raw ? ` — "${String(gap.raw).slice(0, 80)}"` : ''}`
      : 'unknown step';
    reasons.push(
      `unqueued_player_choice: ${gap.message || gap.reasonCode} (${stepHint})`,
    );
  }
}

/**
 * Human-readable reasons when mandatory step coverage is incomplete.
 * Used for all-or-nothing logging and gap triage.
 */
export function describeOracleIrMandatoryExecutionIncomplete(
  parsedSteps: readonly OracleEffectStep[],
  result: OracleIRExecutionResult,
  options?: {
    resolutionQueueStepsBefore?: number;
    resolutionQueueStepsAfter?: number;
    state?: any;
    gameId?: string;
  },
): readonly string[] {
  const reasons: string[] = [];
  const queueBefore = Number(options?.resolutionQueueStepsBefore ?? 0);
  const queueAfter = Number(options?.resolutionQueueStepsAfter ?? 0);
  const queueGrew = queueAfter > queueBefore;
  const continuationBridged = isOracleIrContinuationBridged({
    state: options?.state,
    gameId: options?.gameId,
    resolutionQueueStepsBefore: queueBefore,
    resolutionQueueStepsAfter: queueAfter,
  });
  const discardBridged = hasPendingDiscardBridge(options?.state);

  const mandatoryParsed = parsedSteps.filter((step) => !isOptionalOracleEffectStep(step));
  if (mandatoryParsed.length === 0) {
    const hasEffect =
      (result.appliedSteps || []).length > 0
      || (result.pendingOptionalSteps || []).length > 0
      || (result.pendingContinuationSteps || []).length > 0
      || queueGrew
      || continuationBridged;
    if (!hasEffect) {
      reasons.push('no_mandatory_steps_and_no_effect_applied_or_queued');
    }
    return reasons;
  }

  const skippedMandatory = (result.skippedSteps || []).filter(
    (step) => !isOptionalOracleEffectStep(step),
  );
  for (const step of skippedMandatory) {
    if (continuationBridged) continue;
    if (discardBridged && step.kind === 'discard') continue;
    reasons.push(`skipped_mandatory_step: ${summarizeOracleIrStep(step)}`);
    // Triage aid (DEBUG_STATE>=2): surface the executor's skip message for this step.
    for (const gap of result.automationGaps || []) {
      if (String(gap.raw || '') !== String(step.raw || '')) continue;
      debugWarn(2, `[oracleIR] skip detail (${String(step.kind)}): ${String(gap.message || gap.reasonCode || '')}`);
    }
  }

  // A conditional whose condition was false did everything it had to do (Guinan, Ancient Advisor:
  // "If you put two or more +1/+1 counters on creatures this way, draw a card" with one counter put).
  const appliedFingerprints = new Set(
    [...(result.appliedSteps || []), ...(result.conditionFalseSteps || [])]
      .map((step) => oracleEffectStepFingerprint(step)),
  );
  const continuationFingerprints = new Set(
    (result.pendingContinuationSteps || []).map((step) => oracleEffectStepFingerprint(step)),
  );

  for (const step of mandatoryParsed) {
    if (isOracleEffectStepCoveredByApplied(step, appliedFingerprints, continuationFingerprints)) {
      continue;
    }
    if (continuationBridged) continue;
    if (discardBridged && step.kind === 'discard') continue;
    reasons.push(`unapplied_mandatory_step: ${summarizeOracleIrStep(step)}`);
  }

  return reasons;
}

/** Mandatory steps present in `allSteps` but absent from `includedSteps` (e.g. fallback wiring). */
export function describeMissingMandatoryOracleIrSteps(
  allSteps: readonly OracleEffectStep[],
  includedSteps: readonly OracleEffectStep[],
): readonly string[] {
  const mandatoryAll = allSteps.filter((step) => !isOptionalOracleEffectStep(step));
  const mandatoryIncluded = includedSteps.filter((step) => !isOptionalOracleEffectStep(step));
  const includedFingerprints = new Set(
    mandatoryIncluded.map((step) => oracleEffectStepFingerprint(step)),
  );
  return mandatoryAll
    .filter((step) => !includedFingerprints.has(oracleEffectStepFingerprint(step)))
    .map((step) => `unwired_mandatory_step: ${summarizeOracleIrStep(step)}`);
}

export function describeOracleIrExecutionHandledIncomplete(
  result: OracleIRExecutionResult,
  resolutionQueueStepsBefore: number,
  resolutionQueueStepsAfter: number,
  parsedSteps?: readonly OracleEffectStep[],
  state?: any,
  gameId?: string,
): readonly string[] {
  const reasons: string[] = [];
  const queueGrew = resolutionQueueStepsAfter > resolutionQueueStepsBefore;
  const continuationBridged = isOracleIrContinuationBridged({ state, gameId, resolutionQueueStepsBefore: resolutionQueueStepsBefore, resolutionQueueStepsAfter: resolutionQueueStepsAfter });
  const pendingContinuation = (result.pendingContinuationSteps || []).length;

  if (pendingContinuation > 0 && !continuationBridged) {
    const kinds = (result.pendingContinuationSteps || [])
      .map((step) => String(step.kind || 'unknown'))
      .join(', ');
    reasons.push(
      `pending_continuation_without_queue_bridge: ${pendingContinuation} step(s) [${kinds}]`,
    );
  }

  appendUnqueuedPlayerChoiceReasons(reasons, result, continuationBridged, state);

  const applied = result.appliedSteps.length;
  const pendingOptional = (result.pendingOptionalSteps || []).length;
  const hasEffect =
    applied > 0
    || pendingOptional > 0
    || pendingContinuation > 0
    || queueGrew
    || continuationBridged
    || (result.automationGaps || []).some((gap) => gap.classification === 'player_choice');

  if (!hasEffect) {
    reasons.push('no_effect_applied_or_queued');
  }

  if (parsedSteps && parsedSteps.length > 0) {
    for (const reason of describeOracleIrMandatoryExecutionIncomplete(parsedSteps, result, {
      resolutionQueueStepsBefore,
      resolutionQueueStepsAfter,
      state,
      gameId,
    })) {
      reasons.push(reason);
    }
  }

  return reasons;
}

export function describeOracleIrActivatedAbilityIncomplete(
  parsedSteps: readonly OracleEffectStep[],
  result: OracleIRExecutionResult,
  options?: {
    resolutionQueueStepsBefore?: number;
    resolutionQueueStepsAfter?: number;
    state?: any;
    gameId?: string;
  },
): readonly string[] {
  const reasons: string[] = [];
  const queueBefore = Number(options?.resolutionQueueStepsBefore ?? 0);
  const queueAfter = Number(options?.resolutionQueueStepsAfter ?? 0);
  const queueGrew = queueAfter > queueBefore;
  const continuationBridged = isOracleIrContinuationBridged({
    state: options?.state,
    gameId: options?.gameId,
    resolutionQueueStepsBefore: queueBefore,
    resolutionQueueStepsAfter: queueAfter,
  });

  appendUnqueuedPlayerChoiceReasons(reasons, result, continuationBridged, options?.state);

  const applied = (result.appliedSteps || []).length;
  const pendingOptional = (result.pendingOptionalSteps || []).length;
  const pendingContinuation = (result.pendingContinuationSteps || []).length;

  if (
    applied === 0
    && pendingOptional === 0
    && pendingContinuation === 0
    && !queueGrew
    && !continuationBridged
  ) {
    reasons.push('no_steps_applied_or_queued');
  }

  for (const reason of describeOracleIrMandatoryExecutionIncomplete(parsedSteps, result, options)) {
    reasons.push(reason);
  }

  return reasons;
}

export function formatOracleIrAllOrNothingFailure(
  scope: OracleIrAllOrNothingScope,
  label: string,
  reasons: readonly string[],
  stats?: { applied?: number; parsed?: number; mandatory?: number },
): string {
  let headline = `[oracleIR] All-or-nothing ${scope} failed for ${label}`;
  if (stats?.applied !== undefined && stats?.parsed !== undefined) {
    headline += `: applied ${stats.applied}/${stats.parsed} step(s)`;
    if (stats.mandatory !== undefined) {
      headline += ` (${stats.mandatory} mandatory)`;
    }
  }
  const reasonLines = (reasons.length > 0 ? reasons : ['unknown'])
    .map((reason) => `  reason: ${reason}`);
  return [headline, ...reasonLines].join('\n');
}

export function logOracleIrAllOrNothingFailure(
  scope: OracleIrAllOrNothingScope,
  label: string,
  reasons: readonly string[] | string,
  stats?: { applied?: number; parsed?: number; mandatory?: number },
  extra?: { gameId?: string; effectText?: string },
): void {
  const normalizedReasons: readonly string[] = Array.isArray(reasons)
    ? reasons
    : [String(reasons)];
  debugWarn(1, formatOracleIrAllOrNothingFailure(scope, label, normalizedReasons, stats));
  recordOracleIrGapTelemetry({
    kind: 'all_or_nothing_failure',
    scope,
    label,
    reasons: normalizedReasons,
    stats,
    gameId: extra?.gameId,
    effectText: extra?.effectText,
  });
}

/**
 * Returns true when every mandatory parsed step was applied, queued for continuation,
 * or owned by a persisted/queued IR resume (not merely any new resolution prompt).
 * Prevents silent partial multi-step effects.
 */
export function isOracleIrMandatoryExecutionComplete(
  parsedSteps: readonly OracleEffectStep[],
  result: OracleIRExecutionResult,
  options?: {
    resolutionQueueStepsBefore?: number;
    resolutionQueueStepsAfter?: number;
    state?: any;
    gameId?: string;
  },
): boolean {
  return describeOracleIrMandatoryExecutionIncomplete(parsedSteps, result, options).length === 0;
}

export function isOracleIrActivatedAbilityHandled(
  parsedSteps: readonly OracleEffectStep[],
  result: OracleIRExecutionResult,
  options?: {
    resolutionQueueStepsBefore?: number;
    resolutionQueueStepsAfter?: number;
    state?: any;
    gameId?: string;
  },
): boolean {
  return describeOracleIrActivatedAbilityIncomplete(parsedSteps, result, options).length === 0;
}
