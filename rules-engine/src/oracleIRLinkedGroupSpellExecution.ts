import { applyAddCounterStep } from './oracleIRExecutorBattlefieldStepHandlers';
import { applyTapOrUntapStep } from './oracleIRExecutorBattlefieldTapUntapSteps';
import { permanentMatchesType } from './oracleIRExecutorBattlefieldOps';
import { isAttackingPermanent, isBlockingPermanent } from './oracleIRExecutorCreatureStepUtils-handlers/oracleIRExecutorCreatureBattlefieldHelpers';
import { registerDamagePreventionEffect } from './oracleIRDamagePrevention';
import { VOTED_COUNTERS } from './oracleIRLinkedGroupSpellFollowUps';

type A = any;

function boundContext(ctx: A, id: string): A {
  return {
    ...ctx,
    targetPermanentId: id,
    targetCreatureId: id,
    targetPlayerId: undefined,
    lastReferencedPermanentId: id,
    lastMovedBattlefieldPermanentIds: [id],
    lastAntecedentBattlefieldPermanentIds: [id],
    resolutionInputs: undefined,
    selectorContext: {
      ...(ctx.selectorContext || {}),
      targetPlayerId: undefined,
      targetPermanentId: id,
      targetCreatureId: id,
      chosenObjectIds: [id],
    },
  };
}

export function tryApplyVotedCounterDistribution(state: A, step: A, ctx: A, runtime?: A): A | undefined {
  if (step?.kind !== 'add_counter' || step.votedCounterDistribution !== true) return undefined;
  const match = String(step.raw || '').trim().match(VOTED_COUNTERS);
  if (!match) return undefined;
  const votes: Record<string, number> = state.votesReceivedByPermanent || {};
  const type = match[1].toLowerCase();
  const affected = ((state.battlefield || []) as A[])
    .filter(p => Number(votes[String(p.id)] || 0) > 0 && (type === 'permanent' || permanentMatchesType(p, type as any)))
    .map(p => ({ id: String(p.id), count: Number(votes[String(p.id)]) }));
  let current = state;
  const log: string[] = [];
  for (const { id, count } of affected) {
    const c = boundContext(ctx, id);
    const counterName = String(step.counter || match[2]);
    const { votedCounterDistribution, votedTapFollowUp, ...base } = step;
    const result: A = applyAddCounterStep(current, {
      ...base,
      target: { kind: 'raw', text: 'target creature' },
      amount: { kind: 'number', value: count },
      raw: 'Put ' + count + ' ' + counterName + ' counter' + (count === 1 ? '' : 's') + ' on target creature',
    }, c, runtime);
    if (!result?.applied) return result;
    current = result.state;
    log.push(...(result.log || []));
    if (votedTapFollowUp) {
      const tapped: A = applyTapOrUntapStep(current, {
        ...votedTapFollowUp,
        target: { kind: 'raw', text: 'target creature' },
        raw: 'Tap target creature',
      }, c);
      if (!tapped?.applied) return tapped;
      current = tapped.state;
      log.push(...(tapped.log || []));
    }
  }
  const ids = affected.map(a => a.id);
  return { applied: true, state: current, log, lastMovedBattlefieldPermanentIds: ids };
}

export function perCreatureFlipIds(state: A, group: string): string[] {
  return ((state?.battlefield || []) as A[]).filter(p => {
    if (!p || p.phasedOut === true || !permanentMatchesType(p, 'creature')) return false;
    if (group === 'blocking') return isBlockingPermanent(p);
    if (group === 'attacking') return isAttackingPermanent(p);
    return isAttackingPermanent(p) || isBlockingPermanent(p);
  }).map(p => String(p.id));
}

export function applyPerCreatureFlipPrevention(state: A, step: A, ctx: A, ids: readonly string[]): { state: A; log: string[] } {
  const linked = step.linkedPerCreaturePrevention;
  const wins: boolean[] = state?.lastCoinFlip?.wins || [];
  const turn = Number(state?.turnNumber ?? state?.turn ?? 0);
  let current = state;
  const log: string[] = [];
  ids.forEach((id, index) => {
    if (typeof wins[index] !== 'boolean') return;
    const applies = linked.condition === 'win' ? wins[index] : !wins[index];
    if (!applies) return;
    const description = 'Prevent all ' + (linked.combatOnly ? 'combat ' : '') + 'damage dealt by ' + id + ' this turn';
    current = registerDamagePreventionEffect(current, {
      id: String(ctx.sourceId || 'oracle-ir') + ':prevent:per-creature:' + id + ':' + turn,
      description,
      sourceId: ctx.sourceId,
      sourceName: ctx.sourceName,
      controllerId: ctx.controllerId,
      targetSourceId: id,
      combatOnly: linked.combatOnly,
      expiresAtTurn: turn,
    });
    log.push(description);
  });
  return { state: current, log };
}
