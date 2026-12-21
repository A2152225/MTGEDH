import type { GameContext } from '../context.js';
import { tryPrepareResolveTopOfStackContext } from './stackResolveTopOfStackPrefaceUtils.js';
import { tryDispatchResolvedStackItem } from './stackResolveTopOfStackDispatchUtils.js';
import { finalizeResolveTopOfStackAfterEffects } from './stackResolveTopOfStackPostResolutionUtils.js';
import {
  consumeOptionalMayAutoDeclined,
  wouldAutoDeclineOptionalTriggeredAbility,
} from './stackResolveTriggeredAbilityOptionalUtils.js';
import { runWithSimultaneousEntryBatch } from './triggers/simultaneousEntryBatch.js';
import {
  collectResolutionQueueGameIdsFromContext,
  contextHasBlockingNonPaymentResolutionSteps,
} from '../resolution/resolutionQueueGameIds.js';
import { ResolutionQueueManager } from '../resolution/index.js';

/**
 * True when a triggered ability / spell is still waiting for its targets to be chosen.
 */
function contextHasOpenTargetSelectionStep(ctx: GameContext): boolean {
  const isOpenTarget = (step: any): boolean =>
    Boolean(step)
    && String(step.type || '') === 'target_selection'
    && !['completed', 'cancelled', 'timed_out'].includes(String(step.status || ''));
  return collectResolutionQueueGameIdsFromContext(ctx).some((id) => {
    const queue = ResolutionQueueManager.getQueue(id) as any;
    return isOpenTarget(queue?.activeStep) || (queue?.steps || []).some(isOpenTarget);
  });
}

/**
 * Resolve the top of the stack. When Always No / no-until-targets auto-declines
 * an optional trigger, continue draining consecutive auto-declinable tops so the
 * player does not need Resolve All / pass priority for each skipped Aura Shards.
 */
export function resolveTopOfStack(ctx: GameContext) {
  // Everything entering during one resolution is one simultaneous event for
  // "Whenever one or more ... enter" triggers.
  runWithSimultaneousEntryBatch(() => resolveTopOfStackUnbatched(ctx));
}

function resolveTopOfStackUnbatched(ctx: GameContext) {
  // CR 608.2 / 117.3b: while a non-payment resolution choice (e.g. a triggered ability's target
  // selection) is still open, the next stack object must not start resolving. Direct callers
  // (deferred finalize, optional-choice resume, stall recovery) bypass the persistAndResolveTopOfStack
  // guard, which interleaved Qo'noS Quartermaster's mana prompt with Duelist's Heritage's target
  // prompt (issue #128). Replay applies recorded outcomes and is not gated.
  // Only an open target selection gates here: other non-payment prompts (scry, trigger order, ...)
  // are still allowed to have the stack resolve underneath them, as existing flows rely on.
  if (
    !(ctx as any).isReplaying
    && contextHasBlockingNonPaymentResolutionSteps(ctx)
    && contextHasOpenTargetSelectionStep(ctx)
  ) {
    return;
  }
  let guard = 0;
  while (guard++ < 64) {
    const preface = tryPrepareResolveTopOfStackContext(ctx);
    if (preface.handled === true) {
      return;
    }

    if (tryDispatchResolvedStackItem(ctx, preface)) {
      if (consumeOptionalMayAutoDeclined(ctx)) {
        const stack = (ctx as any).state?.stack;
        const top = Array.isArray(stack) && stack.length > 0 ? stack[stack.length - 1] : null;
        if (top && wouldAutoDeclineOptionalTriggeredAbility((ctx as any).state, top)) {
          continue;
        }
      }
      return;
    }

    finalizeResolveTopOfStackAfterEffects(ctx);
    return;
  }
}
