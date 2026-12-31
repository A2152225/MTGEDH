// "Choose up to one <kind>. Destroy the rest." (Duneblast): the parser drops the choice sentence,
// which left a bare "destroy the rest". Put the choice back in front of the destroy step.
// Public: restoreChooseUpToOneBeforeDestroyRest.
import type { OracleEffectStep } from './oracleIR-handlers/oracleIREffectStep';

const PATTERN = /\b(choose up to one (?:nonland permanent|creature|artifact|enchantment|land|planeswalker|permanent))(?:\.|, then)\s*destroy the rest\b/i;

export function restoreChooseUpToOneBeforeDestroyRest<T extends { readonly type?: string; readonly text?: unknown; readonly effectText?: unknown; readonly steps?: readonly OracleEffectStep[] }>(abilities: T[], oracleText: string): T[] {
  if (!/destroy the rest/i.test(oracleText)) return abilities;
  const m = String(oracleText).match(PATTERN);
  if (!m) return abilities;
  let done = false;
  return abilities.map((ability) => {
    const steps = (ability.steps || []) as readonly any[];
    if (done || ability.type !== 'spell' || steps.length !== 1 || steps[0]?.kind !== 'destroy') return ability;
    if (!/^the rest\.?$/i.test(String(steps[0].target?.text || '').trim())) return ability;
    done = true;
    const choice = { kind: 'player_choice', choice: 'generic', who: { kind: 'you' }, optional: false, raw: m[1] };
    const text = m[0] + '.';
    return { ...ability, text, effectText: text, steps: [choice, steps[0]] } as unknown as T;
  });
}
