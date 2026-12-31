/**
 * Delayed mana "at the beginning of your next main phase" (Mana Sculpt).
 * Resolving the spell records the delayed effect on state.delayedNextMainPhaseEffects
 * (oracleIRExecutorPlayerAddManaStep). When the controller's next main phase begins,
 * this collector turns each due entry into a triggered ability that adds the mana,
 * so it uses the normal stack and resolution path.
 */

import type { GameContext } from '../../context.js';
import type { EndStepTrigger } from './turn-phases-handlers/turnPhaseTriggerTypes.js';

function normalizeStep(value: unknown): string {
  return String(value || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

export function collectDelayedNextMainPhaseManaTriggers(
  ctx: GameContext,
  activePlayerId: string,
  mainKind: 'precombat' | 'postcombat',
): EndStepTrigger[] {
  if ((ctx as any)?.isReplaying) return [];
  const state: any = (ctx as any).state;
  const pending: any[] = Array.isArray(state?.delayedNextMainPhaseEffects) ? state.delayedNextMainPhaseEffects : [];
  if (pending.length === 0) return [];
  const turnNumber = Number(state.turnNumber ?? state.turn ?? 0) || 0;
  const currentStep = mainKind === 'precombat' ? 'MAIN1' : 'MAIN2';
  const triggers: EndStepTrigger[] = [];
  const remaining: any[] = [];
  for (const entry of pending) {
    const controllerId = String(entry?.controllerId || '');
    if (!controllerId || controllerId !== String(activePlayerId)) {
      remaining.push(entry);
      continue;
    }
    if (entry?.firstMainOnly === true && mainKind !== 'precombat') {
      remaining.push(entry);
      continue;
    }
    // "Your next main phase" is a later main phase: not the one the effect was created in.
    const sameOccurrence = Number(entry?.scheduledTurnNumber ?? -1) === turnNumber
      && String(entry?.scheduledTurnPlayer || '') === controllerId
      && normalizeStep(entry?.scheduledStep) === currentStep;
    if (sameOccurrence) {
      remaining.push(entry);
      continue;
    }
    const amount = Number(entry?.amount);
    if (!Number.isFinite(amount)) {
      remaining.push(entry);
      continue;
    }
    if (amount <= 0) continue;
    const symbol = /^\{[WUBRGC]\}$/.test(String(entry?.mana || '')) ? String(entry.mana) : '{C}';
    const effect = (entry?.optional === true ? 'You may add ' : 'Add ') + symbol.repeat(Math.floor(amount)) + '.';
    triggers.push({
      permanentId: String(entry?.sourceId || ''),
      cardName: String(entry?.sourceName || 'Delayed trigger'),
      controllerId,
      triggerType: 'end_step_effect',
      description: effect,
      effect,
      mandatory: entry?.optional !== true,
      stackItem: { delayedNextMainPhaseMana: true },
    });
  }
  if (triggers.length > 0 || remaining.length !== pending.length) {
    state.delayedNextMainPhaseEffects = remaining;
  }
  return triggers;
}
