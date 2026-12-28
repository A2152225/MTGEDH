import type { GameState, PlayerID } from '../../shared/src';
import { findObjectByIdInState } from './oracleIRExecutorModifyPtWhereUtils';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import {
  resolveAntecedentDiscardedCards,
  resolveAntecedentMilledCards,
  resolveLedgerAntecedentStepIndex,
  snapshotToCardLike,
} from './oracleIRLedgerCardAccess';
import type { OracleEffectStep } from './oracleIR';
export type ReferencedObjectRole = 'controller' | 'owner';

export interface ReferencedObjectRuntime {
  readonly lastMovedCards?: readonly any[];
  readonly lastSacrificedPermanents?: readonly any[];
  readonly lastMilledCards?: readonly any[];
  readonly lastDiscardedCards?: readonly any[];
}

function normalizeId(value: unknown): string {
  if (typeof value !== 'string' && typeof value !== 'number') return '';
  return String(value).trim();
}

function getSingleChosenObjectId(ctx: OracleIRExecutionContext): string {
  const chosen = Array.isArray(ctx.selectorContext?.chosenObjectIds) ? ctx.selectorContext.chosenObjectIds : [];
  const normalized = chosen.map((id) => String(id || '').trim()).filter(Boolean);
  return normalized.length === 1 ? normalized[0] : '';
}

function collectRecentLedgerObjects(ctx: OracleIRExecutionContext): readonly any[] {
  const ledger = ctx.stepLedger;
  if (!ledger?.size) return [];

  const indexes =
    ctx.currentStepIndex != null
      ? Array.from({ length: ctx.currentStepIndex }, (_, offset) => ctx.currentStepIndex! - 1 - offset)
      : [...ledger.keys()]
          .map((key) => Number(key))
          .filter((index) => Number.isFinite(index))
          .sort((left, right) => right - left);

  for (const index of indexes) {
    const snapshots = ledger.get(index);
    if (!snapshots?.length) continue;
    return snapshots.map((snap) => ({
      id: snap.objectId,
      objectId: snap.objectId,
      controller: snap.controllerId ?? snap.ownerId,
      controllerId: snap.controllerId ?? snap.ownerId,
      owner: snap.ownerId,
      ownerId: snap.ownerId,
      card: snapshotToCardLike(snap),
      name: snap.name,
      type_line: snap.typeLine,
    }));
  }

  return [];
}

function collectMovedSnapshots(
  ctx: OracleIRExecutionContext,
  runtime?: ReferencedObjectRuntime
): readonly any[] {
  return [
    ...collectRecentLedgerObjects(ctx),
    ...(Array.isArray(runtime?.lastMovedCards) ? runtime.lastMovedCards : []),
    ...(Array.isArray(runtime?.lastSacrificedPermanents) ? runtime.lastSacrificedPermanents : []),
    ...(Array.isArray(ctx.lastMovedCards) ? ctx.lastMovedCards : []),
    ...(Array.isArray((ctx as any).lastSacrificedPermanents) ? (ctx as any).lastSacrificedPermanents : []),
  ];
}

function findSnapshotById(snapshots: readonly any[], id: string): any | null {
  const normalizedId = normalizeId(id);
  if (!normalizedId) return null;
  for (let i = snapshots.length - 1; i >= 0; i -= 1) {
    const snapshot = snapshots[i];
    if (normalizeId((snapshot as any)?.id) === normalizedId) return snapshot;
    // Countered spells are remembered by the stack id, while the moved card keeps its card id.
    if (normalizeId((snapshot as any)?.counteredStackItemId) === normalizedId) return snapshot;
    // A permanent that left the battlefield is remembered by its card id; its snapshot keeps the permanent id
    // (CR 608.2h last known information: "destroy target land. Its controller searches ...").
    if (normalizeId((snapshot as any)?.permanentId) === normalizedId || normalizeId((snapshot as any)?.sourcePermanentId) === normalizedId) return snapshot;
  }
  return null;
}

function getPlayerIdFromObject(obj: any, role: ReferencedObjectRole): string {
  if (role === 'owner') {
    return normalizeId(
      obj?.owner ??
        obj?.ownerId ??
        obj?.card?.owner ??
        obj?.card?.ownerId ??
        obj?.controller ??
        obj?.controllerId ??
        obj?.card?.controller ??
        obj?.card?.controllerId
    );
  }
  return normalizeId(
    obj?.controller ??
      obj?.controllerId ??
      obj?.card?.controller ??
      obj?.card?.controllerId ??
      obj?.owner ??
      obj?.ownerId ??
      obj?.card?.owner ??
      obj?.card?.ownerId
  );
}

/**
 * Resolves the game object that pronouns like "it/its/that creature" refer to in the
 * current execution context: bound targets, moved snapshots, source, or stack spell.
 */
export function resolveReferencedObject(
  state: GameState,
  ctx: OracleIRExecutionContext,
  runtime?: ReferencedObjectRuntime
): any | null {
  const battlefield = [...((state.battlefield || []) as any[])];
  const movedSnapshots = collectMovedSnapshots(ctx, runtime);

  // Per-object iteration (for-each riders) narrows chosenObjectIds; that beats spell-level
  // targetPermanentId left over from multi-target binding.
  const prioritizedIds = [
    ctx.lastReferencedPermanentId,
    getSingleChosenObjectId(ctx),
  ]
    .map((id) => normalizeId(id))
    .filter(Boolean);

  const seenPrioritized = new Set<string>();
  for (const id of prioritizedIds) {
    if (seenPrioritized.has(id)) continue;
    seenPrioritized.add(id);

    const fromSnapshot = findSnapshotById(movedSnapshots, id);
    if (fromSnapshot) return fromSnapshot;

    const fromState = findObjectByIdInState(state, battlefield as any, id);
    if (fromState) return fromState;
  }

  const candidateIds = [
    ctx.targetPermanentId,
    ctx.selectorContext?.targetPermanentId,
    ctx.targetCreatureId,
    ctx.selectorContext?.targetCreatureId,
    ctx.targetSpellId,
    ctx.selectorContext?.targetSpellId,
    ctx.sourceId,
  ]
    .map((id) => normalizeId(id))
    .filter(Boolean);

  const seenIds = new Set<string>();
  for (const id of candidateIds) {
    if (seenIds.has(id)) continue;
    seenIds.add(id);

    const fromSnapshot = findSnapshotById(movedSnapshots, id);
    if (fromSnapshot) return fromSnapshot;

    const fromState = findObjectByIdInState(state, battlefield as any, id);
    if (fromState) return fromState;
  }

  if (movedSnapshots.length === 1) return movedSnapshots[0];
  if (movedSnapshots.length > 1) return movedSnapshots[movedSnapshots.length - 1];

  return null;
}

export function resolveReferencedObjectPlayerIds(
  state: GameState,
  ctx: OracleIRExecutionContext,
  role: ReferencedObjectRole,
  runtime?: ReferencedObjectRuntime
): readonly PlayerID[] {
  const allPlayerIds = new Set(
    (state.players || [])
      .map((player: any) => normalizeId(player?.id))
      .filter(Boolean)
  );

  if (role === 'owner') {
    const boundOwnerId = normalizeId(ctx.selectorContext?.targetOwnerId);
    if (boundOwnerId && allPlayerIds.has(boundOwnerId)) return [boundOwnerId as PlayerID];
  }

  const singleChosenId = getSingleChosenObjectId(ctx);
  if (singleChosenId) {
    // Trigger binding stores a targeted player id in chosenObjectIds. That id is
    // the referenced player, not a permanent; falling through would bind the source.
    if (allPlayerIds.has(singleChosenId)) return [singleChosenId as PlayerID];
    const chosenObject = findObjectByIdInState(state, (state.battlefield || []) as any, singleChosenId)
      || findSnapshotById(collectMovedSnapshots(ctx, runtime), singleChosenId);
    if (chosenObject) {
      const playerId = getPlayerIdFromObject(chosenObject, role);
      if (playerId && allPlayerIds.has(playerId)) return [playerId as PlayerID];
    }
    for (const player of state.players || []) {
      const playerId = normalizeId((player as any)?.id);
      if (!playerId || !allPlayerIds.has(playerId)) continue;
      for (const zone of ['graveyard', 'exile', 'hand', 'library'] as const) {
        const cards = Array.isArray((player as any)?.[zone]) ? (player as any)[zone] : [];
        if (cards.some((card: any) => normalizeId(card?.id) === singleChosenId)) {
          return [playerId as PlayerID];
        }
      }
    }
  }

  // targetPlayerId is the targeted permanent's controller. Owner-of-referenced-object
  // must not use that shortcut — Chaos Warp reveals from the owner's library.
  if (role !== 'owner') {
    const boundPlayerId = normalizeId(ctx.selectorContext?.targetPlayerId) || normalizeId(ctx.targetPlayerId);
    if (boundPlayerId && allPlayerIds.has(boundPlayerId)) return [boundPlayerId as PlayerID];
  }

  const referencedObject = resolveReferencedObject(state, ctx, runtime);
  if (referencedObject) {
    const playerId = getPlayerIdFromObject(referencedObject, role);
    if (playerId && allPlayerIds.has(playerId)) return [playerId as PlayerID];
  }

  if (role === 'owner') {
    const movedSnapshots = collectMovedSnapshots(ctx, runtime);
    for (let index = movedSnapshots.length - 1; index >= 0; index -= 1) {
      const ownerId = getPlayerIdFromObject(movedSnapshots[index], 'owner');
      if (ownerId && allPlayerIds.has(ownerId)) return [ownerId as PlayerID];
    }
  }

  const boundPlayerId = normalizeId(ctx.selectorContext?.targetPlayerId) || normalizeId(ctx.targetPlayerId);
  if (boundPlayerId && allPlayerIds.has(boundPlayerId)) return [boundPlayerId as PlayerID];

  // No chosen, targeted or moved object: "its" refers to the source itself ("When this creature dies, ... its
  // owner draws", Oft-Nabbed Goat). A card that left the battlefield is found in its owner's zone.
  const sourceLki = (ctx as any).sourceLastKnownPermanent;
  const fromSourceLki = sourceLki && typeof sourceLki === 'object' ? getPlayerIdFromObject(sourceLki, role) : '';
  if (fromSourceLki && allPlayerIds.has(fromSourceLki)) return [fromSourceLki as PlayerID];
  const sourceId = normalizeId((ctx as any).sourceId);
  if (sourceId) {
    const permanent = (state.battlefield || []).find((entry: any) => normalizeId(entry?.id) === sourceId) as any;
    const fromPermanent = permanent ? getPlayerIdFromObject(permanent, role) : '';
    if (fromPermanent && allPlayerIds.has(fromPermanent)) return [fromPermanent as PlayerID];
    for (const player of state.players || []) {
      const playerId = normalizeId((player as any)?.id);
      if (!playerId) continue;
      for (const zone of ['graveyard', 'exile', 'hand', 'library'] as const) {
        const cards = Array.isArray((player as any)?.[zone]) ? (player as any)[zone] : [];
        if (cards.some((card: any) => normalizeId(card?.id) === sourceId)) return [playerId as PlayerID];
      }
    }
  }

  return [];
}

export type ReferencedPlayerZoneName = 'graveyard' | 'hand' | 'library' | 'exile';

export interface ReferencedPlayerZone {
  readonly playerId: PlayerID;
  readonly zone: ReferencedPlayerZoneName;
}

function normalizeReferencedPossessiveZonePhrase(phrase: string): string {
  return String(phrase || '')
    .replace(/\u2019/g, "'")
    .trim()
    .replace(/\s+/g, ' ');
}

/** Parses zone phrases like "its controller's graveyard" (player zone routing, not a player selector). */
export function parseReferencedPossessiveZonePhrase(
  phrase: string,
): { readonly role: ReferencedObjectRole; readonly zone: ReferencedPlayerZoneName } | null {
  const normalized = normalizeReferencedPossessiveZonePhrase(phrase);
  const match = normalized.match(/^its\s+(controller|owner)(?:'|')s\s+(graveyard|hand|library|exile)$/i);
  if (!match) return null;
  const zone = String(match[2] || '').trim().toLowerCase();
  if (zone !== 'graveyard' && zone !== 'hand' && zone !== 'library' && zone !== 'exile') return null;
  return {
    role: String(match[1] || '').trim().toLowerCase() === 'owner' ? 'owner' : 'controller',
    zone: zone as ReferencedPlayerZoneName,
  };
}

/** Extracts "its controller's graveyard" (etc.) from longer selector text such as move_zone `what`. */
export function parseReferencedPossessiveZoneSuffix(
  text: string,
): { readonly role: ReferencedObjectRole; readonly zone: ReferencedPlayerZoneName } | null {
  const normalized = normalizeReferencedPossessiveZonePhrase(text);
  const match = normalized.match(/\bfrom\s+its\s+(controller|owner)(?:'|')s\s+(graveyard|hand|library|exile)\b/i);
  if (!match) return null;
  const zone = String(match[2] || '').trim().toLowerCase();
  if (zone !== 'graveyard' && zone !== 'hand' && zone !== 'library' && zone !== 'exile') return null;
  return {
    role: String(match[1] || '').trim().toLowerCase() === 'owner' ? 'owner' : 'controller',
    zone: zone as ReferencedPlayerZoneName,
  };
}

export function resolveReferencedPlayerZoneFromSuffix(
  state: GameState,
  ctx: OracleIRExecutionContext,
  text: string,
  runtime?: ReferencedObjectRuntime,
): ReferencedPlayerZone | null {
  const parsed = parseReferencedPossessiveZoneSuffix(text);
  if (!parsed) return null;
  const phrase = `its ${parsed.role}'s ${parsed.zone}`;
  return resolveReferencedPlayerZone(state, ctx, phrase, runtime);
}

export function resolveReferencedPlayerZone(
  state: GameState,
  ctx: OracleIRExecutionContext,
  phrase: string,
  runtime?: ReferencedObjectRuntime,
): ReferencedPlayerZone | null {
  const parsed = parseReferencedPossessiveZonePhrase(phrase);
  if (!parsed) return null;
  const playerIds = resolveReferencedObjectPlayerIds(state, ctx, parsed.role, runtime);
  const playerId = String(playerIds[0] || '').trim();
  if (!playerId) return null;
  return { playerId: playerId as PlayerID, zone: parsed.zone };
}

function objectMatchesCountedExpression(obj: any, countedExpression: string): boolean {
  const normalized = String(countedExpression || '').trim().toLowerCase();
  const typeLine = [
    obj?.type_line,
    obj?.card?.type_line,
    obj?.card?.typeLine,
    Array.isArray(obj?.types) ? obj.types.join(' ') : '',
    Array.isArray(obj?.card?.types) ? obj.card.types.join(' ') : '',
  ]
    .map((value) => String(value || ''))
    .join(' ')
    .toLowerCase();
  if (/\bnon-?artifacts?\b/.test(normalized) && /\bartifact\b/.test(typeLine)) return false;
  const positive = normalized.replace(/\bnon-?artifacts?\b/g, ' ');
  if (/\bcreatures?\b/.test(normalized) && !typeLine.includes('creature')) return false;
  if (/\bartifacts?\b/.test(positive) && !typeLine.includes('artifact')) return false;
  if (/\bplaneswalker\b/.test(normalized) && !typeLine.includes('planeswalker')) return false;
  if (/\benchantment\b/.test(normalized) && !typeLine.includes('enchantment')) return false;
  if (/\bland\b/.test(normalized) && !typeLine.includes('land')) return false;
  return true;
}

function ledgerCardToReferencedObject(
  card: Record<string, unknown>,
  snap?: { controllerId?: string; ownerId?: string },
): any {
  const id = String(card?.id || '').trim();
  return {
    id,
    objectId: id,
    controller: snap?.controllerId,
    controllerId: snap?.controllerId,
    owner: snap?.ownerId,
    ownerId: snap?.ownerId,
    card,
    type_line: card?.type_line,
  };
}

function dedupeObjectsById(objects: readonly any[]): any[] {
  const seen = new Set<string>();
  const deduped: any[] = [];
  for (const obj of objects) {
    const id = normalizeId((obj as any)?.id ?? (obj as any)?.objectId);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    deduped.push(obj);
  }
  return deduped;
}

/**
 * Objects from a prior destroy (or move) step for "for each X destroyed this way" riders.
 * Prefers step ledger; falls back to moved snapshots on dry-run paths.
 */
export function collectThisWayDestroyedObjects(
  ctx: OracleIRExecutionContext,
  countedExpression: string,
  runtime?: ReferencedObjectRuntime,
  step?: OracleEffectStep,
): readonly any[] {
  const antecedentIndex = resolveLedgerAntecedentStepIndex(ctx, step, ['destroy', 'move_zone']);
  if (antecedentIndex !== null && ctx.stepLedger?.has(antecedentIndex)) {
    const snapshots = ctx.stepLedger.get(antecedentIndex) ?? [];
    return dedupeObjectsById(
      snapshots
        .filter((snap) => objectMatchesCountedExpression(snapshotToCardLike(snap), countedExpression))
        .map((snap) => ledgerCardToReferencedObject(snapshotToCardLike(snap), snap)),
    );
  }

  const movedSnapshots = dedupeObjectsById(collectMovedSnapshots(ctx, runtime));
  return movedSnapshots.filter((obj) => objectMatchesCountedExpression(obj, countedExpression));
}

const GRAVEYARD_THIS_WAY_ANTECEDENT_KINDS = ['mill', 'discard', 'move_zone'] as const;

/**
 * Cards from a prior mill/discard/move for "for each creature card put into a graveyard this way"
 * and "for each creature card milled this way" riders. Prefers step ledger, then milled/discarded/moved carry-over.
 */
export function collectThisWayGraveyardObjects(
  ctx: OracleIRExecutionContext,
  countedExpression: string,
  runtime?: ReferencedObjectRuntime,
  step?: OracleEffectStep,
): readonly any[] {
  const antecedentIndex = resolveLedgerAntecedentStepIndex(ctx, step, GRAVEYARD_THIS_WAY_ANTECEDENT_KINDS);
  if (antecedentIndex !== null && ctx.stepLedger?.has(antecedentIndex)) {
    const snapshots = ctx.stepLedger.get(antecedentIndex) ?? [];
    return dedupeObjectsById(
      snapshots
        .filter((snap) => objectMatchesCountedExpression(snapshotToCardLike(snap), countedExpression))
        .map((snap) => ledgerCardToReferencedObject(snapshotToCardLike(snap), snap)),
    );
  }

  const combined = dedupeObjectsById([
    ...(resolveAntecedentMilledCards(ctx) as any[]),
    ...(Array.isArray(runtime?.lastMilledCards) ? runtime.lastMilledCards : []),
    ...(Array.isArray((ctx as any).lastMilledCards) ? (ctx as any).lastMilledCards : []),
    ...(resolveAntecedentDiscardedCards(ctx, runtime) as any[]),
    ...collectMovedSnapshots(ctx, runtime),
  ]);
  return combined.filter((obj) => objectMatchesCountedExpression(obj, countedExpression));
}
