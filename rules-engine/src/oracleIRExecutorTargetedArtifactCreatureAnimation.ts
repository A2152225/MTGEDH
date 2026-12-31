/**
 * "<another >target <permanent> becomes an artifact creature until end of turn" (Peacewalker Colossus,
 * Guidelight Matrix, Mech Hangar). The parser emits this as a grant_temporary_ability whose effectText is
 * "becomes an artifact creature"; that text alone never made the permanent a creature. Route the chosen
 * target through the real animation step, which keeps prior types and subtypes (CR 205.1b) and records
 * the end-of-turn revert.
 * Public entry: tryApplyTargetedArtifactCreatureAnimation.
 */
import type { GameState } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import type { BattlefieldStepHandlerResult } from './oracleIRExecutorBattlefieldStepTypes';
import { applyAnimatePermanentStep } from './oracleIRExecutorBattlefieldBendAndAnimateSteps';
import { collectBoundBattlefieldIds } from './oracleIRExecutorBattlefieldBoundIds';

const TARGETED_RE = /^(?:up to one\s+)?(another\s+|other\s+)?target\s+(.+)$/i;

export function tryApplyTargetedArtifactCreatureAnimation(
  state: GameState,
  step: Extract<OracleEffectStep, { kind: 'grant_temporary_ability' }>,
  ctx: OracleIRExecutionContext,
): BattlefieldStepHandlerResult | null {
  const s = step as any;
  if (String(s.duration || '') !== 'end_of_turn') return null;
  const effects: unknown[] = Array.isArray(s.effectText) ? s.effectText : [];
  if (effects.length !== 1 || !/^becomes an artifact creature$/i.test(String(effects[0]).trim())) return null;
  if (Array.isArray(s.abilities) && s.abilities.length > 0) return null;
  const match = TARGETED_RE.exec(String(s.target?.text || '').trim());
  if (!match) return null;

  const sourceId = String(ctx.sourceId || '').trim();
  const onBoard = new Set(((state.battlefield || []) as any[]).map((p) => String(p?.id || '').trim()));
  const chosen = collectBoundBattlefieldIds(ctx).filter((id) => onBoard.has(id) && !(match[1] && id === sourceId));
  if (chosen.length !== 1) return null;

  const result = applyAnimatePermanentStep(
    state,
    {
      kind: 'animate_permanent',
      target: { kind: 'raw', text: 'that permanent' },
      addTypes: ['Artifact', 'Creature'],
      retainTypes: ['artifact'],
      duration: 'end_of_turn',
      raw: step.raw,
    } as any,
    { ...ctx, targetPermanentId: chosen[0] } as OracleIRExecutionContext,
  );
  return result.applied ? result : null;
}
