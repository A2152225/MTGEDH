/**
 * socket/resolution-handlers/resolutionTimeChoicePolicy.ts
 *
 * Option, mode and library-search prompts raised while a spell or ability resolves. They cannot be
 * cancelled. Where the rules allow declining, the answer is an existing decline option, an empty
 * selection, or the explicit `declined: true` field, which is translated here into the answer the
 * step's own handler already understands.
 *
 * Public entry symbols: getResolutionTimeChoicePolicy, resolutionChoiceOptionIds,
 * resolutionChoiceSelectableCardIds, resolutionChoiceDeclineAnswer, ResolutionTimeChoicePolicy.
 */
import { ResolutionStepType } from "../../state/resolution/index.js";

export interface ResolutionTimeChoicePolicy {
  canDecline: boolean;
  /** Existing option that declines. */
  declineChoiceId?: string;
  /** Internal answer used for an explicit decline. */
  decline?: { selections: string[]; cancelled: boolean };
  /** Effective minimum for library searches (CR 701.23b/d). */
  minSelections?: number;
}

const has = (s: any, keys: string[]) => keys.some((key) => Boolean(s[key]));

/** Cast, activation, cost and non-resolution prompts keep their own cancel behavior. */
const EXCLUDED = [
  'spellCastContext', 'castSpellFromHandArgs', 'spellCostBeforePayment', 'spellCostsAfterTargets',
  'spellAdditionalCostOrPayChoice', 'spellAdditionalCostBlightOrPay', 'spellBeholdCastPrompt',
  'offspringCastChoice', 'giftCastChoice', 'forceOfWillExileChoice', 'mdfcFaceChoice', 'additionalCostKeyword',
  'sacrificeOrDiscardAlternativeCostChoice', 'equipAlternativeCostChoice', 'deferredActivationCost',
  'attackCostPayment', 'blockCostPayment', 'exertChoice', 'wardPayment', 'judgeConfirm', 'importWipeConfirm',
  'rulesChoiceGroupId', 'searchRestrictions',
];

const OPTION_FAMILIES = [
  'mayAbilityPrompt', 'optionalTriggeredAbilityPrompt', 'deferredTriggeredAbilityItem', 'effectProgramPrompt',
  'optionalPaymentPrompt', 'oracleIrChoiceStepJson', 'oracleIrControllerId', 'oracleIrSourceName',
  'oracleIrPlayerChoiceKind', 'oracleIrSweepChoiceKind', 'oracleIrTargetedPlayerAction', 'oracleIrAnsweredGapRaws',
  'castFromExileCardId', 'castFromGraveyardCardId', 'playFromGraveyardCardId', 'castRevealedFromLibraryChoice',
  'miraclePrompt', 'retargetSpellCopy', 'retargetAbilityCopy', 'resolvedSpellCopyChoice',
  'spellBottomRevealUntilNonlandChoice', 'reflexiveFixedPaymentChoice', 'reflexiveManaPaymentChoice',
  'sacrificeWhenYouDo', 'reflexiveDiscardWhenYouDo', 'reflexiveConvertWhenYouDo',
  'reflexiveBoundGraveyardSelfExileWhenYouDo', 'reflexiveGraveyardExileWhenYouDo',
  'reflexiveExileToOwnersGraveyardWhenYouDo', 'reflexiveTapThenTarget', 'counterPlacementTrigger',
  'chooseLookedAtCardsDestinationChoice', 'chooseManaColorsChoice', 'choosePileFromSplitChoice',
  'choosePlayerForTwoPileSplitChoice', 'choosePlayerForLookedAtCardsChoice', 'ventureChooseDungeon',
  'ventureChooseRoom', 'unlessActionCostChoice', 'unlessActionCostSelection', 'grantPlayableFromExileChoice',
  'moveChosenHandCardToLibraryChoice', 'moveChosenHandCardToExileChoice', 'dungeonRoomFreeCastFromHandChoice',
  'dungeonRoomPenaltyChoice', 'dungeonRoomThroneChoice', 'dieRollNudgeKind', 'diceExchangePermanentId',
  'attachEquipmentToPermanentChoice', 'sacrificeAnotherPermanentForBenefitChoice', 'optionalDiscardThenDrawChoice',
  'chooseDiscardPlanChoice', 'payManaToLookAndChooseCardChoice', 'prisonersDilemmaChoice', 'extraVoteOffer',
];

const DECLINE_IDS = ['decline', 'no', 'dont', 'none', 'stop'];

function choiceId(option: any): string {
  if (typeof option === 'string') return option;
  if (typeof option === 'number') return String(option);
  return String(option?.id ?? option?.modeId ?? option?.value ?? '');
}

export function resolutionChoiceOptionIds(step: any): string[] {
  const list = step?.type === ResolutionStepType.MODE_SELECTION ? step?.modes : step?.options;
  return (Array.isArray(list) ? list : []).filter((o: any) => o?.disabled !== true).map(choiceId).filter(Boolean);
}

function irStep(s: any): any {
  if (!s.oracleIrChoiceStepJson) return null;
  try {
    const parsed = JSON.parse(String(s.oracleIrChoiceStepJson));
    return Array.isArray(parsed) ? parsed[0] : parsed;
  } catch {
    return null;
  }
}

const EMPTY = { selections: [] as string[], cancelled: false };
/** The handler's own decline path, for prompts that have no decline option. */
const HANDLER_DECLINE = { selections: [] as string[], cancelled: true };

function optionPolicy(s: any): ResolutionTimeChoicePolicy | null {
  if (!has(s, OPTION_FAMILIES)) return null;
  if (s.optionalPaymentPayChoiceId === 'pay_forecast') return null;
  const ids = resolutionChoiceOptionIds(s);
  if (ids.length === 0) return null;
  const optional = s.mandatory === false;
  const declared = String(s.optionalPaymentDeclineChoiceId || '');
  let declineId = declared && ids.includes(declared) ? declared : '';
  if (!declineId && s.oracleIrTargetedPlayerAction !== 'guess_in_hand') {
    declineId = DECLINE_IDS.find((id) => ids.includes(id)) || '';
    if (!declineId && optional) declineId = ['keep', 'pass'].find((id) => ids.includes(id)) || '';
  }
  if (declineId) return { canDecline: true, declineChoiceId: declineId, decline: { selections: [declineId], cancelled: false } };
  if (s.minSelections !== undefined && s.minSelections !== null && Number(s.minSelections) === 0) return { canDecline: true, decline: EMPTY };
  if (optional) return { canDecline: true, decline: HANDLER_DECLINE };
  return { canDecline: false };
}

function modePolicy(s: any): ResolutionTimeChoicePolicy | null {
  if (s.type === ResolutionStepType.MODE_SELECTION) {
    if (!has(s, ['effectProgramPrompt']) && s.modeSelectionPurpose !== 'modalSpellResolve') return null;
    if (s.minModes !== undefined && Number(s.minModes) === 0) return { canDecline: true, decline: EMPTY };
  } else if (!has(s, ['oracleIrChoiceStepJson', 'triggerData', 'keywordCounterChoiceData'])) return null;
  if (resolutionChoiceOptionIds(s).length === 0) return null;
  return s.mandatory === false ? { canDecline: true, decline: HANDLER_DECLINE } : { canDecline: false };
}

export function resolutionChoiceSelectableCardIds(s: any): string[] {
  const allowed = new Set<string>((Array.isArray(s.selectableCardIds) ? s.selectableCardIds : []).map(String));
  const blocked = new Set<string>((Array.isArray(s.nonSelectableCards) ? s.nonSelectableCards : []).map((c: any) => String(c?.id || '')));
  return (Array.isArray(s.availableCards) ? s.availableCards : [])
    .map((c: any) => String(c?.id || ''))
    .filter((id: string) => id && (allowed.size === 0 || allowed.has(id)) && !blocked.has(id));
}

const COUNT = '(?:a|an|one|two|three|four|five|six|seven|eight|nine|ten|x|\\d+)';
const QUANTITY_ONLY = new RegExp('^(?:' + COUNT + '\\s+)?cards?$', 'i');
const SEARCH_FOR = /\bsearch(?:es)?\s+(?:your|their|that player's|target player's|target opponent's|an opponent's)\s+library\s+for\s+([^,.;]+)/i;

function filterIsEmpty(filter: any): boolean {
  if (!filter || typeof filter !== 'object') return true;
  return Object.values(filter).every((v) => v === undefined || v === null || v === false || v === '' || (Array.isArray(v) && v.length === 0));
}

/** 'quality' | 'quantity' for a plain search of a library, else null (looks, other zones, follow-up picks). */
function classifySearch(s: any, ir: any): 'quality' | 'quantity' | null {
  if (String(s.searchZone || 'library') !== 'library' || (Array.isArray(s.searchZones) && s.searchZones.length > 0)) return null;
  if (s.shuffleOnlyIfSelectedFromLibrary || s.archmageAscensionSearchInstead || s.lookAtLibraryTop) return null;
  if (s.remainderDestination && s.remainderDestination !== 'shuffle') return null;
  const text = String(s.searchCriteria || '').trim();
  const description = String(s.description || '');
  if (ir) {
    if (ir.kind !== 'search_library' || ir.opponentChoosesTwo) return null;
    if (s.oracleIrControllerId && String(s.oracleIrControllerId) !== String(s.playerId)) return null;
    const raw = String(ir.raw || text);
    if (/\b(?:graveyard|hand|outside the game)\b/i.test(raw.split(/\bfor\b/i)[0])) return null;
    const criteria = String(ir.criteria?.text ?? ir.criteria?.raw ?? '').trim();
    if (!criteria || QUANTITY_ONLY.test(criteria) || /^(?:any|any card|card)$/i.test(criteria)) {
      const m = SEARCH_FOR.exec(raw);
      const what = m ? m[1].trim().replace(/\s+(?:and|then)\s+.*$/i, '') : '';
      if (what && !QUANTITY_ONLY.test(what) && !/^(?:up to|any number of|that many)\s+cards?$/i.test(what)) return 'quality';
      return filterIsEmpty(s.filter) ? 'quantity' : 'quality';
    }
    return 'quality';
  }
  if (s.shuffleAfter === false) return null;
  const both = description + ' ' + text;
  if (/\b(?:look at|reveal) the top\b|\btop\s+\w+\s+cards?\b|\bchoose\b/i.test(both)) return null;
  if (!/\bsearch/i.test(both)) return null;
  const m = SEARCH_FOR.exec(text) || SEARCH_FOR.exec(description);
  const what = (m ? m[1] : text).trim().replace(/\s+(?:and|then)\s+.*$/i, '');
  if (/^any cards?$/i.test(what) || QUANTITY_ONLY.test(what)) return filterIsEmpty(s.filter) ? 'quantity' : 'quality';
  return what ? 'quality' : null;
}

function searchPolicy(s: any): ResolutionTimeChoicePolicy {
  const ir = irStep(s);
  const available = resolutionChoiceSelectableCardIds(s).length;
  const stored = Math.max(0, Number(s.minSelections ?? 0) || 0);
  const kind = classifySearch(s, ir);
  const raw = String(ir?.raw || s.searchCriteria || '');
  let min = stored;
  if (kind === 'quality') min = 0; // CR 701.23b: a hidden-zone search for a stated quality may fail to find.
  else if (kind === 'quantity' && ir && ir.optional !== true && ir.maxResults !== 'any_number' && !/\b(?:up to|any number)\b/i.test(raw)) {
    // CR 701.23d: a search for a quantity of cards must find that many, or as many as possible.
    const max = Number(s.maxSelections);
    const constrained = s.requireDifferentNames || s.maxTypes || s.maxTotalManaValue !== undefined || s.splitDestination === true;
    min = constrained || !Number.isFinite(max) ? Math.min(Math.max(stored, 1), available) : Math.min(max, available);
  } else if (kind === 'quantity' && !ir && SEARCH_FOR.test(raw + ' ' + String(s.description || ''))
    && !/\b(?:up to|any number|may)\b/i.test(raw + ' ' + String(s.description || ''))) {
    min = Math.min(Math.max(stored, 1), available);
  }
  if (min > 0) {
    // An optional pick whose stored minimum is above zero can only be declined as a whole.
    if (s.mandatory === false && (kind === null || ir?.optional === true)) return { canDecline: true, decline: HANDLER_DECLINE, minSelections: min };
    return { canDecline: false, minSelections: min };
  }
  // Declining "you may search" skips the search and its shuffle. With later steps pending, take none instead.
  const skipsSearch = kind !== null && ir?.optional === true && !s.oracleIrResumeStepsJson;
  return { canDecline: true, decline: skipsSearch ? HANDLER_DECLINE : EMPTY, minSelections: 0 };
}

export function getResolutionTimeChoicePolicy(step: unknown): ResolutionTimeChoicePolicy | null {
  const s = step as any;
  if (!s || has(s, EXCLUDED)) return null;
  if (s.type === ResolutionStepType.X_VALUE_SELECTION && s.oracleIrCounterMoveAmountChoice) return { canDecline: false };
  switch (s.type) {
    case ResolutionStepType.OPTION_CHOICE: return optionPolicy(s);
    case ResolutionStepType.MODE_SELECTION:
    case ResolutionStepType.MODAL_CHOICE: return modePolicy(s);
    case ResolutionStepType.LIBRARY_SEARCH: return searchPolicy(s);
    default: return null;
  }
}

/** The handler-level answer for declining this step. */
export function resolutionChoiceDeclineAnswer(step: any, policy: ResolutionTimeChoicePolicy): { selections: string[]; cancelled: boolean; splitAssignments?: { toBattlefield: string[]; toHand: string[] } } {
  const answer = { selections: [...(policy.decline?.selections || [])], cancelled: policy.decline?.cancelled === true };
  const split = step?.type === ResolutionStepType.LIBRARY_SEARCH
    && (step.splitDestination === true || String(step.destination || '').toLowerCase() === 'split');
  return split && !answer.cancelled ? { ...answer, splitAssignments: { toBattlefield: [], toHand: [] } } : answer;
}
