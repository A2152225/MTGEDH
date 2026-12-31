import { isGenericPlayerChoiceBridgeable } from './oracleIrServerZoneSync-handlers/oracleIrServerGenericPlayerChoicePrompts.js';
import { isSweepOrInteractivePlayerChoiceBridgeable } from './oracleIrServerZoneSync-handlers/oracleIrServerSweepChoicePrompts.js';
import { isChooseThenKeepCompound } from '../../../../rules-engine/src/oracleIRChoosePermanentKeeper.js';
import type { PlayerID } from '../../../../shared/src/index.js';
import type { OracleEffectStep } from '../../../../rules-engine/src/oracleIR.js';
import type { OracleIRExecutionContext, OracleIRExecutionOptions } from '../../../../rules-engine/src/oracleIRExecutor.js';
import type { ChoiceResponse } from '../../../../rules-engine/src/choiceEventsTypes.js';
import {
  buildEffectProgramFromOracleIR,
  createEffectProgramRuntime,
  type EffectProgram,
} from '../../../../rules-engine/src/effectProgram.js';
import {
  createOracleIREffectProgramHandlers,
  runOracleEffectProgram,
} from '../../../../rules-engine/src/effectProgramOracleRunner.js';
import type { GameContext } from '../context.js';
import { startEffectProgramResolution } from '../effects/effectProgramResolutionService.js';

function villainousEffectProgramTargetBindings(
  irCtx: OracleIRExecutionContext,
  state: any,
  fallbackControllerId: string,
): {
  readonly chosenObjectIds?: readonly string[];
  readonly controllerByObjectId?: Readonly<Record<string, string>>;
  readonly apnapPlayerIds?: readonly string[];
} {
  const ids = Array.from(new Set(
    [
      ...((((irCtx as any).chosenObjectIds as unknown[]) || [])),
      ...(((irCtx.selectorContext?.chosenObjectIds as unknown[]) || [])),
      irCtx.targetPermanentId,
      irCtx.targetCreatureId,
      irCtx.selectorContext?.targetPermanentId,
      irCtx.selectorContext?.targetCreatureId,
    ].map((value) => String(value || '').trim()).filter(Boolean),
  ));
  const controllerByObjectId: Record<string, string> = {};
  for (const permanent of (Array.isArray(state?.battlefield) ? state.battlefield : [])) {
    const id = String(permanent?.id || '').trim();
    if (!id || !ids.includes(id)) continue;
    const controller = String(permanent?.controller || '').trim();
    if (controller) controllerByObjectId[id] = controller;
  }
  const players = (Array.isArray(state?.players) ? state.players : [])
    .map((player: any) => String(player?.id || '').trim())
    .filter(Boolean);
  const turnOrder = (
    Array.isArray(state?.turnOrder) && state.turnOrder.length > 0 ? state.turnOrder : players
  ).map((id: unknown) => String(id || '').trim()).filter(Boolean);
  if (turnOrder.length === 0) {
    return {
      ...(ids.length > 0 ? { chosenObjectIds: ids } : {}),
      ...(Object.keys(controllerByObjectId).length > 0 ? { controllerByObjectId } : {}),
    };
  }
  const activeIndexRaw = Number(state?.activePlayerIndex);
  const fallbackIndex = turnOrder.indexOf(String(fallbackControllerId || '').trim());
  const start = Number.isFinite(activeIndexRaw) && activeIndexRaw >= 0 && activeIndexRaw < turnOrder.length
    ? Math.floor(activeIndexRaw)
    : fallbackIndex >= 0 ? fallbackIndex : 0;
  return {
    ...(ids.length > 0 ? { chosenObjectIds: ids } : {}),
    ...(Object.keys(controllerByObjectId).length > 0 ? { controllerByObjectId } : {}),
    apnapPlayerIds: [...turnOrder.slice(start), ...turnOrder.slice(0, start)],
  };
}
import {
  buildShadowProbeContext,
  hydrateOracleIRPlayerZonesFromContext,
  snapshotGraveyardCardIds,
  syncOracleIRPlayerZonesToContext,
} from './oracleIrServerZoneSync.js';
import { debug, debugWarn } from '../../utils/debug.js';
import { isOracleIrOptionalStepBridgedToDedicatedResolutionPrompt } from '../../../../rules-engine/src/oracleIRPerPlayerOptional.js';
import { resolveTriggeredAbilityControllerId } from './triggerSourceUtils.js';
import { isAnyNumberTapOrUntapStep } from '../../../../rules-engine/src/oracleIRExecutorTapAnyNumberSelection.js';

const EFFECT_PROGRAM_ORCHESTRATION_KINDS = new Set<string>([
  'choose_mode',
  'fateseal',
  'clash',
  'player_choice',
]);

const OPTIONAL_NO_CHOICE_KINDS = new Set<string>([
  'grant_exile_permission',
  'grant_graveyard_permission',
  'grant_graveyard_keyword_ability',
  'modify_graveyard_permissions',
  // Optional tutors queue LIBRARY_SEARCH directly (optional flag + filtered cards).
  'search_library',
  // Optional look-at-top steps queue LIBRARY_SEARCH via applyOracleIRStepsOnServer bridge.
  'look_choose_from_top',
  'look_select_top',
  // Optional put-from-hand queues LIBRARY_SEARCH via move_zone player_choice bridge.
  'move_zone',
  'tap_matching_permanents',
  // Mill-from-among may-cast queues GRAVEYARD_SELECTION (Summons of Saruman family).
  'may_cast_from_among',
  // Opponent free-cast from hand → copy or draw (Troi) queues hand selection.
  'opponent_may_cast_from_hand_copy_or_draw',
]);

const SEQUENTIAL_CHOICE_KINDS = new Set<string>([
  'choose_mode',
  'choose_color',
  'choose_creature_type',
  'choose_card_name',
  'choose_opponent',
  'choose_target_creature',
  'player_choice',
  'fateseal',
  'clash',
  'scry',
  'surveil',
  'discard',
  'sacrifice',
  'unless_pays_mana',
  'unless_pays_life',
  'unless_discards',
  'explore',
  'proliferate',
  'populate',
  'look_top',
  'look_choose_from_top',
  'look_select_top',
  'reveal_top',
  'move_zone',
  'grant_graveyard_permission',
  'modify_graveyard_permissions',
  'attach',
]);

function isDirectIrOptionalRepeatOrEachPlayerMayDiscard(step: OracleEffectStep): boolean {
  const raw = String((step as { raw?: string }).raw || '');
  if (step.kind === 'conditional' && /you may repeat this process/i.test(raw || String((step as { condition?: { raw?: string } }).condition?.raw || ''))) {
    return true;
  }
  return step.kind === 'discard' && /\beach player may discard\b/i.test(raw);
}

function stepOptionalRequiresChoice(step: OracleEffectStep): boolean {
  if ((step as { optional?: boolean }).optional !== true) return false;
  if (isDirectIrOptionalRepeatOrEachPlayerMayDiscard(step)) return false;
  if (isOracleIrOptionalStepBridgedToDedicatedResolutionPrompt(step)) return false;
  if (step.kind === 'create_token' && (step as { optional?: boolean }).optional === true) return false;
  // "You may tap any number of untapped Gates": direct IR queues TAP_UNTAP_TARGET, where choosing none declines.
  if (isAnyNumberTapOrUntapStep(step)) return false;
  // "Choose up to N target …" is on-cast targeting, not a resolution may yes/no.
  if (String(step.kind || '').startsWith('choose_target_')) return false;
  return !OPTIONAL_NO_CHOICE_KINDS.has(String(step.kind || ''));
}

/** True when Effect Program would wrap an optional oracle step in a may Yes/No choice. */
export function oracleIrEffectProgramWouldPresentOptionalMay(
  steps: readonly OracleEffectStep[],
): boolean {
  if (!Array.isArray(steps) || steps.length === 0) return false;
  if (steps.some((step) => stepOptionalRequiresChoice(step))) return true;
  // Lone optional create_token stays on direct IR (stepOptionalRequiresChoice false),
  // but create_token + follow-up is EP-owned and still wraps a may-choice.
  return hasOptionalCreateTokenWithFollowUp(steps);
}

function countSequentialChoiceSteps(steps: readonly OracleEffectStep[]): number {
  let count = 0;
  for (const step of steps) {
    if (!step || step.kind === 'unknown') continue;
    if (SEQUENTIAL_CHOICE_KINDS.has(String(step.kind))) {
      count += 1;
      continue;
    }
    if (stepOptionalRequiresChoice(step)) {
      count += 1;
    }
  }
  return count;
}

const PREFIXED_CHOICE_STEP_KINDS = [
  'choose_creature_type',
  'choose_color',
  'choose_card_name',
  'choose_opponent',
] as const;

function hasPrefixedChoiceWithFollowUpSteps(steps: readonly OracleEffectStep[]): boolean {
  for (const prefixKind of PREFIXED_CHOICE_STEP_KINDS) {
    const prefixIndex = steps.findIndex((step) => step.kind === prefixKind);
    if (
      prefixIndex >= 0
      && steps.slice(prefixIndex + 1).some((step) => step.kind !== 'unknown')
    ) {
      return true;
    }
  }
  return false;
}

export function requiresEffectProgramOrchestration(
  steps: readonly OracleEffectStep[],
  selectedModeIds?: readonly string[],
): boolean {
  if (!Array.isArray(steps) || steps.length === 0) return false;

  const hasUnresolvedChooseMode = hasUnresolvedChooseModeStep(steps)
    && (!Array.isArray(selectedModeIds) || selectedModeIds.length === 0);
  if (hasUnresolvedChooseMode) return true;

  if (steps.some((step) => EFFECT_PROGRAM_ORCHESTRATION_KINDS.has(String(step.kind))
    && step.kind !== 'choose_mode')) {
    return true;
  }

  if (steps.some((step) => stepOptionalRequiresChoice(step))) {
    return true;
  }

  if (hasPrefixedChoiceWithFollowUpSteps(steps)) {
    return true;
  }

  return countSequentialChoiceSteps(steps) >= 2;
}

const REVEAL_LIBRARY_BRIDGE_KINDS = new Set<string>([
  'reveal_top',
  'look_top',
  'look_choose_from_top',
  'look_select_top',
  'search_library',
  'exile_top',
  'impulse_exile_top',
]);

/** player_choice.choice values with dedicated Pattern A queue bridges. */
const DIRECT_IR_PLAYER_CHOICE_KINDS = new Set<string>([
  'odd_even',
  'card_type',
  'letter',
  'text_change',
  'number_of_lands',
]);

/**
 * player_choice + follow-up that is NOT a reveal/library bridge compound
 * and NOT a specialized choice kind already bridged by applyOracleIRStepsOnServer
 * (e.g. Thanos odd_even → OPTION_CHOICE with oracleIrPlayerChoiceKind).
 */
function hasNonLibraryPlayerChoiceCompound(steps: readonly OracleEffectStep[]): boolean {
  const choiceIndex = steps.findIndex((step) => step.kind === 'player_choice');
  if (choiceIndex < 0) return false;
  if (!steps.slice(choiceIndex + 1).some((step) => step.kind !== 'unknown')) return false;
  const choiceKind = String((steps[choiceIndex] as { choice?: string }).choice || '').trim();
  if (choiceKind && DIRECT_IR_PLAYER_CHOICE_KINDS.has(choiceKind)) {
    return false;
  }
  // Generic number / permanent choices queue their prompt from the direct IR gap (Expel the Interlopers).
  if (isGenericPlayerChoiceBridgeable(steps[choiceIndex] as any, steps.slice(choiceIndex + 1))) return false;
  const choiceRaw = String((steps[choiceIndex] as any)?.raw || '').trim();
  if (
    choiceKind === 'generic'
    && (/^choose up to (?:x|\d+|one|two|three|four|five|six|seven|eight|nine|ten) (?:creatures? and\/or planeswalkers?|creatures?|planeswalkers?|artifacts?|enchantments?|lands?|permanents?) you control\b/i.test(choiceRaw)
      || /^choose target\b/i.test(choiceRaw))
  ) {
    return false;
  }
  const hasRevealLibraryBridge = steps
    .slice(0, choiceIndex + 1)
    .some((step) => REVEAL_LIBRARY_BRIDGE_KINDS.has(String(step.kind)));
  return !hasRevealLibraryBridge;
}

/**
 * Optional create_token is excluded from stepOptionalRequiresChoice (dedicated bridges),
 * but "you may create … . If you do / Then …" needs EP binding carry-over (P2a).
 */
function hasOptionalCreateTokenWithFollowUp(steps: readonly OracleEffectStep[]): boolean {
  const idx = steps.findIndex(
    (step) => step.kind === 'create_token' && (step as { optional?: boolean }).optional === true,
  );
  if (idx < 0) return false;
  return steps.slice(idx + 1).some((step) => step.kind !== 'unknown');
}

/**
 * Core Effect Program gate for multi-step effects.
 * Effect Program owns: modal, prefixed choose-* compounds, non-library player_choice
 * compounds, fateseal/clash, optional yes/no steps, optional create_token + follow-up.
 * Reveal → player_choice → move/library compounds stay on direct IR (queue bridge).
 */
export function requiresCoreEffectProgramOrchestration(
  steps: readonly OracleEffectStep[],
  selectedModeIds?: readonly string[],
): boolean {
  if (!Array.isArray(steps) || steps.length === 0) return false;

  // Vote (council / secret council) uses the ResolutionQueue VOTE bridge and
  // resume-with-tallies path on direct IR. Effect Program would otherwise claim
  // a later choose_* / player_choice compound and skip the vote step itself.
  // Dedicated direct-IR ResolutionQueue bridges own their interactive prompts and continuations;
  // Effect Program would otherwise claim a later optional step and skip the bridged step itself.
  if (steps.some((step) =>
    step.kind === 'vote'
    || step.kind === 'choose_pile'
    || step.kind === 'look_choose_from_top'
    || step.kind === 'connive'
  )) return false;
  if (isSweepOrInteractivePlayerChoiceBridgeable(steps)) return false;
  if (hasOpponentSubsetPlayerChoiceStep(steps)) return false;
  // Chosen permanents later steps refer to live in one main-loop run (oracleIRChoosePermanentKeeper).
  if (isChooseThenKeepCompound(steps)) return false;

  const hasUnresolvedChooseMode = hasUnresolvedChooseModeStep(steps)
    && (!Array.isArray(selectedModeIds) || selectedModeIds.length === 0);
  if (hasUnresolvedChooseMode) return true;

  if (steps.some((step) => step.kind === 'fateseal' || step.kind === 'clash')) {
    return true;
  }

  if (steps.some((step) => stepOptionalRequiresChoice(step))) {
    return true;
  }

  if (hasOptionalCreateTokenWithFollowUp(steps)) {
    return true;
  }

  if (hasPrefixedChoiceWithFollowUpSteps(steps)) {
    return true;
  }

  if (steps.some((step: any) => step?.kind === 'conditional' && step.conditionalColorChoice === true
      && Array.isArray(step.steps) && step.steps.length > 1)) {
    return true;
  }

  // "For each player, choose a card in that player's graveyard. Put those cards onto the battlefield."
  if (hasGraveyardCardChoiceWithFollowUp(steps)) {
    return true;
  }

  // P2a: player_choice → command compounds that need EP bindings (not library bridges).
  return hasNonLibraryPlayerChoiceCompound(steps);
}

function hasOpponentSubsetPlayerChoiceStep(steps: readonly OracleEffectStep[]): boolean {
  for (const step of steps) {
    if (!step) continue;
    if (step.kind === 'player_choice' && /\ban opponent chooses (?:one|two|three|four|\d+) of them\b/i.test(String(step.raw || ''))) {
      return true;
    }
    if (step.kind === 'conditional') {
      const c = step as { steps?: readonly OracleEffectStep[]; elseSteps?: readonly OracleEffectStep[] };
      if (hasOpponentSubsetPlayerChoiceStep(c.steps || []) || hasOpponentSubsetPlayerChoiceStep(c.elseSteps || [])) {
        return true;
      }
    }
  }
  return false;
}

function hasUnresolvedChooseModeStep(steps: readonly OracleEffectStep[]): boolean {
  for (const step of steps) {
    if (step.kind === 'choose_mode' && (step as { atRandom?: boolean }).atRandom !== true) return true;
    if (step.kind === 'conditional') {
      const conditional = step as { steps?: readonly OracleEffectStep[]; elseSteps?: readonly OracleEffectStep[] };
      if (hasUnresolvedChooseModeStep(conditional.steps || [])) return true;
      if (hasUnresolvedChooseModeStep(conditional.elseSteps || [])) return true;
    }
  }
  return false;
}

function hasGraveyardCardChoiceWithFollowUp(steps: readonly OracleEffectStep[]): boolean {
  const choosesGraveyardCard = steps.some((step) => {
    if (step.kind !== 'choose_target_creature') return false;
    const text = `${String((step as { target?: { text?: string } }).target?.text || '')} ${String((step as { raw?: string }).raw || '')}`;
    return /\bcards?\b/i.test(text) && /\bgraveyard\b/i.test(text);
  });
  if (!choosesGraveyardCard) return false;
  return steps.some((step) => step.kind !== 'choose_target_creature' && step.kind !== 'unknown');
}

/** Spell stack/trigger routing — see {@link requiresCoreEffectProgramOrchestration}. */
export const requiresSpellEffectProgramOrchestration = requiresCoreEffectProgramOrchestration;

/** Trigger stack routing — same gate as spells (direct IR for reveal/player_choice compounds). */
export const requiresTriggerEffectProgramOrchestration = requiresCoreEffectProgramOrchestration;

function isOuterOptionalMayChoiceStep(step: EffectProgram['steps'][number]): boolean {
  if (step.kind !== 'choice') return false;
  const bindingKey = String(step.bindingKey || '');
  const stepId = String(step.id || '');
  // Effect Program wraps optional oracle steps as `${baseId}:may-choice` / binding `${baseId}:may`.
  return bindingKey.endsWith(':may') || stepId.endsWith(':may-choice');
}

/**
 * Used when the outer optional was already accepted without an EP may prompt
 * (Always Yes / trigger shortcut yes → optionalOfferAccepted). Drop the EP
 * may-choice wrapper; keep later choices (discard, targets, nested mays).
 */
function collapseAcceptedOuterMayChoice(program: EffectProgram): EffectProgram {
  const mayIndex = program.steps.findIndex((step) => isOuterOptionalMayChoiceStep(step));
  if (mayIndex < 0) return program;

  const mayStep = program.steps[mayIndex];
  const mayBindingKey = mayStep?.kind === 'choice' ? String(mayStep.bindingKey || '') : '';
  const steps = program.steps
    .filter((_, index) => index !== mayIndex)
    .map((step) => {
      if (!step.guard || String(step.guard.bindingKey || '') !== mayBindingKey) {
        return step;
      }
      const { guard: _removedGuard, ...rest } = step as typeof step & { guard?: unknown };
      return rest as typeof step;
    });

  return {
    ...program,
    steps,
  };
}

function buildPresetEffectProgramBindings(
  program: EffectProgram,
  irCtx: OracleIRExecutionContext,
): Record<string, ChoiceResponse> {
  const bindings: Record<string, ChoiceResponse> = {};
  const presetSelectionsByOracleStepKind: Record<string, string> = {};

  const presetCreatureType = String(
    irCtx.selectorContext?.chosenCreatureType || (irCtx as { chosenCreatureType?: string }).chosenCreatureType || '',
  ).trim();
  if (presetCreatureType) {
    presetSelectionsByOracleStepKind.choose_creature_type = presetCreatureType;
  }

  const presetChosenMana = String(irCtx.selectorContext?.chosenMana || '').trim();
  if (presetChosenMana) {
    presetSelectionsByOracleStepKind.choose_color = presetChosenMana;
  }

  const presetCardName = String(irCtx.selectorContext?.chosenCardName || '').trim();
  if (presetCardName) {
    presetSelectionsByOracleStepKind.choose_card_name = presetCardName;
  }

  const presetOpponentId = String(
    irCtx.selectorContext?.targetOpponentId || (irCtx as { targetOpponentId?: string }).targetOpponentId || '',
  ).trim();
  if (presetOpponentId) {
    presetSelectionsByOracleStepKind.choose_opponent = presetOpponentId;
  }

  if (Object.keys(presetSelectionsByOracleStepKind).length === 0) {
    return bindings;
  }

  for (const step of program.steps) {
    if (step.kind !== 'choice') continue;
    const oracleStepKind = String((step.choiceRequest?.payload as any)?.oracleStepKind || '');
    const presetSelection = presetSelectionsByOracleStepKind[oracleStepKind];
    if (!presetSelection) continue;
    bindings[step.bindingKey] = {
      eventId: step.bindingKey,
      playerId: irCtx.controllerId,
      selections: [presetSelection],
      cancelled: false,
      timestamp: Date.now(),
    };
  }

  return bindings;
}

export interface StartOracleEffectProgramOnServerParams {
  readonly controller: PlayerID;
  readonly sourceName: string;
  readonly sourceId?: string;
  /** Card instance id when `sourceId` is a stack item id (spell resolution). */
  readonly sourceCardId?: string;
  readonly sourceImage?: string;
  readonly steps: readonly OracleEffectStep[];
  readonly irCtx: OracleIRExecutionContext;
  readonly executionOptions?: OracleIRExecutionOptions;
  readonly programIdPrefix: string;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

function resolveEffectProgramChoiceSourceIds(
  params: StartOracleEffectProgramOnServerParams,
  triggerItem: any,
  state: any,
): { readonly cardInstanceId: string; readonly stackItemId: string } {
  const stackItemId = String(triggerItem?.id || params.sourceId || '').trim();
  const metadata = params.metadata as Record<string, unknown> | undefined;
  const metadataCardId = String(metadata?.sourceCardId || metadata?.cardInstanceId || '').trim();
  const stack = Array.isArray(state?.stack) ? state.stack : [];
  const stackItem = triggerItem
    || stack.find((entry: any) => String(entry?.id || '').trim() === stackItemId);
  const cardInstanceId = String(
    stackItem?.card?.id
    || params.sourceCardId
    || metadataCardId
    || '',
  ).trim();
  return { cardInstanceId, stackItemId };
}

export interface StartOracleEffectProgramOnServerResult {
  readonly handled: boolean;
  readonly waitingForChoice: boolean;
  readonly completed: boolean;
}

function syncCompletedEffectProgramState(
  ctx: GameContext,
  controller: PlayerID,
  graveyardBefore: Map<string, Set<string>>,
): void {
  const state = (ctx as any).state;
  if (!state) return;
  syncOracleIRPlayerZonesToContext(ctx, state, controller, graveyardBefore);
}

export function probeOracleEffectProgramShadow(
  ctx: GameContext,
  params: StartOracleEffectProgramOnServerParams,
): boolean {
  try {
    const shadowCtx = buildShadowProbeContext(ctx);
    const state = structuredClone((shadowCtx as any).state);
    hydrateOracleIRPlayerZonesFromContext(shadowCtx, state);
    const builtProgram = buildEffectProgramFromOracleIR({
      id: `${params.programIdPrefix}:effect-program`,
      controllerId: params.controller,
      sourceId: params.sourceId,
      sourceName: params.sourceName,
      sourceImage: params.sourceImage,
      steps: params.steps,
      metadata: params.metadata,
      ...villainousEffectProgramTargetBindings(params.irCtx, state, String(params.controller || '')),
    });
    const program = (params.irCtx as { optionalOfferAccepted?: boolean }).optionalOfferAccepted === true
      ? collapseAcceptedOuterMayChoice(builtProgram)
      : builtProgram;
    const initialBindings = buildPresetEffectProgramBindings(program, params.irCtx);
    const runtime = createEffectProgramRuntime({ program, state, bindings: initialBindings });
    const runResult = runOracleEffectProgram(
      runtime,
      params.irCtx,
      params.executionOptions || { allowOptional: true },
    );
    return runResult.status === 'waiting_for_choice' || runResult.status === 'completed';
  } catch (err) {
    debugWarn(1, `[oracleIR-shadow] Effect Program probe failed for ${params.sourceName}:`, err);
    return false;
  }
}

export function startOracleEffectProgramOnServer(
  ctx: GameContext,
  params: StartOracleEffectProgramOnServerParams,
): StartOracleEffectProgramOnServerResult {
  const gameId = String((ctx as any).gameId || 'unknown');
  if (gameId === 'unknown') {
    return { handled: false, waitingForChoice: false, completed: false };
  }

  const state = (ctx as any).state;
  hydrateOracleIRPlayerZonesFromContext(ctx, state);
  const graveyardBefore = snapshotGraveyardCardIds(state);
  const triggerItem = (params.metadata as any)?.triggerItem;
  const resolvedController = resolveTriggeredAbilityControllerId(
    state,
    triggerItem,
    params.controller,
  ) || String(params.controller || '').trim();

  if (!resolvedController) {
    debugWarn(
      1,
      `[oracleIR] Refusing Effect Program for ${params.sourceName}: missing controller ` +
      `(would orphan option_choice with null priority)`,
    );
    return { handled: false, waitingForChoice: false, completed: false };
  }

  try {
    const serverIrCtx = {
      ...params.irCtx,
      deferStackSpellCopiesToServer: true,
      controllerId: resolvedController,
    };

    const builtProgram = buildEffectProgramFromOracleIR({
      id: `${params.programIdPrefix}:effect-program`,
      controllerId: resolvedController as any,
      sourceId: params.sourceId,
      sourceName: params.sourceName,
      sourceImage: params.sourceImage,
      steps: params.steps,
      metadata: params.metadata,
      ...villainousEffectProgramTargetBindings(serverIrCtx, state, String(resolvedController || '')),
    });
    // Present optional "you may" only once: stack deferral already accepted.
    const program = (params.irCtx as { optionalOfferAccepted?: boolean }).optionalOfferAccepted === true
      ? collapseAcceptedOuterMayChoice(builtProgram)
      : builtProgram;
    const initialBindings = buildPresetEffectProgramBindings(program, params.irCtx);

    const handlers = createOracleIREffectProgramHandlers(
      serverIrCtx,
      { ...(params.executionOptions || {}), allowOptional: true },
    );

    const { cardInstanceId, stackItemId } = resolveEffectProgramChoiceSourceIds(
      params,
      triggerItem,
      state,
    );
    const spellResolutionPrompt = String(params.metadata?.family || '') === 'spell_resolution';

    const result = startEffectProgramResolution({
      game: ctx,
      gameId,
      program,
      handlers: handlers as any,
      persistPrompt: true,
      initialBindings,
      queueExtraConfig: {
        sourceId: cardInstanceId || params.sourceId,
        sourceName: params.sourceName,
        sourceImage: params.sourceImage,
        ...(spellResolutionPrompt && stackItemId ? { spellId: stackItemId } : {}),
      },
      oracleIrBridge: {
        irCtx: serverIrCtx,
        selectedModeIds: params.executionOptions?.selectedModeIds,
        controller: resolvedController as any,
        sourceName: params.sourceName,
        sourceId: params.sourceId,
        triggerItem,
      },
    });

    if (result.status === 'completed') {
      syncCompletedEffectProgramState(ctx, resolvedController as any, graveyardBefore);
    }

    // Legacy color/type choice re-pushed the popped stack item until the player answered.
    // Effect Program must do the same so applyEvent(colorChoice) can stamp chosenColor.
    if (
      result.status === 'waiting_for_choice'
      && spellResolutionPrompt
      && triggerItem
      && String(triggerItem.id || '').trim()
    ) {
      const stack = Array.isArray(state.stack) ? state.stack : (state.stack = []);
      const stackItemId = String(triggerItem.id || '').trim();
      if (!stack.some((entry: any) => String(entry?.id || '').trim() === stackItemId)) {
        stack.push(triggerItem);
      }
    }

    const handled = result.status === 'waiting_for_choice' || result.status === 'completed';
    if (handled) {
      debug(
        2,
        `[oracleIR] Effect Program for ${params.sourceName}: ${result.status}` +
          (result.queuedStep ? ` (queued ${String((result.queuedStep as any).type || 'step')})` : ''),
      );
    }

    return {
      handled,
      waitingForChoice: result.status === 'waiting_for_choice',
      completed: result.status === 'completed',
    };
  } catch (err) {
    debugWarn(1, `[oracleIR] Effect Program start failed for ${params.sourceName}:`, err);
    return { handled: false, waitingForChoice: false, completed: false };
  }
}
