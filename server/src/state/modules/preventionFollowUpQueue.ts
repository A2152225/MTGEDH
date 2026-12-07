// server/src/state/modules/preventionFollowUpQueue.ts
// Prevention shields with a "that much" follow-up (Deflecting Palm, Refraction Trap, Divine Deflection,
// New Way Forward, Honorable Passage, Samite Ministration). The rules engine records each firing on
// state.pendingPreventionFollowUps with the prevented amount filled in. Timing (CR 615 / 603):
// "If damage is prevented this way, ..." is part of the prevention effect and is applied right away (its
// "any target" was chosen at cast); "When/Whenever damage is prevented this way" goes on the stack as a
// triggered ability. "That source's controller" is pre-bound as the target player.

import type { GameContext } from '../context.js';
import { appendEvent } from '../../db/index.js';
import { debug, debugWarn } from '../../utils/debug.js';
import { uid } from '../utils.js';
import { inferTriggeredAbilityTargetMetadata } from './inferTriggeredAbilityTargetMetadata.js';
import { tryApplyTargetedDamageFromEffectText } from './triggerLifeDamageUtils.js';
import { previewPreventedDamage } from '../../../../rules-engine/src/oracleIRDamagePrevention.js';
import {
  PENDING_PREVENTION_FOLLOW_UPS_KEY,
  recordPreventionFollowUpFiring,
  type PendingPreventionFollowUp,
} from '../../../../rules-engine/src/damagePreventionFollowUps.js';

export function queuePendingPreventionFollowUps(ctx: GameContext, state: any): void {
  const pending: PendingPreventionFollowUp[] = Array.isArray(state?.[PENDING_PREVENTION_FOLLOW_UPS_KEY])
    ? state[PENDING_PREVENTION_FOLLOW_UPS_KEY]
    : [];
  if (pending.length === 0) return;
  delete state[PENDING_PREVENTION_FOLLOW_UPS_KEY];

  // "If damage is prevented this way" effects happen now, as part of the prevention (replays recompute
  // them with the damage that is being replayed).
  const toStack = pending.filter((entry) => entry.triggered || !applyImmediatePreventionFollowUp(ctx, entry));
  // Replays restore the pushed follow-ups from their pushTriggeredAbility events.
  if (toStack.length === 0 || (ctx as any).isReplaying) return;

  // Push in reverse so the first recorded follow-up resolves first.
  for (const entry of [...toStack].reverse()) {
    const controller = String(entry.controllerId || '').trim();
    const text = String(entry.text || '').trim();
    if (!controller || !text) continue;
    const sourceId = String(entry.sourceId || '').trim();
    const sourceName = String(entry.sourceName || 'Prevention follow-up').trim() || 'Prevention follow-up';
    const targetMetadata = inferTriggeredAbilityTargetMetadata(text);
    const boundTarget = String(entry.targetId || entry.targetPlayerId || '').trim();
    const targets = boundTarget ? [boundTarget] : undefined;
    const triggerId = uid('trigger');
    const payload = {
      sourceName,
      description: text,
      effect: text,
      triggerType: 'reflexive_prevented_this_way',
      mandatory: true,
      ...targetMetadata,
      ...(targets ? { targets } : {}),
      referenceAmount: entry.amount,
    };
    state.stack = Array.isArray(state.stack) ? state.stack : [];
    state.stack.push({
      id: triggerId,
      type: 'triggered_ability',
      controller,
      source: sourceId || null,
      ...(sourceId ? { permanentId: sourceId } : {}),
      ...payload,
    });
    const gameId = String((ctx as any).gameId || '').trim();
    if (gameId && gameId !== 'unknown') {
      try {
        appendEvent(gameId, Number((ctx as any).seq?.value ?? (ctx as any).seq ?? state.seq ?? 0), 'pushTriggeredAbility', {
          triggerId,
          sourceId: sourceId || null,
          ...(sourceId ? { permanentId: sourceId } : {}),
          controllerId: controller,
          ...payload,
        });
      } catch (err) {
        debugWarn(1, `[prevention] appendEvent(pushTriggeredAbility prevented-this-way) failed for ${sourceName}:`, err);
      }
    }
    debug(2, `[prevention] Queued prevented-this-way follow-up for ${sourceName}: ${text}`);
  }
}

const IMMEDIATE_DAMAGE_RE = /\bdeals? \d+ damage to (?:any target|target player)\b/i;

/** Applies an immediate (non-trigger) damage follow-up to its bound target; false when it must be prompted. */
function applyImmediatePreventionFollowUp(ctx: GameContext, entry: PendingPreventionFollowUp): boolean {
  const controller = String(entry.controllerId || '').trim();
  const text = String(entry.text || '').trim();
  const target = String(entry.targetId || entry.targetPlayerId || '').trim();
  if (!controller || !text || !target || !IMMEDIATE_DAMAGE_RE.test(text)) return false;
  const sourceId = String(entry.sourceId || '').trim();
  tryApplyTargetedDamageFromEffectText(ctx, controller as any, text, {
    source: sourceId || undefined,
    permanentId: sourceId || undefined,
    sourceName: entry.sourceName,
    targets: [target],
  });
  debug(2, `[prevention] Applied prevented-this-way effect for ${entry.sourceName || 'shield'}: ${text} -> ${target}`);
  return true;
}

/**
 * Legacy (non-Oracle-IR) trigger damage to a player: apply registered prevention shields the same way the
 * Oracle IR damage step does, keep the consumed / reduced shields, and queue any armed follow-ups.
 * Returns the damage left to deal.
 */
export function applyDamagePreventionShieldsToPlayerDamage(
  ctx: GameContext,
  state: any,
  amount: number,
  sourceId: string | undefined,
  targetPlayerId: string,
): number {
  if (!targetPlayerId) return Math.max(0, Number(amount) || 0);
  return applyShieldsToDamage(ctx, state, amount, sourceId, { targetPlayerId }, targetPlayerId);
}

/** Same as the player version, for legacy trigger damage to a permanent. */
export function applyDamagePreventionShieldsToPermanentDamage(
  ctx: GameContext,
  state: any,
  amount: number,
  sourceId: string | undefined,
  targetPermanentId: string,
): number {
  if (!targetPermanentId) return Math.max(0, Number(amount) || 0);
  return applyShieldsToDamage(ctx, state, amount, sourceId, { targetPermanentId }, targetPermanentId);
}

function applyShieldsToDamage(
  ctx: GameContext,
  state: any,
  amount: number,
  sourceId: string | undefined,
  recipient: { targetPlayerId?: string; targetPermanentId?: string },
  targetLabel: string,
): number {
  const damage = Math.max(0, Number(amount) || 0);
  const effects = Array.isArray(state?.damagePreventionEffects) ? state.damagePreventionEffects : [];
  if (damage <= 0 || effects.length === 0) return damage;
  const prevention = previewPreventedDamage(state, damage, sourceId, recipient as any);
  if (!(prevention.prevented > 0)) return damage;
  if (prevention.state) {
    const next = prevention.state as any;
    if (Array.isArray(next.damagePreventionEffects)) state.damagePreventionEffects = next.damagePreventionEffects;
    if (Array.isArray(next[PENDING_PREVENTION_FOLLOW_UPS_KEY])) state[PENDING_PREVENTION_FOLLOW_UPS_KEY] = next[PENDING_PREVENTION_FOLLOW_UPS_KEY];
  }
  debug(2, `[prevention] Prevented ${prevention.prevented} damage to ${targetLabel} from ${sourceId || 'a source'}`);
  queuePendingPreventionFollowUps(ctx, state);
  return Math.max(0, Number(prevention.remainingDamage) || 0);
}

/** Server combat-damage prevention: record the shield's armed follow-ups and queue them. */
export function queuePreventionFollowUpsForCombatPrevention(
  ctx: GameContext,
  state: any,
  effect: any,
  prevented: number,
  details: { damageSourceId?: string; damageSourceColors?: readonly string[]; damageSourceControllerId?: string },
): void {
  if (!Array.isArray(effect?.followUps) || effect.followUps.length === 0 || !(prevented > 0)) return;
  const next = recordPreventionFollowUpFiring(state, effect, prevented, details) as any;
  if (next === state) return;
  state[PENDING_PREVENTION_FOLLOW_UPS_KEY] = next[PENDING_PREVENTION_FOLLOW_UPS_KEY];
  queuePendingPreventionFollowUps(ctx, state);
}
