/**
 * rules-engine/src/oracleIRParserPostprocessOptionalCostIfYouDont.ts
 *
 * "You may <action cost>. If you don't, <effect>." (Lim-Dul's Paladin "you may discard a card. If you don't,
 * sacrifice this creature and draw a card", Yawgmoth Demon "you may sacrifice an artifact. If you don't, ...",
 * "you may return an untapped Plains you control to its owner's hand. If you don't, sacrifice it.")
 *
 * The parser leaves an optional cost step followed by a conditional {raw:"you don't"} that nothing answers.
 * When the optional step is an action cost oracleIRExecutorUnlessActionCost can parse, fold the pair into the
 * same conditional the "<effect> unless you <cost>" wording produces: {kind:'if', raw:'not (you <cost>)'} with
 * the "if you don't" steps nested. The step raw keeps "you may ... If you don't ..." so the executor knows the
 * nested steps are the decline effect (not only a self-sacrifice).
 *
 * Public entry symbols: foldOptionalCostIfYouDontAbilities.
 */

import type { OracleEffectStep, OracleIRAbility } from './oracleIR';
import { parseUnlessActionCost } from './oracleIRExecutorUnlessActionCost';

function norm(raw: unknown): string {
  return String(raw || '').replace(/\u2019/g, "'").replace(/\s+/g, ' ').trim();
}

function foldSteps(steps: readonly OracleEffectStep[]): OracleEffectStep[] | null {
  let changed = false;
  const out: OracleEffectStep[] = [];
  for (let i = 0; i < steps.length; i += 1) {
    const step = steps[i] as any;
    const next = steps[i + 1] as any;
    const mayMatch = norm(step?.raw).match(/^you may (.+?)\.?$/i);
    if (
      step?.optional === true && mayMatch && next?.kind === 'conditional'
      && /^you (?:don't|do not)$/i.test(norm(next?.condition?.raw))
      && Array.isArray(next.steps) && next.steps.length > 0
      && !(Array.isArray(next.elseSteps) && next.elseSteps.length > 0)
    ) {
      const costRaw = 'you ' + mayMatch[1];
      if (parseUnlessActionCost(costRaw)) {
        out.push({
          kind: 'conditional',
          condition: { kind: 'if', raw: 'not (' + costRaw + ')' },
          steps: next.steps,
          raw: norm(step.raw).replace(/\.$/, '') + '. ' + norm(next.raw),
          ...(next.sequence ? { sequence: next.sequence } : {}),
        } as OracleEffectStep);
        i += 1;
        changed = true;
        continue;
      }
    }
    out.push(steps[i]);
  }
  return changed ? out : null;
}

/** Fold "you may <action cost>. If you don't, <effect>" pairs into an unless-action-cost conditional. */
export function foldOptionalCostIfYouDontAbilities(abilities: OracleIRAbility[]): OracleIRAbility[] {
  return abilities.map((ability) => {
    const folded = Array.isArray(ability?.steps) ? foldSteps(ability.steps) : null;
    return folded ? { ...ability, steps: folded } : ability;
  });
}
