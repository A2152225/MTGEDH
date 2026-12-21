/**
 * "<player> loses N life for each <type> card(s) in your graveyard" (Fandaniel, Telophoroi Ascian:
 * "Each opponent who doesn't loses 2 life for each instant and sorcery card in your graveyard.").
 *
 * The life-loss parser keeps only the fixed N and drops the "for each" multiplier. This post-pass finds
 * lose_life steps whose raw still carries the full "N life for each ... in your graveyard" clause and
 * rewrites the amount as a reference amount naming the count, which the executor resolves generically.
 * When the clause sits in a conditional ("Each opponent who doesn't loses 2 life for each ..."), the
 * conditional's raw keeps the multiplier while the inner lose_life raw is shortened to "... loses 2 life";
 * the inner step then takes the clause from its enclosing conditional.
 */
import type { OracleEffectStep, OracleIRAbility } from './oracleIR';

const PATTERN = /\bloses (\d+) life for each (.+?) cards? in your graveyard\.?$/i;

const clauseText = (raw: unknown): string => String(raw || '').replace(/\u2019/g, "'").trim();

function rewriteSteps(steps: readonly OracleEffectStep[] | undefined, enclosingRaw = ''): OracleEffectStep[] | undefined {
  if (!Array.isArray(steps)) return steps as undefined;
  return steps.map((step: any) => {
    let next: any = step;
    if (step?.kind === 'lose_life' && step?.amount?.kind === 'number') {
      let match = clauseText(step.raw).match(PATTERN);
      let clause = clauseText(step.raw);
      if (!match && enclosingRaw) {
        const outer = enclosingRaw.match(PATTERN);
        // Only inherit when the shortened inner clause is the same "loses N life" with the multiplier cut off.
        const shortened = clauseText(step.raw).match(/\bloses (\d+) life\.?$/i);
        if (outer && shortened && Number(shortened[1]) === Number(outer[1])) { match = outer; clause = enclosingRaw; }
      }
      if (match && Number(match[1]) === Number(step.amount.value)) {
        next = { ...step, amount: { kind: 'reference_amount', raw: clause } };
      }
    }
    for (const key of ['steps', 'elseSteps']) {
      if (Array.isArray(next?.[key])) next = { ...next, [key]: rewriteSteps(next[key], next?.kind === 'conditional' ? clauseText(next.raw) : enclosingRaw) };
    }
    if (Array.isArray(next?.modes)) {
      next = { ...next, modes: next.modes.map((mode: any) => Array.isArray(mode?.steps) ? { ...mode, steps: rewriteSteps(mode.steps, enclosingRaw) } : mode) };
    }
    return next;
  });
}

export function restoreLifeLossPerGraveyardCardAmounts(abilities: readonly OracleIRAbility[]): OracleIRAbility[] {
  return abilities.map((ability: any) => Array.isArray(ability?.steps) ? { ...ability, steps: rewriteSteps(ability.steps) } : ability);
}
