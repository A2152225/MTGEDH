import type { OracleEffectStep } from './oracleIR';

const GRAVEYARD_EXILE = /^all cards from target (player|opponent)['’]s graveyard$/i;

/** Fold a kicked replacement that exiles a whole target player's graveyard into one branch. */
export function prepareKickedGraveyardExileReplacement(
  steps: readonly OracleEffectStep[],
  targets: readonly unknown[] | undefined,
  kicked?: boolean,
): OracleEffectStep[] {
  const input = [...steps] as any[];
  const ids = (targets || []).map((t: any) => typeof t === 'string' ? t : String(t?.id || t?.targetId || t?.permanentId || '')).filter(Boolean);
  for (let i = 0; i + 1 < input.length; i++) {
    const base = input[i];
    const conditional = input[i + 1];
    if (base?.kind !== 'move_zone' || conditional?.kind !== 'conditional' || conditional.elseSteps
        || !/^(?:this spell|it) was kicked$/i.test(String(conditional.condition?.raw || '').trim())
        || !Array.isArray(conditional.steps) || conditional.steps.length !== 1) continue;
    const alt = conditional.steps[0];
    if (alt?.kind !== 'move_zone' || alt.to !== 'exile'
        || !GRAVEYARD_EXILE.test(String(alt.what?.text || '').trim())
        || !/\binstead\b/i.test(String(conditional.raw || ''))) continue;
    const bound = { ...alt, boundGraveyardExileTargetIds: ids };
    const out = input.slice();
    out.splice(i, 2, kicked === undefined
      ? { ...conditional, steps: [bound], elseSteps: [base] }
      : kicked ? bound : base);
    for (let j = i + 1; j < out.length; j++) {
      const s = out[j];
      if (s && Number.isInteger(s.thisWayAntecedentStepIndex) && s.thisWayAntecedentStepIndex > i) {
        out[j] = { ...s, thisWayAntecedentStepIndex: s.thisWayAntecedentStepIndex - 1 };
      }
    }
    return out as OracleEffectStep[];
  }
  return steps as OracleEffectStep[];
}
