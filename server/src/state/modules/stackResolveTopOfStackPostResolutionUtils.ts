import type { GameContext } from '../context.js';
import { debug, debugWarn } from '../../utils/debug.js';
import { runSBA } from './counters_tokens.js';
import { contextHasBlockingNonPaymentResolutionSteps } from '../resolution/resolutionQueueGameIds.js';

export function finalizeResolveTopOfStackAfterEffects(ctx: GameContext): void {
  const state = (ctx as any).state;
  const bumpSeq = typeof (ctx as any).bumpSeq === 'function'
    ? (ctx as any).bumpSeq.bind(ctx)
    : () => {};

  try {
    runSBA(ctx);
  } catch (err) {
    debugWarn(1, '[resolveTopOfStack] Error running SBA:', err);
  }

  try {
    (state as any).priorityPassedBy = new Set<string>();
    debug(2, `[resolveTopOfStack] Reset priorityPassedBy after spell resolution`);
  } catch (err) {
    debugWarn(1, '[resolveTopOfStack] Error resetting priorityPassedBy:', err);
  }

  bumpSeq();
}

/**
 * Activated and triggered abilities returned from resolveTopOfStack without a state-based action check, so a
 * creature sacrificed or bounced by one left its Aura on the battlefield until some later spell resolved. SBA run
 * before the next priority; skip while a choice the effect queued is still open (that effect has not finished).
 */
export function runStateBasedActionsAfterAbilityResolution(ctx: GameContext): void {
  if ((ctx as any).isReplaying || contextHasBlockingNonPaymentResolutionSteps(ctx)) return;
  try {
    runSBA(ctx);
  } catch (err) {
    debugWarn(1, '[resolveTopOfStack] Error running SBA after ability:', err);
  }
}
