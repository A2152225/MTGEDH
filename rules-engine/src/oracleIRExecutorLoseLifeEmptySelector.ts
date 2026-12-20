/**
 * Origin parent: rules-engine/src/oracleIRExecutorPlayerExploreLifeDrawSteps.ts
 * Cluster: recognized life-loss player selectors that match nobody are an
 *   applied no-op rather than an unsupported skip (Gollum combat-damage-this-game).
 * Public: isAppliedEmptyLifeLossSelector
 */

import type { OraclePlayerSelector } from './oracleIR-handlers/oracleIRSharedTypes';

export function isAppliedEmptyLifeLossSelector(who: OraclePlayerSelector | undefined): boolean {
  const kind = String(who?.kind || '');
  if (kind === 'any_number_of_target_players' || kind === 'any_number_of_target_opponents') return true;
  if (kind !== 'raw') return false;
  const text = String((who as { text?: string }).text || '')
    .replace(/\u2019/g, "'")
    .trim()
    .toLowerCase();
  return /^each opponent dealt combat damage this game by a creature named /.test(text);
}
