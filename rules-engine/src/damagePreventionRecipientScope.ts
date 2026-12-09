import type { GameState } from '../../shared/src';
import { LAST_REGISTERED_PREVENTION_EFFECT_ID_KEY } from './damagePreventionFollowUps';

/**
 * Prevention shields that protect "you and/or permanents you control" (Divine Deflection, Refraction
 * Trap): the shield carries `protectedControllerId` instead of a single recipient, and covers damage to
 * that player and to any permanent that player controls when the damage would be dealt.
 */
export const YOU_AND_PERMANENTS_YOU_CONTROL_RE = /\byou and\/or permanents you control\b/i;

/** True when a registered shield applies to damage dealt to this player / permanent. */
export function shieldCoversRecipient(
  state: GameState,
  effect: any,
  targetPlayerId: string,
  targetPermanentId: string,
): boolean {
  const recipientScope = String(effect?.recipientScope || '').trim();
  if (recipientScope) {
    if (recipientScope === 'players') return Boolean(targetPlayerId);
    if (!targetPermanentId) return false;
    const permanent = (Array.isArray((state as any)?.battlefield) ? (state as any).battlefield : []).find(
      (entry: any) => String(entry?.id || '').trim() === targetPermanentId,
    );
    const typeLine = String(permanent?.type_line || permanent?.card?.type_line || '').toLowerCase();
    if (!/\bcreature\b/.test(typeLine)) return false;
    if (recipientScope === 'your-creatures') {
      return String(permanent?.controller || '').trim() === String(effect?.controllerId || '').trim();
    }
    return recipientScope === 'any-creature';
  }
  const scopedController = String(effect?.protectedControllerId || '').trim();
  if (scopedController) {
    if (targetPlayerId) return targetPlayerId === scopedController;
    if (!targetPermanentId) return false;
    const permanent = (Array.isArray((state as any)?.battlefield) ? (state as any).battlefield : []).find(
      (entry: any) => String(entry?.id || '').trim() === targetPermanentId,
    );
    return String(permanent?.controller || '').trim() === scopedController;
  }
  const effectTargetPlayerId = String(effect?.targetPlayerId || '').trim();
  if (effectTargetPlayerId && effectTargetPlayerId !== targetPlayerId) return false;
  const effectTargetPermanentId = String(effect?.targetPermanentId || '').trim();
  if (effectTargetPermanentId && effectTargetPermanentId !== targetPermanentId) return false;
  return true;
}

/**
 * After a prevention step registered a shield for "you", widen it to "you and/or permanents you control"
 * when the step text says so. Only the shield this step registered is changed.
 */
export function widenRegisteredShieldToControllerPermanents(before: GameState, after: GameState, raw: string): GameState {
  if (!YOU_AND_PERMANENTS_YOU_CONTROL_RE.test(String(raw || '').replace(/\u2019/g, "'"))) return after;
  const lastId = String((after as any)?.[LAST_REGISTERED_PREVENTION_EFFECT_ID_KEY] || '').trim();
  const previous: any[] = Array.isArray((before as any)?.damagePreventionEffects) ? (before as any).damagePreventionEffects : [];
  const effects: any[] = Array.isArray((after as any)?.damagePreventionEffects) ? (after as any).damagePreventionEffects : [];
  let changed = false;
  const next = effects.map((effect) => {
    const playerId = String(effect?.targetPlayerId || '').trim();
    if (!lastId || String(effect?.id || '') !== lastId || previous.includes(effect) || !playerId || effect?.targetPermanentId) {
      return effect;
    }
    changed = true;
    const { targetPlayerId: _unused, ...rest } = effect;
    return { ...rest, protectedControllerId: playerId };
  });
  return changed ? ({ ...(after as any), damagePreventionEffects: next } as GameState) : after;
}
