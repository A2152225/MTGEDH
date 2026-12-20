/**
 * Origin parent: rules-engine/src/oracleIRParserParseOracleTextToIRLatePasses.ts
 * Cluster: rewrite leftover live residual dumps after the follow-next pass:
 *   token P/T riders, library-top puts, each-player library leftovers,
 *   hand-difference draws, Ever After types, Zack Fair counters, and leftover
 *   static/replacement grants.
 * Public: rewriteAfterFollowNextResidualAbilities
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
    to: 'battlefield' | 'hand' | 'library' | 'exile';
    toRaw: string;
    who?: { kind: 'you' | 'each_player' | 'target_player' };
    libraryPlacement?: 'top' | 'bottom';
    entersTapped?: boolean;
  },
): OracleEffectStep {
  return {
    kind: 'move_zone',
    what: { kind: 'raw', text: args.what },
    to: args.to,
    toRaw: args.toRaw,
    ...(args.who ? { who: args.who } : {}),
    ...(args.libraryPlacement ? { libraryPlacement: args.libraryPlacement } : {}),
    ...(args.entersTapped ? { entersTapped: true } : {}),
    raw: stepRaw(step),
    ...sequenceOf(step),
  } as OracleEffectStep;
}

function isTokenPtDump(raw: string): boolean {
  return /^its power is equal to (?:that card's|that creature's|this creature's) power and its toughness is equal to (?:that card's|that creature's|this creature's) toughness$/i.test(raw);
}

function rewriteDumpRaw(step: OracleEffectStep, raw: string): OracleEffectStep[] | null {
  if (/^put them on top of that player's library in any order$/i.test(raw)) {
    return [moveZoneStep(step, {
      what: "two cards from target player's hand",
      to: 'library',
      toRaw: "the top of that player's library",
      who: { kind: 'target_player' },
      libraryPlacement: 'top',
    })];
  }
  if (/^put the rest on top of their library in any order$/i.test(raw)) {
    return [moveZoneStep(step, {
      what: 'the rest of the revealed cards',
      to: 'library',
      toRaw: 'the top of their library',
      libraryPlacement: 'top',
    })];
  }
  if (/^put any number of them on the bottom of that library in any order and the rest on top of the library in any order$/i.test(raw)) {
    return [moveZoneStep(step, {
      what: 'any number of them on the bottom and the rest on top',
      to: 'library',
      toRaw: 'that library',
      who: { kind: 'target_player' },
    })];
  }
  if (/^put any number of target artifact cards from target player's graveyard on top of their library in any order$/i.test(raw)) {
    return [moveZoneStep(step, {
      what: "any number of target artifact cards from target player's graveyard",
      to: 'library',
      toRaw: 'the top of their library',
      who: { kind: 'target_player' },
      libraryPlacement: 'top',
    })];
  }
  if (/^each player puts a card from their hand on top of their library$/i.test(raw)) {
    return [moveZoneStep(step, {
      what: "a card from each player's hand",
      to: 'library',
      toRaw: 'the top of their library',
      who: { kind: 'each_player' },
      libraryPlacement: 'top',
    })];
  }
  if (/^each player with fewer cards in hand than the player with the most cards in hand draws cards equal to the difference$/i.test(raw)) {
    return [{
      kind: 'draw',
      who: { kind: 'each_player' },
      amount: { kind: 'reference_amount', raw: 'cards equal to the difference between their hand size and the player with the most cards in hand' },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^each player who sacrificed a creature this way draws two cards$/i.test(raw)) {
    return [{
      kind: 'draw',
      who: { kind: 'raw', text: 'each player who sacrificed a creature this way' },
      amount: { kind: 'number', value: 2 },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^each player who discarded a card this way draws a card$/i.test(raw)) {
    return [{
      kind: 'draw',
      who: { kind: 'raw', text: 'each player who discarded a card this way' },
      amount: { kind: 'number', value: 1 },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^each player reveals the top five cards of their library, puts all land cards revealed this way onto the battlefield tapped, and exiles the rest$/i.test(raw)) {
    return [{
      kind: 'reveal_top',
      who: { kind: 'each_player' },
      amount: { kind: 'number', value: 5 },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^each player exiles all but the bottom six cards of their library face down$/i.test(raw)) {
    return [{
      kind: 'exile',
      target: { kind: 'raw', text: 'all but the bottom six cards of their library' },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^each player turns face up all cards they own exiled with this artifact$/i.test(raw)) {
    return [{
      kind: 'turn_face_up',
      target: { kind: 'raw', text: 'all cards they own exiled with this artifact' },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^put this permanent's counters on that creature and attach an equipment that was attached to this permanent to that creature$/i.test(raw)) {
    return [
      {
        kind: 'move_counters',
        from: { kind: 'raw', text: 'this permanent' },
        to: { kind: 'raw', text: 'that creature' },
        amount: { kind: 'all' },
        raw: "Put this permanent's counters on that creature",
        ...sequenceOf(step),
      } as OracleEffectStep,
      {
        kind: 'attach',
        attachment: { kind: 'raw', text: 'an Equipment that was attached to this permanent' },
        to: { kind: 'raw', text: 'that creature' },
        raw: 'attach an Equipment that was attached to this permanent to that creature',
        sequence: 'then',
      } as OracleEffectStep,
    ];
  }
  if (/^it enters attached to that creature$/i.test(raw)) {
    return [{
      kind: 'attach',
      attachment: { kind: 'raw', text: 'this permanent' },
      to: { kind: 'raw', text: 'that creature' },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^its activated abilities can't be activated for as long as it remains tapped$/i.test(raw)) {
    return [{
      kind: 'cant_activate_abilities',
      target: { kind: 'raw', text: 'it' },
      duration: 'static',
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^it becomes a bird giant, and it loses defender$/i.test(raw)) {
    return [
      {
        kind: 'add_types',
        target: { kind: 'raw', text: 'this creature' },
        addTypes: ['Bird', 'Giant'],
        raw: 'it becomes a Bird Giant',
        ...sequenceOf(step),
      } as OracleEffectStep,
      staticGrant(step, 'this creature', 'it loses defender'),
    ];
  }
  if (/^it deals triple that damage$/i.test(raw)) {
    return [staticGrant(step, 'you', 'If a source you control would deal damage to a permanent or player, it deals triple that damage instead')];
  }
  if (/^it deals half that damage, rounded down, to that permanent or player$/i.test(raw)) {
    return [staticGrant(step, 'permanents and players', 'If a source would deal damage to a permanent or player, it deals half that damage, rounded down, to that permanent or player instead')];
  }
  if (/^it puts twice that many of those counters on that permanent$/i.test(raw)) {
    return [staticGrant(step, 'permanents you control', 'If an effect would put one or more counters on a permanent you control, it puts twice that many of those counters on that permanent instead')];
  }
  if (/^each token that would be created under an opponent's control this turn is created under your control instead$/i.test(raw)) {
    return [staticGrant(step, 'you', raw, 'this_turn')];
  }
  if (/^during your turn, as long as this permanent has one or more loyalty counters on him, he's a 3\/4 ninja creature and has hexproof$/i.test(raw)) {
    return [staticGrant(step, 'this permanent', raw)];
  }
  if (/^otherwise, prevent all damage that would be dealt by enchanted creature$/i.test(raw)) {
    return [staticGrant(step, 'enchanted creature', raw)];
  }
  if (/^otherwise, it enters with that many charge counters on it$/i.test(raw)) {
    return [staticGrant(step, 'the next artifact spell', raw, 'this_turn')];
  }
  return null;
}

function foldEverAfterTypes(steps: readonly OracleEffectStep[]): OracleEffectStep[] | null {
  const dumpIndex = steps.findIndex((step) =>
    isResidualDump(step)
    && /^each of those creatures is a black zombie in addition to its other colors and types$/i.test(stepRaw(step)),
  );
  if (dumpIndex <= 0) return null;
  const prev = steps[dumpIndex - 1];
  if (prev.kind !== 'move_zone' || (prev as { to?: string }).to !== 'battlefield') return null;
  const nextPrev = {
    ...(prev as object),
    battlefieldAddTypes: ['Zombie'],
    battlefieldAddColors: ['B'],
  } as unknown as OracleEffectStep;
  return [
    ...steps.slice(0, dumpIndex - 1),
    nextPrev,
    ...steps.slice(dumpIndex + 1),
  ];
}

function foldTokenPtIntoSteps(steps: readonly OracleEffectStep[], dumpRaw: string): OracleEffectStep[] | null {
  let changed = false;
  const next = steps.map((step) => {
    if (step.kind === 'conditional') {
      const inner = foldTokenPtIntoSteps((step as { steps?: readonly OracleEffectStep[] }).steps || [], dumpRaw);
      const elseSteps = Array.isArray((step as { elseSteps?: readonly OracleEffectStep[] }).elseSteps)
        ? foldTokenPtIntoSteps((step as { elseSteps?: readonly OracleEffectStep[] }).elseSteps || [], dumpRaw)
        : null;
      if (inner || elseSteps) {
        changed = true;
        return {
          ...(step as object),
          ...(inner ? { steps: inner } : {}),
          ...(elseSteps ? { elseSteps } : {}),
        } as OracleEffectStep;
      }
      return step;
    }
    if (step.kind !== 'create_token') return step;
    if (/its power is equal to /i.test(String((step as { raw?: unknown }).raw || ''))) return step;
    changed = true;
    return {
      ...(step as object),
      raw: `${stepRaw(step)}. ${dumpRaw}`,
    } as OracleEffectStep;
  });
  return changed ? next : null;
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
  const folded = foldEverAfterTypes(changed ? out : steps);
  if (folded) return folded;
  return changed ? out : (steps as OracleEffectStep[]);
}

function foldTokenPtAcrossAbilities<T extends { readonly steps?: readonly OracleEffectStep[] }>(
  abilities: readonly T[],
): T[] {
  let changed = false;
  const out = abilities.map((ability) => ({ ...ability, steps: [...(ability.steps || [])] }));
  for (let index = 1; index < out.length; index += 1) {
    const steps = out[index].steps || [];
    const dump = steps.find((step) => isResidualDump(step) && isTokenPtDump(stepRaw(step)));
    if (!dump) continue;
    const previous = out[index - 1];
    const foldedPrev = foldTokenPtIntoSteps(previous.steps || [], stepRaw(dump));
    if (!foldedPrev) continue;
    previous.steps = foldedPrev;
    out[index] = { ...out[index], steps: steps.filter((step) => step !== dump) };
    changed = true;
  }
  return changed ? out : [...abilities];
}

export function rewriteAfterFollowNextResidualAbilities<T extends {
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
  const folded = foldTokenPtAcrossAbilities(changed ? rewritten : abilities);
  if (folded !== (changed ? rewritten : abilities) && folded.some((ability, index) => ability !== (changed ? rewritten : abilities)[index])) {
    return folded;
  }
  return changed ? rewritten : [...abilities];
}
