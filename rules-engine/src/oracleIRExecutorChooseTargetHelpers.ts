// rules-engine/src/oracleIRExecutorChooseTargetHelpers.ts
// Origin parent: rules-engine/src/oracleIRExecutorMainLoopChoiceKeywordLookSteps.ts
// Cluster: pre-bound non-creature target resolution for choose_target_creature steps
//   ("any target", target spell/ability on stack, target card(s) in graveyard).
// Public: collectChooseTargetBoundIds, tryResolveChooseTargetNonCreatureStep

import type { GameState } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import { getChosenObjectIds } from './oracleIRExecutorMoveZoneReferenceResolvers';
import { getStackItems } from './stackOperations';
import { pickBoundGraveyardCardTargetIds } from './oracleIRExecutorChooseTargetGraveyardCard';

export function collectChooseTargetBoundIds(currentCtx: OracleIRExecutionContext): string[] {
  const boundIds: string[] = [];
  const seen = new Set<string>();
  const collect = (value: unknown) => {
    const id = typeof value === 'string' || typeof value === 'number'
      ? String(value).trim()
      : String((value as any)?.id || (value as any)?.permanentId || (value as any)?.cardId || '').trim();
    if (!id || seen.has(id)) return;
    seen.add(id);
    boundIds.push(id);
  };
  for (const id of getChosenObjectIds(currentCtx)) collect(id);
  for (const value of (Array.isArray((currentCtx as any).targetIds) ? (currentCtx as any).targetIds : [])) collect(value);
  for (const value of (Array.isArray((currentCtx as any).targets) ? (currentCtx as any).targets : [])) collect(value);
  return boundIds;
}

export type ChooseTargetNonCreatureOutcome =
  | { kind: 'applied'; ctx: OracleIRExecutionContext; log: string }
  | { kind: 'skip_player_choice'; message: string }
  | null;

export function tryResolveChooseTargetNonCreatureStep(
  nextState: GameState,
  step: Extract<OracleEffectStep, { kind: 'choose_target_creature' }>,
  currentCtx: OracleIRExecutionContext,
  boundIds: readonly string[],
): ChooseTargetNonCreatureOutcome {
  const choiceText = String((step.target as any)?.text || step.raw || '');
  const anyTargetChoice = /^(?:choose\s+)?any target\.?$/i.test(choiceText.trim());
  if (anyTargetChoice && boundIds.length > 0) {
    const playerIds = new Set(((nextState.players || []) as any[]).map((player) => String(player?.id || '').trim()));
    const permanentIds = new Set(((nextState.battlefield || []) as any[]).map((perm) => String(perm?.id || '').trim()));
    const legal = boundIds.filter((id) => playerIds.has(id) || permanentIds.has(id));
    const chosen = legal.length > 0 ? legal : [...boundIds];
    const first = chosen[0];
    return {
      kind: 'applied',
      ctx: {
        ...currentCtx,
        ...(playerIds.has(first) ? { targetPlayerId: first } : { targetPermanentId: first }),
        selectorContext: {
          ...(currentCtx.selectorContext || {}),
          chosenObjectIds: chosen,
          ...(playerIds.has(first) ? { targetPlayerId: first } : { targetPermanentId: first }),
        },
      },
      log: 'Chose any target ' + chosen.join(', '),
    };
  }

  const choosesStackObject = /\btarget\s+(?:[a-z-]+\s+)*(?:spell or ability|spells?|abilit(?:y|ies))\b/i.test(choiceText);
  if (choosesStackObject) {
    const stackIds = new Set<string>(
      getStackItems((nextState as any)?.stack)
        .map((item: any) => String(item?.id || '').trim())
        .filter(Boolean),
    );
    const sourceId = String(currentCtx.sourceId || '').trim();
    if (sourceId) stackIds.delete(sourceId);
    const boundSpellId = String(
      currentCtx.targetSpellId || currentCtx.selectorContext?.targetSpellId || '',
    ).trim();
    const chosenSpellId = (boundSpellId && stackIds.has(boundSpellId) ? boundSpellId : '')
      || boundIds.find((id) => stackIds.has(id))
      || (stackIds.size === 1 ? [...stackIds][0] : '');
    if (!chosenSpellId) {
      return {
        kind: 'skip_player_choice',
        message: 'Skipped choose target spell (requires player choice): ' + step.raw,
      };
    }
    return {
      kind: 'applied',
      ctx: {
        ...currentCtx,
        targetSpellId: chosenSpellId,
        selectorContext: {
          ...(currentCtx.selectorContext || {}),
          targetSpellId: chosenSpellId,
          chosenObjectIds: [chosenSpellId],
        },
      },
      log: 'Chose target spell ' + chosenSpellId,
    };
  }

  const graveyardCardIds = pickBoundGraveyardCardTargetIds(
    nextState,
    choiceText,
    String(currentCtx.controllerId || '').trim(),
    boundIds,
  );
  if (graveyardCardIds && graveyardCardIds.length > 0) {
    return {
      kind: 'applied',
      ctx: {
        ...currentCtx,
        selectorContext: { ...(currentCtx.selectorContext || {}), chosenObjectIds: graveyardCardIds },
      },
      log: 'Chose target card ' + graveyardCardIds.join(', '),
    };
  }

  return null;
}
