/**
 * Origin parent: server/src/state/modules/turn-handlers/turnStepDraw.ts
 * Cluster: fire Glass Asp / Nafs Asp delayed "their next draw step" unless-pay
 *   triggers from delayedTriggerRegistry.
 * Public: fireDrawStepDelayedUnlessPayTriggers
 */

import type { PlayerID } from '../../../../shared/src/index.js';
import type { OracleEffectStep } from '../../../../rules-engine/src/oracleIR.js';
import { DelayedTriggerTiming } from '../../../../rules-engine/src/delayedTriggeredAbilities.js';
import type { GameContext } from '../context.js';
import { applyOracleIRStepsOnServer } from './oracleIrServerZoneSync-handlers/oracleIrServerApplyOnServer.js';
import { persistRemovedDelayedTriggersFromOracleIR } from './oracleIrDelayedTriggerReplayPersistence.js';

export function fireDrawStepDelayedUnlessPayTriggers(ctx: GameContext, turnPlayer: string): void {
  if ((ctx as any).isReplaying) return;
  const state = (ctx as any).state;
  const registry = state?.delayedTriggerRegistry;
  const triggers = Array.isArray(registry?.triggers) ? registry.triggers : [];
  if (triggers.length === 0) return;

  const due = triggers.filter((entry: any) => {
    if (String(entry?.timing || '') !== DelayedTriggerTiming.THEIR_NEXT_DRAW_STEP && String(entry?.timing || '') !== 'their_next_draw_step') {
      return false;
    }
    if (entry?.fired) return false;
    const watched = String(entry?.eventDataSnapshot?.targetPlayerId || entry?.targets?.[0] || '').trim();
    return !watched || watched === String(turnPlayer);
  });
  if (due.length === 0) return;

  const remaining = triggers.filter((entry: any) => !due.includes(entry));
  state.delayedTriggerRegistry = {
    ...(registry || {}),
    triggers: remaining,
    firedTriggerIds: [...(Array.isArray(registry?.firedTriggerIds) ? registry.firedTriggerIds : []), ...due.map((entry: any) => String(entry.id))],
  };
  persistRemovedDelayedTriggersFromOracleIR(ctx, due);

  for (const entry of due) {
    const steps = Array.isArray(entry?.effectData?.steps) ? entry.effectData.steps as OracleEffectStep[] : [];
    if (steps.length === 0) continue;
    const controllerId = String(entry.controllerId || turnPlayer) as PlayerID;
    const targetPlayerId = String(entry.eventDataSnapshot?.targetPlayerId || '').trim() as PlayerID;
    applyOracleIRStepsOnServer(
      ctx,
      state,
      steps,
      {
        controllerId,
        sourceId: String(entry.sourceId || '').trim() || undefined,
        sourceName: String(entry.sourceName || 'Delayed trigger'),
        interactivePlayerChoices: true,
        ...(targetPlayerId ? { targetPlayerId } : {}),
        selectorContext: {
          ...(targetPlayerId ? { targetPlayerId } : {}),
          ...(entry.eventDataSnapshot?.targetOpponentId ? { targetOpponentId: entry.eventDataSnapshot.targetOpponentId } : {}),
        },
      } as any,
      {
        allowOptional: true,
        haltOnPlayerChoiceRequired: true,
      } as any,
      {
        controller: controllerId,
        ...(targetPlayerId ? { targetPlayerId } : {}),
      },
    );
  }
}
