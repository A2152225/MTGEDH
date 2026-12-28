/**
 * Wave 2 generic deal_damage target fallbacks (AM-60).
 * Origin parent: oracleIRExecutorDamageExtendedTargetFallback.ts.
 * Public entry: tryApplyWaveDamageTargetFallback.
 */
import type { GameState, PlayerID } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import type { ApplyBoundDamageTarget, DamageTargetFallbackResult } from './oracleIRExecutorDamageExtendedTargetFallback';
import { resolveReferencedObject } from './oracleIRExecutorReferenceUtils';
import { getExecutorTypeLineLower } from './oracleIRExecutorPermanentUtils';
import { readPlayerZoneCards } from './oracleIRExecutorPlayerZoneAccess';

type DealDamageStep = Extract<OracleEffectStep, { kind: 'deal_damage' }>;

function idOf(v: unknown): string {
  return typeof v === 'string' || typeof v === 'number' ? String(v).trim() : '';
}

function isModifiedPermanent(perm: any, battlefield: readonly any[]): boolean {
  if (!perm || typeof perm !== 'object') return false;
  const counters = perm.counters;
  if (counters && typeof counters === 'object') {
    for (const v of Object.values(counters)) {
      if (Number(v) > 0) return true;
    }
  }
  const pid = idOf(perm.id);
  if (!pid) return false;
  return battlefield.some((other: any) => {
    if (!other || idOf(other.id) === pid) return false;
    const attachedTo = idOf(other.attachedTo ?? other.equippedTo ?? other.enchanting);
    if (attachedTo !== pid) return false;
    const tl = getExecutorTypeLineLower(other);
    return /\b(?:equipment|aura)\b/.test(tl);
  });
}

function playerControlsModifiedCreature(state: GameState, controllerId: string): boolean {
  const bf = (state.battlefield || []) as any[];
  return bf.some((p) => {
    if (idOf(p?.controller) !== controllerId) return false;
    if (!/\bcreature\b/.test(getExecutorTypeLineLower(p))) return false;
    return isModifiedPermanent(p, bf);
  });
}

function getOpponents(state: GameState, controllerId: string): string[] {
  return ((state.players || []) as any[])
    .map((p) => idOf(p?.id))
    .filter((pid) => pid && pid !== controllerId);
}

function applyToPlayer(
  state: GameState,
  step: DealDamageStep,
  ctx: OracleIRExecutionContext,
  playerId: PlayerID,
  amount: number | null,
  applyBoundTarget: ApplyBoundDamageTarget,
): DamageTargetFallbackResult | null {
  const perCtx = {
    ...ctx,
    targetPlayerId: playerId,
    targetPermanentId: undefined,
    targetCreatureId: undefined,
    selectorContext: {
      ...(ctx.selectorContext || {}),
      targetPlayerId: playerId,
      targetPermanentId: undefined,
      targetCreatureId: undefined,
    },
  } as OracleIRExecutionContext;
  const res = applyBoundTarget(
    state,
    {
      ...step,
      target: { kind: 'raw', text: 'target player' },
      ...(amount !== null ? { amount: { kind: 'number', value: amount } } : {}),
    } as DealDamageStep,
    perCtx,
  );
  if (!res.applied || !res.state) return null;
  return {
    applied: true,
    state: res.state,
    log: res.log || [],
    count: res.count ?? 1,
    excessDamageDealtThisWay: Number(res.excessDamageDealtThisWay || 0),
    ...(res.lastDamagedBattlefieldPermanentIds ? { lastDamagedBattlefieldPermanentIds: res.lastDamagedBattlefieldPermanentIds } : {}),
  };
}

function applyToPermanent(
  state: GameState,
  step: DealDamageStep,
  ctx: OracleIRExecutionContext,
  permId: string,
  amount: number | null,
  applyBoundTarget: ApplyBoundDamageTarget,
): DamageTargetFallbackResult | null {
  const perCtx = {
    ...ctx,
    targetPlayerId: undefined,
    targetPermanentId: permId,
    targetCreatureId: permId,
    selectorContext: {
      ...(ctx.selectorContext || {}),
      targetPlayerId: undefined,
      targetPermanentId: permId,
      targetCreatureId: permId,
    },
  } as OracleIRExecutionContext;
  const res = applyBoundTarget(
    state,
    {
      ...step,
      target: { kind: 'raw', text: 'any target' },
      ...(amount !== null ? { amount: { kind: 'number', value: amount } } : {}),
    } as DealDamageStep,
    perCtx,
  );
  if (!res.applied || !res.state) return null;
  return {
    applied: true,
    state: res.state,
    log: res.log || [],
    count: res.count ?? 1,
    excessDamageDealtThisWay: Number(res.excessDamageDealtThisWay || 0),
    ...(res.lastDamagedBattlefieldPermanentIds ? { lastDamagedBattlefieldPermanentIds: res.lastDamagedBattlefieldPermanentIds } : {}),
  };
}

export function tryApplyWaveDamageTargetFallback(args: {
  readonly state: GameState;
  readonly step: DealDamageStep;
  readonly ctx: OracleIRExecutionContext;
  readonly amount: number | null;
  readonly applyBoundTarget: ApplyBoundDamageTarget;
}): DamageTargetFallbackResult | null {
  const { state, step, ctx, amount, applyBoundTarget } = args;
  const controllerId = idOf(ctx.controllerId);
  const targetText = String((step.target as any)?.text || (step.target as any)?.raw || '')
    .replace(/\u2019/g, "'")
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
  if (!targetText) return null;

  const opponents = getOpponents(state, controllerId);

  // 1. target opponent chosen at random [from among your opponents]
  if (/^target opponent chosen at random(?: from among your opponents)?$/.test(targetText)) {
    const bound = idOf(ctx.targetOpponentId ?? ctx.selectorContext?.targetOpponentId ?? ctx.targetPlayerId ?? ctx.selectorContext?.targetPlayerId);
    const chosen = (bound && bound !== controllerId ? bound : opponents[0]) || '';
    if (!chosen) return null;
    return applyToPlayer(state, step, ctx, chosen as PlayerID, amount, applyBoundTarget);
  }

  // 2. target opponent or planeswalker
  if (targetText === 'target opponent or planeswalker') {
    const permId = idOf(ctx.targetPermanentId ?? ctx.selectorContext?.targetPermanentId);
    if (permId) {
      const perm = ((state.battlefield || []) as any[]).find((p) => idOf(p?.id) === permId);
      if (perm && /\bplaneswalker\b/.test(getExecutorTypeLineLower(perm))) {
        return applyToPermanent(state, step, ctx, permId, amount, applyBoundTarget);
      }
    }
    const oppId = idOf(ctx.targetOpponentId ?? ctx.selectorContext?.targetOpponentId ?? ctx.targetPlayerId ?? ctx.selectorContext?.targetPlayerId);
    const chosen = (oppId && oppId !== controllerId ? oppId : opponents[0]) || '';
    if (!chosen) return null;
    return applyToPlayer(state, step, ctx, chosen as PlayerID, amount, applyBoundTarget);
  }

  // 3. that creature's/permanent's/spell's controller [if you control a modified creature]
  const ctrlMatch = targetText.match(/^that (?:creature|permanent|spell)'s controller(?: if (you control a modified creature))?$/);
  if (ctrlMatch) {
    if (ctrlMatch[1] && !playerControlsModifiedCreature(state, controllerId)) {
      return { applied: true, state, log: [], count: 0, excessDamageDealtThisWay: 0 };
    }
    const ref = resolveReferencedObject(state, ctx, {});
    const targetCtrl = idOf(ref?.controller ?? ref?.controllerId ?? (ctx as any).targetCreatureControllerId ?? ctx.targetOpponentId ?? ctx.targetPlayerId);
    const chosen = targetCtrl || opponents[0] || '';
    if (!chosen) return null;
    return applyToPlayer(state, step, ctx, chosen as PlayerID, amount, applyBoundTarget);
  }

  // 4. them
  if (targetText === 'them') {
    const ref = resolveReferencedObject(state, ctx, {});
    const pid = idOf(ctx.targetPlayerId ?? ctx.selectorContext?.targetPlayerId ?? ctx.targetOpponentId ?? ctx.selectorContext?.targetOpponentId ?? ref?.controller ?? opponents[0]);
    if (!pid) return null;
    return applyToPlayer(state, step, ctx, pid as PlayerID, amount, applyBoundTarget);
  }

  // 5. each foe (Khorvath's Fury)
  if (targetText === 'each foe') {
    if (opponents.length === 0) return { applied: true, state, log: [], count: 0, excessDamageDealtThisWay: 0 };
    const amtRaw = String((step.amount as any)?.raw || '').toLowerCase();
    const perHand = step.amount?.kind === 'reference_amount' && amtRaw.includes('number of cards in their hand');
    let working = state;
    const log: string[] = [];
    let total = 0;
    let excess = 0;
    for (const oppId of opponents) {
      const player = ((working.players || []) as any[]).find((p) => idOf(p?.id) === oppId);
      const dmg = perHand ? readPlayerZoneCards(working, oppId as PlayerID, player, 'hand').length : amount;
      if (dmg === null || dmg <= 0) continue;
      const r = applyToPlayer(working, step, ctx, oppId as PlayerID, dmg, applyBoundTarget);
      if (r && r.applied) {
        working = r.state;
        log.push(...r.log);
        total += Number(r.count || 0);
        excess += Number(r.excessDamageDealtThisWay || 0);
      }
    }
    return { applied: true, state: working, log, count: total, excessDamageDealtThisWay: excess };
  }

  // 6. himself / herself / itself (Sarkhan the Mad)
  if (targetText === 'himself' || targetText === 'herself' || targetText === 'itself') {
    const sourceId = idOf(ctx.sourceId);
    if (!sourceId) return null;
    const perm = ((state.battlefield || []) as any[]).find((p) => idOf(p?.id) === sourceId);
    if (!perm) return { applied: true, state, log: [], count: 0, excessDamageDealtThisWay: 0 };
    return applyToPermanent(state, step, ctx, sourceId, amount, applyBoundTarget);
  }

  // 7. [up to one] target creature you don't control (Hunter's Bow, Hunter's Talent)
  if (/^(?:up to one )?target creature you don't control$/.test(targetText)) {
    const bf = (state.battlefield || []) as any[];
    const candidateIds = [
      ...(Array.isArray(ctx.selectorContext?.chosenObjectIds) ? ctx.selectorContext.chosenObjectIds : []),
      ...(Array.isArray((ctx as any).targetIds) ? (ctx as any).targetIds : []),
      ctx.targetPermanentId,
      ctx.targetCreatureId,
      ctx.selectorContext?.targetPermanentId,
      ctx.selectorContext?.targetCreatureId,
    ].map(idOf).filter(Boolean);
    const oppCreature = candidateIds
      .map((id) => bf.find((p) => idOf(p?.id) === id))
      .find((p) => p && idOf(p.controller) !== controllerId && /\bcreature\b/.test(getExecutorTypeLineLower(p)))
      ?? bf.find((p) => idOf(p?.controller) !== controllerId && /\bcreature\b/.test(getExecutorTypeLineLower(p)));
    if (!oppCreature) {
      if (targetText.startsWith('up to one ')) return { applied: true, state, log: [], count: 0, excessDamageDealtThisWay: 0 };
      return null;
    }
    return applyToPermanent(state, step, ctx, idOf(oppCreature.id), amount, applyBoundTarget);
  }

  // 8. target creature on multi-target spell (Suffocating Blast)
  if (targetText === 'target creature') {
    const bf = (state.battlefield || []) as any[];
    const candidateIds = [
      ...(Array.isArray(ctx.selectorContext?.chosenObjectIds) ? ctx.selectorContext.chosenObjectIds : []),
      ...(Array.isArray((ctx as any).targetIds) ? (ctx as any).targetIds : []),
    ].map(idOf).filter(Boolean);
    const cr = candidateIds
      .map((id) => bf.find((p) => idOf(p?.id) === id))
      .find((p) => p && /\bcreature\b/.test(getExecutorTypeLineLower(p)));
    if (cr) return applyToPermanent(state, step, ctx, idOf(cr.id), amount, applyBoundTarget);
  }

  // 9. Chandra, Pyromaster compound: target player or planeswalker and 1 damage to up to one target creature...
  if (/^target player or planeswalker and \d+ damage to up to one target creature\b/.test(targetText)) {
    const oppId = idOf(ctx.targetOpponentId ?? ctx.selectorContext?.targetOpponentId ?? ctx.targetPlayerId ?? ctx.selectorContext?.targetPlayerId ?? opponents[0]);
    if (!oppId) return null;
    const r1 = applyToPlayer(state, step, ctx, oppId as PlayerID, amount, applyBoundTarget);
    if (!r1 || !r1.applied) return null;
    const cr = ((r1.state.battlefield || []) as any[]).find((p) => idOf(p?.controller) === oppId && /\bcreature\b/.test(getExecutorTypeLineLower(p)));
    if (!cr) return r1;
    const r2 = applyToPermanent(r1.state, step, ctx, idOf(cr.id), amount, applyBoundTarget);
    if (!r2 || !r2.applied) return r1;
    return {
      applied: true,
      state: r2.state,
      log: [...r1.log, ...r2.log],
      count: Number(r1.count || 0) + Number(r2.count || 0),
      excessDamageDealtThisWay: Number(r1.excessDamageDealtThisWay || 0) + Number(r2.excessDamageDealtThisWay || 0),
      lastDamagedBattlefieldPermanentIds: [...(r1.lastDamagedBattlefieldPermanentIds || []), ...(r2.lastDamagedBattlefieldPermanentIds || [])],
    };
  }

  // 10. each creature that didn't enter [this turn] (Let the Galaxy Burn)
  if (/^each creature that didn't ente/.test(targetText)) {
    const targets = ((state.battlefield || []) as any[]).filter((p) =>
      /\bcreature\b/.test(getExecutorTypeLineLower(p)) && p?.enteredThisTurn !== true,
    );
    let working = state;
    const log: string[] = [];
    let total = 0;
    let excess = 0;
    const damagedIds: string[] = [];
    for (const cr of targets) {
      const r = applyToPermanent(working, step, ctx, idOf(cr.id), amount, applyBoundTarget);
      if (r && r.applied) {
        working = r.state;
        log.push(...r.log);
        total += Number(r.count || 0);
        excess += Number(r.excessDamageDealtThisWay || 0);
        damagedIds.push(...(r.lastDamagedBattlefieldPermanentIds || []));
      }
    }
    return { applied: true, state: working, log, count: total, excessDamageDealtThisWay: excess, lastDamagedBattlefieldPermanentIds: damagedIds };
  }

  return null;
}
