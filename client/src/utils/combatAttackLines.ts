// Origin: new module (replaces the read-only "attacker preview" popup).
// Cluster: turn attacker assignments (live preview or declared) into per-pile "attack units".
// Public entry symbols: buildAttackLineUnits, AttackLineUnit, AttackLineTarget.
// Pure data only (no DOM) so it can be unit-tested; see combatAttackLineLayout.ts for geometry.

import type { BattlefieldPermanent } from '../../../shared/src';
import { groupedTokenMemberCount } from './expandGroupedTokens';

export type AttackLineTarget = {
  /** Player id, or planeswalker / battle permanent id. */
  id: string;
  kind: 'player' | 'permanent';
  /** Player whose seat the line points at when the target permanent has no tile on screen. */
  controllerId: string;
};

export type AttackLineUnit = {
  /** 'attack': attacker -> defender. 'block': blocker -> the attacker it blocks. */
  kind: 'attack' | 'block';
  /** `${rowId}->${targetId}` (prefixed `block:` for blocks); one unit per (row, target) pair. */
  key: string;
  /** Battlefield row id (a `group_*` id when the row is a collapsed token stack). */
  rowId: string;
  /** Real creature ids represented by this unit (used to find a token-pile tile). */
  memberIds: string[];
  /** How many creatures this unit sends at the target. */
  count: number;
  name: string;
  controllerId: string;
  isToken: boolean;
  target: AttackLineTarget;
};

type Row = BattlefieldPermanent & Record<string, any>;

function indexBattlefield(battlefield: readonly BattlefieldPermanent[]) {
  const rowById = new Map<string, Row>();
  const memberToRow = new Map<string, Row>();
  for (const raw of battlefield) {
    const row = raw as Row;
    if (!row || row.id == null) continue;
    const id = String(row.id);
    rowById.set(id, row);
    memberToRow.set(id, row);
    if (row.isGroupedTokens === true) {
      const groupedIds: unknown[] = Array.isArray(row.groupedTokenIds) ? row.groupedTokenIds : [];
      const n = groupedTokenMemberCount(row);
      for (let i = 0; i < n; i += 1) {
        const memberId = groupedIds[i] != null ? String(groupedIds[i]) : `${id}_virtual_${i}`;
        memberToRow.set(memberId, row);
      }
    }
  }
  return { rowById, memberToRow };
}

/**
 * Attack assignments to draw.
 *
 * - While the active player is still choosing (declare attackers), `previewTargets`
 *   (creatureId -> target id) is the live selection and wins.
 * - Otherwise the declared attackers on the battlefield (`attacking`) are used, so the lines
 *   stay up through blockers and damage.
 *
 * Piles that split across several defenders produce one unit per defender, each with its own count.
 */
export function buildAttackLineUnits(args: {
  battlefield: readonly BattlefieldPermanent[];
  players: ReadonlyArray<{ id: string }>;
  previewTargets?: Record<string, string> | null;
}): AttackLineUnit[] {
  const { battlefield, players, previewTargets } = args;
  const { rowById, memberToRow } = indexBattlefield(battlefield);
  const playerIds = new Set(players.map((p) => String(p.id)));

  const assignments: Array<{ memberId: string; row: Row; targetId: string; weight: number }> = [];
  const previewEntries = previewTargets ? Object.entries(previewTargets) : [];
  if (previewEntries.length > 0) {
    for (const [creatureId, targetId] of previewEntries) {
      const row = memberToRow.get(String(creatureId));
      if (!row || !targetId) continue;
      assignments.push({ memberId: String(creatureId), row, targetId: String(targetId), weight: 1 });
    }
  } else {
    for (const row of rowById.values()) {
      const attacking = row.attacking;
      if (typeof attacking !== 'string' || attacking.length === 0) continue;
      assignments.push({
        memberId: String(row.id),
        row,
        targetId: attacking,
        weight: row.isGroupedTokens === true ? groupedTokenMemberCount(row) : 1,
      });
    }
  }

  const units = new Map<string, AttackLineUnit>();
  for (const { memberId, row, targetId, weight } of assignments) {
    let target: AttackLineTarget | null = null;
    if (playerIds.has(targetId)) {
      target = { id: targetId, kind: 'player', controllerId: targetId };
    } else {
      const targetPerm = rowById.get(targetId);
      if (targetPerm?.controller) {
        target = { id: targetId, kind: 'permanent', controllerId: String(targetPerm.controller) };
      }
    }
    if (!target) continue;

    const rowId = String(row.id);
    const key = `${rowId}->${target.id}`;
    const existing = units.get(key);
    if (existing) {
      existing.count += weight;
      existing.memberIds.push(memberId);
      continue;
    }
    units.set(key, {
      kind: 'attack',
      key,
      rowId,
      memberIds: [memberId],
      count: weight,
      name: String((row.card as any)?.name || 'Creature'),
      controllerId: String(row.controller || ''),
      isToken: row.isToken === true,
      target,
    });
  }

  return Array.from(units.values()).sort((a, b) => a.key.localeCompare(b.key));
}

/**
 * Declared blockers: one unit per (blocker row, blocked attacker). Several blockers that share a
 * token-pile tile merge into one thicker line at layout time, like attackers do.
 */
export function buildBlockLineUnits(args: {
  battlefield: readonly BattlefieldPermanent[];
}): AttackLineUnit[] {
  const { rowById, memberToRow } = indexBattlefield(args.battlefield);
  const units = new Map<string, AttackLineUnit>();
  for (const row of rowById.values()) {
    const blocking: unknown = row.blocking;
    if (!Array.isArray(blocking) || blocking.length === 0) continue;
    const rowId = String(row.id);
    for (const attackerRef of blocking) {
      const attacker = memberToRow.get(String(attackerRef));
      if (!attacker?.controller) continue;
      const attackerId = String(attacker.id);
      const key = `block:${rowId}->${attackerId}`;
      if (units.has(key)) continue;
      units.set(key, {
        kind: 'block',
        key,
        rowId,
        memberIds: [rowId],
        count: row.isGroupedTokens === true ? groupedTokenMemberCount(row) : 1,
        name: String((row.card as any)?.name || 'Creature'),
        controllerId: String(row.controller || ''),
        isToken: row.isToken === true,
        target: { id: attackerId, kind: 'permanent', controllerId: String(attacker.controller) },
      });
    }
  }
  return Array.from(units.values()).sort((a, b) => a.key.localeCompare(b.key));
}
