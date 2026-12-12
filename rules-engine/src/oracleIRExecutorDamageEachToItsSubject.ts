/**
 * Origin parent: oracleIRExecutorDamageStepHandlers.ts
 * Cluster moved: "each enchantment deals N damage to its controller" and
 * "each Aura attached to a creature deals N damage to that creature".
 * Public: tryApplyEachPermanentDealsToItsSubject
 */

import type { BattlefieldPermanent, GameState } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import { adjustLife } from './oracleIRExecutorPlayerUtils';
import { addDamageToPermanentLikeCreatureFromSource, hasExecutorClass } from './oracleIRExecutorPermanentUtils';

type EachDealsResult = {
  readonly applied: true;
  readonly state: GameState;
  readonly log: readonly string[];
  readonly excessDamageDealtThisWay: number;
  readonly lastDamagedBattlefieldPermanentIds?: readonly string[];
};

function permanentTypeMatches(perm: BattlefieldPermanent, word: string): boolean {
  if (word.startsWith('aura')) {
    return hasExecutorClass(perm, 'enchantment') && /\baura\b/i.test(String((perm as any)?.card?.type_line || (perm as any)?.type_line || ''));
  }
  if (word.startsWith('enchant')) return hasExecutorClass(perm, 'enchantment');
  if (word.startsWith('creature')) return hasExecutorClass(perm, 'creature');
  if (word.startsWith('artifact')) return hasExecutorClass(perm, 'artifact');
  return true;
}

export function tryApplyEachPermanentDealsToItsSubject(
  state: GameState,
  step: Extract<OracleEffectStep, { kind: 'deal_damage' }>,
  _ctx: OracleIRExecutionContext,
): EachDealsResult | null {
  const raw = String(step.raw || '').replace(/\u2019/g, "'").trim();
  const perAura = raw.match(/^(?:this permanent|it) deals (\d+) damage to each creature for each aura attached to that creature$/i);
  if (perAura) {
    const per = Number(perAura[1]);
    const sourceId = String(_ctx.sourceId || '').trim();
    const battlefield = (state.battlefield || []) as BattlefieldPermanent[];
    const auraCountByHost = new Map<string, number>();
    for (const perm of battlefield) {
      const typeLine = String((perm as any)?.card?.type_line || (perm as any)?.type_line || '');
      if (!/\baura\b/i.test(typeLine)) continue;
      const hostId = String((perm as any)?.attachedTo || '').trim();
      if (!hostId) continue;
      auraCountByHost.set(hostId, (auraCountByHost.get(hostId) || 0) + 1);
    }
    const damageByHost = new Map<string, number>();
    for (const perm of battlefield) {
      if (!hasExecutorClass(perm, 'creature')) continue;
      const auras = auraCountByHost.get(String((perm as any)?.id || '').trim()) || 0;
      if (auras <= 0 || !Number.isFinite(per) || per <= 0) continue;
      damageByHost.set(String((perm as any).id), per * auras);
    }
    if (damageByHost.size === 0) {
      return {
        applied: true,
        state,
        log: ['No creature had an Aura attached'],
        excessDamageDealtThisWay: 0,
      };
    }
    const nextBattlefield = battlefield.map((perm) => {
      const amount = damageByHost.get(String((perm as any)?.id || '').trim());
      if (!amount) return perm;
      return addDamageToPermanentLikeCreatureFromSource(perm, amount, sourceId);
    });
    return {
      applied: true,
      state: { ...state, battlefield: nextBattlefield },
      log: [`Dealt aura-scaled damage to ${damageByHost.size} creature(s)`],
      excessDamageDealtThisWay: 0,
      lastDamagedBattlefieldPermanentIds: [...damageByHost.keys()],
    };
  }

  const toController = raw.match(/^each (enchantments?|auras?|creatures?|artifacts?|permanents?) deals (\d+) damage to its controller$/i);
  if (toController) {
    const amount = Number(toController[2]);
    const word = String(toController[1] || '').toLowerCase();
    let next = state;
    const log: string[] = [];
    for (const perm of (state.battlefield || []) as BattlefieldPermanent[]) {
      if (!permanentTypeMatches(perm, word)) continue;
      const controllerId = String((perm as any)?.controller || '').trim();
      if (!controllerId || !Number.isFinite(amount) || amount <= 0) continue;
      const lost = adjustLife(next, controllerId as any, -amount);
      next = lost.state;
      log.push(...lost.log);
    }
    return {
      applied: true,
      state: next,
      log: log.length > 0 ? log : [`No ${word} dealt damage`],
      excessDamageDealtThisWay: 0,
    };
  }

  const toAttached = raw.match(/each (?:aura|this permanent) attached to a creature deals (\d+) damage to the creature it(?:'s| is) attached to/i);
  if (!toAttached) return null;
  const amount = Number(toAttached[1]);
  const damageByHostId = new Map<string, { amount: number; sourceId: string }>();
  for (const perm of (state.battlefield || []) as BattlefieldPermanent[]) {
    const typeLine = String((perm as any)?.card?.type_line || (perm as any)?.type_line || '');
    if (!/\baura\b/i.test(typeLine)) continue;
    const hostId = String((perm as any)?.attachedTo || '').trim();
    if (!hostId || !Number.isFinite(amount) || amount <= 0) continue;
    const previous = damageByHostId.get(hostId);
    damageByHostId.set(hostId, {
      amount: (previous?.amount || 0) + amount,
      sourceId: String((perm as any)?.id || previous?.sourceId || '').trim(),
    });
  }
  const nextBattlefield = ((state.battlefield || []) as BattlefieldPermanent[]).map((perm) => {
    const hit = damageByHostId.get(String((perm as any)?.id || '').trim());
    if (!hit) return perm;
    return addDamageToPermanentLikeCreatureFromSource(perm, hit.amount, hit.sourceId);
  });
  const damagedIds = [...damageByHostId.keys()];
  return {
    applied: true,
    state: { ...state, battlefield: nextBattlefield },
    log: [`Auras dealt ${amount} damage to ${damagedIds.length} attached creature(s)`],
    excessDamageDealtThisWay: 0,
    lastDamagedBattlefieldPermanentIds: damagedIds,
  };
}
