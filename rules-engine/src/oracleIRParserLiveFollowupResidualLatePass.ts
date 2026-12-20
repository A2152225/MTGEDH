/**
 * Origin parent: rules-engine/src/oracleIRParserParseOracleTextToIRLatePasses.ts
 * Cluster: rewrite leftover residual dumps for haste follow-ups, can't-be-regenerated
 *   riders, exact-life lose-the-game, opponent spell/ability wipes, and revealed-card
 *   library bottoms.
 * Public: rewriteLiveFollowupResidualAbilities
 * Leaf must not import oracleIR.ts or oracleIRParserParseOracleTextToIRLatePasses.ts.
 */

import type { OracleEffectStep } from './oracleIR-handlers/oracleIREffectStep';

function normalizeClause(raw: unknown): string {
  return String(raw || '')
    .replace(/\u2019/g, "'")
    .replace(/[\u2014\u2013]/g, '-')
    .replace(/\s+/g, ' ')
    .replace(/[.]+$/g, '')
    .trim();
}

function stepRaw(step: OracleEffectStep | undefined): string {
  return normalizeClause((step as { raw?: unknown } | undefined)?.raw);
}

function residualTargetOf(step: OracleEffectStep): string {
  if (step.kind === 'unknown') return 'unknown';
  if (step.kind !== 'grant_static_ability') return '';
  const target = String((step as { target?: { text?: unknown; raw?: unknown } }).target?.text
    || (step as { target?: { text?: unknown; raw?: unknown } }).target?.raw
    || '');
  return /residual/i.test(target) ? target : '';
}

function isResidualDump(step: OracleEffectStep): boolean {
  return Boolean(residualTargetOf(step));
}

function sequenceOf(step: OracleEffectStep): { sequence?: 'then' } {
  return (step as { sequence?: 'then' }).sequence ? { sequence: 'then' } : {};
}

function rewriteDumpRaw(step: OracleEffectStep, raw: string): OracleEffectStep[] | null {
  const haste = raw.match(/^(it|that creature|that permanent) gains haste until (your next turn|end of turn)$/i);
  if (haste) {
    return [{
      kind: 'grant_temporary_ability',
      target: { kind: 'raw', text: String(haste[1] || 'it').trim() },
      duration: /next turn/i.test(String(haste[2] || '')) ? 'until_next_turn' : 'end_of_turn',
      abilities: ['haste'],
      effectText: ['haste'],
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }

  if (/^(?:it|they|that (?:permanent|creature)) can't be regenerated$/i.test(raw)) {
    return [{
      kind: 'grant_temporary_ability',
      target: { kind: 'raw', text: 'it' },
      duration: 'this_turn',
      effectText: ["can't be regenerated"],
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }

  const loseExactLife = raw.match(/^each player with exactly (\d+) life loses the game$/i);
  if (loseExactLife) {
    return [{
      kind: 'lose_game',
      who: { kind: 'raw', text: `each player with exactly ${loseExactLife[1]} life` },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }

  if (/^counter all spells your opponents control and all abilities your opponents control$/i.test(raw)) {
    return [{
      kind: 'counter_spell',
      target: { kind: 'raw', text: 'each spell and ability your opponents control' },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }

  if (
    /^put all revealed cards not cast this way on the bottom of your library in a random order$/i.test(raw)
    || /^put the revealed cards on the bottom of your library in a random order$/i.test(raw)
  ) {
    return [{
      kind: 'move_zone',
      what: { kind: 'raw', text: "all cards revealed this way that weren't put onto the battlefield" },
      to: 'library',
      toRaw: 'the bottom of your library',
      libraryPlacement: 'bottom',
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }

  return null;
}

function mergeCantRegenerateOntoDestroy(
  previous: OracleEffectStep | undefined,
  dump: OracleEffectStep,
): OracleEffectStep | null {
  if (!previous || previous.kind !== 'destroy' || !isResidualDump(dump)) return null;
  if (!/^(?:it|they|that (?:permanent|creature)) can't be regenerated$/i.test(stepRaw(dump))) return null;
  return {
    ...(previous as object),
    cantBeRegenerated: true,
    raw: `${String((previous as { raw?: unknown }).raw || '').trim()} ${stepRaw(dump)}`.trim(),
  } as OracleEffectStep;
}

function tryRewriteDump(step: OracleEffectStep): OracleEffectStep[] | null {
  if (!isResidualDump(step)) return null;
  const raw = stepRaw(step);
  if (!raw) return null;
  return rewriteDumpRaw(step, raw);
}

function rewriteOneStep(step: OracleEffectStep): OracleEffectStep {
  if (step.kind === 'choose_mode') {
    const modes = ((step as { modes?: readonly { steps?: readonly OracleEffectStep[] }[] }).modes || []).map((mode) => ({
      ...mode,
      steps: rewriteLiveFollowupResidualSteps(mode.steps || []),
    }));
    return { ...(step as object), modes } as unknown as OracleEffectStep;
  }
  if (step.kind === 'conditional') {
    const inner = rewriteLiveFollowupResidualSteps((step as { steps?: readonly OracleEffectStep[] }).steps || []);
    const elseSteps = (step as { elseSteps?: readonly OracleEffectStep[] }).elseSteps;
    return {
      ...(step as object),
      steps: inner,
      ...(elseSteps ? { elseSteps: rewriteLiveFollowupResidualSteps(elseSteps) } : {}),
    } as OracleEffectStep;
  }
  return step;
}

export function rewriteLiveFollowupResidualSteps(
  steps: readonly OracleEffectStep[],
): readonly OracleEffectStep[] {
  if (!Array.isArray(steps) || steps.length === 0) return steps;
  const out: OracleEffectStep[] = [];
  let changed = false;
  for (const step of steps) {
    const current = rewriteOneStep(step);
    if (current !== step) changed = true;
    const merged = mergeCantRegenerateOntoDestroy(out[out.length - 1], current);
    if (merged) {
      out[out.length - 1] = merged;
      changed = true;
      continue;
    }
    const rewritten = tryRewriteDump(current);
    if (!rewritten) {
      out.push(current);
      continue;
    }
    out.push(...rewritten);
    changed = true;
  }
  return changed ? out : steps;
}

export function rewriteLiveFollowupResidualAbilities<T extends { readonly steps?: readonly OracleEffectStep[] }>(
  abilities: readonly T[],
): T[] {
  return abilities.map((ability) => {
    const steps = rewriteLiveFollowupResidualSteps(ability.steps || []);
    return steps === ability.steps ? ability : { ...ability, steps: [...steps] };
  });
}
