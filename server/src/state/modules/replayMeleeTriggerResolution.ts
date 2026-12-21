// server/src/state/modules/replayMeleeTriggerResolution.ts
// Replay re-applies Melee trigger resolution.
//
// Live play resolves a Melee trigger ("whenever this creature attacks, it gets +1/+1 until end of
// turn for each opponent you attacked this combat") through executeTriggerEffect. Games recorded
// before trigger P/T diffs were persisted have no battlefieldPermanentPatch for that bonus, and
// replayed resolveTopOfStack only pops the stack item, so the bonus vanished on undo/reload and
// Ferocious Colonist (0/1, double strike + melee) dealt 0 instead of 2. When the popped item is a
// Melee trigger whose bonus is not already present, run the same trigger execution here.
// Games whose log already carries the persisted patch skip this, so the bonus is never doubled.

import type { GameContext } from '../context.js';
import type { PlayerID } from '../../../../shared/src/index.js';
import { executeTriggerEffect } from './stackExecuteTriggerEffectUtils.js';
import { debugWarn } from '../../utils/debug.js';

function isMeleeTriggerItem(item: any): boolean {
  if (!item || typeof item !== 'object') return false;
  if (String(item.type || '').toLowerCase() !== 'triggered_ability') return false;
  return String(item.triggerType || '').trim().toLowerCase() === 'melee';
}

function meleeBonusAlreadyPresent(permanent: any, sourceId: string): boolean {
  if (!permanent) return true;
  if (Number(permanent.tempPowerBonus || 0) > 0 || Number(permanent.temporaryPowerBoost || 0) > 0) return true;
  const sources = Array.isArray(permanent.ptSources) ? permanent.ptSources : [];
  if (sources.some((s: any) => /melee/i.test(String(s?.name || s?.source || '')))) return true;
  const temps = Array.isArray(permanent.temporaryEffects) ? permanent.temporaryEffects : [];
  return temps.some((t: any) => /melee/i.test(String(t?.description || t?.sourceName || '')) && String(t?.sourceId || sourceId) === sourceId);
}

/** Call right before replay pops the stack item resolved by a resolveTopOfStack event. */
export function replayApplyMeleeTriggerBeforePop(ctx: GameContext, item: any): void {
  try {
    if (!(ctx as any).isReplaying || !isMeleeTriggerItem(item)) return;
    const state: any = (ctx as any).state;
    const sourceId = String(item.permanentId || item.source || item.sourceId || '').trim();
    if (!state || !sourceId) return;
    const battlefield: any[] = Array.isArray(state.battlefield) ? state.battlefield : [];
    const permanent = battlefield.find((p: any) => p && String(p.id || '') === sourceId);
    if (!permanent || meleeBonusAlreadyPresent(permanent, sourceId)) return;
    const controller = String(item.controller || item.controllerId || permanent.controller || '').trim();
    if (!controller) return;
    const description = String(item.description || item.effect || '+1/+1 for each opponent you attacked this combat');
    executeTriggerEffect(ctx, controller as PlayerID, String(item.sourceName || permanent.card?.name || 'Melee'), description, item);
  } catch (err) {
    debugWarn(1, '[replay] melee trigger re-apply failed', err);
  }
}

