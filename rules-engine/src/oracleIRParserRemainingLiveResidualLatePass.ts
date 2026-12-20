/**
 * Origin parent: rules-engine/src/oracleIRParserParseOracleTextToIRLatePasses.ts
 * Cluster: rewrite leftover live residual dumps for opponent-chooses-one modes,
 *   manifest dread, token follow-ups, extra mana, owner library placement,
 *   targeted opponent creature choices, revealed-land puts, counter moves, and
 *   reminder leftovers after demonstrate/devour.
 * Public: rewriteRemainingLiveResidualAbilities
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

function abilityTextOf(ability: { readonly text?: unknown; readonly effectText?: unknown }): string {
  return String(ability.text || ability.effectText || '');
}

function bulletsOf(text: string): string[] {
  return String(text || '')
    .split(/\n?\s*[•·]\s*/)
    .map((part) => normalizeClause(part))
    .filter((part) => part && !/^an opponent chooses one\b/i.test(part));
}

function stepMatchesBullet(step: OracleEffectStep, bullet: string): boolean {
  const raw = stepRaw(step).replace(/^[•·]\s*/, '').toLowerCase();
  const haystack = normalizeClause(bullet).toLowerCase();
  if (!raw || !haystack) return false;
  if (haystack.includes(raw) || raw.includes(haystack)) return true;
  const tokens = raw.split(' ').filter((token) => token.length > 3);
  if (tokens.length === 0) return false;
  const hits = tokens.filter((token) => haystack.includes(token)).length;
  return hits >= Math.max(3, Math.ceil(tokens.length * 0.75));
}

function foldOpponentChoosesOne(
  steps: readonly OracleEffectStep[],
  abilityText: string,
): OracleEffectStep[] | null {
  const headerIndex = steps.findIndex((step) => isResidualDump(step) && /^an opponent chooses one\b/i.test(stepRaw(step)));
  if (headerIndex < 0) return null;
  const bullets = bulletsOf(abilityText);
  if (bullets.length < 2) return null;
  const remaining = steps.slice(headerIndex + 1);
  if (remaining.length === 0) return null;

  const modes = bullets.map((bullet, index) => ({
    label: `Mode ${index + 1}`,
    raw: bullet,
    steps: [] as OracleEffectStep[],
  }));
  let modeIndex = 0;
  for (const step of remaining) {
    const nextBullet = bullets[modeIndex + 1];
    if (
      nextBullet
      && stepMatchesBullet(step, nextBullet)
      && !stepMatchesBullet(step, bullets[modeIndex] || '')
    ) {
      modeIndex += 1;
    }
    modes[modeIndex]?.steps.push(step);
  }
  if (modes.some((mode) => mode.steps.length === 0)) return null;

  return [
    ...steps.slice(0, headerIndex),
    {
      kind: 'choose_mode',
      minModes: 1,
      maxModes: 1,
      who: 'an_opponent',
      modes,
      raw: normalizeClause(abilityText) || stepRaw(steps[headerIndex]),
      ...sequenceOf(steps[headerIndex]!),
    } as OracleEffectStep,
  ];
}

function mergeTokenFollowup(
  previous: OracleEffectStep | undefined,
  dump: OracleEffectStep,
): OracleEffectStep | null {
  if (!previous || previous.kind !== 'create_token' || !isResidualDump(dump)) return null;
  const raw = stepRaw(dump);
  if (!/^it has trample, haste, and "at the beginning of the end step, sacrifice this token"?$/i.test(raw)) {
    return null;
  }
  return {
    ...(previous as object),
    grantsHaste: 'permanent',
    grantsAbilitiesPermanent: Array.from(new Set([
      ...(((previous as { grantsAbilitiesPermanent?: readonly string[] }).grantsAbilitiesPermanent) || []),
      'trample',
      'haste',
    ])),
    atNextEndStep: 'sacrifice',
    raw: `${String((previous as { raw?: unknown }).raw || '').trim()} ${raw}`.trim(),
  } as unknown as OracleEffectStep;
}

function isManifestDreadReminderDump(step: OracleEffectStep): boolean {
  if (!isResidualDump(step)) return false;
  return /^(?:that player looks at the top two cards of (?:your|their) library|then puts one onto the battlefield face down as a 2\/2 creature and the other into their graveyard)/i.test(stepRaw(step));
}

function isCopyBecomesTokenReminder(step: OracleEffectStep, abilityText: string): boolean {
  return isResidualDump(step)
    && /^each copy becomes a token$/i.test(stepRaw(step))
    && /\b(?:demonstrate|replicate)\b/i.test(abilityText);
}

function isDevourCountersReminder(step: OracleEffectStep, abilityText: string): boolean {
  return isResidualDump(step)
    && /^it enters with three times that many \+1\/\+1 counters on it$/i.test(stepRaw(step))
    && /\bdevour\b/i.test(abilityText);
}

function rewriteLandPutDump(
  previous: OracleEffectStep | undefined,
  dump: OracleEffectStep,
  next: OracleEffectStep | undefined,
): { readonly steps: readonly OracleEffectStep[]; readonly consumedNext: boolean } | null {
  if (!isResidualDump(dump)) return null;
  if (!/^if it's a land card, the player puts it onto the battlefield$/i.test(stepRaw(dump))) return null;

  const fromExile = previous?.kind === 'exile_top'
    || (previous?.kind === 'move_zone' && String((previous as { to?: unknown }).to || '') === 'exile');
  const conditionRaw = fromExile ? 'the exiled card is a land card' : 'the revealed card is a land card';
  const otherwise = next && /otherwise/i.test(stepRaw(next)) ? next : undefined;
  return {
    consumedNext: Boolean(otherwise),
    steps: [{
      kind: 'conditional',
      condition: { kind: 'if', raw: conditionRaw },
      steps: [{
        kind: 'move_zone',
        what: { kind: 'raw', text: 'it' },
        to: 'battlefield',
        toRaw: 'the battlefield',
        who: { kind: 'target_player' },
        raw: 'the player puts it onto the battlefield',
        sequence: 'then',
      }],
      ...(otherwise ? { elseSteps: [otherwise] } : {}),
      raw: stepRaw(dump),
      ...sequenceOf(dump),
    } as OracleEffectStep],
  };
}

function rewriteDumpRaw(step: OracleEffectStep, raw: string): OracleEffectStep[] | null {
  if (/^its controller manifests dread$/i.test(raw)) {
    return [{
      kind: 'manifest_dread',
      who: { kind: 'raw', text: 'its controller' },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }

  if (/^its controller adds an additional two mana in any combination of colors$/i.test(raw)) {
    return [{
      kind: 'add_mana',
      who: { kind: 'raw', text: 'its controller' },
      mana: '{W}{U}{B}{R}{G}',
      amount: { kind: 'number', value: 2 },
      manaOptions: ['{W}', '{U}', '{B}', '{R}', '{G}'],
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }

  if (/^its owner puts it on their choice of the top or bottom of their library$/i.test(raw)) {
    return [{
      kind: 'move_zone',
      what: { kind: 'raw', text: 'it' },
      to: 'library',
      toRaw: "top or bottom of its owner's library",
      who: { kind: 'raw', text: 'its owner' },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }

  if (/^target opponent chooses a creature they control$/i.test(raw)) {
    return [{
      kind: 'targeted_player_action',
      who: { kind: 'target_opponent' },
      action: 'choose_permanents',
      amount: { kind: 'number', value: 1 },
      zone: 'battlefield',
      filterRaw: 'creature they control',
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }

  if (/^put those counters on up to one target creature$/i.test(raw)) {
    return [{
      kind: 'move_counters',
      from: { kind: 'raw', text: 'it' },
      to: { kind: 'raw', text: 'up to one target creature' },
      amount: { kind: 'all' },
      optional: true,
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }

  if (/^if you cast a spell this way, you may spend mana as though it were mana of any color to cast it$/i.test(raw)) {
    return [{
      kind: 'grant_static_ability',
      target: { kind: 'raw', text: 'spells you cast this way' },
      duration: 'static',
      effectText: ['you may spend mana as though it were mana of any color to cast it'],
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }

  if (/^if you don't, it enters tapped$/i.test(raw)) {
    return [{
      kind: 'grant_static_ability',
      target: { kind: 'raw', text: 'this permanent' },
      duration: 'static',
      effectText: ["enters tapped if you don't pay"],
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }

  return null;
}

function rewriteOneStep(step: OracleEffectStep, abilityText: string): OracleEffectStep {
  if (step.kind === 'choose_mode') {
    const modes = ((step as { modes?: readonly { steps?: readonly OracleEffectStep[] }[] }).modes || []).map((mode) => ({
      ...mode,
      steps: rewriteRemainingLiveResidualSteps(mode.steps || [], abilityText),
    }));
    return { ...(step as object), modes } as unknown as OracleEffectStep;
  }
  if (step.kind === 'conditional') {
    const inner = rewriteRemainingLiveResidualSteps((step as { steps?: readonly OracleEffectStep[] }).steps || [], abilityText);
    const elseSteps = (step as { elseSteps?: readonly OracleEffectStep[] }).elseSteps;
    return {
      ...(step as object),
      steps: inner,
      ...(elseSteps ? { elseSteps: rewriteRemainingLiveResidualSteps(elseSteps, abilityText) } : {}),
    } as OracleEffectStep;
  }
  return step;
}

export function rewriteRemainingLiveResidualSteps(
  steps: readonly OracleEffectStep[],
  abilityText = '',
): readonly OracleEffectStep[] {
  if (!Array.isArray(steps) || steps.length === 0) return steps;
  const folded = foldOpponentChoosesOne(steps, abilityText);
  const source = folded || steps;
  const out: OracleEffectStep[] = [];
  let changed = Boolean(folded);

  for (let index = 0; index < source.length; index += 1) {
    const current = rewriteOneStep(source[index]!, abilityText);
    if (current !== source[index]) changed = true;

    const tokenMerged = mergeTokenFollowup(out[out.length - 1], current);
    if (tokenMerged) {
      out[out.length - 1] = tokenMerged;
      changed = true;
      continue;
    }

    if (
      isManifestDreadReminderDump(current)
      && out.some((step) => step.kind === 'manifest_dread')
    ) {
      changed = true;
      continue;
    }
    if (isCopyBecomesTokenReminder(current, abilityText) || isDevourCountersReminder(current, abilityText)) {
      changed = true;
      continue;
    }

    const landPut = rewriteLandPutDump(out[out.length - 1], current, source[index + 1]);
    if (landPut) {
      out.push(...landPut.steps);
      if (landPut.consumedNext) index += 1;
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
  return changed ? out : steps;
}

function mergeChosenCreatureFollowupAbilities<T extends { readonly steps?: readonly OracleEffectStep[] }>(
  abilities: readonly T[],
): T[] {
  const out: T[] = [];
  let changed = false;
  for (const ability of abilities) {
    const previous = out[out.length - 1];
    const previousSteps = previous?.steps || [];
    const lastPrevious = previousSteps[previousSteps.length - 1];
    const steps = ability.steps || [];
    const followup = steps.length === 1 ? steps[0] : undefined;
    if (
      lastPrevious?.kind === 'targeted_player_action'
      && (lastPrevious as { action?: string }).action === 'choose_permanents'
      && followup
      && (followup.kind === 'destroy' || followup.kind === 'gain_control')
      && /\bthat creature\b|\bit\b/i.test(stepRaw(followup))
    ) {
      out[out.length - 1] = {
        ...previous,
        steps: [...previousSteps, followup],
      } as T;
      changed = true;
      continue;
    }
    out.push(ability);
  }
  return changed ? out : [...abilities];
}

export function rewriteRemainingLiveResidualAbilities<T extends {
  readonly steps?: readonly OracleEffectStep[];
  readonly text?: unknown;
  readonly effectText?: unknown;
}>(
  abilities: readonly T[],
): T[] {
  const rewritten = abilities.map((ability) => {
    const steps = rewriteRemainingLiveResidualSteps(ability.steps || [], abilityTextOf(ability));
    return steps === ability.steps ? ability : { ...ability, steps: [...steps] };
  });
  return mergeChosenCreatureFollowupAbilities(rewritten);
}
