/**
 * Origin parent: rules-engine/src/oracleIRParserParseOracleTextToIRLatePasses.ts
 * Cluster: rewrite leftover live residual dumps after the after-follow pass:
 *   look/reveal remainder to library bottom, library-top tucks, leftover
 *   temporary grants, Experiment Twelve counters, Dragon Turtle / Ventifact
 *   Bottle taps, Reality Shift manifest, Sivriss mill, and reminder leftovers.
 * Public: rewriteLaterFollowResidualAbilities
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

function rewriteDumpRaw(step: OracleEffectStep, raw: string): OracleEffectStep[] | null {
  if (/^put the rest of (?:the |those |the revealed )?cards on the bottom of your library in a random order$/i.test(raw)
    || /^put all cards revealed this way on the bottom of your library in any order$/i.test(raw)) {
    return [{
      kind: 'put_on_bottom',
      who: { kind: 'you' },
      what: { kind: 'raw', text: /^put all cards revealed this way/i.test(raw) ? 'all cards revealed this way' : 'the rest of the cards' },
      order: /any order$/i.test(raw) ? 'any' : 'random',
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^put two target (lands|artifacts) on top of their owners' libraries$/i.test(raw)) {
    const kind = raw.match(/^put two target (lands|artifacts)/i)?.[1] || 'lands';
    return [{
      kind: 'move_zone',
      what: { kind: 'raw', text: `two target ${kind}` },
      to: 'library',
      toRaw: "top of their owners' libraries",
      libraryPlacement: 'top',
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^put all enchantments on top of their owners' libraries$/i.test(raw)) {
    return [{
      kind: 'move_zone',
      what: { kind: 'raw', text: 'all enchantments' },
      to: 'library',
      toRaw: "top of their owners' libraries",
      libraryPlacement: 'top',
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^put this creature and target creature on top of their owners' libraries$/i.test(raw)) {
    return [{
      kind: 'move_zone',
      what: { kind: 'raw', text: 'this creature and target creature' },
      to: 'library',
      toRaw: "top of their owners' libraries",
      libraryPlacement: 'top',
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^put this creature and each creature it's blocking on top of their owners' libraries$/i.test(raw)) {
    return [{
      kind: 'move_zone',
      what: { kind: 'raw', text: "this creature and each creature it's blocking" },
      to: 'library',
      toRaw: "top of their owners' libraries",
      libraryPlacement: 'top',
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^it gains flying, trample, and haste$/i.test(raw)) {
    return [{
      kind: 'grant_temporary_ability',
      target: { kind: 'raw', text: 'it' },
      duration: 'end_of_turn',
      effectText: ['flying', 'trample', 'haste'],
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^it gains indestructible until your next turn$/i.test(raw)
    || /^it gains trample until your next turn$/i.test(raw)) {
    return [{
      kind: 'grant_temporary_ability',
      target: { kind: 'raw', text: 'it' },
      duration: 'until_next_turn',
      effectText: [/indestructible/i.test(raw) ? 'indestructible' : 'trample'],
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^it can't be blocked that combat$/i.test(raw)) {
    return [{
      kind: 'grant_temporary_ability',
      target: { kind: 'raw', text: 'it' },
      duration: 'this_turn',
      effectText: ["can't be blocked"],
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^it gains trample and gets \+x\/\+x until end of turn, where x is its power$/i.test(raw)) {
    return [
      {
        kind: 'grant_temporary_ability',
        target: { kind: 'raw', text: 'it' },
        duration: 'end_of_turn',
        effectText: ['trample'],
        raw: 'it gains trample until end of turn',
        ...sequenceOf(step),
      } as OracleEffectStep,
      {
        kind: 'modify_pt',
        target: { kind: 'raw', text: 'it' },
        power: 1,
        toughness: 1,
        powerUsesX: true,
        toughnessUsesX: true,
        duration: 'end_of_turn',
        condition: { kind: 'where', raw: 'x is its power' },
        raw: 'it gets +X/+X until end of turn, where X is its power',
        sequence: 'then',
      } as OracleEffectStep,
    ];
  }
  if (/^put \+1\/\+1 counters on that creature equal to its power$/i.test(raw)) {
    return [{
      kind: 'add_counter',
      target: { kind: 'raw', text: 'that creature' },
      counter: '+1/+1',
      amount: { kind: 'reference_amount', raw: "that creature's power" },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^tap it and up to one target creature an opponent controls$/i.test(raw)) {
    return [
      {
        kind: 'tap_or_untap',
        target: { kind: 'raw', text: 'this creature' },
        mode: 'tap',
        raw: 'tap this creature',
        ...sequenceOf(step),
      } as OracleEffectStep,
      {
        kind: 'tap_or_untap',
        target: { kind: 'raw', text: 'up to one target creature an opponent controls' },
        mode: 'tap',
        optional: true,
        raw: 'tap up to one target creature an opponent controls',
        sequence: 'then',
      } as OracleEffectStep,
    ];
  }
  if (/^tap it and remove all charge counters from it$/i.test(raw)) {
    return [
      {
        kind: 'tap_or_untap',
        target: { kind: 'raw', text: 'this artifact' },
        mode: 'tap',
        raw: 'tap this artifact',
        ...sequenceOf(step),
      } as OracleEffectStep,
      {
        kind: 'remove_counter',
        target: { kind: 'raw', text: 'it' },
        counter: 'charge',
        amount: { kind: 'all' },
        raw: 'remove all charge counters from it',
        sequence: 'then',
      } as OracleEffectStep,
    ];
  }
  if (/^its controller manifests the top card of their library$/i.test(raw)) {
    return [{
      kind: 'move_zone',
      what: { kind: 'raw', text: "the top card of its controller's library" },
      to: 'battlefield',
      toRaw: 'battlefield face down',
      entersFaceDown: true,
      battlefieldController: { kind: 'owner_of_moved_cards' },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^for each opponent, you mill a card$/i.test(raw)) {
    return [{
      kind: 'mill',
      who: { kind: 'you' },
      amount: { kind: 'x' },
      whereX: { kind: 'where', raw: 'the number of opponents you have' },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^if you tap a (?:basic land|land|permanent) for mana, it produces (?:twice|three times) as much of that mana instead$/i.test(raw)
    || /^if a source you control would deal damage to a permanent or player, it deals triple that damage instead$/i.test(raw)
    || /^if you control a creature, damage that would reduce your life total to less than 1 reduces it to 1 instead$/i.test(raw)) {
    return [staticGrant(step, 'you', raw)];
  }
  if (/^if a creature would enter the battlefield under an opponent's control this turn, it enters under your control instead$/i.test(raw)) {
    return [staticGrant(step, 'you', raw, 'this_turn')];
  }
  if (/^its flashback cost is equal to its mana cost$/i.test(raw)
    || /^its encore cost is equal to its mana cost$/i.test(raw)) {
    return [staticGrant(step, 'you', raw)];
  }
  if (/^it can gain abilities in other ways$/i.test(raw)
    || /^it can attack and \{t\} no matter when it came under your control$/i.test(raw)
    || /^put the rest on the bottom in a random order$/i.test(raw)
    || /^put the rest on the bottom of your library$/i.test(raw)
    || /^station only as a sorcery/i.test(raw)
    || /^9\+ \| creatures you control get \+3\/\+3$/i.test(raw)) {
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

export function rewriteLaterFollowResidualAbilities<T extends {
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
