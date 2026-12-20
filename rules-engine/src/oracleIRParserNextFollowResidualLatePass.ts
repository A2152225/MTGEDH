/**
 * Origin parent: rules-engine/src/oracleIRParserParseOracleTextToIRLatePasses.ts
 * Cluster: rewrite leftover live residual dumps after the later-follow pass:
 *   graveyard this-turn returns, each-opponent leftovers, remainder library
 *   puts, otherwise mill/proliferate/tap, starting-life set, rad counters,
 *   Collision shuffle, Engulf bounce, and leftover static/reminder grants.
 * Public: rewriteNextFollowResidualAbilities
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
    entersTapped?: boolean;
    battlefieldController?: { kind: 'you' };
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
    ...(args.battlefieldController ? { battlefieldController: args.battlefieldController } : {}),
    raw: stepRaw(step),
    ...sequenceOf(step),
  } as OracleEffectStep;
}

function rewriteDumpRaw(step: OracleEffectStep, raw: string): OracleEffectStep[] | null {
  if (/^return to the battlefield all permanent cards in your graveyard that were put there from the battlefield this turn$/i.test(raw)) {
    return [moveZoneStep(step, {
      what: 'all permanent cards from your graveyard that were put there from the battlefield this turn',
      to: 'battlefield',
      toRaw: 'the battlefield',
      who: { kind: 'you' },
    })];
  }
  if (/^put onto the battlefield under your control all creature cards in all graveyards that were put there from the battlefield this turn$/i.test(raw)
    || /^put onto the battlefield under your control all creature cards in all graveyards that were put there from anywhere this turn$/i.test(raw)) {
    return [moveZoneStep(step, {
      what: /from anywhere this turn$/i.test(raw)
        ? 'all creature cards in all graveyards that were put there from anywhere this turn'
        : 'all creature cards in all graveyards that were put there from the battlefield this turn',
      to: 'battlefield',
      toRaw: 'the battlefield under your control',
      battlefieldController: { kind: 'you' },
    })];
  }
  if (/^put onto the battlefield under your control all creature cards in your opponents' graveyards that were put there from the battlefield this turn$/i.test(raw)) {
    return [moveZoneStep(step, {
      what: "all creature cards from each opponent's graveyard that were put there from the battlefield this turn",
      to: 'battlefield',
      toRaw: 'the battlefield under your control',
      battlefieldController: { kind: 'you' },
    })];
  }
  if (/^return to the battlefield target creature card in your graveyard that was put there from the battlefield this turn$/i.test(raw)) {
    return [moveZoneStep(step, {
      what: 'target creature card in your graveyard that was put there from the battlefield this turn',
      to: 'battlefield',
      toRaw: 'the battlefield',
      who: { kind: 'you' },
    })];
  }
  if (/^return to the battlefield tapped all artifact, creature, enchantment, and land cards in your graveyard that were put there from the battlefield this turn$/i.test(raw)) {
    return [moveZoneStep(step, {
      what: 'all artifact, creature, enchantment, and land cards from your graveyard that were put there from the battlefield this turn',
      to: 'battlefield',
      toRaw: 'the battlefield tapped',
      who: { kind: 'you' },
      entersTapped: true,
    })];
  }
  if (/^return to your hand all cards in your graveyard that you cycled or discarded this turn$/i.test(raw)) {
    return [moveZoneStep(step, {
      what: 'all cards from your graveyard that you discarded this turn',
      to: 'hand',
      toRaw: 'your hand',
      who: { kind: 'you' },
    })];
  }
  if (/^return to your hand target artifact card in your graveyard with lesser mana value$/i.test(raw)) {
    return [moveZoneStep(step, {
      what: 'target artifact card in your graveyard with lesser mana value',
      to: 'hand',
      toRaw: 'your hand',
      who: { kind: 'you' },
    })];
  }
  if (/^return to your hand the creature card in your graveyard with the greatest power$/i.test(raw)) {
    return [moveZoneStep(step, {
      what: 'the creature card in your graveyard with the greatest power',
      to: 'hand',
      toRaw: 'your hand',
      who: { kind: 'you' },
    })];
  }
  if (/^return to their owners' hands all creatures with toughness less than or equal to the number of islands you control$/i.test(raw)) {
    return [moveZoneStep(step, {
      what: 'all creatures with toughness less than or equal to the number of Islands you control',
      to: 'hand',
      toRaw: "their owners' hands",
    })];
  }
  if (/^put up to four target cards from your graveyard on the bottom of your library in any order$/i.test(raw)) {
    return [moveZoneStep(step, {
      what: 'up to four target cards from your graveyard',
      to: 'library',
      toRaw: 'the bottom of your library',
      who: { kind: 'you' },
      libraryPlacement: 'bottom',
    })];
  }
  if (/^put each other card exiled this way on the bottom of your library in a random order$/i.test(raw)
    || /^otherwise, put the rest on the bottom of your library in a random order$/i.test(raw)) {
    return [{
      kind: 'put_on_bottom',
      who: { kind: 'you' },
      what: { kind: 'raw', text: 'the rest of the cards' },
      order: 'random',
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^put one of those cards on top of your library and the rest on the bottom of your library in any order$/i.test(raw)
    || /^put up to one of them on top of your library and the rest on the bottom in a random order$/i.test(raw)) {
    return [
      moveZoneStep(step, {
        what: 'one of those cards',
        to: 'library',
        toRaw: 'the top of your library',
        who: { kind: 'you' },
        libraryPlacement: 'top',
      }),
      {
        kind: 'put_on_bottom',
        who: { kind: 'you' },
        what: { kind: 'raw', text: 'the rest of the cards' },
        order: /random order$/i.test(raw) ? 'random' : 'any',
        raw: 'put the rest of the cards on the bottom of your library',
        sequence: 'then',
      } as OracleEffectStep,
    ];
  }
  if (/^each opponent exiles the top x cards of their library, where x is the number of differently named lands you control$/i.test(raw)) {
    return [{
      kind: 'exile_top',
      who: { kind: 'each_opponent' },
      amount: { kind: 'reference_amount', raw: 'the number of differently named lands you control' },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^each opponent loses all counters$/i.test(raw)) {
    return [{
      kind: 'targeted_player_action',
      who: { kind: 'each_opponent' },
      action: 'lose_all_counters',
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^each player this creature attacked this turn loses the game$/i.test(raw)) {
    return [{
      kind: 'lose_game',
      who: { kind: 'raw', text: 'each player this creature attacked this turn' },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^each opponent gets a number of rad counters equal to its power$/i.test(raw)) {
    return [{
      kind: 'add_player_counter',
      who: { kind: 'each_opponent' },
      counter: 'rad',
      amount: { kind: 'object_stat', subject: 'this_creature', stat: 'power' },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^each player who controls a creature with power 4 or greater draws a card$/i.test(raw)
    || /^each player who controls a multicolored creature draws a card$/i.test(raw)
    || /^each player who controls a permanent named bonder's ornament draws a card$/i.test(raw)) {
    const who = /^each player who controls a creature with power 4 or greater/i.test(raw)
      ? 'each player who controls a creature with power 4 or greater'
      : /^each player who controls a multicolored creature/i.test(raw)
        ? 'each player who controls a multicolored creature'
        : "each player who controls a permanent named Bonder's Ornament";
    return [{
      kind: 'draw',
      who: { kind: 'raw', text: who },
      amount: { kind: 'number', value: 1 },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^each player shuffles all creatures they own into their library$/i.test(raw)) {
    return [moveZoneStep(step, {
      what: 'all creatures they own',
      to: 'library',
      toRaw: 'their library',
      who: { kind: 'each_player' },
    })];
  }
  if (/^otherwise, mill two cards$/i.test(raw)) {
    return [{
      kind: 'mill',
      who: { kind: 'you' },
      amount: { kind: 'number', value: 2 },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^otherwise, proliferate$/i.test(raw)) {
    return [{
      kind: 'proliferate',
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^otherwise, tap it$/i.test(raw)) {
    return [{
      kind: 'tap_or_untap',
      target: { kind: 'raw', text: 'it' },
      mode: 'tap',
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^it becomes equal to your starting life total$/i.test(raw)) {
    return [{
      kind: 'set_life',
      who: { kind: 'you' },
      amount: { kind: 'reference_amount', raw: 'your starting life total' },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^it enters tapped and attacking that player$/i.test(raw)) {
    return [staticGrant(step, 'creatures you control', 'enters tapped and attacking')];
  }
  if (/^it has flying and is an angel in addition to its other types$/i.test(raw)) {
    return [staticGrant(step, 'it', 'flying and is an Angel in addition to its other types')];
  }
  if (/^it loses all abilities for as long as this permanent remains on the battlefield$/i.test(raw)) {
    return [staticGrant(step, 'it', 'loses all abilities')];
  }
  if (/^it can attack and \{t\} as soon as it comes under your control$/i.test(raw)) {
    return [];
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

export function rewriteNextFollowResidualAbilities<T extends {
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
