/**
 * Origin parent: rules-engine/src/oracleIRParserPostprocess.ts
 * Cluster: "this permanent and that creature are goaded for as long as you control this permanent"
 *   (Kang, Suspicious Captain / similar linked continuous goad).
 * Public: rewriteLinkedContinuousGoadSteps
 */

import type { OracleEffectStep } from './oracleIR-handlers/oracleIREffectStep';

function normalizeClause(raw: unknown): string {
  return String(raw || '').replace(/\s+/g, ' ').trim();
}

const LINKED_GOAD = new RegExp(
  '^(?:this permanent|this creature|~|cardname) and that creature are goaded'
  + ' for as long as you control (?:this permanent|this creature|~|cardname)\\.?$',
  'i',
);

/**
 * Lower grant_static_ability / unknown residual for linked continuous goad into a
 * real goad step so goadedBy is stamped (attack watchers / must-attack).
 * Duration rest_of_game: no turn expiry while the source remains (cleanup when
 * source leaves is handled separately by continuous-effect / leave checks).
 */
export function rewriteLinkedContinuousGoadSteps(
  steps: readonly OracleEffectStep[],
): readonly OracleEffectStep[] {
  let changed = false;
  const next: OracleEffectStep[] = [];
  for (const step of steps) {
    const raw = normalizeClause(step.raw);
    if (
      (step.kind === 'grant_static_ability' || step.kind === 'unknown')
      && LINKED_GOAD.test(raw)
    ) {
      next.push({
        kind: 'goad',
        target: { kind: 'raw', text: 'this permanent and that creature' },
        duration: 'rest_of_game',
        ...(step.sequence ? { sequence: step.sequence } : {}),
        raw: String(step.raw || raw),
      });
      changed = true;
      continue;
    }
    next.push(step);
  }
  return changed ? next : steps;
}
