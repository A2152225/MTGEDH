/**
 * AM-25 r2 (G6): a follow-up that refers back to an earlier step ("them", "those creatures", "it") when that
 * step legitimately found nothing is a no-op, not a no-deterministic-target gap:
 * - the antecedent was a conditional whose condition was false (Clinging Mists' fateful hour);
 * - the antecedent was a non-targeted mass battlefield step whose selector matches nothing now
 *   ("Attacking creatures you control get +X/+0" with no attackers; Tears of Rage);
 * - the antecedent returned "all ... cards from your graveyard" to the battlefield, nothing moved, and no
 *   matching card is left in that graveyard (Push the Limit with no Mounts or Vehicles).
 */
import type { GameState } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR';
import { resolveMassBattlefieldSelector } from './oracleIRExecutorMassBattlefieldSelectorResolver';

const ANTECEDENT_REFERENCE = /^(?:them|it|the other|those(?: [a-z]+){0,2}|each of (?:them|those(?: [a-z]+){0,2})|that (?:creature|card|permanent))$/i;

function rawText(value: unknown): string {
  const v = value as { kind?: string; text?: string } | undefined;
  return v && v.kind === 'raw' ? String(v.text || '').trim() : '';
}

export interface ExplicitEmptyAntecedentEnv {
  readonly state: GameState;
  readonly ctx: any;
  readonly isConditionFalse: (step: OracleEffectStep) => boolean;
  readonly lastStepApplied: boolean;
  readonly lastStepKind?: string;
  readonly movedBattlefieldIds: readonly string[];
}

function graveyardStillHasMatch(state: GameState, controllerId: string, selector: string): boolean {
  const typeWords = (selector.match(/^(?:all|each)\s+(.+?)\s+cards?\b/i)?.[1] || '')
    .split(/\s*(?:,|\band\b|\bor\b|\band\/or\b)\s*/i).map((w) => w.trim().toLowerCase()).filter(Boolean);
  if (typeWords.length === 0) return true;
  const graveyard = ((state as any)?.zones?.[controllerId]?.graveyard || []) as any[];
  return graveyard.some((card) => {
    const typeLine = String(card?.type_line || card?.card?.type_line || '').toLowerCase();
    return typeWords.some((w) => typeLine.includes(w.replace(/s$/, '')));
  });
}

export function isExplicitEmptyAntecedentFollowup(
  step: OracleEffectStep,
  previous: OracleEffectStep | undefined,
  env: ExplicitEmptyAntecedentEnv,
): boolean {
  const s = step as any;
  const reference = rawText(s.object) || rawText(s.target) || rawText(s.what);
  if (!reference || !ANTECEDENT_REFERENCE.test(reference) || !previous) return false;
  if (previous.kind === 'conditional') return env.isConditionFalse(previous);
  if (!env.lastStepApplied || env.lastStepKind !== previous.kind) return false;
  const p = previous as any;
  const selector = rawText(p.target) || rawText(p.what);
  if (!selector || /\btarget\b/i.test(selector)) return false;
  if (previous.kind === 'move_zone') {
    if (p.to !== 'battlefield' || !/^(?:all|each)\b/i.test(selector) || !/\bfrom your graveyard\b/i.test(selector)) return false;
    return env.movedBattlefieldIds.length === 0
      && !graveyardStillHasMatch(env.state, String(env.ctx?.controllerId || ''), selector);
  }
  const matched = resolveMassBattlefieldSelector(env.state, selector, env.ctx);
  return Array.isArray(matched) && matched.length === 0;
}
