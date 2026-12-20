/**
 * Origin parent: rules-engine/src/oracleIRParserParseOracleTextToIRLatePasses.ts
 * Cluster: rewrite leftover residual dumps for curse "does the same" follow-ups
 *   and day/night designation changes.
 * Public: rewriteCurseAndDayNightResidualAbilities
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

function dayNightStep(to: 'day' | 'night', step: OracleEffectStep): OracleEffectStep {
  return {
    kind: 'set_day_night',
    to,
    raw: stepRaw(step),
    ...sequenceOf(step),
  } as OracleEffectStep;
}

function rewriteDayNightDump(step: OracleEffectStep, raw: string): OracleEffectStep[] | null {
  if (/^(?:it )?becomes night$/i.test(raw)) return [dayNightStep('night', step)];
  if (/^(?:it )?becomes day$/i.test(raw)) return [dayNightStep('day', step)];

  const conditional = raw.match(/^if it's (day|night), it becomes (day|night)$/i);
  if (conditional) {
    return [{
      kind: 'conditional',
      condition: { kind: 'if', raw: `it's ${String(conditional[1] || '').toLowerCase()}` },
      steps: [dayNightStep(String(conditional[2] || '').toLowerCase() as 'day' | 'night', step)],
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }

  const otherwise = raw.match(/^otherwise, it becomes (day|night)$/i);
  if (otherwise) {
    return [dayNightStep(String(otherwise[1] || '').toLowerCase() as 'day' | 'night', step)];
  }
  return null;
}

function canRepeatForAttackingOpponents(step: OracleEffectStep | undefined): boolean {
  return step?.kind === 'create_token' || step?.kind === 'draw' || step?.kind === 'gain_life';
}

function mergeOtherwiseOntoDayNightConditional(
  previous: OracleEffectStep | undefined,
  dump: OracleEffectStep,
): OracleEffectStep | null {
  if (!previous || previous.kind !== 'conditional' || !isResidualDump(dump)) return null;
  const otherwise = stepRaw(dump).match(/^otherwise, it becomes (day|night)$/i);
  if (!otherwise) return null;
  if (Array.isArray((previous as { elseSteps?: unknown }).elseSteps)) return null;
  return {
    ...previous,
    elseSteps: [dayNightStep(String(otherwise[1] || '').toLowerCase() as 'day' | 'night', dump)],
    raw: `${stepRaw(previous)} ${stepRaw(dump)}`.trim(),
  } as OracleEffectStep;
}

function rewriteDoesTheSameDump(
  previous: OracleEffectStep | undefined,
  dump: OracleEffectStep,
): OracleEffectStep | null {
  if (!isResidualDump(dump)) return null;
  if (!/^each opponent attacking that player does the same$/i.test(stepRaw(dump))) return null;
  if (!canRepeatForAttackingOpponents(previous)) return null;
  const repeated = { ...(previous as object) } as OracleEffectStep;
  delete (repeated as { sequence?: unknown }).sequence;
  return {
    kind: 'repeat_for_attacking_opponents',
    repeatedStep: {
      ...(repeated as object),
      who: { kind: 'you' },
    },
    raw: stepRaw(dump),
    sequence: 'then',
  } as OracleEffectStep;
}

function rewriteOneStep(step: OracleEffectStep): OracleEffectStep {
  if (step.kind === 'choose_mode') {
    const modes = ((step as { modes?: readonly { steps?: readonly OracleEffectStep[] }[] }).modes || []).map((mode) => ({
      ...mode,
      steps: rewriteCurseAndDayNightResidualSteps(mode.steps || []),
    }));
    return { ...(step as object), modes } as unknown as OracleEffectStep;
  }
  if (step.kind === 'conditional') {
    const inner = rewriteCurseAndDayNightResidualSteps((step as { steps?: readonly OracleEffectStep[] }).steps || []);
    const elseSteps = (step as { elseSteps?: readonly OracleEffectStep[] }).elseSteps;
    return {
      ...(step as object),
      steps: inner,
      ...(elseSteps ? { elseSteps: rewriteCurseAndDayNightResidualSteps(elseSteps) } : {}),
    } as OracleEffectStep;
  }
  return step;
}

export function rewriteCurseAndDayNightResidualSteps(
  steps: readonly OracleEffectStep[],
): readonly OracleEffectStep[] {
  if (!Array.isArray(steps) || steps.length === 0) return steps;
  const out: OracleEffectStep[] = [];
  let changed = false;
  for (const step of steps) {
    const current = rewriteOneStep(step);
    if (current !== step) changed = true;
    const mergedElse = mergeOtherwiseOntoDayNightConditional(out[out.length - 1], current);
    if (mergedElse) {
      out[out.length - 1] = mergedElse;
      changed = true;
      continue;
    }
    const repeated = rewriteDoesTheSameDump(out[out.length - 1], current);
    if (repeated) {
      out.push(repeated);
      changed = true;
      continue;
    }
    if (isResidualDump(current)) {
      const rewritten = rewriteDayNightDump(current, stepRaw(current));
      if (rewritten) {
        out.push(...rewritten);
        changed = true;
        continue;
      }
    }
    out.push(current);
  }
  return changed ? out : steps;
}

export function rewriteCurseAndDayNightResidualAbilities<T extends { readonly steps?: readonly OracleEffectStep[] }>(
  abilities: readonly T[],
): T[] {
  return abilities.map((ability) => {
    const steps = rewriteCurseAndDayNightResidualSteps(ability.steps || []);
    return steps === ability.steps ? ability : { ...ability, steps: [...steps] };
  });
}
