// Extracted from oracleIRExecutorAttachStepHandlers.ts (40KB headroom).
// Attach destination "target creature other than enchanted creature" (Kjeldoran Pride):
// the bound chosen target, which may be any player's creature, unless it is the Aura's current host.

import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import { hasExecutorClass } from './oracleIRExecutorPermanentUtils';

/**
 * Returns the bound target id, '' when the phrase matches but no legal bound target exists,
 * or undefined when the selector text is not an "other than enchanted creature" phrase.
 */
export function resolveAttachTargetOtherThanEnchantedCreature(
  normalized: string,
  battlefield: readonly any[],
  ctx: OracleIRExecutionContext,
  chosenObjectIds: readonly string[],
): string | undefined {
  if (!/^(?:another )?target creature other than (?:the )?enchanted creature$/.test(normalized)) return undefined;
  const sourceId = String(ctx.sourceId || '').trim();
  const source = battlefield.find(perm => String(perm?.id || '').trim() === sourceId) as any;
  const hostId = String(source?.attachedTo || source?.enchanting || '').trim();
  const boundIds = [
    ...chosenObjectIds,
    String(ctx.targetCreatureId || '').trim(),
    String(ctx.targetPermanentId || '').trim(),
  ].filter(Boolean);
  for (const id of boundIds) {
    if (id === hostId || id === sourceId) continue;
    const perm = battlefield.find(entry => String(entry?.id || '').trim() === id) as any;
    if (perm && hasExecutorClass(perm, 'creature')) return id;
  }
  return '';
}
