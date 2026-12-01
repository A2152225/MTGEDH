/**
 * Text and resume bindings for the "You may pay N life. If you do, ..." option prompt
 * (oracleIrServerOptionalStepChoicePrompts). The description always said "If you do, draw N cards",
 * so Wand of Denial's prompt promised a draw it never made; it now names the real follow-up step.
 * When the paid-for follow-up refers to a card the ability looked at ("put it into that player's
 * graveyard"), the prompt keeps that card's id and owner so the resumed steps can bind "it" (CR 608.2c).
 *
 * Public entry symbols: optionalPayLifePromptDescription, optionalPayLifeAntecedentFields.
 */
import type { OracleEffectStep } from '../../../../../rules-engine/src/oracleIR.js';

function asSentence(raw: unknown): string {
  const text = String(raw || '').replace(/\s+/g, ' ').trim().replace(/[.;]+$/, '');
  return text ? `${text.charAt(0).toUpperCase()}${text.slice(1)}.` : '';
}

/** "<source>: You may pay N life. <follow-up step text>." (follow-up omitted when unknown). */
export function optionalPayLifePromptDescription(
  sourceName: string,
  lifeAmount: number,
  followUp: readonly OracleEffectStep[] | undefined,
): string {
  const next = Array.isArray(followUp) && followUp.length > 0
    ? asSentence((followUp[0] as { readonly raw?: unknown }).raw)
    : '';
  return `${sourceName}: You may pay ${lifeAmount} life.${next ? ` ${next}` : ''}`;
}

export type OptionalPayLifeAntecedentFields = {
  oracleIrAntecedentCardIds?: string[];
  oracleIrTargetPlayerId?: string;
};

/** Prompt fields from the gap metadata recorded by lookedAtAntecedentMetadata (rules-engine). */
export function optionalPayLifeAntecedentFields(metadata: unknown, targetPlayerId: unknown): OptionalPayLifeAntecedentFields {
  const meta = (metadata && typeof metadata === 'object' ? metadata : {}) as {
    readonly antecedentCardIds?: unknown;
    readonly antecedentLibraryOwnerId?: unknown;
  };
  const ids = Array.isArray(meta.antecedentCardIds)
    ? meta.antecedentCardIds.map((id: unknown) => String(id || '').trim()).filter(Boolean)
    : [];
  if (ids.length === 0) return {};
  const player = String(targetPlayerId || meta.antecedentLibraryOwnerId || '').trim();
  return { oracleIrAntecedentCardIds: ids, ...(player ? { oracleIrTargetPlayerId: player } : {}) };
}
