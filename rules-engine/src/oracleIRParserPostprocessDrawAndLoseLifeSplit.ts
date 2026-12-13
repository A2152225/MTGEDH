// rules-engine/src/oracleIRParserPostprocessDrawAndLoseLifeSplit.ts
// Origin parent: oracleIRParserPostprocessCurrentBatchSurfaces.ts
// Cluster: split a compound "<player> draws N cards and each other player loses N life" draw step (Oft-Nabbed Goat:
// "its owner draws that many cards and each other player loses that much life") into draw + lose_life, so both
// halves run with the shared amount ("that many" / "that much" read the conditional's reference amount).
// "Each other player" is everyone but the drawing player: opponents of "you", or everyone but "its owner".
// Public entry: splitDrawAndLoseLifeStepsInAbilities, splitDrawAndLoseLifeSteps.

import type { OracleEffectStep, OracleIRAbility } from './oracleIR.js';

const NUMBER_WORDS: Record<string, number> = { a: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7 };
const DRAW_AND_LOSE = /^(that many|\d+|a|one|two|three|four|five|six|seven) cards? and (each other player|each opponent|each player) loses (that much|\d+|one|two|three|four|five|six|seven)$/i;

function quantity(word: string): any {
  const w = word.toLowerCase();
  if (w === 'that many' || w === 'that much') return { kind: 'reference_amount', raw: w };
  const value = /^\d+$/.test(w) ? Number(w) : NUMBER_WORDS[w];
  return Number.isFinite(value) ? { kind: 'number', value } : null;
}

function loserSelector(group: string, drawWho: any): any {
  const g = group.toLowerCase();
  if (g === 'each opponent') return { kind: 'each_opponent' };
  if (g === 'each player') return { kind: 'each_player' };
  if (drawWho?.kind === 'owner_of_referenced_object') return { kind: 'raw', text: 'each player other than its owner' };
  return { kind: 'each_opponent' };
}

function splitSteps(steps: readonly OracleEffectStep[]): OracleEffectStep[] {
  return steps.flatMap((step) => {
    const anyStep = step as any;
    if (step.kind === 'conditional') {
      const next: any = { ...anyStep };
      for (const key of ['steps', 'then', 'else', 'elseSteps']) {
        if (Array.isArray(anyStep[key])) next[key] = splitSteps(anyStep[key]);
      }
      return [next as OracleEffectStep];
    }
    if (step.kind !== 'draw') return [step];
    const match = String(anyStep.amount?.raw || '').trim().match(DRAW_AND_LOSE);
    if (!match) return [step];
    const drawAmount = quantity(match[1]!);
    const loseAmount = quantity(match[3]!);
    if (!drawAmount || !loseAmount) return [step];
    const raw = String(anyStep.raw || '');
    const split = raw.match(/^(.*?\bdraws? .+? cards?) and (.+)$/i);
    const draw = { ...anyStep, amount: drawAmount, raw: split ? split[1]!.trim() : raw };
    const loseLife = {
      kind: 'lose_life',
      who: loserSelector(match[2]!, anyStep.who),
      amount: loseAmount,
      raw: split ? split[2]!.trim() : match[2] + ' loses ' + match[3] + ' life',
      ...(anyStep.sequence ? { sequence: anyStep.sequence } : {}),
    };
    return [draw as OracleEffectStep, loseLife as unknown as OracleEffectStep];
  });
}

/** Step-level form for parse paths that produce flat steps (trigger bare fragments). */
export function splitDrawAndLoseLifeSteps(steps: readonly OracleEffectStep[]): OracleEffectStep[] {
  return splitSteps(steps);
}

export function splitDrawAndLoseLifeStepsInAbilities(abilities: readonly OracleIRAbility[]): OracleIRAbility[] {
  return abilities.map((ability) => {
    const steps = Array.isArray((ability as any).steps) ? splitSteps((ability as any).steps) : null;
    return steps ? ({ ...ability, steps } as OracleIRAbility) : ability;
  });
}
