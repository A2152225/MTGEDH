// "You may X. If you don't, Y": declining the optional action still performs Y.
// The legacy stack-level optional-trigger prompt treats declining as skipping the whole
// ability, so the decline paths call this to run the "if you don't" clause on its own.
// Public: applyOptionalDeclineFollowup.

import type { PlayerID } from '../../../../shared/src/index.js';
import type { GameContext } from '../context.js';
import { debug } from '../../utils/debug.js';
import { executeTriggerEffect } from './stackExecuteTriggerEffectUtils.js';
import { resolveTriggerStackItemEffectText } from './triggerStackItemEffectText.js';

/** The clause after "If you don't," when the effect offers the controller an optional action first. */
export function optionalDeclineFollowupText(effectText: string): string | undefined {
  const text = String(effectText || '').replace(/\u2019/g, "'").trim();
  if (!/\byou may\b/i.test(text)) return undefined;
  const match = text.match(/\bif you don't,\s*([\s\S]+)$/i);
  const followup = String(match?.[1] || '').trim();
  return followup || undefined;
}

export function applyOptionalDeclineFollowup(
  ctx: GameContext,
  item: any,
  controller: PlayerID,
  sourceName: string,
  effectText?: string,
): boolean {
  const text = String(effectText || '').trim()
    || resolveTriggerStackItemEffectText(item, { state: (ctx as any)?.state })
    || String(item?.effect || item?.description || '');
  const followup = optionalDeclineFollowupText(text);
  if (!followup || !item || typeof item !== 'object') return false;
  debug(2, `[optional decline] ${sourceName}: declined, running "${followup}"`);
  executeTriggerEffect(ctx, controller, sourceName, followup, {
    ...item,
    effect: followup,
    description: followup,
    mandatory: true,
    optionalTriggeredAbilityDecisionApplied: true,
  });
  return true;
}
