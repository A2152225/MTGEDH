/**
 * Generic move_zone selectors for chosen zone-card targets the generic selector chain does not bind:
 * - "Return target exiled card with flashback you own to your hand" (Runic Repetition)
 * - "Return target card with flashback you own from exile to your hand" (Rootcoil Creeper)
 * - "Return target instant or sorcery card from your graveyard or exiled card with flashback you own to your hand"
 * - "Return target commander you own from the battlefield to your hand" (Sanctum of Eternity)
 * Targets are chosen when the spell is cast or the ability is activated; this only moves the chosen object.
 */
import type { GameState, PlayerID } from '../../shared/src';
import type { MoveZoneGuardArgs } from './oracleIRExecutorMoveZoneGuardArgs';
import type { MoveZoneStepHandlerResult } from './oracleIRExecutorMoveZoneStepTypes';
import { getChosenObjectIds, getControllerId } from './oracleIRExecutorMoveZoneReferenceResolvers';

function readZone(state: any, playerId: string, zone: string): any[] {
  const player = (state.players || []).find((p: any) => String(p?.id || '') === playerId);
  if (Array.isArray(player?.[zone]) && player[zone].length > 0) return [...player[zone]];
  if (Array.isArray(state.zones?.[playerId]?.[zone])) return [...state.zones[playerId][zone]];
  if (Array.isArray(player?.[zone])) return [...player[zone]];
  return [];
}

function writeZone(state: any, playerId: string, zone: string, cards: any[]): any {
  const nextPlayers = (state.players || []).map((p: any) =>
    String(p?.id || '') === playerId ? { ...p, [zone]: cards } : p,
  );
  const prevZones = state.zones || {};
  const prevPz = prevZones[playerId] || {};
  return {
    ...state,
    players: nextPlayers,
    zones: { ...prevZones, [playerId]: { ...prevPz, [zone]: cards, [zone + 'Count']: cards.length } },
  };
}

function playerIds(state: any): string[] {
  const ids = new Set<string>();
  for (const p of state.players || []) if (p?.id) ids.add(String(p.id));
  for (const id of Object.keys(state.zones || {})) ids.add(String(id));
  return [...ids];
}

export function cardHasFlashback(card: any): boolean {
  const c = card?.card && !card?.oracle_text ? card.card : card;
  const text = String(c?.oracle_text || c?.oracleText || '');
  if (/\bflashback\b/i.test(text)) return true;
  const keywords = Array.isArray(c?.keywords) ? c.keywords : [];
  if (keywords.some((k: any) => /^flashback$/i.test(String(k)))) return true;
  const faces = Array.isArray(c?.card_faces) ? c.card_faces : [];
  return faces.some((f: any) => /\bflashback\b/i.test(String(f?.oracle_text || '')));
}

function cardOwnerId(card: any, zoneOwnerId: string): string {
  return String(card?.owner || card?.ownerId || card?.card?.owner || zoneOwnerId || '').trim();
}

function chosenIds(args: MoveZoneGuardArgs): string[] {
  const ids = [
    String(args.boundTargetObjectId || '').trim(),
    ...getChosenObjectIds(args.ctx).map((id) => String(id || '').trim()),
    ...(Array.isArray(args.contextualBoundCardIds) ? args.contextualBoundCardIds.map((id: any) => String(id || '').trim()) : []),
  ].filter(Boolean);
  return [...new Set(ids)];
}

const FLASHBACK_EXILE_TO_HAND =
  /^(?:return|put)\s+target\s+(?:exiled\s+card\s+with\s+flashback\s+you\s+own|card\s+with\s+flashback\s+you\s+own\s+from\s+exile)\s+(?:to|into)\s+(?:your|its owner's)\s+hand\.?$/i;
const GY_OR_FLASHBACK_EXILE_TO_HAND =
  /^return\s+target\s+instant\s+or\s+sorcery\s+card\s+from\s+your\s+graveyard\s+or\s+(?:an\s+)?exiled\s+card\s+with\s+flashback\s+you\s+own\s+to\s+your\s+hand\.?$/i;
const COMMANDER_TO_HAND =
  /^return\s+target\s+commander\s+you\s+own\s+from\s+the\s+battlefield\s+to\s+your\s+hand\.?$/i;

export function tryApplyMoveZoneExileFlashbackAndCommanderTargets(
  args: MoveZoneGuardArgs,
): MoveZoneStepHandlerResult | undefined {
  const { step } = args;
  const stateAny: any = (args as any).nextState ?? (args as any).state;
  if (!stateAny) return undefined;
  const raw = String(step.raw || '').replace(/\u2019/g, "'").trim();
  const controllerId = String(getControllerId(args.ctx) || '').trim() as PlayerID;
  if (!controllerId) return undefined;

  if (step.to === 'hand' && (FLASHBACK_EXILE_TO_HAND.test(raw) || GY_OR_FLASHBACK_EXILE_TO_HAND.test(raw))) {
    const allowGraveyard = GY_OR_FLASHBACK_EXILE_TO_HAND.test(raw);
    const chosen = chosenIds(args);
    type Found = { ownerZoneId: string; zone: 'exile' | 'graveyard'; card: any };
    const candidates: Found[] = [];
    for (const pid of playerIds(stateAny)) {
      for (const card of readZone(stateAny, pid, 'exile')) {
        if (cardHasFlashback(card) && cardOwnerId(card, pid) === controllerId) candidates.push({ ownerZoneId: pid, zone: 'exile', card });
      }
      if (allowGraveyard && pid === controllerId) {
        for (const card of readZone(stateAny, pid, 'graveyard')) {
          if (/\b(?:instant|sorcery)\b/i.test(String(card?.type_line || ''))) candidates.push({ ownerZoneId: pid, zone: 'graveyard', card });
        }
      }
    }
    let picked = candidates.find((c) => chosen.includes(String(c.card?.id || '').trim()));
    if (!picked && chosen.length === 0 && candidates.length === 1) picked = candidates[0];
    if (!picked) {
      if (chosen.length > 0 || candidates.length === 0) {
        return { applied: true, state: stateAny as GameState, log: ['No legal card to return from exile'] };
      }
      return undefined;
    }
    const cardId = String(picked.card?.id || '').trim();
    const from = readZone(stateAny, picked.ownerZoneId, picked.zone).filter((c: any) => String(c?.id || '').trim() !== cardId);
    let next = writeZone(stateAny, picked.ownerZoneId, picked.zone, from);
    const hand = readZone(next, controllerId, 'hand').filter((c: any) => String(c?.id || '').trim() !== cardId);
    next = writeZone(next, controllerId, 'hand', [...hand, { ...picked.card, zone: 'hand' }]);
    return {
      applied: true,
      state: next as GameState,
      log: [controllerId + ' returns ' + String(picked.card?.name || 'a card') + ' from ' + picked.zone + ' to hand'],
      lastMovedCards: [picked.card],
    } as any;
  }

  if (step.to === 'hand' && COMMANDER_TO_HAND.test(raw)) {
    const chosen = chosenIds(args);
    const bf: any[] = Array.isArray(stateAny.battlefield) ? stateAny.battlefield : [];
    const isCommander = (p: any) => p?.isCommander === true || p?.card?.isCommander === true;
    const commanders = bf.filter((p: any) => isCommander(p) && String(p?.owner || p?.card?.owner || p?.controller || '') === controllerId);
    let picked = bf.find((p: any) => chosen.includes(String(p?.id || '').trim()) && isCommander(p));
    if (!picked && chosen.length === 0 && commanders.length === 1) picked = commanders[0];
    if (!picked) {
      if (chosen.length > 0 || commanders.length === 0) {
        return { applied: true, state: stateAny as GameState, log: ['No commander to return'] };
      }
      return undefined;
    }
    const ownerId = String(picked.owner || picked.card?.owner || picked.controller || controllerId);
    const card = { ...(picked.card || {}), zone: 'hand' };
    const hand = readZone(stateAny, ownerId, 'hand');
    let next = writeZone(stateAny, ownerId, 'hand', [...hand, card]);
    next = { ...next, battlefield: bf.filter((p: any) => String(p?.id || '') !== String(picked.id || '')) };
    return {
      applied: true,
      state: next as GameState,
      log: [controllerId + ' returns ' + String(card?.name || 'commander') + " to its owner's hand"],
      lastMovedCards: [card],
    } as any;
  }

  return undefined;
}
