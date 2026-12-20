/**
 * Origin parent: server/src/state/modules/turn.ts
 * Cluster: consume skipNextTurnEffects / skipNextCombatPhaseEffects on the server
 *   turn machine (Empty City Ruse, False Peace, Moment of Silence, Ral Zarek).
 * Public: consumeServerSkipNextTurn, consumeServerSkipNextCombat, expireServerCombatSkipsAtTurnEnd
 * Leaf must not import turn.ts.
 */

import { consumeNextCombatPhaseSkipEffect } from '../../../../../rules-engine/src/phaseTransitionTriggers.js';

export function consumeServerSkipNextTurn(state: any, playerId: string): boolean {
  const effects = Array.isArray(state?.skipNextTurnEffects) ? [...state.skipNextTurnEffects] : [];
  const index = effects.findIndex((effect: any) =>
    String(effect?.playerId || '').trim() === String(playerId || '').trim()
    && Number(effect?.remainingSkips || 0) > 0
  );
  if (index < 0) return false;
  const remaining = Math.max(0, Number(effects[index].remainingSkips || 0) - 1);
  state.skipNextTurnEffects = remaining > 0
    ? effects.map((effect: any, i: number) => (i === index ? { ...effect, remainingSkips: remaining } : effect))
    : effects.filter((_: any, i: number) => i !== index);
  return true;
}

export function consumeServerSkipNextCombat(state: any, playerId: string): boolean {
  const result = consumeNextCombatPhaseSkipEffect(state, playerId);
  if (!result.skippedBy) return false;
  state.skipNextCombatPhaseEffects = (result.state as any).skipNextCombatPhaseEffects;
  return true;
}

export function expireServerCombatSkipsAtTurnEnd(state: any, endingPlayerId: string): void {
  const turnNumber = Number(state?.turnNumber || 0) || 0;
  const effects = Array.isArray(state?.skipNextCombatPhaseEffects) ? state.skipNextCombatPhaseEffects : [];
  state.skipNextCombatPhaseEffects = effects.filter((effect: any) => {
    if (String(effect?.playerId || '') !== String(endingPlayerId || '')) return true;
    if (effect?.thisTurn === true && Number(effect?.grantedOnTurnNumber || 0) === turnNumber) return false;
    if (effect?.allCombatPhases === true && turnNumber > Number(effect?.grantedOnTurnNumber || 0)) return false;
    return true;
  });
}
