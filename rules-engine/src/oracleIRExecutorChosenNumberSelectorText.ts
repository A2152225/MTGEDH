/**
 * "the chosen number" in a battlefield selector, once a "choose a number" prompt bound it (selectorContext.chosenNumber):
 * "creatures with power greater than or equal to the chosen number" (Expel the Interlopers) reads as
 * "creatures with power N or greater", so the ordinary numeric selector grammar resolves it.
 */
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';

export function substituteChosenNumberSelectorText(text: string, ctx: OracleIRExecutionContext): string {
  if (!/\bthe chosen number\b/i.test(text)) return text;
  const chosen = Number((ctx as any)?.selectorContext?.chosenNumber ?? (ctx as any)?.chosenNumber);
  if (!Number.isFinite(chosen)) return text;
  const n = Math.max(0, Math.floor(chosen));
  const stat = '(power|toughness|mana value)';
  return text
    .replace(new RegExp(stat + ' greater than or equal to the chosen number', 'gi'), (_m, s) => s + ' ' + n + ' or greater')
    .replace(new RegExp(stat + ' less than or equal to the chosen number', 'gi'), (_m, s) => s + ' ' + n + ' or less')
    .replace(new RegExp(stat + ' greater than the chosen number', 'gi'), (_m, s) => s + ' ' + (n + 1) + ' or greater')
    .replace(new RegExp(stat + ' less than the chosen number', 'gi'), (_m, s) => s + ' ' + Math.max(0, n - 1) + ' or less')
    .replace(new RegExp(stat + ' equal to the chosen number', 'gi'), (_m, s) => s + ' ' + n);
}
