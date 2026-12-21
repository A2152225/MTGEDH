// server/src/state/modules/dedicatedKeywordChoiceBeforeEffectProgram.ts
//
// Exploit ("you may sacrifice a creature") and Extort ("you may pay {W/B}") have dedicated
// keyword prompts (EXPLOIT_CHOICE lists the creatures that can be sacrificed, EXTORT_PAYMENT
// picks the {W/B} payment). Under trigger IR primary the Effect Program claimed them first
// and queued a generic Yes/No option_choice, so the dedicated prompt never appeared and the
// exploit sacrifice choice / extort payment choice was lost.
// Run the legacy keyword-choice fallback for these two keywords before the Effect Program.

import type { PlayerID } from '../../../../shared/src/index.js';
import type { GameContext } from '../context.js';
import { ResolutionQueueManager } from '../resolution/index.js';
import { applyKeywordTriggerFallbackFromOracle } from './triggerKeywordFallbackUtils.js';

const DEDICATED_KEYWORD_STEP_TYPES = new Set<string>(['exploit_choice', 'extort_payment']);

function looksLikeExploitOrExtort(effectText: string, triggerItem: any): boolean {
  const text = String(effectText || '');
  const oracle = String(triggerItem?.card?.oracle_text || triggerItem?.sourcePermanentSnapshot?.card?.oracle_text || '');
  return (
    /\bexploit\b/i.test(text)
    || /\bextort\b/i.test(text)
    || /\bexploit\b/i.test(oracle)
    || /\bextort\b/i.test(oracle)
    || /\byou may sacrifice a creature\b/i.test(text)
    || /\byou may pay \{W\/B\}/i.test(text)
  );
}

/**
 * Returns true when a dedicated exploit/extort keyword prompt was queued (caller reports handled).
 */
export function tryQueueDedicatedExploitOrExtortChoiceBeforeEffectProgram(
  ctx: GameContext,
  params: { controller: PlayerID; sourceName: string; effectText: string; triggerItem?: any },
): boolean {
  if (!looksLikeExploitOrExtort(params.effectText, params.triggerItem)) return false;
  const state = (ctx as any).state;
  if (!state) return false;
  const gameId = String((ctx as any).gameId || '').trim();
  if (!gameId || gameId === 'unknown') return false;

  const before = new Set(
    (ResolutionQueueManager.getQueue(gameId).steps || []).map((step: any) => String(step?.id || '')),
  );
  const triggerItem = params.triggerItem || {};
  const handled = applyKeywordTriggerFallbackFromOracle({
    ctx,
    controller: params.controller,
    sourceName: params.sourceName,
    description: String(params.effectText || '').trim(),
    triggerItem,
    state,
    triggerCard: triggerItem?.card || {},
    battlefield: state.battlefield || [],
  });
  if (!handled) return false;
  return (ResolutionQueueManager.getQueue(gameId).steps || []).some((step: any) =>
    DEDICATED_KEYWORD_STEP_TYPES.has(String(step?.type || '')) && !before.has(String(step?.id || '')),
  );
}
