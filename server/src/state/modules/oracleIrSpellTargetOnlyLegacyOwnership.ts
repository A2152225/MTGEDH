// server/src/state/modules/oracleIrSpellTargetOnlyLegacyOwnership.ts
// Legacy mode (ORACLE_IR_SPELL_PRIMARY=0): categorizeSpell returns a target-only spec
// (TARGET_PERMANENT / TARGET_CREATURE / TARGET_PLAYER) for many spells whose effect it does not
// model ("Remove all counters from target permanent", "Tap target creature you don't control. Draw
// a card for each ..."). resolveSpell makes no effects for those ops, so unless a legacy text rider
// happens to match, the spell resolves as a silent no-op.
// When the oracle text is fully runtime-wired in Oracle IR, legacy mode resolves it the way IR
// primary does: the IR fallback applies the whole text and the legacy categorize execution and body
// riders are skipped (so a rider such as "double target creature's power" is not applied twice).
// Text that is not fully IR-wired keeps the old legacy path unchanged.
// Public entries: TARGET_ONLY_CATEGORIZE_OPS, isTargetOnlySpellSpecOwnedByOracleIr.

import { isOracleIrSpellPrimaryEnabled } from './oracleIrFeatureFlags.js';
import { isSpellEffectFullyIrWired } from './oracleIrSpellLegacyRouting.js';

export const TARGET_ONLY_CATEGORIZE_OPS: ReadonlySet<string> = new Set<string>([
  'TARGET_PERMANENT',
  'TARGET_CREATURE',
  'TARGET_PLAYER',
]);

export function isTargetOnlySpellSpecOwnedByOracleIr(
  op: string | undefined,
  oracleText: string,
  spellName: string,
): boolean {
  // IR primary already owns fully wired text (isSpellEffectOwnedByOracleIrPrimary).
  if (isOracleIrSpellPrimaryEnabled()) return false;
  if (!TARGET_ONLY_CATEGORIZE_OPS.has(String(op || ''))) return false;
  return isSpellEffectFullyIrWired(String(oracleText || ''), String(spellName || ''));
}

/** Uncategorized (no categorize op) fully IR-wired text: the uncategorized IR fallback
 *  already applied the effect, so the legacy body must not pump / grant it again. */
export function isUncategorizedSpellOwnedByOracleIr(
  op: string | undefined,
  oracleText: string,
  spellName: string,
): boolean {
  if (isOracleIrSpellPrimaryEnabled()) return false;
  if (String(op || '')) return false;
  return isSpellEffectFullyIrWired(String(oracleText || ''), String(spellName || ''));
}
