// Origin parent: oracleIRExecutorMainLoopLateSteps.ts
// Cluster: "it loses \"enchant ...\" and gains \"enchant ...\"" on an Aura that
// just entered (Animate Dead, Dance of the Dead). The new enchant ability is
// what lets the Aura stay attached to the creature it returns.
// Public entry symbol: tryApplyEnchantAbilitySwap.

import type { OracleEffectStep } from './oracleIR';
import type { MainLoopStepFamilyCtx } from './oracleIRExecutorMainLoopStepTypes';

const LOSES_GAINS = /^it loses "([^"]*)" and gains "([^"]*)"\.?$/i;

export function tryApplyEnchantAbilitySwap(loop: MainLoopStepFamilyCtx, step: OracleEffectStep): boolean {
  if (step.kind !== 'unknown') return false;
  const raw = String((step as { raw?: string }).raw || '').replace(/\u2019/g, "'").trim();
  const match = raw.match(LOSES_GAINS);
  if (!match) return false;

  const lost = match[1].replace(/\.$/, '').trim();
  const gained = match[2].replace(/\.$/, '').trim();
  const sourceId = String(loop.currentCtx.sourceId || '').trim();
  const battlefield = [...(loop.nextState.battlefield || [])];
  const index = battlefield.findIndex((perm: any) => String(perm?.id || '').trim() === sourceId);
  if (!sourceId || index < 0) return false;

  const source = battlefield[index] as any;
  battlefield[index] = {
    ...source,
    enchantAbility: gained,
    lostEnchantAbility: lost,
    card: {
      ...(source.card || {}),
      enchantAbility: gained,
      lostEnchantAbility: lost,
    },
  };

  loop.applyHandledStepResult(step, {
    applied: true,
    state: { ...(loop.nextState as any), battlefield } as typeof loop.nextState,
    log: [`${String(source?.card?.name || sourceId)} loses "${lost}" and gains "${gained}"`],
  });
  return true;
}
