import type { KnownCardRef } from '../../../shared/src';
import type { OptionChoiceOption } from '../components/OptionChoiceModal';
import { decorateOptionalPaymentCost } from './optionalPaymentCostUi';
import { decorateBatch24OptionChoice } from './batch24ChoicePresentation';

/**
 * Generic resolution choice primitives (task D6).
 *
 * New server step kinds should map onto these shapes so the client reuses
 * existing modals instead of growing bespoke handlers per IR step.
 */

export const GENERIC_OPTION_CHOICE_STEP_TYPES = new Set([
  'option_choice',
  'modal_choice',
  'riot_choice',
  'unleash_choice',
  'fabricate_choice',
  'tribute_choice',
  'basic_land_type_choice',
  // Replacement / trigger-order style choices that already ship options[].
  'choose_replacement',
  'replacement_choice',
  'order_triggers',
]);

/** Step types with dedicated UI — do not route via generic option fallback. */
const SPECIALIZED_STEP_TYPES = new Set([
  'discard_selection',
  'hand_to_bottom',
  'kynaios_choice',
  'mana_color_selection',
  'counter_distribution',
  'damage_division',
  'x_value_selection',
  'number_choice',
  'mana_payment_choice',
  'extort_payment',
  'mutate_target_selection',
  'graveyard_selection',
  'soulshift_target',
  'haunt_target',
  'two_pile_split',
  'tap_untap_target',
  'fight_target',
  'counter_target',
  'counter_movement',
  'station_creature_selection',
  'life_payment',
  'return_controlled_permanent_choice',
  'hideaway_choice',
  'repeated_zone_draft',
  'join_forces',
  'tempting_offer',
  'player_choice',
  'cascade',
  'scry',
  'surveil',
  'bottom_order',
  'proliferate',
  'life_redistribution',
  'fateseal',
  'clash',
  'vote',
  'ponder_effect',
  'lim_duls_vault',
  'dance_with_calamity',
  'dance_with_calamity_cast',
  'library_search',
  'opening_hand_actions',
  'color_choice',
  'card_name_choice',
  'creature_type_choice',
  'mode_selection',
  'additional_cost_payment',
  'squad_cost_payment',
  'explore_decision',
  'batch_explore_decision',
  'target_selection',
  'mentor_target',
  'modular_choice',
  'exploit_choice',
  'upkeep_sacrifice',
  'trigger_order',
]);

export function isGenericNumberChoiceStep(step: Record<string, unknown> | null | undefined): boolean {
  if (!step) return false;
  const type = String(step.type || '');
  return type === 'number_choice' || type === 'x_value_selection';
}

export function isNamedGenericOptionChoiceStep(step: Record<string, unknown> | null | undefined): boolean {
  if (!step) return false;
  return GENERIC_OPTION_CHOICE_STEP_TYPES.has(String(step.type || ''));
}

/**
 * Fallback for future IR steps: if the server sends a novel type but includes
 * a standard options payload, render the generic option modal.
 */
export function isGenericOptionChoiceFallbackStep(step: Record<string, unknown> | null | undefined): boolean {
  if (!step) return false;
  const type = String(step.type || '');
  if (!type || SPECIALIZED_STEP_TYPES.has(type) || GENERIC_OPTION_CHOICE_STEP_TYPES.has(type)) {
    return false;
  }
  if (step.importWipeConfirm === true || step.judgeConfirm === true) return false;
  if (step.opponentMayPayChoice === true) return false;
  if (step.mayAbilityPrompt === true || step.optionalTriggeredAbilityPrompt === true) return false;
  if (
    step.effectProgramPrompt === true &&
    (step.effectProgramFamily === 'optional_triggered_ability' ||
      step.effectProgramFamily === 'optional_payment')
  ) {
    return false;
  }
  return Array.isArray(step.options) && step.options.length > 0;
}

export interface PendingSpellXSelectionState {
  stepId: string;
  cardName: string;
  description: string;
  minValue: number;
  maxValue: number;
  xCount?: number;
  affordableXHint?: number;
  /** Mana paid per X (e.g. "{1}" for Well of Lost Dreams); drives the cost preview in the X modal. */
  costPerX?: string;
  /** UI38: required step (no Cancel in the X modal). */
  mandatory?: boolean;
  /** UI38: Minion of the Wastes / Nameless Race "pay any amount of life" step. */
  asEntersPayAnyLife?: boolean;
  /** UI39: player-initiated mandatory X (cast X / Replicate / planeswalker X) the server lets the player back out of. */
  cancellable?: boolean;
}

export function buildPendingSpellXSelectionFromStep(
  step: Record<string, unknown>,
): PendingSpellXSelectionState {
  return {
    stepId: String(step.id || ''),
    cardName: String(step.sourceName || step.cardName || 'Spell'),
    description: String(step.description || ''),
    minValue: Math.max(0, Number(step.minValue ?? step.minX ?? 0)),
    maxValue: Math.max(0, Number(step.maxValue ?? step.maxX ?? 20)),
    costPerX: typeof step.costPerX === 'string' && step.costPerX.trim() ? step.costPerX.trim() : undefined,
    xCount: Number.isFinite(step.xCount) ? Math.max(1, Number(step.xCount)) : undefined,
    affordableXHint: Number.isFinite(step.affordableXHint)
      ? Math.max(0, Number(step.affordableXHint))
      : undefined,
    mandatory: step.mandatory === true,
    asEntersPayAnyLife: step.asEntersPayAnyLife === true,
    cancellable: step.spellCastXSelection === true || step.spellCastReplicateSelection === true || step.planeswalkerLoyaltyX === true,
  };
}

export interface GenericOptionChoiceRequestShape {
  gameId: string;
  stepId: string;
  sourceId?: string;
  sourceName: string;
  sourceImage?: string;
  causeName?: string;
  causeImage?: string;
  causeLabel?: string;
  description: string;
  options: OptionChoiceOption[];
  minSelections: number;
  maxSelections: number;
  mandatory: boolean;
  /** Step type ('option_choice' | 'modal_choice' | ...), used for decline button labels. */
  stepType?: string;
  resolutionTimeChoice?: boolean;
  canDecline?: boolean;
  declineChoiceId?: string;
}

function readOptionalStepString(step: Record<string, unknown>, key: string): string | undefined {
  const text = String(step[key] || '').trim();
  return text || undefined;
}

export function readResolutionPromptCause(step: Record<string, unknown>): {
  causeName?: string;
  causeImage?: string;
  causeLabel?: string;
} {
  const causeName = readOptionalStepString(step, 'causeName');
  if (!causeName) return {};
  return {
    causeName,
    causeImage: readOptionalStepString(step, 'causeImage'),
    causeLabel: readOptionalStepString(step, 'causeLabel'),
  };
}

/** Force-style pitch prompts: make sure the colour requirement is visible. */
export function withPitchColorRequirement(step: Record<string, unknown>): string {
  const description = String(step.description || '');
  const word = typeof step.forcePitchColorWord === 'string' ? step.forcePitchColorWord.trim() : '';
  if (step.forceOfWillExileChoice !== true || !word) return description;
  if (new RegExp(`\\b${word}\\b`, 'i').test(description)) return description;
  const req = `Requirement: exile a ${word} card from your hand.`;
  return description ? `${description} ${req}` : req;
}

export function buildGenericOptionChoiceRequestFromStep(
  step: Record<string, unknown>,
  gameId: string,
  mandatory: boolean,
): GenericOptionChoiceRequestShape {
  return {
    gameId,
    stepId: String(step.id || ''),
    sourceId: step.sourceId != null ? String(step.sourceId) : undefined,
    sourceName: String(step.sourceName || 'Make a Choice'),
    sourceImage: typeof step.sourceImage === 'string' ? step.sourceImage : undefined,
    ...readResolutionPromptCause(step),
    ...(decorateBatch24OptionChoice(step, withPitchColorRequirement(step), decorateOptionalPaymentCost(step, Array.isArray(step.options) ? step.options as OptionChoiceOption[] : [])) as { description: string; options: OptionChoiceOption[] }),
    minSelections: Number(step.minSelections ?? 0),
    maxSelections: Number(step.maxSelections ?? 1),
    mandatory,
    stepType: String(step.type || ''),
    ...(step.resolutionTimeChoice === true ? { resolutionTimeChoice: true } : {}),
    ...(typeof step.canDecline === 'boolean' ? { canDecline: step.canDecline } : {}),
    ...(typeof step.declineChoiceId === 'string' && step.declineChoiceId ? { declineChoiceId: step.declineChoiceId } : {}),
  };
}

export type LibrarySearchMoveTo = 'hand' | 'battlefield' | 'top' | 'graveyard' | 'exile' | 'split';

const LIBRARY_SEARCH_DESTINATIONS = new Set<LibrarySearchMoveTo>([
  'hand',
  'battlefield',
  'top',
  'graveyard',
  'exile',
]);

export function resolveLibrarySearchMoveTo(step: Record<string, unknown>): LibrarySearchMoveTo {
  if (step.splitDestination === true) return 'split';
  const destination = String(step.destination || 'hand') as LibrarySearchMoveTo;
  return LIBRARY_SEARCH_DESTINATIONS.has(destination) ? destination : 'hand';
}

export function isGraveyardSourceLibrarySearchStep(step: Record<string, unknown>): boolean {
  const haystack = `${String(step.searchCriteria || '')} ${String(step.description || '')}`.toLowerCase();
  return haystack.includes('graveyard');
}

export function isHandSourceLibrarySearchStep(step: Record<string, unknown>): boolean {
  const haystack = `${String(step.searchCriteria || '')} ${String(step.description || '')} ${String(step.searchZone || '')}`.toLowerCase();
  return haystack.includes('from your hand') || haystack.includes('from hand') || String(step.searchZone || '') === 'hand';
}

export interface LibrarySearchModalStateShape {
  cards: KnownCardRef[];
  nonSelectableCards: KnownCardRef[];
  revealedCards: KnownCardRef[];
  castableWhileSearchingCards: KnownCardRef[];
  title: string;
  description: string;
  filter: {
    supertypes?: string[];
    types?: string[];
    subtypes?: string[];
    maxCmc?: number;
    minCmc?: number;
    maxPower?: number;
    minPower?: number;
    maxToughness?: number;
    minToughness?: number;
    colors?: string[];
  };
  minSelections: number;
  maxSelections: number;
  maxTotalManaValue?: number;
  moveTo: LibrarySearchMoveTo;
  shuffleAfter: boolean;
  targetPlayerId?: string;
  splitDestination: boolean;
  toBattlefield: number;
  toHand: number;
  entersTapped: boolean;
  mandatory: boolean;
  stepId: string;
  resolutionTimeChoice?: boolean;
  canDecline?: boolean;
}

function normalizeLibrarySearchCard(card: unknown): KnownCardRef | null {
  if (!card || typeof card !== 'object') return null;
  const entry = card as Record<string, unknown>;
  const id = String(entry.id || '').trim();
  if (!id) return null;
  const existingUris =
    entry.image_uris && typeof entry.image_uris === 'object'
      ? (entry.image_uris as KnownCardRef['image_uris'])
      : undefined;
  const imageUrl = String(
    entry.imageUrl
    || entry.image_url
    || (existingUris as any)?.normal
    || (existingUris as any)?.small
    || '',
  ).trim();
  return {
    ...(entry as unknown as KnownCardRef),
    id,
    ...(imageUrl && !existingUris
      ? { image_uris: { normal: imageUrl, small: imageUrl } }
      : {}),
  };
}

export function buildLibrarySearchModalStateFromStep(
  step: Record<string, unknown>,
): LibrarySearchModalStateShape {
  const sourceName = String(step.sourceName || '').trim();
  const searchCriteria = String(step.searchCriteria || '').trim();
  const stepDescription = String(step.description || '').trim();
  const fromGraveyard = isGraveyardSourceLibrarySearchStep(step);
  const fromHand = isHandSourceLibrarySearchStep(step);
  // UI40: linked-exile picks (Assimilation Assessor / Borg Cube 'a creature card exiled with it').
  const fromExile = !fromGraveyard && !fromHand && String(step.searchZone || '') === 'exile';
  const defaultTitle = fromExile
    ? (sourceName ? `${sourceName}: Choose from exile` : 'Choose from exile')
    : fromGraveyard
    ? (sourceName ? `${sourceName}: Choose from graveyard` : 'Choose from graveyard')
    : fromHand
      ? (sourceName ? `${sourceName}: Choose from hand` : 'Choose from hand')
      : (sourceName || 'Search Library');
  const defaultDescription = fromExile
    ? (searchCriteria || stepDescription || 'Choose an exiled card')
    : fromGraveyard
    ? (searchCriteria || stepDescription || 'Choose a card from your graveyard')
    : fromHand
      ? (searchCriteria || stepDescription || 'Choose cards from your hand')
      : (stepDescription || searchCriteria || 'Search your library');

  return {
    cards: Array.isArray(step.availableCards) ? (step.availableCards as unknown[]).map(normalizeLibrarySearchCard).filter((c): c is KnownCardRef => Boolean(c)) : [],
    nonSelectableCards: Array.isArray(step.nonSelectableCards) ? (step.nonSelectableCards as unknown[]).map(normalizeLibrarySearchCard).filter((c): c is KnownCardRef => Boolean(c)) : [],
    revealedCards: Array.isArray(step.revealedCards) ? (step.revealedCards as unknown[]).map(normalizeLibrarySearchCard).filter((c): c is KnownCardRef => Boolean(c)) : [],
    castableWhileSearchingCards: Array.isArray(step.castableWhileSearchingCards)
      ? (step.castableWhileSearchingCards as unknown[]).map(normalizeLibrarySearchCard).filter((c): c is KnownCardRef => Boolean(c))
      : [],
    title: defaultTitle,
    description: defaultDescription,
    filter: (step.filter && typeof step.filter === 'object' ? step.filter : {}) as LibrarySearchModalStateShape['filter'],
    minSelections: Math.max(0, Number(step.minSelections ?? 0)),
    maxSelections: Math.max(0, Number(step.maxSelections ?? 1)),
    maxTotalManaValue: Number.isFinite(Number(step.maxTotalManaValue))
      ? Number(step.maxTotalManaValue)
      : undefined,
    moveTo: resolveLibrarySearchMoveTo(step),
    shuffleAfter: step.shuffleAfter !== false,
    targetPlayerId: step.targetPlayerId != null
      ? String(step.targetPlayerId)
      : step.playerId != null
        ? String(step.playerId)
        : undefined,
    splitDestination: step.splitDestination === true,
    toBattlefield: Math.max(0, Number(step.toBattlefield ?? 0)),
    toHand: Math.max(0, Number(step.toHand ?? 0)),
    entersTapped: step.entersTapped === true,
    mandatory: step.mandatory !== false,
    stepId: String(step.id || ''),
    ...(step.resolutionTimeChoice === true ? { resolutionTimeChoice: true } : {}),
    ...(typeof step.canDecline === 'boolean' ? { canDecline: step.canDecline } : {}),
  };
}
