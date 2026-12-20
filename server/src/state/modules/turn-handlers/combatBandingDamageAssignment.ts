// server/src/state/modules/turn-handlers/combatBandingDamageAssignment.ts
// Origin parent: combatSpecialDamageAssignment.ts
// Cluster moved: banding's combat-damage division. The controller of a
// creature with banding divides the other creature's combat damage, not
// that creature's controller, among the creatures it is blocking or blocked by.
// Public entry symbols: maybeQueueBandingDamageAssignments,
// storeBandingDamageShares, bandingShareForBlocker, bandingOutgoingDamage,
// applyBandingTrampleShare.

import type { PlayerID } from '../../../../../shared/src/types.js';
import type { GameContext } from '../../context.js';
import { ResolutionQueueManager } from '../../resolution/index.js';
import { ResolutionStepType } from '../../resolution/types.js';
import { resolvePlayerCombatDamage } from '../combat-damage-processing.js';
import { trackCommanderDamage, trackCreatureDamageToPlayer, trackNamedCombatDamageThisGame } from './turnCombatDamageTracking.js';

type Share = { target: string; amount: number };

function textOf(perm: any): string {
  return `${perm?.oracle_text || ''} ${perm?.card?.oracle_text || ''}`.toLowerCase();
}

export function permanentHasBanding(perm: any): boolean {
  if (!perm) return false;
  if (/\bbanding\b/.test(textOf(perm))) return true;
  const listed = perm.keywords || perm.card?.keywords;
  return Array.isArray(listed) && listed.some((entry: any) => String(entry || '').toLowerCase() === 'banding');
}

function idList(value: any): string[] {
  if (Array.isArray(value)) return value.map((entry) => String(entry?.id || entry || '').trim()).filter(Boolean);
  if (typeof value === 'string' && value.trim()) return [value.trim()];
  return [];
}

function permanentById(battlefield: any[], id: string): any {
  return (battlefield || []).find((perm: any) => String(perm?.id || '') === id);
}

function normalizeShares(raw: any[]): Share[] {
  return raw
    .map((share) => ({
      target: String(share?.target || '').trim(),
      amount: Math.max(0, Math.floor(Number(share?.amount || 0))),
    }))
    .filter((share) => share.target && share.amount > 0);
}

export function storeBandingDamageShares(source: any, mode: string, rawShares: any[]): void {
  if (!source) return;
  const shares = normalizeShares(rawShares);
  if (mode === 'banding-blockers') {
    source._bandingBlockerDamageShares = shares.filter((share) => !share.target.startsWith('player:'));
    const trample = shares.find((share) => share.target.startsWith('player:'));
    source._bandingTrampleToPlayer = trample ? trample.amount : 0;
    source._bandingTrampleApplied = false;
    return;
  }
  if (mode === 'banding-blocked') source._bandingOutgoingDamageShares = shares;
}

export function bandingShareForBlocker(attacker: any, blockerId: string): number | null {
  const shares = attacker?._bandingBlockerDamageShares;
  if (!Array.isArray(shares)) return null;
  const found = shares.find((share: Share) => share.target === String(blockerId));
  return found ? found.amount : 0;
}

export function bandingOutgoingDamage(blocker: any, attackerId: string): number | null {
  const shares = blocker?._bandingOutgoingDamageShares;
  if (!Array.isArray(shares)) return null;
  const found = shares.find((share: Share) => share.target === String(attackerId));
  return found ? found.amount : 0;
}

function queueStep(gameId: string, step: Record<string, unknown>): void {
  ResolutionQueueManager.addStep(gameId, {
    type: ResolutionStepType.COMBAT_DAMAGE_ASSIGNMENT,
    mandatory: true,
    specialCombatDamageAssignment: true,
    assignmentMode: 'blockers',
    requireLethalOrder: false,
    hasTrample: false,
    ...step,
  } as any);
}

export function maybeQueueBandingDamageAssignments(
  ctx: GameContext,
  attackers: any[],
  battlefield: any[],
): boolean {
  const gameId = String((ctx as any).gameId || '').trim();
  if (!gameId || gameId === 'unknown' || (ctx as any).isReplaying) return false;
  const list = Array.isArray(attackers) ? attackers : [];

  for (const attacker of list) {
    if (!attacker || attacker.markedForDestruction || attacker._bandingBlockerDamageShares) continue;
    const blockedBy = idList(attacker.blockedBy);
    if (blockedBy.length < 2) continue;
    const bandingBlocker = blockedBy
      .map((id) => permanentById(battlefield, id))
      .find((perm) => permanentHasBanding(perm));
    if (!bandingBlocker) continue;
    queueStep(gameId, {
      playerId: String(bandingBlocker.controller || '') as PlayerID,
      description: `${String(bandingBlocker.card?.name || 'A creature')} has banding, so you divide ${String(attacker.card?.name || 'the attacker')}'s combat damage among the creatures blocking it.`,
      sourceId: String(attacker.id || ''),
      sourceName: String(attacker.card?.name || 'Attacker'),
      specialCombatDamageMode: 'banding-blockers',
      attackerId: String(attacker.id || ''),
      blockerIds: blockedBy,
      hasTrample: /\btrample\b/.test(textOf(attacker)),
      requireLethalOrder: /\btrample\b/.test(textOf(attacker)),
    });
    return true;
  }

  for (const blocker of battlefield || []) {
    if (!blocker || blocker._bandingOutgoingDamageShares) continue;
    const blocking = idList(blocker.blocking);
    if (blocking.length < 2) continue;
    const band = blocking
      .map((id) => permanentById(battlefield, id))
      .filter(Boolean);
    const bandingAttacker = band.find((perm) => permanentHasBanding(perm));
    if (!bandingAttacker) continue;
    queueStep(gameId, {
      playerId: String(bandingAttacker.controller || '') as PlayerID,
      description: `${String(bandingAttacker.card?.name || 'A creature')} has banding, so you divide ${String(blocker.card?.name || 'the blocker')}'s combat damage among the creatures it is blocking.`,
      sourceId: String(blocker.id || ''),
      sourceName: String(blocker.card?.name || 'Blocker'),
      specialCombatDamageMode: 'banding-blocked',
      attackerId: String(blocker.id || ''),
      blockerIds: blocking,
    });
    return true;
  }
  return false;
}

export function applyBandingTrampleShare(ctx: GameContext, attacker: any, result: { damageToPlayers: Record<string, number> }): void {
  const amount = Number(attacker?._bandingTrampleToPlayer || 0);
  if (!attacker || attacker._bandingTrampleApplied || amount <= 0) return;
  const defendingPlayerId = String(attacker.attacking || '').trim();
  const battlefield = (ctx as any).state?.battlefield || [];
  if (!defendingPlayerId || permanentById(battlefield, defendingPlayerId)) return;
  attacker._bandingTrampleApplied = true;
  const resolved = resolvePlayerCombatDamage(ctx, attacker, defendingPlayerId, amount);
  const applied = Number((resolved as any)?.damageDealt ?? amount);
  if (applied <= 0) return;
  result.damageToPlayers[defendingPlayerId] = (result.damageToPlayers[defendingPlayerId] || 0) + applied;
  const card = attacker.card || {};
  trackCommanderDamage(ctx, String(attacker.controller || ''), card, attacker, defendingPlayerId, applied);
  trackCreatureDamageToPlayer(ctx, attacker.id, card.name || 'Creature', defendingPlayerId, applied);
  trackNamedCombatDamageThisGame(ctx, card.name || attacker.name || 'Creature', defendingPlayerId, applied);
}
