/**
 * Origin parent: rules-engine/src/oracleIRParserParseOracleTextToIRLatePasses.ts
 * Cluster: rewrite leftover live residual dumps for filtered static prevention,
 *   during-your-turn anthems, Allure opponent exile, Precursor Golem copies,
 *   named graveyard/hand/library searches, Worldpurge mana empty, Bane's
 *   Contingency counter+scry, and leftover unknown action/reminder fragments.
 * Public: rewriteFollowLiveResidualAbilities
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

const PREVENTION_STATIC_RE =
  /^(?:if a (?:black|blue|green|red|white) source would deal damage to you, prevent 2 of that damage|if an artifact would deal damage to you, prevent 1 of that damage|if a creature would deal damage to you, prevent 1 of that damage|if a source would deal damage to you, prevent 1 of that damage|if a source an opponent controls would deal damage to you or a permanent you control, prevent 1 of that damage|if a source would deal damage to you or a creature you control, prevent [12] of that damage|if a source would deal damage to a Cleric creature you control, prevent 1 of that damage|if a source would deal damage to a planeswalker you control, prevent 1 of that damage|if a source would deal damage to equipped creature, prevent 2 of that damage|if a spell would deal damage to a permanent or player, prevent 1 damage that spell would deal to that permanent or player|if a source would deal damage to you or a permanent you control, prevent half that damage, rounded up|during your turn, prevent all damage that would be dealt to (?:you|this creature|this permanent))$/i;

const DURING_TURN_STATIC_RE =
  /^(?:during your turn, (?:creatures you control get [+-]\d+\/[+-]\d+|other creatures you control get [+-]\d+\/[+-]\d+|attacking creatures get [+-]\d+\/[+-]\d+|creature tokens you control get [+-]\d+\/[+-]\d+|this creature has base power and toughness \d+\/\d+|this permanent is a .+)|during turns other than yours, (?:creatures you control get [+-]\d+\/[+-]\d+|this artifact is a .+|this Vehicle is an artifact creature))$/i;

function rewriteDumpRaw(step: OracleEffectStep, raw: string): OracleEffectStep[] | null {
  if (PREVENTION_STATIC_RE.test(raw) || DURING_TURN_STATIC_RE.test(raw)) {
    return [staticGrant(step, 'you', raw)];
  }
  if (/^during target opponent's next turn, creatures that player controls attack this permanent if able$/i.test(raw)
    || /^during target player's next turn, creatures that player controls attack you if able$/i.test(raw)
    || /^during that player's next untap step, creatures they control don't untap$/i.test(raw)) {
    return [staticGrant(step, 'that player', raw)];
  }
  if (/^an opponent exiles a nonland card from among them$/i.test(raw)) {
    return [{
      kind: 'look_choose_from_top',
      who: { kind: 'you' },
      chooser: { kind: 'target_opponent' },
      amount: { kind: 'number', value: 6 },
      selectorText: 'nonland',
      destination: 'exile',
      nonMatchRest: 'hand',
      restOrder: 'any',
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^counter that spell, scry 2$/i.test(raw)) {
    return [
      {
        kind: 'counter_spell',
        target: { kind: 'raw', text: 'that spell' },
        raw: 'counter that spell',
        ...sequenceOf(step),
      } as OracleEffectStep,
      {
        kind: 'scry',
        who: { kind: 'you' },
        amount: { kind: 'number', value: 2 },
        raw: 'scry 2',
        sequence: 'then',
      } as OracleEffectStep,
    ];
  }
  if (/^each copy targets a different one of those golems$/i.test(raw)) {
    return null;
  }
  {
    const named = raw.match(
      /^search your graveyard, hand, and(?:\/or)? library for a card named (.+) and put it onto the battlefield$/i,
    );
    if (named) {
      return [{
        kind: 'search_named_card_from_zones',
        who: { kind: 'you' },
        cardName: String(named[1] || '').trim(),
        zones: ['graveyard', 'hand', 'library'],
        destination: 'battlefield',
        raw: stepRaw(step),
        ...sequenceOf(step),
      } as OracleEffectStep];
    }
  }
  if (/^each player loses all unspent mana$/i.test(raw)) {
    return [{
      kind: 'lose_unspent_mana',
      who: { kind: 'each_player' },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  {
    const pump = raw.match(
      /^target creature(?: you control)? that's attacking alone gets ([+-]\d+)\/([+-]\d+) until end of turn$/i,
    );
    if (pump) {
      return [{
        kind: 'modify_pt',
        target: { kind: 'raw', text: raw.replace(/ gets .+$/i, '') },
        power: Number(pump[1]),
        toughness: Number(pump[2]),
        duration: 'end_of_turn',
        raw: stepRaw(step),
        ...sequenceOf(step),
      } as OracleEffectStep];
    }
  }
  if (/^tap two other target creatures$/i.test(raw)) {
    return [{
      kind: 'tap_or_untap',
      target: { kind: 'raw', text: 'two other target creatures' },
      mode: 'tap',
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^tap him$/i.test(raw)) {
    return [{
      kind: 'tap_or_untap',
      target: { kind: 'raw', text: 'this permanent' },
      mode: 'tap',
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^scry 3 at the beginning of your first upkeep$/i.test(raw)) {
    return [staticGrant(step, 'you', raw)];
  }
  if (/^you put that card into your hand$/i.test(raw)) {
    return [{
      kind: 'move_zone',
      what: { kind: 'raw', text: 'that card' },
      to: 'hand',
      toRaw: 'your hand',
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^that many \d+\/\d+ .+ tokens(?: with .*)? are created$/i.test(raw)
    || /^storied \(if you control three or more artifacts, legendaries, and\/or sagas,/i.test(raw)
    || /^beam me up \{/i.test(raw)) {
    return [];
  }
  if (/^this permanent's toughness is equal to /i.test(raw)
    || /^this permanent's base power and toughness become /i.test(raw)
    || /^that mana becomes /i.test(raw)
    || /^that many (?:plus one |twice that many )?/i.test(raw)) {
    return [staticGrant(step, 'this permanent', raw)];
  }
  return null;
}

function rewriteCopyGrant(step: OracleEffectStep): OracleEffectStep | null {
  if (step.kind !== 'grant_static_ability') return null;
  const raw = stepRaw(step);
  if (!/^that player copies that spell for each other Golem that spell could target$/i.test(raw)) {
    return null;
  }
  return {
    kind: 'copy_spell',
    subject: 'target_spell',
    copies: { kind: 'reference_amount', raw: 'for each other Golem that spell could target' },
    who: { kind: 'controller_of_referenced_object' },
    raw,
  } as OracleEffectStep;
}

function foldGolemCopyRetarget(
  previous: OracleEffectStep | undefined,
  dump: OracleEffectStep,
): OracleEffectStep | null {
  if (!previous || !isResidualDump(dump)) return null;
  if (!/^each copy targets a different one of those golems$/i.test(stepRaw(dump))) return null;
  if (previous.kind !== 'copy_spell') return null;
  return {
    ...(previous as object),
    allowNewTargets: true,
    raw: `${stepRaw(previous)} ${stepRaw(dump)}`.trim(),
  } as OracleEffectStep;
}

function dropRestIntoHandGrant(step: OracleEffectStep, previous: OracleEffectStep | undefined): boolean {
  if (step.kind !== 'grant_static_ability') return false;
  if (!/^then you put the rest into your hand$/i.test(stepRaw(step))) return false;
  return previous?.kind === 'look_choose_from_top'
    && String((previous as { nonMatchRest?: string }).nonMatchRest || '') === 'hand';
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

    const copied = rewriteCopyGrant(current);
    if (copied) {
      current = copied;
      changed = true;
    }

    const folded = foldGolemCopyRetarget(out[out.length - 1], current);
    if (folded) {
      out[out.length - 1] = folded;
      changed = true;
      continue;
    }

    if (dropRestIntoHandGrant(current, out[out.length - 1])) {
      changed = true;
      continue;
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

export function rewriteFollowLiveResidualAbilities<T extends {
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
