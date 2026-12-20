/**
 * Origin parent: rules-engine/src/oracleIRParserParseOracleTextToIRLatePasses.ts
 * Cluster: rewrite leftover live residual dumps after the follow-live pass:
 *   trigger-doubler / prevent-all-but-1 / hand-size / type statics,
 *   mass blocks-this-turn, connive, named/typed zone search, library search,
 *   extra-turn damage-can't-be-prevented, leftover counters/tap/goad/exile.
 * Public: rewriteAfterFollowResidualAbilities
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

function rewriteDumpRaw(step: OracleEffectStep, raw: string): OracleEffectStep[] | null {
  if (/triggers an additional time$/i.test(raw) || /trigger an additional time$/i.test(raw)) {
    return [staticGrant(step, 'you', raw)];
  }
  if (/^if a source would deal damage to .+, prevent all but 1 of that damage$/i.test(raw)) {
    return [staticGrant(step, 'you', raw)];
  }
  if (/^each opponent's maximum hand size is reduced by /i.test(raw)) {
    return [staticGrant(step, 'each opponent', raw)];
  }
  if (/assigns combat damage equal to its toughness rather than its power$/i.test(raw)) {
    return [staticGrant(step, 'each creature', raw)];
  }
  if (/^each creature you control is the chosen type in addition to its other types$/i.test(raw)) {
    return [staticGrant(step, 'creatures you control', raw)];
  }
  if (/^each nonland permanent you control is all colors$/i.test(raw)) {
    return [staticGrant(step, 'nonland permanents you control', raw)];
  }
  if (/^each noncreature artifact is an artifact creature with power and toughness each equal to its mana value$/i.test(raw)) {
    return [staticGrant(step, 'noncreature artifacts', raw)];
  }
  if (/^each land with an everything counter on it is every land type/i.test(raw)
    || /^each nonland creature with an everything counter on it is every creature type/i.test(raw)) {
    return [staticGrant(step, 'this permanent', raw)];
  }
  if (/^twice that many \+1\/\+1 counters are put on it$/i.test(raw)
    || /^three times that many of those tokens are created$/i.test(raw)
    || /^that card is revealed and put on the bottom of that player's library$/i.test(raw)) {
    return [staticGrant(step, 'you', raw)];
  }
  if (/^this creature's base power becomes equal to target creature's power$/i.test(raw)) {
    return [staticGrant(step, 'this creature', raw)];
  }
  if (/^during that turn, damage can't be prevented$/i.test(raw)) {
    return [{
      kind: 'damage_cant_be_prevented',
      duration: 'this_turn',
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^each creature blocks this turn if able$/i.test(raw)) {
    return [{
      kind: 'grant_temporary_ability',
      target: { kind: 'raw', text: 'each creature' },
      duration: 'end_of_turn',
      effectText: ['blocks this turn if able'],
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^each creature your opponents control blocks this turn if able$/i.test(raw)) {
    return [{
      kind: 'grant_temporary_ability',
      target: { kind: 'raw', text: 'each creature your opponents control' },
      duration: 'end_of_turn',
      effectText: ['blocks this turn if able'],
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  {
    const connive = raw.match(/^each of x target creatures you control connive$/i);
    if (connive) {
      return [{
        kind: 'connive',
        target: { kind: 'raw', text: 'X target creatures you control' },
        amount: { kind: 'number', value: 1 },
        raw: stepRaw(step),
        ...sequenceOf(step),
      } as OracleEffectStep];
    }
  }
  if (/^it connives x, where x is the amount of damage it dealt to that player$/i.test(raw)) {
    return [{
      kind: 'connive',
      target: { kind: 'raw', text: 'it' },
      amount: { kind: 'reference_amount', raw: 'the amount of damage it dealt to that player' },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  {
    const named = raw.match(
      /^search your graveyard, hand, and(?:\/or)? library for a card named (.+?)(?:,)? put it onto the battlefield$/i,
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
  {
    const attached = raw.match(
      /^search your graveyard and(?:\/or)? library for a card named (.+) and put it onto the battlefield attached to target creature$/i,
    );
    if (attached) {
      return [
        {
          kind: 'search_named_card_from_zones',
          who: { kind: 'you' },
          cardName: String(attached[1] || '').trim(),
          zones: ['graveyard', 'library'],
          destination: 'battlefield',
          raw: stepRaw(step),
          ...sequenceOf(step),
        } as OracleEffectStep,
        {
          kind: 'attach',
          attachment: { kind: 'raw', text: 'that equipment' },
          to: { kind: 'raw', text: 'target creature' },
          raw: 'attach that equipment to target creature',
          sequence: 'then',
        } as OracleEffectStep,
      ];
    }
  }
  if (/^search your hand and(?:\/or)? library for a dragon card and put it onto the battlefield$/i.test(raw)) {
    return [{
      kind: 'search_named_card_from_zones',
      who: { kind: 'you' },
      cardType: 'Dragon',
      zones: ['hand', 'library'],
      destination: 'battlefield',
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^search your library for a card$/i.test(raw)) {
    return [{
      kind: 'search_library',
      who: { kind: 'you' },
      criteria: { kind: 'raw', text: 'a card' },
      destination: 'top',
      shuffle: true,
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^search target opponent's library for an artifact, creature, enchantment, or land card$/i.test(raw)) {
    return [{
      kind: 'search_library',
      who: { kind: 'target_opponent' },
      criteria: { kind: 'raw', text: 'artifact, creature, enchantment, or land card' },
      destination: 'exile',
      shuffle: false,
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^search target opponent's library for an instant or sorcery card$/i.test(raw)) {
    return [{
      kind: 'search_library',
      who: { kind: 'target_opponent' },
      criteria: { kind: 'raw', text: 'instant or sorcery card' },
      destination: 'exile',
      shuffle: false,
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^it enters tapped$/i.test(raw)) {
    return [{
      kind: 'tap_or_untap',
      target: { kind: 'raw', text: 'it' },
      mode: 'tap',
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^put thirteen \+1\/\+1 counters on (?:this permanent|withengar unbound)$/i.test(raw)) {
    return [{
      kind: 'add_counter',
      target: { kind: 'raw', text: 'this permanent' },
      counter: '+1/+1',
      amount: { kind: 'number', value: 13 },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^put twice x stun counters on it$/i.test(raw)) {
    return [{
      kind: 'add_counter',
      target: { kind: 'raw', text: 'it' },
      counter: 'stun',
      amount: { kind: 'reference_amount', raw: 'twice x' },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^tap the chosen permanents you don't control$/i.test(raw)) {
    return [{
      kind: 'tap_or_untap',
      target: { kind: 'raw', text: "the chosen permanents you don't control" },
      mode: 'tap',
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^tap and goad the chosen creatures$/i.test(raw)) {
    return [
      {
        kind: 'tap_or_untap',
        target: { kind: 'raw', text: 'the chosen creatures' },
        mode: 'tap',
        raw: 'tap the chosen creatures',
        ...sequenceOf(step),
      } as OracleEffectStep,
      {
        kind: 'goad',
        target: { kind: 'raw', text: 'the chosen creatures' },
        raw: 'goad the chosen creatures',
        sequence: 'then',
      } as OracleEffectStep,
    ];
  }
  if (/^target opponent exiles the top x cards of their library, where x is the number of differently named lands you control$/i.test(raw)) {
    return [{
      kind: 'exile_top',
      who: { kind: 'target_opponent' },
      amount: { kind: 'reference_amount', raw: 'the number of differently named lands you control' },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^each creature you tap while casting .+ pays for \{1\} or one mana of /i.test(raw)) {
    return [];
  }
  if (/^cleave \{/i.test(raw) || /^epic \(for the rest of the game/i.test(raw) || /^prowl \{/i.test(raw)) {
    return [];
  }
  return null;
}

function dropConniveReminder(step: OracleEffectStep, rewritten: readonly OracleEffectStep[]): boolean {
  if (!rewritten.some((entry) => entry.kind === 'connive')) return false;
  const raw = stepRaw(step);
  return /^\(?to have a creature connive,/i.test(raw)
    || /^\(?draw x cards\)?$/i.test(raw)
    || /^then discard x cards$/i.test(raw)
    || /^put a \+1\/\+1 counter on that creature for each nonland card discarded this way/i.test(raw);
}

function dropBringerTopFollowup(step: OracleEffectStep): boolean {
  return /^then shuffle and put that card on top$/i.test(stepRaw(step));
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

    if (dropConniveReminder(current, out) || (isResidualDump(current) && dropBringerTopFollowup(current))) {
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

export function rewriteAfterFollowResidualAbilities<T extends {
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
