/**
 * socket/resolution-handlers/resolutionTimeOptionalChoice.ts
 *
 * Optional (minTargets 0) TARGET_SELECTION prompts raised while a spell or ability resolves, such as
 * "Choose up to one creature. Destroy the rest." (Duneblast). The only answers are a selection or an
 * empty selection ("choose none"); cancelling would drop the rest of the resolution, so it is refused.
 * Prompts raised while casting a spell or activating an ability are not covered and keep their rollback.
 *
 * Option, mode and library-search prompts are covered through resolutionTimeChoicePolicy.ts.
 *
 * Public entry symbols: isResolutionTimeOptionalChoice, isResolutionTimeChoice, resolutionTimeChoiceClientFields,
 * RESOLUTION_TIME_CHOICE_CANCEL_ERROR.
 */
import { ResolutionStepType } from "../../state/resolution/index.js";
import { isCancellableSpellCostStep } from "./persistPlayerInitiatedStepCancel.js";
import { getResolutionTimeChoicePolicy } from "./resolutionTimeChoicePolicy.js";

export const RESOLUTION_TIME_CHOICE_CANCEL_ERROR = {
  code: "STEP_MANDATORY",
  message: "This choice is made while resolving and cannot be cancelled. Choose, or choose none.",
};

/** Cast, activation and payment prompts, plus prompts whose own handler owns cancellation. */
const EXCLUDED_MARKERS = [
  'spellCastContext', 'spellAnyNumberSacrificeCost', 'spellCostsAfterTargets', 'spellCostBeforePayment',
  'battlefieldAbilityTargetSelection', 'preCostAbilityTargetSelection', 'deferredActivationCost',
  'payXEnergyActivationStage', 'craftMaterialSelection', 'planeswalkerAbility', 'crewAbility',
  'sacrificeAbilityAsCost', 'removeCountersAbilityAsCost', 'returnToHandAbilityAsCost', 'exileAbilityAsCost',
  'tapCreaturesCost', 'graveyardCastSacrificeAsCost', 'graveyardSpellCastTargetSelection',
  'graveyardExileAbilityTargetSelection', 'scavengeTargetSelection', 'opponentTargetChooserSelection',
  'opponentSelection', 'attackCostPermanentPayment', 'wardPayment', 'keywordBlight',
  'oracleIrAnyPlayerMayPaymentSelection', 'oracleIrLibraryChaosTargetSelection', 'oracleIrSacrificeFrame',
  'retargetSpellCopyTargetSelection', 'retargetAbilityCopyTargetSelection',
  'attachEquipmentToPermanentSelectEquipment', 'effectProgramPrompt', 'rulesChoiceGroupId',
];

const RESOLUTION_MARKERS = [
  'oracleIrKeeperChoice', 'oracleIrChoiceStepJson', 'oracleIrSweepChoiceKind', 'oracleIrActionLikeBatchId',
  'oracleIrTargetedPlayerAction', 'chooseThenSacrificeRestChoice', 'targetedTriggeredAbility',
  'soldierProgramCounters',
];

const RESOLUTION_ACTIONS = new Set([
  'soulbond_pair', 'destroy_artifact_enchantment', 'self_become_copy_of_creature',
  'other_become_copy_of_creature', 'move_graveyard_card_to_hand', 'move_graveyard_card_to_battlefield',
]);

export function isResolutionTimeOptionalChoice(step: unknown): boolean {
  const s = step as Record<string, any> | null | undefined;
  if (!s || s.type !== ResolutionStepType.TARGET_SELECTION) return false;
  if (s.minTargets === undefined || s.minTargets === null || Number(s.minTargets) !== 0) return false;
  if (EXCLUDED_MARKERS.some((key) => Boolean(s[key]))) return false;
  // An empty answer must be legal for the whole prompt.
  if (s.perOpponent === true && Number(s.minTargetsPerOpponent ?? 0) > 0) return false;
  const grouping = s.targetGrouping;
  if (grouping && (Number(grouping.minTargetsPerGroup ?? 0) > 0
    || (Array.isArray(grouping.groups) && grouping.groups.some((g: any) => g?.required === true || Number(g?.minTargets ?? 0) > 0)))) return false;
  return RESOLUTION_MARKERS.some((key) => Boolean(s[key])) || RESOLUTION_ACTIONS.has(String(s.action || ''));
}

/** Any covered choice made while resolving: it cannot be cancelled. */
export function isResolutionTimeChoice(step: unknown): boolean {
  return isResolutionTimeOptionalChoice(step) || getResolutionTimeChoicePolicy(step) !== null;
}

/** Fields added to the prompt the client receives, so it can hide Cancel and offer a decline. */
export function resolutionTimeChoiceClientFields(step: unknown): {
  resolutionTimeChoice?: true; cancellable?: boolean; canDecline?: boolean; declineChoiceId?: string; minSelections?: number;
} {
  if (isResolutionTimeOptionalChoice(step)) return { resolutionTimeChoice: true, cancellable: false };
  const policy = getResolutionTimeChoicePolicy(step);
  if (!policy) {
    return (step as any)?.type === ResolutionStepType.SQUAD_COST_PAYMENT && isCancellableSpellCostStep(step as any)
      ? { cancellable: true } : {};
  }
  return {
    resolutionTimeChoice: true,
    cancellable: false,
    canDecline: policy.canDecline,
    ...(policy.declineChoiceId ? { declineChoiceId: policy.declineChoiceId } : {}),
    ...(policy.minSelections !== undefined ? { minSelections: policy.minSelections } : {}),
  };
}
