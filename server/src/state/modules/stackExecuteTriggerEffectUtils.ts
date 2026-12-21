import type { PlayerID } from '../../../../shared/src/index.js';
import type { GameContext } from '../context.js';
import { debug } from '../../utils/debug.js';
import { recordLegacyTriggerHandlerTelemetry } from './oracleIrTriggerLegacyHandlerTelemetry.js';
import { foldPendingOptionalReflexiveRider } from './parsedTriggerRiderSchedule.js';
import { tryApplyRoomDoorStateFromResolvedEffect } from './triggers/room.js';
import { tryApplyTriggerEffectPrefaceHandlers } from './stackExecuteTriggerEffectPrefaceUtils.js';
import { normalizeTriggerEffectDescriptionForExecution } from './trigger-runtime-wiring.js';
import { tryApplyTriggerEffectLegacyBodyHandlers } from './stackExecuteTriggerEffectLegacyBodyUtils.js';
import { tryApplyTriggerEffectLegacyTailHandlers } from './stackExecuteTriggerEffectTailUtils.js';
import { isOracleIrTriggerPrimaryEnabled, tryResolveTriggerViaOracleIR } from './oracleIrTriggerExecution.js';
import { tryResolvePlaneswalkerLoyaltyTemplate } from '../planeswalker/templates/resolve.js';
import { isTriggerEffectOwnedByOracleIrPrimary, isTriggerEffectFullyIrWired } from './oracleIrTriggerLegacyRouting.js';
import { getPlaneswalkerTemplateMatch } from '../planeswalker/templates/registry.js';
import { maybeApplyPreparedStateChange } from './triggerPreparedStateUtils.js';
import { getTriggerSourcePermanent } from './triggerSourceUtils.js';
import { resolveTriggerStackItemEffectText } from './triggerStackItemEffectText.js';
import { applyKeywordTriggerFallbackFromOracle } from './triggerKeywordFallbackUtils.js';
import { tryApplyPresetTriggerChosenTypeEffects } from './stackExecuteTriggerChosenTypeUtils.js';
import { applyStackParadigmTrigger, applyStackReboundTrigger } from './stackSpecialTriggerHandlers.js';
import { applyStackRippleTrigger } from './rippleTrigger.js';
import { processDetectedFirebendingResolvedTriggers } from './triggerEmissionFamilyUtils.js';
import { addFirebendingMana, applyFrenzyDamage } from './keywordPrintedResolution.js';
import { applyTemporaryGraveyardKeywordGrantFromText } from './graveyard-permissions.js';
import { tryApplyCastingModifierGrantsFromText } from './casting-modifiers.js';
import { tryApplyTakeExtraTurnFromTriggerText } from './triggerTakeExtraTurnUtils.js';
import { tryApplyWinTheGameFromTriggerText } from './triggerWinGameUtils.js';
import { tryApplyTargetedDamageFromEffectText } from './triggerLifeDamageUtils.js';
import {
  persistBattlefieldPermanentPatchesFromOracleIR,
  snapshotBattlefieldPermanentReplayPatches,
} from '../effects/battlefieldPermanentReplayPersistence.js';
import {
  persistLifeDiffsFromOracleIR,
  snapshotPlayerLifeTotals,
} from '../effects/effectProgramReplayMutationPersistence.js';
import { getEvents } from '../../db/index.js';

function countGameEventsSafe(gameId: string): number {
  try { return getEvents(gameId).length; } catch { return -1; }
}

/** adjustLife deltas already persisted by the trigger itself (IR replay mutations) since event index from. */
function persistedAdjustLifeSince(gameId: string, from: number): Array<{ kind: 'adjustLife'; playerId: string; delta: number }> {
  const out: Array<{ kind: 'adjustLife'; playerId: string; delta: number }> = [];
  if (!gameId || from < 0) return out;
  try {
    const events = getEvents(gameId);
    for (let i = from; i < events.length; i++) {
      const ev = events[i];
      if (!ev || ev.type !== 'adjustLife') continue;
      const payload: any = ev.payload || {};
      const delta = Number(payload.delta);
      if (payload.playerId && Number.isFinite(delta)) out.push({ kind: 'adjustLife', playerId: String(payload.playerId), delta });
    }
  } catch { /* best effort */ }
  return out;
}

/** Retirement triage (D2): tag legacy trigger executions while IR primary is enabled. */
function recordLegacyTriggerHandled(
  ctx: GameContext,
  sourceName: string,
  effectText: string,
  handlerFamily: string,
  legacyHandler?: string,
): void {
  recordLegacyTriggerHandlerTelemetry(ctx, sourceName, effectText, handlerFamily, legacyHandler);
}

function redManaInPool(ctx: GameContext, controller: PlayerID): number {
  return Number((ctx as any).state?.manaPool?.[String(controller)]?.red) || 0;
}

/** The firebending trigger's own "Add {R}..." step may already have produced the mana; add only what is missing. */
function emitFirebendingResolved(ctx: GameContext, controller: PlayerID, triggerItem: any, redBefore: number): void {
  if (String(triggerItem?.triggerType || '').toLowerCase() !== 'firebending') return;
  const amount = Number(triggerItem?.value?.amount ?? triggerItem?.effectData?.amount) || 0;
  const alreadyAdded = Math.max(0, redManaInPool(ctx, controller) - redBefore);
  addFirebendingMana((ctx as any).state, String(controller), Math.max(0, amount - alreadyAdded));
  processDetectedFirebendingResolvedTriggers(ctx, {
    playerId: String(controller),
    sourcePermanentId: String(triggerItem?.permanentId || triggerItem?.source || ''),
    amount: Number(triggerItem?.value?.amount ?? triggerItem?.effectData?.amount) || undefined,
  });
}

export function executeTriggerEffect(
  ctx: GameContext,
  controller: PlayerID,
  sourceName: string,
  description: string,
  triggerItem: any
): void {
  const resolvedFromItem = resolveTriggerStackItemEffectText(triggerItem, {
    state: (ctx as any).state,
  });
  const normalizedDescription = normalizeTriggerEffectDescriptionForExecution(
    foldPendingOptionalReflexiveRider(triggerItem, String(resolvedFromItem || description || '').trim()),
  );
  const state = (ctx as any).state;
  if (!state) return;
  // Replay only pops resolved stack items (resolveTopOfStack) and re-runs no trigger effects,
  // so anything a trigger changed without its own replay event (Melee/Battalion pumps, legacy
  // life loss/gain) vanished on undo/reload. Snapshot here and persist the net diff below.
  const persistTriggerDiffs = !(ctx as any).isReplaying;
  const triggerPatchesBefore = persistTriggerDiffs ? snapshotBattlefieldPermanentReplayPatches(state) : null;
  const triggerLifeBefore = persistTriggerDiffs ? snapshotPlayerLifeTotals(state) : null;
  const triggerPersistGameId = String((ctx as any).gameId || '').trim();
  const triggerEventsBefore = persistTriggerDiffs && triggerPersistGameId && triggerPersistGameId !== 'unknown'
    ? countGameEventsSafe(triggerPersistGameId) : -1;
  try {
  if (String(triggerItem?.triggerType || '') === 'frenzy') {
    applyFrenzyDamage(state, triggerItem);
    return;
  }
  const triggerCard = (triggerItem as any)?.card || {};
  const battlefield = state.battlefield || [];

  if (applyStackRippleTrigger({ ctx, controller: String(controller), sourceName, triggerItem })) return;

  const prefaceResult = tryApplyTriggerEffectPrefaceHandlers(
    ctx,
    controller,
    sourceName,
    normalizedDescription,
    triggerItem,
    state,
    battlefield,
  );
  if (prefaceResult.handled) {
    recordLegacyTriggerHandled(
      ctx,
      sourceName,
      normalizedDescription,
      'legacy_preface',
      prefaceResult.legacyHandler,
    );
    return;
  }

  if (tryApplyPresetTriggerChosenTypeEffects(ctx, controller, sourceName, normalizedDescription, triggerItem)) {
    return;
  }

  if (applyTemporaryGraveyardKeywordGrantFromText(ctx, controller, sourceName, normalizedDescription, triggerItem) > 0) {
    recordLegacyTriggerHandled(
      ctx,
      sourceName,
      normalizedDescription,
      'graveyard_keyword_grant',
      'applyTemporaryGraveyardKeywordGrantFromText',
    );
    return;
  }

  if (tryApplyCastingModifierGrantsFromText(state, controller, normalizedDescription, sourceName, triggerItem)) {
    recordLegacyTriggerHandled(
      ctx,
      sourceName,
      normalizedDescription,
      'casting_modifier_grant',
      'tryApplyCastingModifierGrantsFromText',
    );
    return;
  }

  if (applyStackReboundTrigger({
    ctx,
    controller,
    sourceName,
    desc: normalizedDescription,
    triggerItem,
    state,
  })) {
    return;
  }

  if (applyStackParadigmTrigger({
    ctx,
    controller,
    sourceName,
    desc: normalizedDescription,
    triggerItem,
    state,
  })) {
    return;
  }

  const firebendingRedBefore = redManaInPool(ctx, controller);
  const triggerIrOutcome = tryResolveTriggerViaOracleIR(ctx, {
    controller,
    sourceName,
    effectText: String(normalizedDescription || '').trim(),
    triggerItem,
  });
  if (triggerIrOutcome.handled) {
    tryApplyRoomDoorStateFromResolvedEffect(ctx, controller, normalizedDescription, triggerItem);
    emitFirebendingResolved(ctx, controller, triggerItem, firebendingRedBefore);
    return;
  }

  if (tryApplyTargetedDamageFromEffectText(ctx, controller, normalizedDescription, triggerItem)) {
    recordLegacyTriggerHandled(
      ctx,
      sourceName,
      normalizedDescription,
      'targeted_damage',
      'tryApplyTargetedDamageFromEffectText',
    );
    return;
  }

  if (tryApplyTakeExtraTurnFromTriggerText(ctx, controller, normalizedDescription, sourceName)) {
    recordLegacyTriggerHandled(
      ctx,
      sourceName,
      normalizedDescription,
      'extra_turn',
      'tryApplyTakeExtraTurnFromTriggerText',
    );
    return;
  }

  if (tryApplyWinTheGameFromTriggerText(ctx, controller, normalizedDescription, sourceName)) {
    recordLegacyTriggerHandled(
      ctx,
      sourceName,
      normalizedDescription,
      'win_game',
      'tryApplyWinTheGameFromTriggerText',
    );
    return;
  }

  if (!isOracleIrTriggerPrimaryEnabled()) {
    const templateMatch = getPlaneswalkerTemplateMatch(normalizedDescription);
    const skipIrWiredPlaneswalkerTemplate =
      Boolean(templateMatch)
      && isTriggerEffectFullyIrWired(normalizedDescription, sourceName)
      && templateMatch!.id !== 'YOU_MAY_DISCARD_A_CARD_IF_YOU_DO_DRAW_A_CARD';

    if (
      !skipIrWiredPlaneswalkerTemplate
      && tryResolvePlaneswalkerLoyaltyTemplate(ctx, controller, sourceName, normalizedDescription, triggerItem)
    ) {
      recordLegacyTriggerHandled(
        ctx,
        sourceName,
        normalizedDescription,
        'planeswalker_template',
        'tryResolvePlaneswalkerLoyaltyTemplate',
      );
      tryApplyRoomDoorStateFromResolvedEffect(ctx, controller, normalizedDescription, triggerItem);
      return;
    }
  }

  if (
    isTriggerEffectOwnedByOracleIrPrimary(normalizedDescription, sourceName)
    && maybeApplyPreparedStateChange(
      ctx,
      controller,
      normalizedDescription,
      triggerItem,
      getTriggerSourcePermanent(state, triggerItem),
    )
  ) {
    tryApplyRoomDoorStateFromResolvedEffect(ctx, controller, normalizedDescription, triggerItem);
    return;
  }

  if (applyKeywordTriggerFallbackFromOracle({
    ctx,
    controller,
    sourceName,
    description: normalizedDescription,
    triggerItem,
    state,
    triggerCard,
    battlefield,
  })) {
    recordLegacyTriggerHandled(
      ctx,
      sourceName,
      normalizedDescription,
      'keyword_trigger_fallback',
      'applyKeywordTriggerFallbackFromOracle',
    );
    return;
  }

  if (triggerIrOutcome.shadowWouldHandle && !isOracleIrTriggerPrimaryEnabled()) {
    const fallbackIrOutcome = tryResolveTriggerViaOracleIR(ctx, {
      controller,
      sourceName,
      effectText: String(normalizedDescription || '').trim(),
      triggerItem,
      forceApply: true,
    });
    if (fallbackIrOutcome.handled) {
      tryApplyRoomDoorStateFromResolvedEffect(ctx, controller, normalizedDescription, triggerItem);
      emitFirebendingResolved(ctx, controller, triggerItem, firebendingRedBefore);
      return;
    }
  }

  const legacyBodyResult = tryApplyTriggerEffectLegacyBodyHandlers(
    ctx,
    controller,
    sourceName,
    normalizedDescription,
    triggerItem,
    state,
    triggerCard,
  );
  if (legacyBodyResult.handled === true) {
    recordLegacyTriggerHandled(
      ctx,
      sourceName,
      normalizedDescription,
      'legacy_body',
      legacyBodyResult.legacyHandler,
    );
    tryApplyRoomDoorStateFromResolvedEffect(ctx, controller, normalizedDescription, triggerItem);
    return;
  }

  const legacyTailResult = tryApplyTriggerEffectLegacyTailHandlers(
    ctx,
    controller,
    sourceName,
    normalizedDescription,
    triggerItem,
    triggerCard,
    state,
    legacyBodyResult,
  );
  if (legacyTailResult.handled) {
    if (legacyTailResult.legacyHandler) {
      recordLegacyTriggerHandled(
        ctx,
        sourceName,
        normalizedDescription,
        'legacy_tail',
        legacyTailResult.legacyHandler,
      );
    }
    tryApplyRoomDoorStateFromResolvedEffect(ctx, controller, normalizedDescription, triggerItem);
    return;
  }

  debug(2, `[executeTriggerEffect] Unhandled trigger effect: "${normalizedDescription}" from ${sourceName}`);
  } finally {
    if (persistTriggerDiffs && triggerPatchesBefore && triggerLifeBefore) {
      try {
        const bridge = {
          sourceId: String(triggerItem?.permanentId || triggerItem?.source || '').trim() || undefined,
          sourceName: String(sourceName || '').trim() || undefined,
        };
        persistBattlefieldPermanentPatchesFromOracleIR(ctx, triggerPatchesBefore, state, bridge);
        persistLifeDiffsFromOracleIR(
          ctx,
          triggerLifeBefore,
          state,
          { replayMutations: persistedAdjustLifeSince(triggerPersistGameId, triggerEventsBefore) } as any,
          bridge,
        );
      } catch {
        /* replay persistence is best-effort; never break live trigger resolution */
      }
    }
  }}
