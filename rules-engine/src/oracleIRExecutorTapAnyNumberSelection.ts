// rules-engine/src/oracleIRExecutorTapAnyNumberSelection.ts
// "You may tap any number of untapped Gates you control" (Guild Summit) and other any-number
// tap/untap selections. The player picks the permanents. When they answer, the chosen ids that
// match the selection are tapped (or untapped). With no candidates the step does nothing (0 tapped).
// Otherwise the step asks the player (player_choice_required), and the server queues a
// TAP_UNTAP_TARGET prompt built from the same selector.
// Public entries: parseAnyNumberTapSelector, permanentMatchesAnyNumberTapSelector,
// anyNumberTapCandidateIds, isAnyNumberTapOrUntapStep, tryApplyAnyNumberTapOrUntapStep.

import type { GameState, BattlefieldPermanent } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import type { BattlefieldStepHandlerResult } from './oracleIRExecutorBattlefieldStepTypes';
import { applyTapOrUntapToBattlefield, permanentMatchesType } from './oracleIRExecutorBattlefieldOps';
import { parseSimplePermanentTypeFromText } from './oracleIRExecutorBattlefieldParser';
import { getExecutorTypeLineLower } from './oracleIRExecutorPermanentUtils';

export type AnyNumberTapSelector = {
  /** Type phrase without the tapped status and controller, e.g. "gates", "creatures". */
  readonly phrase: string;
  readonly controller: 'you' | 'opponent' | 'any';
  readonly tapStatus: 'tapped' | 'untapped' | 'any';
  /** Card type for the prompt filter, when the phrase names one. */
  readonly cardType?: string;
  /** Subtypes for the prompt filter, when the phrase names no card type (e.g. "gate"). */
  readonly subtypes: readonly string[];
  /** Upper bound for "up to N <type>" resolution-time choices; undefined for "any number of". */
  readonly maxCount?: number;
};

function singularWord(word: string): string {
  const lower = word.toLowerCase();
  if (/ies$/.test(lower)) return `${lower.slice(0, -3)}y`;
  if (/(?:ss|us)$/.test(lower)) return lower;
  if (/s$/.test(lower)) return lower.slice(0, -1);
  return lower;
}

const UP_TO_COUNT_WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5,
  six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
};

export function parseAnyNumberTapSelector(text: string): AnyNumberTapSelector | null {
  const lower = String(text || '').trim().toLowerCase().replace(/\s+/g, ' ');
  let rest = '';
  let maxCount: number | undefined;
  const anyMatch = lower.match(/^any number of (?:target )?(.+)$/);
  if (anyMatch) {
    rest = String(anyMatch[1] || '').trim();
  } else {
    const upToMatch = lower.match(/^up to (one|two|three|four|five|six|seven|eight|nine|ten|\d+)\s+(.+)$/);
    if (!upToMatch) return null;
    const rawCount = String(upToMatch[1] || '').trim();
    const parsedCount = UP_TO_COUNT_WORDS[rawCount] ?? Number.parseInt(rawCount, 10);
    if (!Number.isFinite(parsedCount) || parsedCount <= 0) return null;
    maxCount = parsedCount;
    rest = String(upToMatch[2] || '').trim();
  }
  let tapStatus: AnyNumberTapSelector['tapStatus'] = 'any';
  const status = rest.match(/^(untapped|tapped)\s+(.+)$/);
  if (status) {
    tapStatus = status[1] === 'untapped' ? 'untapped' : 'tapped';
    rest = String(status[2] || '').trim();
  }
  let controller: AnyNumberTapSelector['controller'] = 'any';
  if (/\s+you control$/.test(rest)) {
    controller = 'you';
    rest = rest.replace(/\s+you control$/, '').trim();
  } else if (/\s+(?:an opponent|your opponents|opponents) controls?$/.test(rest)) {
    controller = 'opponent';
    rest = rest.replace(/\s+(?:an opponent|your opponents|opponents) controls?$/, '').trim();
  }
  if (!rest || /\b(?:target|with|that|other|another|except)\b/.test(rest)) return null;
  const cardType = parseSimplePermanentTypeFromText(rest) || undefined;
  const subtypes = cardType ? [] : rest.split(/\s+(?:and\/or|or)\s+/).map(singularWord).filter(Boolean);
  if (!cardType && (subtypes.length !== 1 || subtypes[0].includes(' '))) return null;
  return {
    phrase: rest,
    controller,
    tapStatus,
    ...(cardType ? { cardType } : {}),
    subtypes,
    ...(maxCount !== undefined ? { maxCount } : {}),
  };
}

export function permanentMatchesAnyNumberTapSelector(
  perm: BattlefieldPermanent | any,
  selector: AnyNumberTapSelector,
  controllerId: string,
): boolean {
  const permController = String(perm?.controller || '').trim();
  if (selector.controller === 'you' && permController !== controllerId) return false;
  if (selector.controller === 'opponent' && permController === controllerId) return false;
  if (selector.tapStatus === 'untapped' && Boolean(perm?.tapped)) return false;
  if (selector.tapStatus === 'tapped' && !Boolean(perm?.tapped)) return false;
  if (selector.cardType) {
    if (selector.cardType === 'permanent') return true;
    if (selector.cardType === 'nonland_permanent') return !permanentMatchesType(perm, 'land');
    return permanentMatchesType(perm, selector.cardType as any);
  }
  const typeLine = getExecutorTypeLineLower(perm);
  return selector.subtypes.every(sub => new RegExp(`\\b${sub.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(typeLine));
}

export function anyNumberTapCandidateIds(
  state: GameState,
  selector: AnyNumberTapSelector,
  controllerId: string,
): string[] {
  const battlefield = Array.isArray(state?.battlefield) ? (state.battlefield as any[]) : [];
  return battlefield
    .filter(perm => permanentMatchesAnyNumberTapSelector(perm, selector, controllerId))
    .map(perm => String(perm?.id || '').trim())
    .filter(Boolean);
}

/** True for a tap_or_untap step whose target is an any-number selection ("any number of untapped Gates"). */
export function isAnyNumberTapOrUntapStep(step: OracleEffectStep | any): boolean {
  if (step?.kind !== 'tap_or_untap') return false;
  const targetText = String(step?.target?.text || step?.target?.raw || '').trim();
  return parseAnyNumberTapSelector(targetText) !== null;
}

export function tryApplyAnyNumberTapOrUntapStep(
  state: GameState,
  step: Extract<OracleEffectStep, { kind: 'tap_or_untap' }>,
  ctx: OracleIRExecutionContext,
): BattlefieldStepHandlerResult | null {
  const targetText = String((step.target as any)?.text || (step.target as any)?.raw || '').trim();
  const selector = parseAnyNumberTapSelector(targetText);
  if (!selector) return null;
  const controllerId = String(ctx.controllerId || '').trim();
  const action: 'tap' | 'untap' = step.mode ?? (/^(?:you may )?untap\b/i.test(String(step.raw || '').trim()) ? 'untap' : 'tap');
  const candidateIds = anyNumberTapCandidateIds(state, selector, controllerId);
  // The prompt validated the choice and may already have tapped it, so a chosen id only has to match
  // the type and controller, not the tapped status.
  const anyStatus: AnyNumberTapSelector = { ...selector, tapStatus: 'any' };
  const choosable = new Set(anyNumberTapCandidateIds(state, anyStatus, controllerId));
  const chosen = Array.isArray(ctx.selectorContext?.chosenObjectIds)
    ? ctx.selectorContext!.chosenObjectIds.map(id => String(id || '').trim()).filter(id => choosable.has(id))
    : null;
  if ((!chosen || chosen.length === 0) && (candidateIds.length === 0 || ctx.selectorContext?.chosenObjectIds?.length === 0)) {
    return {
      applied: true,
      state,
      log: [`Chose no permanents to ${action} (any number)`],
      ...(action === 'tap' ? { lastTappedMatchingPermanentCount: 0, lastTappedMatchingPermanentIds: [] } : {}),
    };
  }
  if (!chosen || chosen.length === 0) {
    return {
      applied: false,
      message: `Skipped tap/untap (needs player choice of any number): ${step.raw}`,
      reason: 'player_choice_required',
      // Halt so "for each Gate tapped this way" resumes after the TAP_UNTAP_TARGET answer.
      options: { classification: 'player_choice', metadata: { haltForPlayerChoice: true } },
    };
  }
  const uniqueIds = Array.from(new Set(chosen));
  const ids = selector.maxCount !== undefined ? uniqueIds.slice(0, selector.maxCount) : uniqueIds;
  return {
    applied: true,
    state: applyTapOrUntapToBattlefield(state, ids, action),
    log: [`${action === 'tap' ? 'Tapped' : 'Untapped'} ${ids.length} chosen permanent(s)`],
    ...(action === 'tap' ? { lastTappedMatchingPermanentCount: ids.length, lastTappedMatchingPermanentIds: ids } : {}),
  };
}
