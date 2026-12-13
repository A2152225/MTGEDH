/**
 * Origin parent: server/src/state/modules/oracleIrSpellExecution.ts (buildSpellIrContext).
 *
 * The alternative cost chosen when a spell was cast ("madness", "spectacle", "warp", ...) as the
 * castAlternateCostId Oracle IR context fact, so "if this spell's madness cost was paid" can be answered on
 * resolution after the stack item has left the stack. null means the cast record exists and no alternative cost
 * was paid. Shared by the primary spell path and the uncategorized-spell fallback.
 *
 * Public entry symbols: castAlternateCostContextFromStackItem
 */
export function castAlternateCostContextFromStackItem(item: any, card?: any): { castAlternateCostId?: string | null } {
  if (!item || typeof item !== 'object') return {};
  const altId = String(item?.alternateCostId ?? item?.card?.alternateCostId ?? card?.alternateCostId ?? '').trim().toLowerCase();
  return { castAlternateCostId: altId || null };
}
