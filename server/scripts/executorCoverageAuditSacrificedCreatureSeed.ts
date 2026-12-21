/**
 * Dry-run antecedent seed for reflexive "when you do" effects that refer to "the sacrificed creature"
 * (e.g. Bolg of the North: "When you do, Bolg deals damage equal to that creature's power to another target
 * creature."). The canary dry-runs the reflexive trigger effect on its own, so the creature sacrificed by the
 * parent ability is not in the execution context and "that creature's power" cannot be evaluated.
 *
 * When a step's amount/quantity is an object_stat of the sacrificed creature and the context carries no
 * lastSacrificedPermanents, seed one sacrificed creature snapshot with known stats, as other audit seeds do
 * for sacrificed-creature references. Returns the context unchanged otherwise.
 * Origin parent: executor-coverage-audit.ts enrichAuditStateAndContextForTargets.
 */
import type { OracleEffectStep } from '../../rules-engine/src/oracleIR.js';

function referencesSacrificedCreatureStat(value: unknown, depth = 0): boolean {
  if (!value || typeof value !== 'object' || depth > 8) return false;
  const record = value as Record<string, unknown>;
  if (record.kind === 'object_stat' && /^(?:the_)?sacrificed_(?:creature|permanent)$/.test(String(record.subject || ''))) {
    return true;
  }
  for (const child of Object.values(record)) {
    if (Array.isArray(child)) {
      if (child.some((entry) => referencesSacrificedCreatureStat(entry, depth + 1))) return true;
    } else if (child && typeof child === 'object') {
      if (referencesSacrificedCreatureStat(child, depth + 1)) return true;
    }
  }
  return false;
}

export function seedAuditSacrificedCreatureAntecedent<T extends object>(
  steps: readonly OracleEffectStep[],
  ctx: T,
): T {
  const existing = (ctx as { lastSacrificedPermanents?: readonly unknown[] }).lastSacrificedPermanents;
  if (Array.isArray(existing) && existing.length > 0) return ctx;
  if (!referencesSacrificedCreatureStat(steps)) return ctx;
  const controllerId = String((ctx as { controllerId?: unknown }).controllerId || 'p1');
  return {
    ...ctx,
    lastSacrificedPermanents: [
      { id: 'bf-audit-sacrificed-creature', controller: controllerId, owner: controllerId, name: 'Sacrificed Creature', type_line: 'Creature', power: 3, toughness: 3 },
    ],
  } as T;
}
