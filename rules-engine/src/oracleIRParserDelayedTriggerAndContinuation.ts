// "At the beginning of the next end step, you lose 1 life and return this card to your hand."
// (Brood of Cockroaches): clause splitting cuts the sentence at "and", leaving the second action as an
// immediate step after the delayed trigger. The whole sentence is the delayed trigger's effect, so the
// continuation is folded back in when the printed text joins them with "and".
// Origin parent: oracleIRParserParseOracleTextToIRLatePasses.ts (late pass list).
// Public entry symbols: mergeDelayedTriggerAndContinuation, lowerStandaloneNextStepDelayedAbilities.

import type { OracleEffectStep, OracleIRAbility } from './oracleIR';
import { AbilityType } from './oracleTextParser';

const LEADING_TIMING = /^at\s+the\s+beginning\s+of\s+(?:the\s+|your\s+)?next\s+(?:end\s+step|upkeep)\b/i;

function squash(text: string): string {
  return String(text || '').toLowerCase().replace(/[\u2018\u2019]/g, "'").replace(/\s+/g, ' ').replace(/[.\s]+$/, '').trim();
}

function mergeSteps(steps: readonly OracleEffectStep[], printed: string): OracleEffectStep[] | null {
  let changed = false;
  const out: OracleEffectStep[] = [];
  for (const step of steps) {
    const previous = out[out.length - 1] as any;
    const raw = String((step as any).raw || '').trim();
    if (
      previous?.kind === 'schedule_delayed_trigger'
      && Array.isArray(previous.steps) && previous.steps.length > 0
      && LEADING_TIMING.test(String(previous.raw || '').trim())
      && raw && step.kind !== 'conditional' && step.kind !== 'schedule_delayed_trigger'
      && !(step as any).sequence
      && printed.includes(squash(String(previous.raw) + ' and ' + raw))
    ) {
      out[out.length - 1] = {
        ...previous,
        effect: String(previous.effect || '').replace(/[.\s]+$/, '') + ' and ' + raw,
        raw: String(previous.raw).replace(/[.\s]+$/, '') + ' and ' + raw,
        steps: [...previous.steps, step],
      };
      changed = true;
      continue;
    }
    out.push(step);
  }
  return changed ? out : null;
}

export function mergeDelayedTriggerAndContinuation(abilities: OracleIRAbility[], oracleText: string): OracleIRAbility[] {
  const printed = squash(oracleText);
  if (!/at the beginning of/.test(printed)) return abilities;
  let changed = false;
  const next = abilities.map((ability) => {
    const merged = mergeSteps(ability.steps, printed);
    if (!merged) return ability;
    changed = true;
    return { ...ability, steps: merged };
  });
  return changed ? next : abilities;
}

const STANDALONE_NEXT_STEP = /^(?:at\s+)?the\s+beginning\s+of\s+(the\s+|your\s+)?next\s+(end\s+step|upkeep)$/i;

/**
 * "At the beginning of the next end step, X" is never a printed triggered ability: "next" makes it a
 * delayed trigger created by the effect it appears in (CR 603.7). Parsed on its own (a dies trigger's
 * effect text resolving on the server), it lowers to one schedule_delayed_trigger step instead of a
 * triggered ability whose steps would run immediately.
 */
export function lowerStandaloneNextStepDelayedAbilities(abilities: OracleIRAbility[], oracleText: string): OracleIRAbility[] {
  // Only text that is itself the effect ("at the beginning of the next end step, ..."). Keyword reminders
  // such as Rebound ("At the beginning of your next upkeep, you may cast this card ...") stay triggered.
  if (!/^\(?\s*at\s+the\s+beginning\s+of\s+(?:the\s+|your\s+)?next\s+(?:end\s+step|upkeep)\b/i.test(String(oracleText || '').trim())) return abilities;
  let changed = false;
  const next = abilities.map((ability) => {
    const match = String((ability as any).triggerCondition || '').trim().match(STANDALONE_NEXT_STEP);
    if (ability.type !== AbilityType.TRIGGERED || !match || ability.steps.length === 0) return ability;
    if (ability.steps.some((step) => step.kind === 'schedule_delayed_trigger')) return ability;
    const yours = /your/i.test(String(match[1] || ''));
    const upkeep = /upkeep/i.test(String(match[2] || ''));
    const timing = upkeep ? (yours ? 'your_next_upkeep' : 'next_upkeep') : (yours ? 'your_next_end_step' : 'next_end_step');
    const effect = ability.steps.map((step) => String((step as any).raw || '').trim()).filter(Boolean).join(' and ');
    const { triggerCondition: _trigger, ...rest } = ability as any;
    changed = true;
    return {
      ...rest,
      type: AbilityType.SPELL,
      steps: [{
        kind: 'schedule_delayed_trigger',
        timing,
        effect: String((ability as any).effectText || effect).replace(/[.\s]+$/, ''),
        raw: String(ability.text || '').replace(/[.\s]+$/, ''),
        steps: [...ability.steps],
      } as OracleEffectStep],
    } as OracleIRAbility;
  });
  return changed ? next : abilities;
}
