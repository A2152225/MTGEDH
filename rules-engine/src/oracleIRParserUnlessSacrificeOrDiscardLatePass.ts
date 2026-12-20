/**
 * Origin parent: rules-engine/src/oracleIRParserParseOracleTextToIRLatePasses.ts
 * Cluster: "loses N life unless they sacrifice … or discard a card" punishers
 *   and "Repeat the following process X times" wrappers (Torment of Hailfire,
 *   Starseer Mentor, Perforating Artist, Torment of Venom, Remorseless Punishment,
 *   Bellowing Mauler).
 * Public: rewriteUnlessSacrificeOrDiscardAbilities
 */

import type { OracleEffectStep } from './oracleIR-handlers/oracleIREffectStep';

function normalize(text: string): string {
  return String(text || '').replace(/\u2019/g, "'").replace(/\s+/g, ' ').trim();
}

function parseLifeUnlessPunisher(step: OracleEffectStep): OracleEffectStep | null {
  if (step.kind !== 'lose_life') return null;
  const raw = normalize(String(step.raw || ''));
  const match = raw.match(/^(.*?)\s+loses?\s+(\d+)\s+life\s+unless\s+(.+)$/i);
  if (!match) return null;
  const unlessTail = String(match[3] || '').replace(/\.$/, '').trim();
  const lifeAmount = Number(match[2]);
  if (!Number.isFinite(lifeAmount) || lifeAmount <= 0) return null;

  let what = '';
  let orDiscardAmount: number | undefined;
  const sacOrDiscard = unlessTail.match(
    /^(?:they|that player|that opponent)\s+sacrifices?\s+(.+?)\s+or\s+discards?\s+(a|an|one|two|three|\d+)\s+cards?$/i,
  );
  const discardOrSac = unlessTail.match(
    /^(?:they|that player|that opponent)\s+discards?\s+(a|an|one|two|three|\d+)\s+cards?\s+or\s+sacrifices?\s+(.+)$/i,
  );
  const sacOnly = unlessTail.match(/^(?:they|that player|that opponent)\s+sacrifices?\s+(.+)$/i);
  if (sacOrDiscard) {
    what = String(sacOrDiscard[1] || '').trim();
    orDiscardAmount = wordToCount(String(sacOrDiscard[2] || 'a'));
  } else if (discardOrSac) {
    orDiscardAmount = wordToCount(String(discardOrSac[1] || 'a'));
    what = String(discardOrSac[2] || '').trim();
  } else if (sacOnly && !/\bor\b/i.test(unlessTail)) {
    what = String(sacOnly[1] || '').trim();
  } else {
    return null;
  }
  if (!what) return null;

  const who = (step as { who?: unknown }).who || { kind: 'you' };
  return {
    kind: 'unless_sacrifices',
    who,
    what: { kind: 'raw', text: what },
    ...(orDiscardAmount ? { orDiscardAmount } : {}),
    steps: [{
      kind: 'lose_life',
      who,
      amount: { kind: 'number', value: lifeAmount },
      raw: `${String(match[1] || '').trim()} loses ${lifeAmount} life`,
    }],
    raw: step.raw,
  } as OracleEffectStep;
}

function wordToCount(word: string): number {
  const normalized = String(word || '').trim().toLowerCase();
  if (normalized === 'a' || normalized === 'an' || normalized === 'one') return 1;
  if (normalized === 'two') return 2;
  if (normalized === 'three') return 3;
  const numeric = Number(normalized);
  return Number.isFinite(numeric) && numeric > 0 ? Math.floor(numeric) : 1;
}

function rewriteStep(step: OracleEffectStep): OracleEffectStep {
  const rewrittenPunisher = parseLifeUnlessPunisher(step);
  if (rewrittenPunisher) return rewrittenPunisher;
  if (step.kind === 'conditional') {
    const inner = Array.isArray((step as { steps?: readonly OracleEffectStep[] }).steps)
      ? ((step as { steps: readonly OracleEffectStep[] }).steps).map(rewriteStep)
      : [];
    const elseSteps = Array.isArray((step as { elseSteps?: readonly OracleEffectStep[] }).elseSteps)
      ? ((step as { elseSteps: readonly OracleEffectStep[] }).elseSteps).map(rewriteStep)
      : undefined;
    return {
      ...(step as object),
      steps: inner,
      ...(elseSteps ? { elseSteps } : {}),
    } as unknown as OracleEffectStep;
  }
  return step;
}

function isRepeatFollowingProcessX(step: OracleEffectStep): boolean {
  const raw = normalize(String(step.raw || '')).toLowerCase();
  if (step.kind === 'grant_static_ability' && /^repeat the following process x times$/.test(raw)) return true;
  return /^repeat the following process x times$/.test(raw);
}

function rewriteSteps(steps: readonly OracleEffectStep[]): OracleEffectStep[] {
  const rewritten = steps.map(rewriteStep);
  const out: OracleEffectStep[] = [];
  for (let index = 0; index < rewritten.length; index += 1) {
    const step = rewritten[index];
    if (isRepeatFollowingProcessX(step) && rewritten[index + 1]) {
      const process = rewritten[index + 1];
      out.push({
        kind: 'conditional',
        condition: { kind: 'if', raw: 'repeat the following process X times' },
        steps: [process],
        raw: 'Repeat the following process X times',
      } as OracleEffectStep);
      index += 1;
      continue;
    }
    out.push(step);
  }
  return out;
}

export function rewriteUnlessSacrificeOrDiscardAbilities<T extends {
  readonly steps?: readonly OracleEffectStep[];
}>(
  abilities: readonly T[],
): T[] {
  let changed = false;
  const rewritten = abilities.map((ability) => {
    const steps = rewriteSteps(ability.steps || []);
    if (
      steps.length === (ability.steps || []).length
      && steps.every((step, index) => step === (ability.steps || [])[index])
    ) {
      return ability;
    }
    changed = true;
    return { ...ability, steps };
  });
  return changed ? rewritten : [...abilities];
}
