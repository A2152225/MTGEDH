/**
 * "You may pay {X}. When you do, ..." (Halo Forager): a reflexive payment where
 * X is chosen by the payer and X can be 0 (Halo Forager ruling). The follow-up
 * text refers to X, which is the amount actually paid.
 */
import { normalizeReflexiveEffectText } from './reflexive-triggers.js';

export interface ReflexivePayXWhenYouDo {
  readonly paymentUnit: 'mana';
  readonly followupText: string;
  readonly payX: true;
}

export function parseReflexivePayXWhenYouDo(effectText: string): ReflexivePayXWhenYouDo | null {
  const normalized = normalizeReflexiveEffectText(effectText);
  if (!normalized) return null;
  // "If you do" (Squealing Devil) pays X the same way; X is still the amount paid.
  const match = normalized.match(/^(?:you\s+may\s+)?pay\s+\{X\}\.\s*(?:when|if)\s+you\s+do,?\s*([\s\S]+)$/i);
  if (!match) return null;
  const followupText = String(match[1] || '').trim();
  if (!followupText) return null;
  return { paymentUnit: 'mana', followupText, payX: true };
}

/** Replace the standalone variable X in the follow-up with the amount paid. */
export function materializePayXFollowupText(followupText: string, paidAmount: number): string {
  const amount = String(Math.max(0, Math.floor(Number(paidAmount || 0))));
  return String(followupText || '').replace(/(?<![{\w])X(?![}\w])/g, amount);
}
