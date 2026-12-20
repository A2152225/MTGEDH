/**
 * Origin parent: rules-engine/src/oracleIRParserParseOracleTextToIRLatePasses.ts
 * Cluster: rewrite leftover live residual dumps after the next-follow pass:
 *   put-those-counters, twice-that-many counters, otherwise remove counters,
 *   Parallax returns, Pyrrhic Revival, Storrev, Trial of a Time Lord,
 *   Noetic/Profaner bounces, Bolas lose-game, Yuna/Lightstall statics,
 *   Ghost Vacuum / Storm of Souls types, and leftover mana unknowns.
 * Public: rewriteFollowNextResidualAbilities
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

function staticGrant(
  step: OracleEffectStep,
  target: string,
  raw: string,
  duration: 'static' | 'this_turn' = 'static',
): OracleEffectStep {
  return {
    kind: 'grant_static_ability',
    target: { kind: 'raw', text: target },
    effectText: [raw],
    duration,
    raw: stepRaw(step),
    ...sequenceOf(step),
  } as OracleEffectStep;
}

function moveZoneStep(
  step: OracleEffectStep,
  args: {
    what: string;
    to: 'battlefield' | 'hand' | 'library';
    toRaw: string;
    who?: { kind: 'you' | 'each_player' };
    libraryPlacement?: 'top' | 'bottom';
    withCounters?: Record<string, number>;
    battlefieldController?: { kind: 'you' | 'owner_of_moved_cards' };
  },
): OracleEffectStep {
  return {
    kind: 'move_zone',
    what: { kind: 'raw', text: args.what },
    to: args.to,
    toRaw: args.toRaw,
    ...(args.who ? { who: args.who } : {}),
    ...(args.libraryPlacement ? { libraryPlacement: args.libraryPlacement } : {}),
    ...(args.withCounters ? { withCounters: args.withCounters } : {}),
    ...(args.battlefieldController ? { battlefieldController: args.battlefieldController } : {}),
    raw: stepRaw(step),
    ...sequenceOf(step),
  } as OracleEffectStep;
}

function moveCountersStep(
  step: OracleEffectStep,
  to: string,
  optional = false,
): OracleEffectStep {
  return {
    kind: 'move_counters',
    from: { kind: 'raw', text: 'it' },
    to: { kind: 'raw', text: to },
    amount: { kind: 'all' },
    ...(optional ? { optional: true } : {}),
    raw: stepRaw(step),
    ...sequenceOf(step),
  } as OracleEffectStep;
}

function rewriteDumpRaw(step: OracleEffectStep, raw: string): OracleEffectStep[] | null {
  if (/^put those counters on this permanent$/i.test(raw)) {
    return [moveCountersStep(step, 'this permanent')];
  }
  if (/^put those counters on target creature you control$/i.test(raw)) {
    return [moveCountersStep(step, 'target creature you control')];
  }
  if (/^put those counters on target permanent you control$/i.test(raw)) {
    return [moveCountersStep(step, 'target permanent you control')];
  }
  if (/^put those counters on up to one target artifact or creature you control$/i.test(raw)) {
    return [moveCountersStep(step, 'up to one target artifact or creature you control', true)];
  }
  if (/^put twice that many \+1\/\+1 counters on this creature$/i.test(raw)) {
    return [{
      kind: 'add_counter',
      target: { kind: 'raw', text: 'this creature' },
      counter: '+1/+1',
      amount: { kind: 'reference_amount', raw: 'twice that many' },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^put twice that many charge counters on that artifact$/i.test(raw)) {
    return [{
      kind: 'add_counter',
      target: { kind: 'raw', text: 'that artifact' },
      counter: 'charge',
      amount: { kind: 'reference_amount', raw: 'twice that many' },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^put twice that many of each of those kinds of counters on that creature$/i.test(raw)) {
    return [staticGrant(step, 'creatures you control', raw)];
  }
  if (/^otherwise, remove a \+1\/\+1 counter from it$/i.test(raw)) {
    return [{
      kind: 'remove_counter',
      target: { kind: 'raw', text: 'it' },
      counter: '+1/+1',
      amount: { kind: 'number', value: 1 },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^otherwise, remove all but one \+1\/\+1 counter from it$/i.test(raw)) {
    return [{
      kind: 'remove_counter',
      target: { kind: 'raw', text: 'it' },
      counter: '+1/+1',
      amount: { kind: 'all' },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^each player returns to the battlefield all cards they own exiled with it$/i.test(raw)) {
    return [moveZoneStep(step, {
      what: 'all cards exiled with it',
      to: 'battlefield',
      toRaw: 'the battlefield',
      who: { kind: 'each_player' },
      battlefieldController: { kind: 'owner_of_moved_cards' },
    })];
  }
  if (/^each player returns to their hand all cards they own exiled with it$/i.test(raw)) {
    return [moveZoneStep(step, {
      what: 'all cards exiled with it',
      to: 'hand',
      toRaw: "their hand",
      who: { kind: 'each_player' },
    })];
  }
  if (/^each player returns each creature card from their graveyard to the battlefield with an additional -1\/-1 counter on it$/i.test(raw)) {
    return [moveZoneStep(step, {
      what: "all creature cards from each player's graveyard",
      to: 'battlefield',
      toRaw: 'the battlefield',
      who: { kind: 'each_player' },
      withCounters: { '-1/-1': 1 },
    })];
  }
  if (/^return to your hand target creature or planeswalker card in your graveyard that wasn't put there this combat$/i.test(raw)) {
    return [moveZoneStep(step, {
      what: 'target creature or planeswalker card from your graveyard',
      to: 'hand',
      toRaw: 'your hand',
      who: { kind: 'you' },
    })];
  }
  if (/^the owner of each card exiled with this saga puts that card on the bottom of their library$/i.test(raw)) {
    return [moveZoneStep(step, {
      what: 'all cards exiled with it',
      to: 'library',
      toRaw: "their library",
      libraryPlacement: 'bottom',
    })];
  }
  if (/^return to its owner's hand each creature that player controls with power greater than the number of cards in their hand$/i.test(raw)) {
    return [moveZoneStep(step, {
      what: "each creature that player controls with power greater than the number of cards in their hand",
      to: 'hand',
      toRaw: "its owner's hand",
    })];
  }
  if (/^return to their owners' hands all creatures your opponents control with toughness less than the exploited creature's toughness$/i.test(raw)) {
    return [moveZoneStep(step, {
      what: "all creatures your opponents control with toughness less than the exploited creature's toughness",
      to: 'hand',
      toRaw: "their owners' hands",
    })];
  }
  if (/^each opponent who doesn't control a legendary creature or planeswalker loses the game$/i.test(raw)) {
    return [{
      kind: 'lose_game',
      who: { kind: 'raw', text: "each opponent who doesn't control a legendary creature or planeswalker" },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^during your turn, this permanent and enchantment creatures you control have trample, lifelink, and ward \{2\}$/i.test(raw)) {
    return [staticGrant(step, 'this permanent and enchantment creatures you control', raw)];
  }
  if (/^each land played this way enters tapped$/i.test(raw)) {
    return [staticGrant(step, 'lands played this way', raw)];
  }
  if (/^each of them is a 1\/1 spirit in addition to its other types$/i.test(raw)
    || /^each of them is a 1\/1 spirit with flying in addition to its other types$/i.test(raw)) {
    return [{
      kind: 'add_types',
      target: { kind: 'raw', text: 'each of them' },
      addTypes: /flying/i.test(raw) ? ['1/1', 'Spirit', 'flying'] : ['1/1', 'Spirit'],
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^add one mana of that color for each charge counter on this permanent$/i.test(raw)) {
    return [{
      kind: 'add_mana',
      who: { kind: 'you' },
      mana: '{W}',
      amount: { kind: 'reference_amount', raw: 'the number of charge counters on this artifact' },
      manaOptions: ['W', 'U', 'B', 'R', 'G'],
      requiresChosenMana: true,
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^add one mana of this artifact's last noted type$/i.test(raw)) {
    return [{
      kind: 'add_mana',
      who: { kind: 'you' },
      mana: '{C}',
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^each of its controller's opponents draws a card and gains 2 life$/i.test(raw)) {
    return [
      {
        kind: 'draw',
        who: { kind: 'raw', text: "each of its controller's opponents" },
        amount: { kind: 'number', value: 1 },
        raw: "each of its controller's opponents draws a card",
        ...sequenceOf(step),
      } as OracleEffectStep,
      {
        kind: 'gain_life',
        who: { kind: 'raw', text: "each of its controller's opponents" },
        amount: { kind: 'number', value: 2 },
        raw: "each of its controller's opponents gains 2 life",
        sequence: 'then',
      } as OracleEffectStep,
    ];
  }
  if (/^each player returns a creature they control to its owner's hand$/i.test(raw)) {
    return [moveZoneStep(step, {
      what: 'a creature they control',
      to: 'hand',
      toRaw: "its owner's hand",
      who: { kind: 'each_player' },
    })];
  }
  if (/^each player returns up to two cards from their graveyard to their hand$/i.test(raw)) {
    return [moveZoneStep(step, {
      what: "up to two cards from each player's graveyard",
      to: 'hand',
      toRaw: 'their hand',
      who: { kind: 'each_player' },
    })];
  }
  if (/^during your next untap step, as you untap your permanents, return this land to its owner's hand$/i.test(raw)) {
    return [moveZoneStep(step, {
      what: 'this land',
      to: 'hand',
      toRaw: "its owner's hand",
      who: { kind: 'you' },
    })];
  }
  if (/^put a counter of that kind on this creature$/i.test(raw)
    || /^put a counter of that kind on target permanent you control if it doesn't have a counter of that kind on it$/i.test(raw)
    || /^put a counter of that kind on each other creature you control$/i.test(raw)
    || /^put another counter of that kind on it$/i.test(raw)
    || /^put an additional counter of that kind on that permanent$/i.test(raw)) {
    return [{
      kind: 'add_counter',
      target: { kind: 'raw', text: /this creature/i.test(raw) ? 'this creature' : /each other creature/i.test(raw) ? 'each other creature you control' : 'it' },
      counter: 'counter of that kind',
      amount: { kind: 'number', value: 1 },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  return null;
}

function rewriteSteps(steps: readonly OracleEffectStep[]): OracleEffectStep[] {
  const out: OracleEffectStep[] = [];
  let changed = false;
  for (const original of steps) {
    let current = original;
    if (current.kind === 'conditional') {
      const inner = rewriteSteps((current as { steps?: readonly OracleEffectStep[] }).steps || []);
      const elseSteps = Array.isArray((current as { elseSteps?: readonly OracleEffectStep[] }).elseSteps)
        ? rewriteSteps((current as { elseSteps?: readonly OracleEffectStep[] }).elseSteps || [])
        : undefined;
      if (inner !== (current as { steps?: readonly OracleEffectStep[] }).steps
        || (elseSteps && elseSteps !== (current as { elseSteps?: readonly OracleEffectStep[] }).elseSteps)) {
        current = {
          ...(current as object),
          steps: inner,
          ...(elseSteps ? { elseSteps } : {}),
        } as unknown as OracleEffectStep;
        changed = true;
      }
    }

    if (isResidualDump(current) || current.kind === 'unknown') {
      const rewritten = rewriteDumpRaw(current, stepRaw(current));
      if (rewritten) {
        out.push(...rewritten);
        changed = true;
        continue;
      }
    }
    out.push(current);
  }
  return changed ? out : (steps as OracleEffectStep[]);
}

export function rewriteFollowNextResidualAbilities<T extends {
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
