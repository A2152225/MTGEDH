// "Target player exiles their hand, then draws that many cards": a later clause whose verb is
// third person ("draws", "discards", "mills", "loses", "gains") with no subject of its own keeps
// the player named by the clause before it. "You" clauses say "draw", so a bare "draws" never
// means the controller.
//
// Public entry: repairSubjectlessThirdPersonPlayerSteps

import type { OracleEffectStep, OracleIRAbility } from './oracleIR';
import { parsePlayerSelector } from './oracleIRParserUtils';

const SUBJECTLESS_THIRD_PERSON = /^(?:then\s+)?(?:draws|discards|mills|loses|gains)\b/i;
const LEADING_PLAYER_SUBJECT =
  /^(?:then\s+)?(each player|each opponent|target player|target opponent|that player|its controller|its owner)\s+(?!who\b|whose\b|with\b)/i;
const PLAYER_STEP_KINDS = new Set(['draw', 'discard', 'mill', 'lose_life', 'gain_life']);

function previousPlayerSubject(previous: OracleEffectStep | undefined): unknown {
  if (!previous) return undefined;
  const who = (previous as any).who;
  if (who && typeof who === 'object' && who.kind && who.kind !== 'you') return who;
  if (who) return undefined;
  const match = String(previous.raw || '').trim().match(LEADING_PLAYER_SUBJECT);
  return match ? parsePlayerSelector(match[1]) : undefined;
}

export function repairSubjectlessThirdPersonPlayerSteps(
  abilities: readonly OracleIRAbility[],
): OracleIRAbility[] {
  return abilities.map((ability) => {
    let changed = false;
    const steps = ability.steps.map((step, index) => {
      if (!PLAYER_STEP_KINDS.has(step.kind)) return step;
      if ((step as any).who?.kind !== 'you') return step;
      if (!SUBJECTLESS_THIRD_PERSON.test(String(step.raw || '').trim())) return step;
      const who = previousPlayerSubject(ability.steps[index - 1]);
      if (!who) return step;
      changed = true;
      return { ...step, who } as unknown as OracleEffectStep;
    });
    return changed ? { ...ability, steps } : ability;
  });
}
