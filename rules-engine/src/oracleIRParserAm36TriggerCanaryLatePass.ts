/**
 * Origin parent: rules-engine/src/oracleIRParserParseOracleTextToIRLatePasses.ts
 * Cluster: commander-canary trigger effects whose IR step is mis-shaped although the executor
 *   already has the right primitive:
 *   - "If it's a <type> card, remove that creature from combat" (Lost in the Woods) was lowered to a
 *     static ability grant; it is an "if" conditional around remove_from_combat.
 *   - "for as long as this Equipment remains attached to it, you may have that creature become a copy of
 *     another target creature you control" (Blade of Shared Souls) was lowered with the whole sentence as
 *     the copy source; the permanent that changes is the equipped creature and the copy source is the
 *     targeted creature.
 * Generic: matches the sentence shape, never a card name.
 * Public: rewriteAm36TriggerCanaryAbilities
 */
import type { OracleEffectStep } from './oracleIR-handlers/oracleIREffectStep';

function normalize(text: string): string {
  return String(text || '')
    .replace(/\u2019/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function rewriteStep(step: OracleEffectStep): OracleEffectStep {
  const raw = normalize(String((step as any).raw || ''));
  if (step.kind === 'grant_static_ability') {
    const match = raw.match(/^if it's an? ([a-z][a-z '-]*?) card, remove (that creature|it) from combat\.?$/i);
    if (match) {
      return {
        kind: 'conditional',
        condition: { kind: 'if', raw: "it's a " + String(match[1]).toLowerCase() + ' card' },
        steps: [{
          kind: 'remove_from_combat',
          target: { kind: 'raw', text: String(match[2]).toLowerCase() },
          raw: 'remove ' + String(match[2]).toLowerCase() + ' from combat',
        }],
        raw: String((step as any).raw || ''),
      } as unknown as OracleEffectStep;
    }
  }
  // "it deals damage equal to the number of <kind> counters on it to any target" (The War Doctor) was lowered to a
  // static ability grant, which applies without dealing any damage.
  if (step.kind === 'grant_static_ability') {
    const damage = raw.match(/^(?:(?:it|this creature|~) )?deals damage equal to the number of ([a-z0-9+\/-]+) counters on (?:it|this creature) to (any target|target [^.]+?)\.?$/i);
    if (damage) {
      return {
        kind: 'deal_damage',
        amount: { kind: 'reference_amount', raw: 'the number of ' + String(damage[1]).toLowerCase() + ' counters on it' },
        target: { kind: 'raw', text: String(damage[2]).toLowerCase() },
        raw: String((step as any).raw || ''),
      } as unknown as OracleEffectStep;
    }
  }
  if (step.kind === 'copy_permanent') {
    const match = raw.match(
      /^for as long as this (?:equipment|aura) remains attached to (?:it|that creature|them), (you may have )?(that creature|equipped creature|enchanted creature) becomes? a copy of (another target creature[^.]*?)\.?$/i,
    );
    if (match) {
      const enchanted = /aura/i.test(raw) || /enchanted/i.test(String(match[2]));
      return {
        ...(step as any),
        target: { kind: 'raw', text: enchanted ? 'enchanted creature' : 'equipped creature' },
        source: { kind: 'raw', text: String(match[3]).trim() },
        ...(match[1] ? { optional: true } : {}),
        duration: 'while_attached',
      } as OracleEffectStep;
    }
  }
  return step;
}

function rewriteSteps(steps: readonly OracleEffectStep[]): OracleEffectStep[] {
  return steps.map((step) => {
    let next: any = rewriteStep(step);
    if (next && Array.isArray(next.steps)) next = { ...next, steps: rewriteSteps(next.steps) };
    if (next && Array.isArray(next.elseSteps)) next = { ...next, elseSteps: rewriteSteps(next.elseSteps) };
    return next as OracleEffectStep;
  });
}

export function rewriteAm36TriggerCanaryAbilities<T extends { readonly steps?: readonly OracleEffectStep[] }>(
  abilities: readonly T[],
): T[] {
  return abilities.map((ability) => ({
    ...ability,
    steps: rewriteSteps(ability.steps || []),
  }));
}
