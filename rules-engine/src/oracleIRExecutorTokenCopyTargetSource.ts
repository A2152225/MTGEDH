/**
 * Origin parent: oracleIRExecutorTokenCopySource.ts
 * Cluster: resolveTargetCopySource — "copy of target …" on the battlefield
 * or a card already chosen from a graveyard, exile, hand, or library.
 * Public: resolveTargetCopySource.
 */

import type { GameState, PlayerID } from '../../shared/src';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';

export type TargetCopySourceResolution =
  | { readonly kind: 'resolved'; readonly sourceObject: any }
  | { readonly kind: 'player_choice_required'; readonly availableIds: readonly string[] }
  | { readonly kind: 'unavailable' };

type CardZone = 'graveyard' | 'exile' | 'hand' | 'library';

function normalizeReferenceText(value: string | undefined): string {
  return String(value || '')
    .replace(/\u2019/g, "'")
    .toLowerCase()
    .replace(/[.\s]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function chosenObjectIds(ctx: OracleIRExecutionContext): readonly string[] {
  const chosen = Array.isArray(ctx.selectorContext?.chosenObjectIds) ? ctx.selectorContext.chosenObjectIds : [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const candidate of chosen) {
    const normalized = String(candidate || '').trim();
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    out.push(normalized);
  }
  return out;
}

function explicitTargetIds(ctx: OracleIRExecutionContext): readonly string[] {
  const ids = [
    ctx.targetCreatureId,
    ctx.targetPermanentId,
    ctx.selectorContext?.targetCreatureId,
    ctx.selectorContext?.targetPermanentId,
    ...chosenObjectIds(ctx),
  ];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const id of ids) {
    const normalized = String(id || '').trim();
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    out.push(normalized);
  }
  return out;
}

function typeLineHasWord(object: any, word: string): boolean {
  const typeLine = String(object?.type_line || object?.cardType || object?.card?.type_line || '').toLowerCase();
  return new RegExp(`\\b${word}\\b`, 'i').test(typeLine);
}

function getCopyReferenceTypeAlternatives(reference: string): readonly string[] | null {
  const typeWords = ['artifact', 'creature', 'enchantment', 'land', 'planeswalker'] as const;
  const found = typeWords.filter((word) => new RegExp(`\\b${word}\\b`, 'i').test(reference));
  if (found.length <= 1) return null;
  if (/\bor\b/i.test(reference) || /,/.test(reference)) return found;
  return null;
}

function copyReferenceMatchesObject(reference: string, object: any, controllerId: PlayerID, sourceId?: string): boolean {
  if (!object) return false;
  if (/\byou control\b/i.test(reference) && String(object?.controller || '').trim() !== String(controllerId)) return false;
  if (/\banother\b/i.test(reference) && sourceId && String(object?.id || '').trim() === String(sourceId).trim()) return false;
  if (/\bnonlegendary\b/i.test(reference) && typeLineHasWord(object, 'legendary')) return false;
  if (/\bnoncreature\b/i.test(reference) && typeLineHasWord(object, 'creature')) return false;
  if (/\btoken\b/i.test(reference) && !Boolean(object?.isToken || object?.card?.isToken)) return false;

  const typeAlternatives = getCopyReferenceTypeAlternatives(reference);
  if (typeAlternatives) {
    if (!typeAlternatives.some((word) => typeLineHasWord(object, word))) return false;
    return true;
  }

  if (/\bcreature\b/i.test(reference) && !/\bnoncreature\b/i.test(reference) && !typeLineHasWord(object, 'creature')) return false;
  if (/\bpermanent\b/i.test(reference) && /\bnoncreature\b/i.test(reference) && typeLineHasWord(object, 'creature')) return false;
  if (/\bartifact\b/i.test(reference) && !typeLineHasWord(object, 'artifact')) return false;
  if (/\benchantment\b/i.test(reference) && !typeLineHasWord(object, 'enchantment')) return false;
  if (/\bland\b/i.test(reference) && !typeLineHasWord(object, 'land')) return false;
  return true;
}

function findBattlefieldObjectById(state: GameState, id: string): any | null {
  const normalized = String(id || '').trim();
  if (!normalized) return null;
  return (state.battlefield || []).find((perm: any) => {
    const permId = String(perm?.id || '').trim();
    const cardId = String(perm?.card?.id || perm?.card?.cardId || '').trim();
    return permId === normalized || cardId === normalized;
  }) || null;
}

function cardMatchesId(card: any, id: string): boolean {
  const wanted = String(id || '').trim();
  if (!wanted || !card) return false;
  return [card.id, card.cardId, card.card?.id, card.card?.cardId]
    .some((value) => String(value || '').trim() === wanted);
}

function referenceCardZone(reference: string): CardZone | null {
  if (/\bexiled with this\b/i.test(reference)) return null;
  if (/\bgraveyards?\b/i.test(reference)) return 'graveyard';
  if (/\bexile\b/i.test(reference)) return 'exile';
  if (/\bhands?\b/i.test(reference)) return 'hand';
  if (/\blibrar(?:y|ies)\b/i.test(reference)) return 'library';
  return null;
}

function findCardInZone(
  state: GameState,
  id: string,
  zone: CardZone,
): { card: any; playerId: string } | null {
  for (const player of (state.players || []) as any[]) {
    const playerId = String(player?.id || '').trim();
    const cards = Array.isArray(player?.[zone]) ? player[zone] : [];
    const card = cards.find((entry: any) => cardMatchesId(entry, id));
    if (card) return { card, playerId };
  }
  const zones = (state as unknown as { zones?: Record<string, Partial<Record<CardZone, any[]>>> }).zones;
  if (!zones) return null;
  for (const [playerId, bucket] of Object.entries(zones)) {
    const cards = Array.isArray(bucket?.[zone]) ? bucket[zone] : [];
    const card = cards.find((entry: any) => cardMatchesId(entry, id));
    if (card) return { card, playerId };
  }
  return null;
}

function resolveZonedTargetCopySource(
  state: GameState,
  reference: string,
  ctx: OracleIRExecutionContext,
  zone: CardZone,
): TargetCopySourceResolution {
  const controllerId = String(ctx.controllerId || '').trim();
  const yours = /\byour\b/i.test(reference);
  const matches: any[] = [];
  const seen = new Set<string>();
  for (const id of explicitTargetIds(ctx)) {
    const found = findCardInZone(state, id, zone);
    if (!found) continue;
    if (yours && controllerId && found.playerId && found.playerId !== controllerId) continue;
    if (!copyReferenceMatchesObject(reference, found.card, ctx.controllerId, String(ctx.sourceId || ''))) continue;
    const key = String(found.card?.id || found.card?.cardId || id).trim();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    matches.push(found.card);
  }
  if (matches.length === 1) return { kind: 'resolved', sourceObject: matches[0] };
  if (matches.length > 1) {
    return {
      kind: 'player_choice_required',
      availableIds: matches.map((card) => String(card?.id || card?.cardId || '').trim()).filter(Boolean),
    };
  }
  return { kind: 'unavailable' };
}

function resolveBattlefieldTargetCopySource(
  state: GameState,
  reference: string,
  ctx: OracleIRExecutionContext,
): TargetCopySourceResolution {
  const controllerId = ctx.controllerId;
  const sourceId = String(ctx.sourceId || '').trim();
  const explicitMatches: any[] = [];
  const seenObjects = new Set<string>();
  for (const id of explicitTargetIds(ctx)) {
    const object = findBattlefieldObjectById(state, id);
    if (!object || !copyReferenceMatchesObject(reference, object, controllerId, sourceId)) continue;
    const key = String(object?.id || object?.card?.id || id).trim();
    if (!key || seenObjects.has(key)) continue;
    seenObjects.add(key);
    explicitMatches.push(object);
  }

  if (explicitMatches.length === 1) return { kind: 'resolved', sourceObject: explicitMatches[0] };
  if (explicitMatches.length > 1) {
    const directTargetId = String(
      ctx.targetCreatureId || ctx.targetPermanentId || ctx.selectorContext?.targetCreatureId || ctx.selectorContext?.targetPermanentId || ''
    ).trim();
    if (directTargetId) {
      const directMatch = explicitMatches.find((object) => String(object?.id || object?.card?.id || '').trim() === directTargetId);
      if (directMatch) return { kind: 'resolved', sourceObject: directMatch };
    }
    return {
      kind: 'player_choice_required',
      availableIds: explicitMatches.map((object) => String(object?.id || '').trim()).filter(Boolean),
    };
  }

  // The spell or ability already chose a target. A demonstrate copy keeps that
  // target even when "you control" makes it illegal for the new controller.
  // Asking again among every other permanent re-targets the spell at resolution.
  const spelledTargetIds = [
    ctx.targetCreatureId,
    ctx.targetPermanentId,
    ctx.selectorContext?.targetCreatureId,
    ctx.selectorContext?.targetPermanentId,
  ].map((id) => String(id || '').trim()).filter(Boolean);
  if (spelledTargetIds.length > 0) return { kind: 'unavailable' };

  const candidates = (state.battlefield || []).filter((perm: any) => copyReferenceMatchesObject(reference, perm, controllerId, sourceId));
  if (candidates.length === 1) return { kind: 'resolved', sourceObject: candidates[0] };
  if (candidates.length > 1) {
    return {
      kind: 'player_choice_required',
      availableIds: candidates.map((object: any) => String(object?.id || '').trim()).filter(Boolean),
    };
  }
  return { kind: 'unavailable' };
}

export function resolveTargetCopySource(
  state: GameState,
  referenceText: string,
  ctx: OracleIRExecutionContext,
): TargetCopySourceResolution | null {
  const reference = normalizeReferenceText(referenceText);
  if (/\bexiled with this\b/i.test(reference)) return null;
  if (!/\btarget\b/i.test(reference)) return null;

  const zone = referenceCardZone(reference);
  if (zone) return resolveZonedTargetCopySource(state, reference, ctx, zone);
  return resolveBattlefieldTargetCopySource(state, reference, ctx);
}
