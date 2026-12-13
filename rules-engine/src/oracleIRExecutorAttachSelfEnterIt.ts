// "When <this creature> enters, attach all Equipment on the battlefield to it" (Vulshok Battlemaster): in a
// self-enters trigger with no moved, targeted or chosen object, "it" is the entering source permanent.
// Origin parent: oracleIRExecutorAttachStepHandlers.ts (resolveBattlefieldPermanentBySelector, "it").
// Public entries: resolveSelfEnterTriggerAttachIt, isRecognizedMassAttachmentSelector.

import type { BattlefieldPermanent, GameState } from '../../shared/src';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^$()|[\]\\{}]/g, '\\$&');
}

export function resolveSelfEnterTriggerAttachIt(state: GameState, ctx: OracleIRExecutionContext): string {
  const sourceId = String(ctx.sourceId || '').trim();
  if (!sourceId) return '';
  const chosen = (ctx.selectorContext as { chosenObjectIds?: readonly string[] } | undefined)?.chosenObjectIds;
  if (Array.isArray(chosen) && chosen.length > 0) return '';
  const source = ((state.battlefield || []) as BattlefieldPermanent[]).find(
    (perm) => String((perm as any)?.id || '').trim() === sourceId,
  ) as any;
  if (!source) return '';
  const name = String(source?.card?.name || ctx.sourceName || '').trim();
  const oracle = String(source?.card?.oracle_text || '').replace(/\u2019/g, "'");
  const self = '(?:this creature|this permanent|this artifact|~' + (name ? '|' + escapeRegExp(name) : '') + ')';
  const pattern = new RegExp('\\bwhen ' + self + ' enters(?: the battlefield)?, (?:you may )?attach [^.]*? to it\\b', 'i');
  return pattern.test(oracle) ? sourceId : '';
}

/** "all Equipment on the battlefield" / "all Equipment you control": an empty match is a legal no-op, not a gap. */
export function isRecognizedMassAttachmentSelector(attachmentText: string): boolean {
  return /^all equipment (?:on the battlefield|you control)$/i.test(String(attachmentText || '').replace(/\s+/g, ' ').trim());
}
