/**
 * Origin parent: oracleIRParserParseOracleTextToIR.ts
 * Cluster: Winter's Chill “may pay {A} or {B}” follow-ups
 *   (“If that player doesn't…” / “If that player pays only {A}…”).
 * Public: foldUnlessPaysMayPayOrFollowups
 */

import type { OracleEffectStep, OracleIRAbility } from './oracleIR';
import { normalizeOracleText } from './oracleIRParserUtils';

function conditionRawOf(step: OracleEffectStep): string {
  if (step.kind !== 'conditional') return '';
  return normalizeOracleText(String((step as { condition?: { raw?: string } }).condition?.raw || ''));
}

export function foldUnlessPaysMayPayOrFollowups(
  abilities: readonly OracleIRAbility[],
): OracleIRAbility[] {
  return abilities.map((ability) => {
    const steps = [...(ability.steps || [])];
    if (steps.length < 2) return ability;
    let changed = false;
    const next: OracleEffectStep[] = [];
    for (let index = 0; index < steps.length; index += 1) {
      const step = steps[index];
      if (step.kind !== 'unless_pays_mana' || !Array.isArray(step.manaOptions) || step.manaOptions.length < 2) {
        next.push(step);
        continue;
      }
      const decline = steps[index + 1];
      const paysOnly = steps[index + 2];
      const declineRaw = conditionRawOf(decline as OracleEffectStep);
      const paysOnlyRaw = conditionRawOf(paysOnly as OracleEffectStep);
      const declineMatch = /^that player does(?: not|n't)$/i.test(declineRaw);
      const paysOnlyMatch = /^that player pays only (\{[^}]+\})/i.exec(paysOnlyRaw);
      if (!declineMatch || decline?.kind !== 'conditional') {
        next.push(step);
        continue;
      }
      const declineSteps = Array.isArray((decline as { steps?: readonly OracleEffectStep[] }).steps)
        ? (decline as { steps: readonly OracleEffectStep[] }).steps
        : [];
      const paidSteps = paysOnlyMatch && paysOnly?.kind === 'conditional'
        ? (Array.isArray((paysOnly as { steps?: readonly OracleEffectStep[] }).steps)
          ? (paysOnly as { steps: readonly OracleEffectStep[] }).steps
          : [])
        : [];
      next.push({
        ...step,
        steps: declineSteps.length > 0 ? declineSteps : step.steps,
        ...(paidSteps.length > 0 ? { paidSteps } : {}),
      });
      index += paysOnlyMatch ? 2 : 1;
      changed = true;
    }
    return changed ? { ...ability, steps: next } : ability;
  });
}

/**
 * "… unless that permanent's controller or that player pays {2}. If they do, …"
 * The follow-up is the pay branch (paidSteps). The nested unless steps are the decline branch.
 */
export function foldUnlessPaysTheyDoFollowups(
  abilities: readonly OracleIRAbility[],
): OracleIRAbility[] {
  return abilities.map((ability) => {
    const steps = [...(ability.steps || [])];
    if (steps.length < 2) return ability;
    let changed = false;
    const next: OracleEffectStep[] = [];
    for (let index = 0; index < steps.length; index += 1) {
      const step = steps[index];
      const follow = steps[index + 1];
      const followRaw = follow ? conditionRawOf(follow) : '';
      const isPayFollowup = followRaw === 'they do' || followRaw === 'that player does';
      if (step.kind !== 'unless_pays_mana' || !isPayFollowup || follow?.kind !== 'conditional') {
        next.push(step);
        continue;
      }
      const paidSteps = Array.isArray((follow as { steps?: readonly OracleEffectStep[] }).steps)
        ? (follow as { steps: readonly OracleEffectStep[] }).steps
        : [];
      if (paidSteps.length === 0) {
        next.push(step);
        continue;
      }
      const existing = Array.isArray(step.paidSteps) ? step.paidSteps : [];
      next.push({ ...step, paidSteps: [...existing, ...paidSteps] });
      index += 1;
      changed = true;
    }
    return changed ? { ...ability, steps: next } : ability;
  });
}
