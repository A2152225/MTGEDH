/**
 * "Any player may have ~ deal N damage to them. If no one does, <effect>" (Browbeat, Book Burning,
 * Breaking Point), "Target opponent may have ~ deal N damage to them. If that player doesn't, ..."
 * (Risk Factor) and "any opponent may have it deal N damage to them. If a player does, ..."
 * (Vexing Devil, Longhorn Firebeast): punisher windows parsed onto the any_player_may payment flow,
 * where taking the damage is the payment. The executor side lives in
 * oracleIRExecutorAnyPlayerMayDamagePayment.ts.
 */
import type { OracleEffectStep } from './oracleIR';

export type AnyPlayerMayPayerScope = 'any' | 'opponents' | 'target_opponent';
export type AnyPlayerMayNestedWhen = 'player_pays' | 'nobody_pays';

const PUNISHER_RE =
  /^(?:.*?,\s*)?(any player|any opponent|target opponent|an opponent) may have (.+?) deal (\d+) damage to (?:them|him or her)\.?$/i;

function punisherFollowupWhen(step: OracleEffectStep | undefined): AnyPlayerMayNestedWhen | null {
  if (!step || step.kind !== 'conditional' || !Array.isArray((step as any).steps)) return null;
  const cond = String((step as any).condition?.raw || '').replace(/\s+/g, ' ').trim().toLowerCase();
  if (/^(?:no one|nobody|no player) does$/.test(cond) || /^(?:that player|they) (?:doesn't|does not|don't|do not)$/.test(cond)) {
    return 'nobody_pays';
  }
  if (/^(?:a player|that player|they|an opponent) (?:does|do)$/.test(cond)) return 'player_pays';
  return null;
}

/** Merge "X may have ~ deal N damage to them" + "If no one does / a player does, ..." into any_player_may. */
export function repairAnyPlayerMayDamagePunisherSteps(steps: readonly OracleEffectStep[]): OracleEffectStep[] {
  const out: OracleEffectStep[] = [];
  for (let i = 0; i < steps.length; i++) {
    const step = steps[i]!;
    const next = steps[i + 1];
    const raw = String((step as any).raw || '').replace(/\s+/g, ' ').trim();
    const match = step.kind === 'deal_damage' ? raw.match(PUNISHER_RE) : null;
    const when = match ? punisherFollowupWhen(next) : null;
    if (match && when) {
      const who = String(match[1] || '').toLowerCase();
      const payerScope: AnyPlayerMayPayerScope =
        who === 'any player' ? 'any' : who === 'target opponent' ? 'target_opponent' : 'opponents';
      const amount = Number.parseInt(String(match[3] || '0'), 10);
      out.push({
        kind: 'any_player_may',
        payment: { kind: 'damage', amount, sourceText: String(match[2] || 'it').trim() },
        steps: [...(((next as any).steps || []) as OracleEffectStep[])],
        nestedWhen: when,
        payerScope,
        raw: raw + '. ' + String((next as any).raw || '').trim(),
      } as OracleEffectStep);
      i += 1;
      continue;
    }
    out.push(step);
  }
  return out;
}
