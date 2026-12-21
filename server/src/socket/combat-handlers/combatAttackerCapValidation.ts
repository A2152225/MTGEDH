// server/src/socket/combat-handlers/combatAttackerCapValidation.ts
// AM-38: shared attacker-cap validation for declareAttackers (human socket path),
// executeDeclareAttackers (AI / paid-attack path) and declareControlledAttackers (Master Warcraft).
//
// Target normalization: the client sends a planeswalker / battle target id in targetPlayerId,
// while other callers send targetPermanentId (sometimes together with the defending player's id
// in targetPlayerId). Each declaration is resolved to either a battlefield permanent target or a
// direct player target, so:
//   - per-permanent caps (The Eternal Wanderer, granted planeswalker caps) count both conventions;
//   - "attack you" caps (Crawlspace, tapped Mirri) only count attackers aimed at the player itself.
// Oracle-pattern driven through the shared collectors; no card-name routing.

import {
  collectAttackYouMaxAttackersForDefender,
  collectMaxAttackersAgainstPermanent,
  collectMaxAttackersEachCombat,
} from "../../state/modules/staticEffectSpecAttackYouTax.js";

export interface AttackDeclarationLike {
  creatureId?: string;
  targetPlayerId?: string;
  targetPermanentId?: string;
  defendingPlayerId?: string;
}

export interface ResolvedAttackDeclarationTarget {
  /** Battlefield permanent (planeswalker / battle) being attacked, if any. */
  permanentId: string | null;
  /** Player being attacked directly (null when a permanent is attacked). */
  directPlayerId: string | null;
  /** Defending player behind the target (controller / protector of a permanent target). */
  defendingPlayerId: string | null;
}

export interface AttackerCapViolation {
  code: "TOO_MANY_ATTACKERS";
  message: string;
}

const clean = (value: unknown): string => String(value ?? "").trim();

function permanentDefendingPlayerId(perm: any): string | null {
  const typeLine = String(perm?.card?.type_line || perm?.type_line || "").toLowerCase();
  const isBattle = /\bbattle\b/.test(typeLine);
  const protector = isBattle
    ? perm?.protector || perm?.protectorId || perm?.chosenOpponentId || perm?.chosenPlayer
    : null;
  return clean(protector || perm?.controller) || null;
}

export function resolveAttackDeclarationTarget(
  attacker: AttackDeclarationLike,
  battlefield: readonly any[],
  players: readonly any[],
): ResolvedAttackDeclarationTarget {
  const bf = Array.isArray(battlefield) ? battlefield : [];
  const playerIds = new Set(
    (Array.isArray(players) ? players : []).map((p: any) => clean(p?.id)).filter(Boolean),
  );
  const findPermanent = (id: string) => (id ? bf.find((p: any) => clean(p?.id) === id) : undefined);

  const targetPermanentId = clean(attacker?.targetPermanentId);
  const targetPlayerId = clean(attacker?.targetPlayerId);
  const defendingField = clean(attacker?.defendingPlayerId);

  let perm: any;
  if (targetPermanentId) perm = findPermanent(targetPermanentId);
  if (!perm && targetPlayerId && !playerIds.has(targetPlayerId)) perm = findPermanent(targetPlayerId);
  if (!perm && !targetPlayerId && !targetPermanentId && defendingField && !playerIds.has(defendingField)) {
    perm = findPermanent(defendingField);
  }

  if (perm) {
    return {
      permanentId: clean(perm.id),
      directPlayerId: null,
      defendingPlayerId: permanentDefendingPlayerId(perm),
    };
  }

  const direct = targetPlayerId || (!targetPermanentId ? defendingField : "") || null;
  return { permanentId: null, directPlayerId: direct, defendingPlayerId: direct };
}

function bump(map: Map<string, number>, key: string): void {
  map.set(key, (map.get(key) || 0) + 1);
}

/**
 * First attacker-cap violation for a proposed declaration, or null when all caps are respected.
 * Order matches the historical handler order: per player, per permanent, global.
 */
export function findAttackerCapViolation(
  state: any,
  attackers: readonly AttackDeclarationLike[],
  options?: { playerName?: (playerId: string) => string },
): AttackerCapViolation | null {
  const list = Array.isArray(attackers) ? attackers : [];
  const battlefield: any[] = Array.isArray(state?.battlefield) ? state.battlefield : [];
  const players: any[] = Array.isArray(state?.players) ? state.players : [];
  const nameOfPlayer = (id: string) => (options?.playerName ? options.playerName(id) : id);

  const byPlayer = new Map<string, number>();
  const byPermanent = new Map<string, number>();
  for (const attacker of list) {
    const target = resolveAttackDeclarationTarget(attacker, battlefield, players);
    if (target.permanentId) bump(byPermanent, target.permanentId);
    else if (target.directPlayerId) bump(byPlayer, target.directPlayerId);
  }

  for (const [defenderId, count] of byPlayer.entries()) {
    const cap = collectAttackYouMaxAttackersForDefender(state, defenderId);
    if (cap.max != null && count > cap.max) {
      return {
        code: "TOO_MANY_ATTACKERS",
        message: "No more than " + cap.max + " creatures can attack " + nameOfPlayer(defenderId) + " this combat.",
      };
    }
  }

  for (const [permanentId, count] of byPermanent.entries()) {
    const cap = collectMaxAttackersAgainstPermanent(state, permanentId);
    if (cap.max != null && count > cap.max) {
      const perm = battlefield.find((p: any) => clean(p?.id) === permanentId);
      const name = String(perm?.card?.name || "that permanent");
      return {
        code: "TOO_MANY_ATTACKERS",
        message: "No more than " + cap.max + " creatures can attack " + name + " this combat.",
      };
    }
  }

  const globalAttackCap = collectMaxAttackersEachCombat(state);
  if (globalAttackCap.max != null && list.length > globalAttackCap.max) {
    return {
      code: "TOO_MANY_ATTACKERS",
      message: "No more than " + globalAttackCap.max + " creatures can attack this combat.",
    };
  }
  return null;
}
