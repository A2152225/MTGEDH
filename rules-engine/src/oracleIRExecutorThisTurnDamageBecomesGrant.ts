/**
 * Origin parent: oracleIRExecutorBattlefieldGrantStaticAbilityStep.ts
 * Cluster: this-turn grant_static_ability
 *   "If any source would deal N or more damage to a permanent or player this turn,
 *    it deals M damage … instead" (Equal Treatment).
 * Public: tryApplyThisTurnDamageBecomesGrant
 * Leaf must not import oracleIRExecutorMainLoop.ts or oracleIRExecutorBattlefieldStepHandlers.ts.
 */

import type { GameState } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import type { BattlefieldStepHandlerResult } from './oracleIRExecutorBattlefieldStepTypes';

const THIS_TURN_DURATIONS = new Set(['this_turn', 'end_of_turn']);

function grantEffectText(step: Extract<OracleEffectStep, { kind: 'grant_static_ability' }>): string {
  return [
    ...(Array.isArray(step.effectText) ? step.effectText : []),
    ...(Array.isArray(step.abilities) ? step.abilities : []),
    step.raw,
  ]
    .map((entry) => String(entry || '').trim())
    .filter(Boolean)
    .join(' ');
}

export function parseThisTurnDamageBecomes(text: string): { atLeast: number; becomes: number } | null {
  const match = String(text || '')
    .replace(/\u2019/g, "'")
    .toLowerCase()
    .match(/if any source would deal (\d+) or more damage to a permanent or player this turn, it deals (\d+) damage to that permanent or player instead/);
  if (!match) return null;
  const atLeast = Number(match[1]);
  const becomes = Number(match[2]);
  if (!Number.isFinite(atLeast) || !Number.isFinite(becomes) || atLeast <= 0) return null;
  return { atLeast, becomes };
}

export function tryApplyThisTurnDamageBecomesGrant(
  state: GameState,
  step: Extract<OracleEffectStep, { kind: 'grant_static_ability' }>,
  ctx: OracleIRExecutionContext,
): BattlefieldStepHandlerResult | null {
  const duration = String(step.duration || 'static').trim();
  if (!THIS_TURN_DURATIONS.has(duration)) return null;
  const parsed = parseThisTurnDamageBecomes(grantEffectText(step));
  if (!parsed) return null;

  const existing = Array.isArray((state as any).lastingEffects)
    ? [...(state as any).lastingEffects]
    : [];
  const source = String(ctx.sourceName || '').trim() || 'This-turn damage replacement';
  const alreadyStamped = existing.some((entry: any) =>
    String(entry?.type || '') === 'damageBecomesIfAtLeast'
    && Number(entry?.atLeast) === parsed.atLeast
    && Number(entry?.becomes) === parsed.becomes
    && String(entry?.source || '') === source,
  );
  const nextEffects = alreadyStamped
    ? existing
    : [...existing, {
      type: 'damageBecomesIfAtLeast',
      duration,
      atLeast: parsed.atLeast,
      becomes: parsed.becomes,
      source,
      controllerId: String(ctx.controllerId || '').trim() || undefined,
    }];

  return {
    applied: true,
    state: {
      ...(state as any),
      lastingEffects: nextEffects,
    } as GameState,
    log: [`Stamped this-turn damage becomes ${parsed.becomes} if ${parsed.atLeast} or more`],
  };
}
