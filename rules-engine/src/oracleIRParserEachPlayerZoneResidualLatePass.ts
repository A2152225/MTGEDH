/**
 * Origin parent: rules-engine/src/oracleIRParserParseOracleTextToIRLatePasses.ts
 * Cluster: rewrite leftover residual dumps for each-player graveyard returns,
 *   mass creature tuck, named create tokens, double counters, remove-from-combat,
 *   empty-hand life loss, additional land, and hand/graveyard shuffle.
 * Public: rewriteEachPlayerZoneResidualAbilities
 * Leaf must not import oracleIR.ts or oracleIRParserParseOracleTextToIRLatePasses.ts.
 */

import type { OracleEffectStep } from './oracleIR-handlers/oracleIREffectStep';
import { tryParseSimpleCreateTokenClause } from './oracleIRParserTokenSimpleClauses';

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

function moveZoneStep(
  step: OracleEffectStep,
  args: {
    what: string;
    to: 'battlefield' | 'hand' | 'library';
    toRaw: string;
    who?: { kind: 'you' | 'each_player' };
    libraryPlacement?: 'bottom';
  },
): OracleEffectStep {
  return {
    kind: 'move_zone',
    what: { kind: 'raw', text: args.what },
    to: args.to,
    toRaw: args.toRaw,
    ...(args.who ? { who: args.who } : {}),
    ...(args.libraryPlacement ? { libraryPlacement: args.libraryPlacement } : {}),
    raw: stepRaw(step),
    ...sequenceOf(step),
  } as OracleEffectStep;
}

function rewriteDumpRaw(step: OracleEffectStep, raw: string): OracleEffectStep[] | null {
  if (/^put all creatures on the bottom of their owners' libraries$/i.test(raw)) {
    return [moveZoneStep(step, {
      what: 'all creatures',
      to: 'library',
      toRaw: "their owners' libraries",
      who: { kind: 'each_player' },
      libraryPlacement: 'bottom',
    })];
  }

  const eachPlayerGyAll = raw.match(
    /^each player (?:returns|puts) all (.+?) from their graveyard to (the battlefield|their hand)$/i,
  );
  if (eachPlayerGyAll) {
    const descriptor = String(eachPlayerGyAll[1] || '').trim();
    const dest = String(eachPlayerGyAll[2] || '').toLowerCase();
    if (!descriptor || /\bchosen this way\b/i.test(descriptor)) return null;
    return [moveZoneStep(step, {
      what: `all ${descriptor} from each player's graveyard`,
      to: dest === 'their hand' ? 'hand' : 'battlefield',
      toRaw: dest === 'their hand' ? 'their hand' : 'the battlefield',
      who: { kind: 'each_player' },
    })];
  }

  const eachPlayerGyEach = raw.match(
    /^each player returns each (.+?) from their graveyard to (the battlefield|their hand)$/i,
  );
  if (eachPlayerGyEach) {
    const descriptor = String(eachPlayerGyEach[1] || '').trim();
    const dest = String(eachPlayerGyEach[2] || '').toLowerCase();
    if (!descriptor || /\bchosen this way\b/i.test(descriptor)) return null;
    return [moveZoneStep(step, {
      what: `all ${descriptor} from each player's graveyard`,
      to: dest === 'their hand' ? 'hand' : 'battlefield',
      toRaw: dest === 'their hand' ? 'their hand' : 'the battlefield',
      who: { kind: 'each_player' },
    })];
  }

  const eachPlayerGyIn = raw.match(
    /^each player returns to the battlefield all (.+?) in their graveyard((?: that were put there(?: from (?:anywhere|the battlefield))? this turn)?)$/i,
  );
  if (eachPlayerGyIn) {
    const descriptor = String(eachPlayerGyIn[1] || '').trim();
    const qualifier = String(eachPlayerGyIn[2] || '').trim();
    if (!descriptor) return null;
    return [moveZoneStep(step, {
      what: `all ${descriptor} from each player's graveyard${qualifier ? ` ${qualifier}` : ''}`,
      to: 'battlefield',
      toRaw: 'the battlefield',
      who: { kind: 'each_player' },
    })];
  }

  const eachPlayerGyOne = raw.match(
    /^each player (?:puts|returns) (an? .+?) from their graveyard (?:onto|to) the battlefield$/i,
  );
  if (eachPlayerGyOne) {
    return [moveZoneStep(step, {
      what: `${String(eachPlayerGyOne[1] || '').trim()} from each player's graveyard`,
      to: 'battlefield',
      toRaw: 'the battlefield',
      who: { kind: 'each_player' },
    })];
  }

  const yourGyReturn = raw.match(
    /^return to your hand all (.+?) in your graveyard((?: that were put there(?: from (?:anywhere|the battlefield))? this turn)?)$/i,
  );
  if (yourGyReturn) {
    const descriptor = String(yourGyReturn[1] || '').trim();
    const qualifier = String(yourGyReturn[2] || '').trim();
    if (!descriptor) return null;
    return [moveZoneStep(step, {
      what: `all ${descriptor} from your graveyard${qualifier ? ` ${qualifier}` : ''}`,
      to: 'hand',
      toRaw: 'your hand',
      who: { kind: 'you' },
    })];
  }

  if (/^create\b/i.test(raw) && /\btoken\b/i.test(raw)) {
    const parsed = tryParseSimpleCreateTokenClause({
      clause: raw,
      rawClause: stepRaw(step) || raw,
      withMeta: (parsedStep) => parsedStep,
    });
    if (parsed?.kind === 'create_token') {
      return [{ ...parsed, raw: stepRaw(step) || raw, ...sequenceOf(step) } as OracleEffectStep];
    }
    const named = raw.match(/^create\s+(.+?)\s+tokens?$/i);
    if (named) {
      return [{
        kind: 'create_token',
        who: { kind: 'you' },
        amount: { kind: 'number', value: 1 },
        token: String(named[1] || '').trim(),
        raw: stepRaw(step) || raw,
        ...sequenceOf(step),
      } as OracleEffectStep];
    }
  }

  const doubleCounters = raw.match(
    /^for each kind of counter on (.+), (?:give that permanent or player another counter of that kind|put another counter of that kind on it)$/i,
  );
  if (doubleCounters) {
    return [{
      kind: 'double_counters',
      target: { kind: 'raw', text: String(doubleCounters[1] || '').trim() },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }

  const removeCombat = raw.match(/^remove (.+?) from combat(?: and untap (?:it|that creature))?$/i);
  if (removeCombat) {
    const target = String(removeCombat[1] || '').trim();
    const steps: OracleEffectStep[] = [{
      kind: 'remove_from_combat',
      target: { kind: 'raw', text: target },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
    if (/\band untap\b/i.test(raw)) {
      steps.push({
        kind: 'tap_or_untap',
        target: { kind: 'raw', text: target },
        mode: 'untap',
        raw: stepRaw(step),
        sequence: 'then',
      } as OracleEffectStep);
    }
    return steps;
  }

  const emptyHandLoss = raw.match(/^each opponent with no cards in hand loses (\d+) life$/i);
  if (emptyHandLoss) {
    return [{
      kind: 'lose_life',
      who: { kind: 'raw', text: 'each opponent with no cards in hand' },
      amount: { kind: 'number', value: Number.parseInt(String(emptyHandLoss[1] || ''), 10) },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }

  if (/^each player may play an additional land on each of their turns$/i.test(raw)) {
    return [{
      kind: 'grant_static_ability',
      target: { kind: 'raw', text: 'each player' },
      effectText: [raw],
      duration: 'static',
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }

  if (/^each player may shuffle their hand and graveyard into their library$/i.test(raw)) {
    return [{
      kind: 'shuffle_zones_into_library',
      who: { kind: 'each_player' },
      zones: ['hand', 'graveyard'],
      optional: true,
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }

  return null;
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
      steps: rewriteEachPlayerZoneResidualSteps(mode.steps || []),
    }));
    return { ...(step as object), modes } as unknown as OracleEffectStep;
  }
  if (step.kind === 'conditional') {
    const inner = rewriteEachPlayerZoneResidualSteps((step as { steps?: readonly OracleEffectStep[] }).steps || []);
    const elseSteps = (step as { elseSteps?: readonly OracleEffectStep[] }).elseSteps;
    return {
      ...(step as object),
      steps: inner,
      ...(elseSteps ? { elseSteps: rewriteEachPlayerZoneResidualSteps(elseSteps) } : {}),
    } as OracleEffectStep;
  }
  return step;
}

export function rewriteEachPlayerZoneResidualSteps(
  steps: readonly OracleEffectStep[],
): readonly OracleEffectStep[] {
  if (!Array.isArray(steps) || steps.length === 0) return steps;
  const out: OracleEffectStep[] = [];
  let changed = false;
  for (const step of steps) {
    const current = rewriteOneStep(step);
    if (current !== step) changed = true;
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

export function rewriteEachPlayerZoneResidualAbilities<T extends { readonly steps?: readonly OracleEffectStep[] }>(
  abilities: readonly T[],
): T[] {
  return abilities.map((ability) => {
    const steps = rewriteEachPlayerZoneResidualSteps(ability.steps || []);
    return steps === ability.steps ? ability : { ...ability, steps: [...steps] };
  });
}
