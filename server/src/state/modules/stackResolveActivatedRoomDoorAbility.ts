/**
 * Resolves activated abilities whose effect locks or unlocks a door of a target Room.
 * Reuses the persisted Room door prompt used by triggered abilities.
 */
import type { GameContext } from '../context.js';
import type { PlayerID } from '../../../../shared/src/index.js';
import { isRoomPermanent, queueRoomDoorLockOrUnlockChoice, unlockRoomDoor } from './triggers/room.js';

function normalizeEffect(text: unknown): string {
  let value = String(text || '').replace(/\([^)]*\)/g, ' ').trim();
  const colon = value.indexOf(':');
  if (colon >= 0) value = value.slice(colon + 1).trim();
  return value
    .replace(/\s*Activate only as a sorcery\.?\s*$/i, '')
    .replace(/\s*Activate only during your turn\.?\s*$/i, '')
    .trim();
}

const LOCK_OR_UNLOCK_RE = /^lock or unlock a door of (?:up to one )?target room you control\.?$/i;
const UNLOCK_RE = /^unlock a locked door of (?:up to one )?target room you control\.?$/i;

export function tryResolveActivatedRoomDoorAbility(ctx: GameContext, item: any, controller: PlayerID): boolean {
  const candidates = [item?.effect, item?.description, item?.activatedAbilityText]
    .filter((value) => typeof value === 'string' && value.trim())
    .map(normalizeEffect);
  if (!candidates.length) return false;
  // The selected modal effect wins over the full printed ability text.
  const effect = candidates[0];
  const match = LOCK_OR_UNLOCK_RE.test(effect) || UNLOCK_RE.test(effect) ? effect : '';
  if (!match) return false;

  const battlefield: any[] = Array.isArray((ctx as any).state?.battlefield) ? (ctx as any).state.battlefield : [];
  const targets: any[] = Array.isArray(item?.targets) ? item.targets : [];
  const targetIds = targets.map((target) => String(target && typeof target === 'object' ? target.id ?? target.permanentId ?? '' : target ?? ''));
  const room = battlefield.find((perm) => targetIds.includes(String(perm?.id)) && isRoomPermanent(perm)
    && String(perm.controller) === String(controller));
  if (!room) return true;
  if ((ctx as any).isReplaying) return true;

  if (LOCK_OR_UNLOCK_RE.test(match)) {
    queueRoomDoorLockOrUnlockChoice(ctx, controller, String(room.id), String(item?.sourceName || 'Activated ability'));
  } else {
    unlockRoomDoor(ctx, String(room.id), controller);
  }
  ctx.bumpSeq();
  return true;
}
