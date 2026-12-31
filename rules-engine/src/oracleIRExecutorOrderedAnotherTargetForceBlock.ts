import type { GameState, BattlefieldPermanent } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import type { BattlefieldStepHandlerResult } from './oracleIRExecutorBattlefieldStepTypes';
import { applyTemporaryEffectToPermanents } from './oracleIRExecutorBattlefieldTemporaryEffects';
import { permanentMatchesType } from './oracleIRExecutorBattlefieldOps';

const PATTERN = /^(?:(up to one) (?:other|another) target|(?:another|a second) target) creature(?: (?:you don't control|an opponent controls|you control))? blocks (?:it|that creature) this (?:turn|combat) if able\.?$/i;

function idOf(value: any): string {
  if (typeof value === 'string') return value.trim();
  if (value && typeof value === 'object') return String(value.id || value.permanentId || value.targetId || '').trim();
  return '';
}

/**
 * "... target creature .... Another target creature blocks it this turn if able."
 * Both creatures were announced as ordered targets when the spell was cast or the ability put on the stack.
 * Never substitute another creature if one of those targets has left.
 */
export function tryApplyOrderedAnotherTargetForceBlock(
  state: GameState,
  step: Extract<OracleEffectStep, { kind: 'force_block' }>,
  ctx: OracleIRExecutionContext,
): BattlefieldStepHandlerResult | null {
  const raw = String(step.raw || '').replace(/\u2019/g, "'").replace(/\s+/g, ' ').trim();
  const match = raw.match(PATTERN);
  if (!match) return null;
  const c = ctx as any;
  const inputs = c.resolutionInputs;
  const announced: unknown[] | undefined = Array.isArray(inputs?.targets)
    ? inputs.targets
    : Array.isArray(c.selectorContext?.chosenObjectIds)
      ? c.selectorContext.chosenObjectIds
      : undefined;
  if (!announced) return null;
  const ids = announced.map(idOf).filter(Boolean);
  const battlefield = (state.battlefield || []) as BattlefieldPermanent[];

  // The server may remove targets that became illegal before resolution.
  // With fewer than two remaining targets there is no legal blocker/attacker pair.
  if (ids.length < 2) {
    return { applied: true, state, log: ['No blocking requirement: one of the two targets is absent'] };
  }
  if (ids.length !== 2) return null;

  const [attackerId, blockerId] = ids;
  const find = (id: string) => battlefield.find(p => String((p as any)?.id || '').trim() === id);
  const attacker = find(attackerId);
  const blocker = find(blockerId);
  if (attackerId === blockerId || !attacker || !blocker
      || !permanentMatchesType(attacker, 'creature') || !permanentMatchesType(blocker, 'creature')) {
    return { applied: true, state, log: ['No blocking requirement: a chosen creature is no longer on the battlefield'] };
  }
  const nextState = applyTemporaryEffectToPermanents(state, [blocker], ctx, {
    descriptions: ['must block ' + attackerId + ' if able'],
    expiresAt: 'end_of_turn',
    mustBlockAttackerId: attackerId,
  });
  return {
    applied: true,
    state: nextState,
    log: ['Marked ' + blockerId + ' to block ' + attackerId + ' if able'],
  };
}
