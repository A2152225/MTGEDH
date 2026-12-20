/**
 * Origin parent: rules-engine/src/oracleIRParserParseOracleTextToIRLatePasses.ts
 * Cluster: rewrite leftover live residual dumps for opponent-source prevent 1,
 *   Radiate-style copy retargets, face-down looks, Quarry Hauler counter choices,
 *   and leftover static replacements that still dump as residual grants.
 * Public: rewriteNextLiveResidualAbilities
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

function staticGrant(step: OracleEffectStep, target: string, raw: string): OracleEffectStep {
  return {
    kind: 'grant_static_ability',
    target: { kind: 'raw', text: target },
    effectText: [raw],
    duration: 'static',
    raw: stepRaw(step),
    ...sequenceOf(step),
  } as OracleEffectStep;
}

function copyCouldTargetPhrase(raw: string): string | null {
  const match = raw.match(/for each other permanent or player the spell(?: or ability)? could target/i);
  return match ? match[0].toLowerCase() : null;
}

function stampCopyCouldTargetCount(step: OracleEffectStep): OracleEffectStep {
  if (step.kind !== 'copy_spell' && step.kind !== 'copy_ability') return step;
  const phrase = copyCouldTargetPhrase(stepRaw(step));
  if (!phrase) return step;
  if ((step as { copies?: unknown }).copies) return step;
  return {
    ...(step as object),
    copies: { kind: 'reference_amount', raw: phrase },
  } as OracleEffectStep;
}

function foldCopyRetargetFollowup(
  previous: OracleEffectStep | undefined,
  dump: OracleEffectStep,
): OracleEffectStep | null {
  if (!previous || !isResidualDump(dump)) return null;
  if (previous.kind !== 'copy_spell' && previous.kind !== 'copy_ability') return null;
  const raw = stepRaw(dump);
  if (!/^each copy targets a different one of those (?:permanents and players|golems)$/i.test(raw)) {
    return null;
  }
  return {
    ...(previous as object),
    allowNewTargets: true,
    raw: `${stepRaw(previous)} ${raw}`.trim(),
  } as OracleEffectStep;
}

function rewriteDumpRaw(step: OracleEffectStep, raw: string): OracleEffectStep[] | null {
  if (/^if a source an opponent controls would deal damage to you, prevent 1 of that damage$/i.test(raw)) {
    return [staticGrant(step, 'you', raw)];
  }
  if (/^look at target face-down creature$/i.test(raw)) {
    return [{
      kind: 'look_permanent',
      target: { kind: 'raw', text: 'target face-down creature' },
      faceDownOnly: true,
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^for each kind of counter on target permanent, put another counter of that kind on it or remove one from it$/i.test(raw)) {
    return [{
      kind: 'targeted_player_action',
      who: { kind: 'you' },
      action: 'add_or_remove_each_counter_kind',
      filterRaw: 'target permanent',
      zone: 'battlefield',
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^it enters tapped and attacking$/i.test(raw)) {
    return [staticGrant(step, 'creatures you control', raw)];
  }
  if (/^put twice that many of each of those kinds of counters on that permanent or player$/i.test(raw)) {
    return [staticGrant(step, 'you', raw)];
  }
  if (/^reveal the first card you draw each turn$/i.test(raw)) {
    return [staticGrant(step, 'you', raw)];
  }
  if (/^if you would draw a card, you may instead choose land or nonland and reveal cards from the top of your library until you reveal a card of the chosen kind$/i.test(raw)) {
    return [staticGrant(step, 'you', raw)];
  }
  if (/^if that spell would be put into a graveyard, put it on the bottom of its owner's library instead$/i.test(raw)) {
    return [staticGrant(step, 'that spell', raw)];
  }
  return null;
}

function rewriteSteps(steps: readonly OracleEffectStep[]): OracleEffectStep[] {
  const out: OracleEffectStep[] = [];
  let changed = false;
  for (const original of steps) {
    let current = stampCopyCouldTargetCount(original);
    if (current !== original) changed = true;

    const folded = foldCopyRetargetFollowup(out[out.length - 1], current);
    if (folded) {
      out[out.length - 1] = folded;
      changed = true;
      continue;
    }

    if (isResidualDump(current)) {
      const rewritten = rewriteDumpRaw(current, stepRaw(current));
      if (rewritten) {
        out.push(...rewritten);
        changed = true;
        continue;
      }
    }
    out.push(current);
  }
  return changed ? out : [...steps];
}

export function rewriteNextLiveResidualAbilities<T extends {
  readonly steps?: readonly OracleEffectStep[];
}>(
  abilities: readonly T[],
): T[] {
  let changed = false;
  const rewritten = abilities.map((ability) => {
    const steps = rewriteSteps(ability.steps || []);
    if (steps.length === (ability.steps || []).length
      && steps.every((step, index) => step === (ability.steps || [])[index])) {
      return ability;
    }
    changed = true;
    return { ...ability, steps: [...steps] };
  });
  return changed ? rewritten : [...abilities];
}
