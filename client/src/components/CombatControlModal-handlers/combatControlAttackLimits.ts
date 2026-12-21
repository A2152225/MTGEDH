// client/src/components/CombatControlModal-handlers/combatControlAttackLimits.ts
// AM-40: attacker caps (Silent Arbiter, Crawlspace, Mirri, The Eternal Wanderer, granted planeswalker caps),
// per-player attack bans (cantAttackPlayers) and multi-attacker deterrent warnings for the combat-control
// (Master Warcraft) attacker picker. Reuses the AM-37 declare-attackers helpers; no card-name routing.

import {
  attackAssignmentBlockReason,
  buildAttackLimitContext,
  evaluateAttackSelection,
  pickDefaultAttackTarget,
  type AttackLimitContext,
  type AttackLimitDefender,
  type AttackSelectionEvaluation,
} from '../../utils/combatAttackLimits';
import { creatureUnavailableReason } from '../CombatSelectionModal-handlers/combatAttackLimitsBanner';

export interface ControlDefender extends AttackLimitDefender {
  id: string;
  name?: string;
}

export interface ControlTargetOption {
  id: string;
  name: string;
  reason: string | null;
}

export interface CombatControlAttackLimits {
  active: boolean;
  ctx: AttackLimitContext;
  defenders: ControlDefender[];
  defenderIds: string[];
  evaluation: AttackSelectionEvaluation | null;
  violations: string[];
  /** Target options for one creature; capped/banned targets (other than its current one) carry a reason. */
  targetOptions: (creatureId: string) => ControlTargetOption[];
  /** Target a freshly selected creature would get (first legal one), else undefined. */
  defaultTargetFor: (creatureId: string, selected: ReadonlyMap<string, string>) => string | undefined;
}

type Selected = ReadonlyMap<string, string>;

export function buildCombatControlAttackLimits(input: {
  battlefield: readonly any[];
  defenders: readonly any[];
  players: readonly any[];
  state?: any;
  selected: Selected;
  active: boolean;
}): CombatControlAttackLimits {
  const defenders: ControlDefender[] = (Array.isArray(input.defenders) ? input.defenders : [])
    .filter((d) => d && d.id)
    .map((d) => ({ ...d, id: String(d.id) }));
  const defenderIds = defenders.map((d) => d.id);
  const ctx = buildAttackLimitContext({
    battlefield: input.battlefield,
    defenders,
    players: input.players,
    attackingPlayerId: String(input.state?.turnPlayer || ''),
    state: input.state,
  });
  const active = input.active === true;
  const evaluation = active ? evaluateAttackSelection(ctx, input.selected) : null;
  const targetOptions = (creatureId: string): ControlTargetOption[] => {
    const current = input.selected.get(creatureId);
    return defenders.map((d) => ({
      id: d.id,
      name: String(d.name || d.id),
      reason: active && d.id !== String(current || '')
        ? attackAssignmentBlockReason(ctx, input.selected, creatureId, d.id)
        : null,
    }));
  };
  const defaultTargetFor = (creatureId: string, selected: Selected): string | undefined => {
    if (!active) return defenderIds[0];
    return pickDefaultAttackTarget(ctx, selected, creatureId, [defenderIds[0]]);
  };
  return {
    active,
    ctx,
    defenders,
    defenderIds,
    evaluation,
    violations: evaluation ? evaluation.violations : [],
    targetOptions,
    defaultTargetFor,
  };
}

/**
 * Click a creature: deselect when selected; otherwise select it on the first legal target.
 * Leaves the selection unchanged when every target is capped or banned for that creature.
 */
export function toggleControlledAttacker(
  limits: CombatControlAttackLimits,
  selected: Selected,
  creatureId: string,
): Map<string, string> {
  const next = new Map(selected);
  if (next.has(creatureId)) {
    next.delete(creatureId);
    return next;
  }
  const target = limits.defaultTargetFor(creatureId, next);
  if (!target) {
    if (limits.defenderIds.length > 0) return new Map(selected);
    return next;
  }
  next.set(creatureId, target);
  return next;
}

/** Switch a selected creature's target; capped/banned targets are refused (deselection stays possible). */
export function retargetControlledAttacker(
  limits: CombatControlAttackLimits,
  selected: Selected,
  creatureId: string,
  targetId: string,
): Map<string, string> {
  const target = String(targetId || '').trim();
  if (!target) return selected as Map<string, string>;
  if (limits.active && attackAssignmentBlockReason(limits.ctx, selected, creatureId, target)) return selected as Map<string, string>;
  const next = new Map(selected);
  next.set(creatureId, target);
  return next;
}

/** Reason an unselected creature cannot attack any defender right now, else null. */
export function controlledAttackerUnavailableReason(
  limits: CombatControlAttackLimits,
  selected: Selected,
  creatureId: string,
): string | null {
  if (!limits.active) return null;
  return creatureUnavailableReason(limits.ctx, selected, creatureId, limits.defenderIds);
}

/** Seed selection from an initial target record (only ids that are current defenders). */
export function seedControlledAttackers(
  initial: Record<string, string> | undefined,
  defenderIds: readonly string[],
): Map<string, string> {
  const out = new Map<string, string>();
  if (!initial) return out;
  for (const [creatureId, target] of Object.entries(initial)) {
    if (target && (defenderIds.length === 0 || defenderIds.includes(String(target)))) out.set(String(creatureId), String(target));
  }
  return out;
}
