// Origin parent: rules-engine/src/effectProgramOracleRunner.ts
// Cluster moved: createOracleIRContextWithEffectProgramBindings,
// createOracleIROptionsWithEffectProgramBindings, findSelectedModeIdsForCommand,
// readSelectedModeIdsForBinding, deriveOracleIRContextFromEffectProgramBindings.
// Public entry symbols: createOracleIRContextWithEffectProgramBindings,
// createOracleIROptionsWithEffectProgramBindings, findSelectedModeIdsForCommand,
// readSelectedModeIdsForBinding, deriveOracleIRContextFromEffectProgramBindings.
// Leaf must not import effectProgramOracleRunner.ts or effectProgramOracleRunner-handlers/index.ts.

import type { GameState } from '../../../shared/src';
import { ChoiceEventType, type ChoiceResponse } from '../choiceEventsTypes';
import type { EffectProgramCommandStep, EffectProgramRuntime } from '../effectProgram';
import type { OracleIRExecutionContext, OracleIRExecutionOptions } from '../oracleIRExecutionTypes';
import { findVillainousPerTargetChoices } from '../effectProgramVillainousPerTargetBindings';
import {
  LAST_ACTION_OUTCOME_BINDING,
  LAST_EXILED_CARDS_BINDING,
  LAST_MOVED_CARDS_BINDING,
  LAST_REVEALED_CARD_COUNT_BINDING,
  LAST_REFERENCE_AMOUNT_BINDING,
  LAST_SACRIFICED_PERMANENTS_BINDING,
  type DerivedOracleIRContextBindings,
} from './effectProgramOracleRunnerBindingKeys';
import {
  classifyChoiceTarget,
  normalizeChosenManaSelection,
} from './effectProgramOracleRunnerChoiceClassify';
import { normalizeChoiceResponseSelections } from './effectProgramOracleRunnerChoiceNormalize';
import { blightChoiceForCurrentCommand, isBlightChoiceStep } from '../effectProgram-handlers/effectProgramBlightChoice.js';
import { withProgramOutcomes } from './effectProgramOracleRunnerOutcomes';

export function createOracleIRContextWithEffectProgramBindings(
  ctx: OracleIRExecutionContext,
  runtime: EffectProgramRuntime<GameState>
): OracleIRExecutionContext {
  ctx = withProgramOutcomes(ctx, runtime);
  const derived = deriveOracleIRContextFromEffectProgramBindings(runtime);
  const boundLastSacrificed = runtime.bindings[LAST_SACRIFICED_PERMANENTS_BINDING];
  if (Array.isArray(boundLastSacrificed) && boundLastSacrificed.length > 0) {
    ctx = { ...ctx, lastSacrificedPermanents: boundLastSacrificed } as OracleIRExecutionContext;
  }
  const boundLastExiled = runtime.bindings[LAST_EXILED_CARDS_BINDING];
  if (Array.isArray(boundLastExiled) && boundLastExiled.length > 0) {
    ctx = { ...ctx, lastExiledCards: boundLastExiled };
  }
  const boundLastActionOutcome = runtime.bindings[LAST_ACTION_OUTCOME_BINDING] as {
    readonly kind?: string;
    readonly stepKind?: string;
    readonly count?: number;
  } | undefined;
  if (boundLastActionOutcome && boundLastActionOutcome.kind && boundLastActionOutcome.stepKind) {
    ctx = {
      ...ctx,
      lastActionOutcome: {
        kind: boundLastActionOutcome.kind,
        stepKind: boundLastActionOutcome.stepKind,
        ...(typeof boundLastActionOutcome.count === 'number' ? { count: boundLastActionOutcome.count } : {}),
      },
    } as OracleIRExecutionContext;
  }
  const boundLastMovedCards = runtime.bindings[LAST_MOVED_CARDS_BINDING];
  const boundLastRevealedCardCount = runtime.bindings[LAST_REVEALED_CARD_COUNT_BINDING];
  const boundLastReferenceAmount = runtime.bindings[LAST_REFERENCE_AMOUNT_BINDING];
  const lastMovedCards = Array.isArray(boundLastMovedCards)
    ? boundLastMovedCards
    : Array.isArray(ctx.lastMovedCards)
      ? ctx.lastMovedCards
      : undefined;
  const lastRevealedCardCount = typeof boundLastRevealedCardCount === 'number'
    ? Math.max(0, Number(boundLastRevealedCardCount) || 0)
    : ctx.lastRevealedCardCount;
  const lastReferenceAmount = typeof boundLastReferenceAmount === 'number' && Number.isFinite(boundLastReferenceAmount)
    ? Math.max(0, Number(boundLastReferenceAmount) || 0)
    : undefined;

  if (!derived && !lastMovedCards && lastRevealedCardCount === ctx.lastRevealedCardCount && lastReferenceAmount === undefined) {
    return ctx;
  }

  if (!derived) {
    return {
      ...ctx,
      ...(lastMovedCards ? { lastMovedCards } : {}),
      ...(typeof lastRevealedCardCount === 'number' ? { lastRevealedCardCount } : {}),
      ...(typeof lastReferenceAmount === 'number' ? { lastReferenceAmount, referenceAmount: lastReferenceAmount } : {}),
    };
  }

  const cappedX = typeof derived.xValue === 'number'
    ? (derived.capXToReferenceAmount === true && Number.isFinite(Number(ctx.referenceAmount))
      ? Math.min(derived.xValue, Math.max(0, Math.floor(Number(ctx.referenceAmount))))
      : derived.xValue)
    : undefined;

  return {
    ...ctx,
    ...(typeof cappedX === 'number' ? { xValue: cappedX } : {}),
    targetCreatureId: derived.targetCreatureId || ctx.targetCreatureId,
    targetPermanentId: derived.targetPermanentId || ctx.targetPermanentId,
    targetSpellId: derived.targetSpellId || ctx.targetSpellId,
    lastClashWon: typeof derived.lastClashWon === 'boolean' ? derived.lastClashWon : ctx.lastClashWon,
    ...(lastMovedCards ? { lastMovedCards } : {}),
    ...(typeof lastRevealedCardCount === 'number' ? { lastRevealedCardCount } : {}),
    ...(typeof lastReferenceAmount === 'number' ? { lastReferenceAmount, referenceAmount: lastReferenceAmount } : {}),
    ...(derived.selectorContext?.unlessPaysManaChoice === 'pay' || derived.selectorContext?.unlessPaysManaChoice === 'decline'
      ? { unlessPaysManaChoice: derived.selectorContext.unlessPaysManaChoice }
      : {}),
    ...(derived.selectorContext?.unlessPaysLifeChoice === 'pay' || derived.selectorContext?.unlessPaysLifeChoice === 'decline'
      ? { unlessPaysLifeChoice: derived.selectorContext.unlessPaysLifeChoice }
      : {}),
    ...(derived.selectorContext?.unlessDiscardsChoice === 'discard' || derived.selectorContext?.unlessDiscardsChoice === 'decline'
      ? { unlessDiscardsChoice: derived.selectorContext.unlessDiscardsChoice }
      : {}),
    ...(derived.selectorContext?.unlessSacrificesChoice === 'sacrifice' || derived.selectorContext?.unlessSacrificesChoice === 'decline'
      ? { unlessSacrificesChoice: derived.selectorContext.unlessSacrificesChoice }
      : {}),
    selectorContext: {
      ...(ctx.selectorContext || {}),
      ...(derived.selectorContext || {}),
    },
  };
}

export function createOracleIROptionsWithEffectProgramBindings(
  options: OracleIRExecutionOptions,
  runtime: EffectProgramRuntime<GameState>,
  commandStep?: EffectProgramCommandStep
): OracleIRExecutionOptions {
  const selectedModeIds = findSelectedModeIdsForCommand(runtime, commandStep);
  const villainousPerTargetChoices = findVillainousPerTargetChoices(runtime);
  const oracleStep = commandStep?.command?.kind === 'oracle_ir_step'
    ? commandStep.command.step
    : undefined;
  const guardedOptionalAccepted =
    commandStep?.guard?.selectionIncludes === 'yes'
    || Boolean((oracleStep as any)?.optional);
  const mergedOptions: OracleIRExecutionOptions = {
    ...options,
    ...(guardedOptionalAccepted ? { allowOptional: true } : {}),
    ...(selectedModeIds.length > 0 ? { selectedModeIds } : {}),
    ...(Object.keys(villainousPerTargetChoices).length > 0 ? { villainousPerTargetChoices } : {}),
  };

  return mergedOptions;
}

export function findSelectedModeIdsForCommand(
  runtime: EffectProgramRuntime<GameState>,
  commandStep?: EffectProgramCommandStep
): readonly string[] {
  const preferredBindingKey = commandStep?.guard?.bindingKey;
  if (preferredBindingKey) {
    const preferred = readSelectedModeIdsForBinding(runtime, preferredBindingKey);
    if (preferred.length > 0) {
      return preferred;
    }
  }

  const commandIndex = commandStep
    ? runtime.program.steps.findIndex(step => step.id === commandStep.id)
    : -1;
  if (commandIndex > 0) {
    for (let index = commandIndex - 1; index >= 0; index -= 1) {
      const step = runtime.program.steps[index];
      if (step?.kind !== 'choice') {
        continue;
      }

      const choiceType = String(step.choiceEvent?.type || step.choiceRequest?.type || '');
      if (choiceType !== ChoiceEventType.MODE_SELECTION) {
        continue;
      }

      const selectedModeIds = readSelectedModeIdsForBinding(runtime, step.bindingKey);
      if (selectedModeIds.length > 0) {
        return selectedModeIds;
      }
    }
  }

  for (const step of runtime.program.steps) {
    if (step.kind !== 'choice') {
      continue;
    }

    const choiceType = String(step.choiceEvent?.type || step.choiceRequest?.type || '');
    if (choiceType !== ChoiceEventType.MODE_SELECTION) {
      continue;
    }

    const response = runtime.bindings[step.bindingKey] as ChoiceResponse | undefined;
    if (!response || response.cancelled) {
      continue;
    }

    const selectedModeIds = readSelectedModeIdsForBinding(runtime, step.bindingKey);
    if (selectedModeIds.length > 0) {
      return selectedModeIds;
    }
  }

  return [];
}

export function readSelectedModeIdsForBinding(
  runtime: EffectProgramRuntime<GameState>,
  bindingKey: string
): readonly string[] {
  const step = runtime.program.steps.find(candidate => candidate.kind === 'choice' && candidate.bindingKey === bindingKey);
  if (step?.kind !== 'choice') {
    return [];
  }

  const choiceType = String(step.choiceEvent?.type || step.choiceRequest?.type || '');
  if (choiceType !== ChoiceEventType.MODE_SELECTION) {
    return [];
  }

  const response = runtime.bindings[bindingKey] as ChoiceResponse | undefined;
  if (!response || response.cancelled) {
    return [];
  }

  return normalizeChoiceResponseSelections(response);
}

// A "sacrifice ..." target_selection only names what the sacrifice step consumes. Once that step has
// sacrificed the selected permanents, the selection must not replace the chosen objects later clauses
// refer to ("choose target artifact card in your graveyard. You may sacrifice an artifact. If you do,
// return the chosen card to the battlefield").
function isSpentSacrificeSelection(
  runtime: EffectProgramRuntime<GameState>,
  step: { readonly choiceRequest?: { readonly payload?: unknown } },
  selections: readonly string[]
): boolean {
  if (String((step.choiceRequest?.payload as any)?.oracleStepKind || '') !== 'sacrifice') return false;
  const sacrificed = runtime.bindings[LAST_SACRIFICED_PERMANENTS_BINDING];
  if (!Array.isArray(sacrificed) || sacrificed.length === 0 || selections.length === 0) return false;
  const ids = new Set(
    sacrificed
      .flatMap((perm: any) => [String(perm?.id || '').trim(), String(perm?.card?.id || '').trim()])
      .filter(Boolean)
  );
  return selections.every((id) => ids.has(String(id || '').trim()));
}

export function deriveOracleIRContextFromEffectProgramBindings(
  runtime: EffectProgramRuntime<GameState>
): DerivedOracleIRContextBindings | undefined {
  const selectorContext: Record<string, unknown> = {};
  const derived: DerivedOracleIRContextBindings = {};
  const blightChoice = blightChoiceForCurrentCommand(runtime);

  for (const step of runtime.program.steps) {
    if (step.kind !== 'choice') {
      continue;
    }

    const response = runtime.bindings[step.bindingKey] as ChoiceResponse | undefined;
    if (!response || response.cancelled) {
      continue;
    }

    const choiceType = String(step.choiceEvent?.type || step.choiceRequest?.type || '');
    if (choiceType === ChoiceEventType.X_VALUE_SELECTION) {
      const chosenX = readChosenXValue(response);
      if (chosenX !== null) {
        const payload = step.choiceRequest?.payload as { maxFromReferenceAmount?: boolean; maxX?: number } | undefined;
        const maxX = Number((step.choiceEvent as { maxX?: number } | undefined)?.maxX ?? payload?.maxX);
        derived.xValue = Number.isFinite(maxX)
          ? Math.min(chosenX, Math.max(0, Math.floor(maxX)))
          : chosenX;
        derived.capXToReferenceAmount = payload?.maxFromReferenceAmount === true;
      }
      continue;
    }

    const selections = normalizeChoiceResponseSelections(response);
    if (choiceType === ChoiceEventType.TARGET_SELECTION && isSpentSacrificeSelection(runtime, step, selections)) {
      continue;
    }
    if (isBlightChoiceStep(step)) continue;
    if (choiceType === 'graveyard_selection') {
      selectorContext.chosenObjectIds = selections;
      selectorContext.graveyardUpToChoiceAnswered = true;
      continue;
    }
    const firstSelection = selections[0];
    if (!firstSelection) {
      continue;
    }

    if (choiceType === ChoiceEventType.TARGET_SELECTION) {
      selectorContext.chosenObjectIds = selections;
      const targetKind = classifyChoiceTarget(runtime.state, firstSelection, runtime.program.controllerId);
      if (targetKind === 'player') {
        selectorContext.targetPlayerId = firstSelection;
        if (firstSelection !== runtime.program.controllerId) {
          selectorContext.targetOpponentId = firstSelection;
        }
      } else if (targetKind === 'creature') {
        derived.targetCreatureId = firstSelection;
        derived.targetPermanentId = firstSelection;
      } else {
        derived.targetPermanentId = firstSelection;
      }
      continue;
    }

    if (choiceType === ChoiceEventType.DISCARD_SELECTION) {
      selectorContext.chosenObjectIds = selections;
      continue;
    }

    if (choiceType === ChoiceEventType.PLAYER_CHOICE) {
      selectorContext.targetPlayerId = firstSelection;
      if (firstSelection !== runtime.program.controllerId) {
        selectorContext.targetOpponentId = firstSelection;
      }
      continue;
    }

    if (choiceType === ChoiceEventType.COLOR_CHOICE) {
      selectorContext.chosenMana = normalizeChosenManaSelection(firstSelection);
      continue;
    }

    if (choiceType === ChoiceEventType.CREATURE_TYPE_CHOICE) {
      selectorContext.chosenCreatureType = firstSelection;
      continue;
    }

    if (choiceType === ChoiceEventType.BASIC_LAND_TYPE_CHOICE) {
      selectorContext.chosenBasicLandType = firstSelection;
      continue;
    }

    if (choiceType === ChoiceEventType.CARD_NAME_CHOICE) {
      selectorContext.chosenCardName = firstSelection;
      continue;
    }

    const oracleStepKind = String((step.choiceRequest?.payload as any)?.oracleStepKind || '');
    if (oracleStepKind === 'unless_pays_mana' || oracleStepKind === 'unless_pays_life') {
      const payChoice = firstSelection === 'pay';
      if (oracleStepKind === 'unless_pays_mana') {
        selectorContext.unlessPaysManaChoice = payChoice ? 'pay' : 'decline';
      } else {
        selectorContext.unlessPaysLifeChoice = payChoice ? 'pay' : 'decline';
      }
      continue;
    }

    if (oracleStepKind === 'unless_discards') {
      selectorContext.unlessDiscardsChoice = firstSelection === 'discard' ? 'discard' : 'decline';
      continue;
    }

    if (oracleStepKind === 'unless_sacrifices') {
      selectorContext.unlessSacrificesChoice = firstSelection === 'sacrifice' ? 'sacrifice' : 'decline';
      continue;
    }

    if (oracleStepKind === 'choose_target_creature') {
      selectorContext.chosenObjectIds = selections;
      derived.targetCreatureId = firstSelection;
      derived.targetPermanentId = firstSelection;
    }

  }

  if (blightChoice) selectorContext.chosenObjectIds = [blightChoice];

  for (const binding of Object.values(runtime.bindings)) {
    if (binding && typeof binding === 'object' && typeof (binding as any).lastClashWon === 'boolean') {
      derived.lastClashWon = (binding as any).lastClashWon;
    }
  }

  if (
    !derived.targetCreatureId &&
    !derived.targetPermanentId &&
    !derived.targetSpellId &&
    typeof derived.xValue !== 'number' &&
    typeof derived.lastClashWon !== 'boolean' &&
    Object.keys(selectorContext).length === 0
  ) {
    return undefined;
  }

  return {
    ...derived,
    selectorContext,
  };
}

function readChosenXValue(response: ChoiceResponse): number | null {
  const raw = response.selections as unknown;
  let value: number | null = null;
  if (typeof raw === 'number') value = raw;
  else if (typeof raw === 'string') value = Number(raw);
  else if (Array.isArray(raw) && raw.length > 0) {
    const first = raw[0] as unknown;
    if (typeof first === 'number') value = first;
    else if (typeof first === 'string') value = Number(first);
    else if (first && typeof first === 'object' && (first as { xValue?: unknown }).xValue != null) {
      value = Number((first as { xValue?: unknown }).xValue);
    }
  } else if (raw && typeof raw === 'object' && (raw as { xValue?: unknown }).xValue != null) {
    value = Number((raw as { xValue?: unknown }).xValue);
  }
  if (value === null || !Number.isFinite(value)) return null;
  return Math.max(0, Math.floor(value));
}
