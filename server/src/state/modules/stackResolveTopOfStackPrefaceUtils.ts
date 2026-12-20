import type { GameContext } from '../context.js';
import type { PlayerID } from '../../../../shared/src/index.js';
import { applyExplicitDayNightChangeFromText } from './day-night.js';
import { isOracleIrSpellPrimaryEnabled, isOracleIrTriggerPrimaryEnabled } from './oracleIrFeatureFlags.js';
import { queueParsedKeywordAction } from './triggerEmissionFamilyUtils.js';
import { hasWouldEnterDiscardLandReplacement, queueWouldEnterDiscardLandChoiceForStackItem } from './land-would-enter-replacement.js';
import { popStackItem } from './stackPushUtils.js';
import { resolveStackItemEffectiveCard } from './stackResolveEffectiveCardUtils.js';
import {
  moveFizzledStackSpellCard,
  legalStackSpellTargets,
} from './stackTargetLegalityUtils.js';
import type { ResolveTopOfStackPrefaceResult } from './stackResolveSharedTypes.js';
import { resolveTriggeredAbilityControllerId } from './triggerSourceUtils.js';

export type { ResolveTopOfStackContinuation, ResolveTopOfStackPrefaceResult } from './stackResolveSharedTypes.js';

export function tryPrepareResolveTopOfStackContext(ctx: GameContext): ResolveTopOfStackPrefaceResult {
  const stack = ctx.state?.stack;
  const pendingTop =
    Array.isArray(stack) && stack.length > 0 ? stack[stack.length - 1] : null;
  if (pendingTop && hasWouldEnterDiscardLandReplacement(pendingTop.card)) {
    // Spell already waiting on discard-land replacement — never pop/resolve again.
    if ((pendingTop as any).wouldEnterDiscardLandDeferred === true) {
      queueWouldEnterDiscardLandChoiceForStackItem(ctx, pendingTop);
      ctx.bumpSeq();
      return { handled: true };
    }
    if (queueWouldEnterDiscardLandChoiceForStackItem(ctx, pendingTop)) {
      ctx.bumpSeq();
      return { handled: true };
    }
  }

  const item = popStackItem(ctx);
  if (!item) {
    return { handled: true };
  }

  const { state, bumpSeq } = ctx;
  const card = item.card;
  const resolvedController = resolveTriggeredAbilityControllerId(state, item, (item as any).controller);
  if (resolvedController && String((item as any).controller || '').trim() !== resolvedController) {
    (item as any).controller = resolvedController;
  }
  const controller = (resolvedController || (item as any).controller) as PlayerID;
  const spellXValue = (item as any).xValue;

  const { effectiveCard, effectiveTypeLine } = resolveStackItemEffectiveCard(item, card);
  const legal = legalStackSpellTargets(state, item, effectiveCard, controller);
  if (legal?.length === 0) {
    moveFizzledStackSpellCard(ctx, item, controller);
    bumpSeq();
    return { handled: true };
  }
  const targets = legal ?? (item as any).targets ?? [];
  if (legal && legal.length !== (item as any).targets.length) {
    (item as any).targets = legal;
  }

  try {
    const itemType = String((item as any)?.type || '').trim();
    const irOwnsDayNight = itemType === 'triggered_ability' || itemType === 'activated_ability'
      ? isOracleIrTriggerPrimaryEnabled()
      : isOracleIrSpellPrimaryEnabled();
    if (!irOwnsDayNight) {
      const resolvedText = `${String((item as any)?.description || '')}\n${String((effectiveCard as any)?.oracle_text || '')}`;
      if (applyExplicitDayNightChangeFromText(state as any, resolvedText)) {
        queueParsedKeywordAction(ctx, String(controller), 'day_night');
      }
    }
  } catch {}

  const fallbackOracleText = `${String((item as any)?.activatedAbilityText || '')}\n${String((item as any)?.description || '')}`.trim();

  return {
    handled: false,
    item,
    card,
    controller,
    targets,
    spellXValue,
    effectiveCard,
    effectiveTypeLine,
    fallbackOracleText,
    bumpSeq,
  };
}
