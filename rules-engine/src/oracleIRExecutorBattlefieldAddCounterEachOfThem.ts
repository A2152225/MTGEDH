/**
 * Origin parent: oracleIRExecutorBattlefieldStepHandlers.ts (applyAddCounterStep).
 * "Put a +1/+1 counter on each of them" after a spell's chosen targets must use the
 * bound battlefield ids, not only last-moved / last-exiled zone cards (those cover
 * "enters with counters on them"). A silent applied-0 when ids are already bound
 * left Strive spells as no_state_change after a successful target_selection.
 */
import type { BattlefieldPermanent, GameState } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import type { RecentBattlefieldRuntime, StepApplyResult } from './oracleIRExecutorBattlefieldStepTypes';
import { collectBoundBattlefieldIds } from './oracleIRExecutorBattlefieldBoundIds';
import { addCountersToZoneCardsById } from './oracleIRExecutorBattlefieldAddCounterDistribute';
import { applyCounterDeltasToBattlefieldTargets } from './oracleIRExecutorCounterPlacementCommit';

function getCardTypeLineLower(card: any): string {
  return String(card?.type_line || card?.card?.type_line || '').toLowerCase();
}

function isEachOfThemAddCounterTarget(step: Extract<OracleEffectStep, { kind: 'add_counter' }>): boolean {
  const rawTargetText = String((step.target as any)?.text || '').trim().toLowerCase();
  const normalizedTargetText = String((step.target as any)?.text || '').trim().toLowerCase();
  return /^each of them$/i.test(rawTargetText) || /^each of them$/i.test(normalizedTargetText);
}

export function tryApplyAddCounterEachOfThem(
  state: GameState,
  step: Extract<OracleEffectStep, { kind: 'add_counter' }>,
  ctx: OracleIRExecutionContext,
  runtime: RecentBattlefieldRuntime | undefined,
  counterName: string,
  amountValue: number,
): StepApplyResult | null {
  if (!isEachOfThemAddCounterTarget(step)) return null;

  const contextualCards = Array.isArray(runtime?.lastExiledCards) && runtime.lastExiledCards.length > 0
    ? runtime.lastExiledCards
    : Array.isArray(runtime?.lastMovedCards) && runtime.lastMovedCards.length > 0
      ? runtime.lastMovedCards
      : [];

  if (contextualCards.length > 0) {
    let workingState = state;
    const logs: string[] = [];
    const creatureIds = contextualCards
      .filter((card: any) => getCardTypeLineLower(card).includes('creature'))
      .map((card: any) => String(card?.id || '').trim())
      .filter(Boolean);
    if (creatureIds.length > 0) {
      const creatureUpdate = addCountersToZoneCardsById(workingState, creatureIds, counterName, amountValue);
      workingState = creatureUpdate.state;
      if (creatureUpdate.updatedCount > 0) {
        logs.push(`Added ${amountValue} ${counterName} counter(s) to ${creatureUpdate.updatedCount} creature(s)`);
      }
    }
    const wantsLoyalty = /loyalty counter/i.test(String(step.raw || ''));
    if (wantsLoyalty) {
      const planeswalkerIds = contextualCards
        .filter((card: any) => getCardTypeLineLower(card).includes('planeswalker'))
        .map((card: any) => String(card?.id || '').trim())
        .filter(Boolean);
      if (planeswalkerIds.length > 0) {
        const loyaltyUpdate = addCountersToZoneCardsById(workingState, planeswalkerIds, 'loyalty', amountValue);
        workingState = loyaltyUpdate.state;
        if (loyaltyUpdate.updatedCount > 0) {
          logs.push(`Added ${amountValue} loyalty counter(s) to ${loyaltyUpdate.updatedCount} planeswalker(s)`);
        }
      }
    }
    return {
      applied: true,
      state: workingState,
      log: logs.length > 0 ? logs : ['Applied each-of-them enters-with counters'],
    };
  }

  const boundIds = collectBoundBattlefieldIds(ctx);
  const boundSet = new Set(boundIds);
  const targets = ((state.battlefield || []) as BattlefieldPermanent[]).filter((perm: any) =>
    boundSet.has(String(perm?.id || '').trim()),
  );
  if (targets.length === 0) {
    // Any-number of targets may legally be zero; do not leave a sticky gap.
    return { applied: true, state, log: ['No bound permanents for each-of-them counters'] };
  }

  const applied = applyCounterDeltasToBattlefieldTargets(
    state,
    targets.map((perm: any) => String(perm?.id || '').trim()).filter(Boolean),
    counterName,
    amountValue,
    ctx,
  );
  return {
    applied: true,
    state: applied.state,
    log: applied.log.length > 0
      ? applied.log
      : [`Added ${amountValue} ${counterName} counter(s) to ${targets.length} permanent(s)`],
    lastAntecedentBattlefieldPermanentIds: boundIds,
  };
}
