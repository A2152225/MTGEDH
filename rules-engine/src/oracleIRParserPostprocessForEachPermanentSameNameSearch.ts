/**
 * oracleIRParserPostprocessForEachPermanentSameNameSearch.ts
 *
 * "For each tapped nonland permanent target opponent controls, search that
 * player's library for a card with the same name as that permanent. Put those
 * cards onto the battlefield under your control, then that player shuffles."
 * (Dichotomancy). The for-each quantifier was dropped, so the later "those
 * cards" move had nothing to put and failed.
 *
 * Public entry: mergeForEachOpponentPermanentSameNameSearch.
 */

import type { OracleEffectStep, OracleIRAbility } from './oracleIR';
import { normalizeOracleText } from './oracleIRParserUtils';

function stepBlob(step: OracleEffectStep): string {
  const criteria = String((step as { criteria?: { text?: string } }).criteria?.text || '');
  const what = String((step as { what?: { text?: string } }).what?.text || '');
  return `${criteria} ${what} ${String((step as { raw?: string }).raw || '')}`;
}

export function mergeForEachOpponentPermanentSameNameSearch(
  abilities: readonly OracleIRAbility[],
): OracleIRAbility[] {
  return abilities.map((ability) => {
    const effect = normalizeOracleText(String(ability.effectText || (ability as { text?: string }).text || ''));
    const blob = normalizeOracleText([effect, ...ability.steps.map((step) => stepBlob(step))].join(' '));
    const lead = blob.match(
      /\bfor each (.+?) target opponent controls, search that player's library for a card with the same name as that permanent\b/i,
    );
    if (!lead || !/\bput those cards onto the battlefield under your control\b/i.test(blob)) return ability;

    const searchIndex = ability.steps.findIndex((step) =>
      step.kind === 'search_library' && /same name as that permanent/i.test(stepBlob(step)),
    );
    if (searchIndex < 0) return ability;

    const moveIndex = ability.steps.findIndex((step, index) =>
      index > searchIndex
      && step.kind === 'move_zone'
      && (step as { to?: string }).to === 'battlefield'
      && /those cards/i.test(stepBlob(step)),
    );
    const shuffleIndex = ability.steps.findIndex((step, index) =>
      index > searchIndex && step.kind === 'shuffle_library',
    );
    const filter = String(lead[1] || '').replace(/\s+/g, ' ').trim();
    const drop = new Set<number>([searchIndex]);
    if (moveIndex >= 0) drop.add(moveIndex);
    if (shuffleIndex >= 0) drop.add(shuffleIndex);
    const effectRaw = String(ability.effectText || (ability as { text?: string }).text || '').trim();
    const raw = /\bunder your control\b/i.test(effectRaw)
      ? effectRaw
      : `For each ${filter} target opponent controls, search that player's library for a card with the same name as that permanent. Put those cards onto the battlefield under your control.`;

    const merged = {
      kind: 'search_library',
      who: { kind: 'target_opponent' },
      criteria: {
        kind: 'raw',
        text: `one card with the same name as each ${filter} target opponent controls`,
      },
      destination: 'battlefield',
      shuffle: /\bshuffles?\b/i.test(blob),
      raw,
    } as OracleEffectStep;

    const steps: OracleEffectStep[] = [];
    ability.steps.forEach((step, index) => {
      if (index === searchIndex) steps.push(merged);
      else if (!drop.has(index)) steps.push(step);
    });
    return { ...ability, steps };
  });
}
