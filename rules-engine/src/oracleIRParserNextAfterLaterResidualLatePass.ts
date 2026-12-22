/**
 * Origin parent: rules-engine/src/oracleIRParserParseOracleTextToIRLatePasses.ts
 * Cluster: rewrite leftover live residual dumps after the after-later-next pass:
 *   repeat-this-process leftovers, pile/friend-foe leftovers, delayed damage
 *   riders, and leftover unique If/for/each dumps.
 * Public: rewriteNextAfterLaterResidualAbilities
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
    duration: /this turn/i.test(raw) ? 'this_turn' : 'static',
    raw: stepRaw(step),
    ...sequenceOf(step),
  } as OracleEffectStep;
}

function conditionalStep(
  step: OracleEffectStep,
  conditionRaw: string,
  steps: readonly OracleEffectStep[],
): OracleEffectStep {
  return {
    kind: 'conditional',
    condition: { kind: 'if', raw: conditionRaw },
    steps,
    raw: stepRaw(step),
    ...sequenceOf(step),
  } as OracleEffectStep;
}

function cloneSteps(steps: readonly OracleEffectStep[]): OracleEffectStep[] {
  return steps.map((step) => ({ ...(step as object) } as OracleEffectStep));
}

const REPEAT_PROCESS_KINDS = new Set(['mill', 'exile_top', 'sacrifice', 'move_zone', 'create_token', 'draw', 'lose_life', 'clash']);

function previousProcessSteps(prior: readonly OracleEffectStep[]): OracleEffectStep[] {
  const useful = prior.filter((step) => step.kind !== 'grant_static_ability' || !/residual/i.test(String((step as any).target?.text || '')));
  return cloneSteps(useful.slice(-3));
}

function previousLoopableProcessSteps(prior: readonly OracleEffectStep[]): OracleEffectStep[] {
  const loopable = prior.filter((step) => REPEAT_PROCESS_KINDS.has(step.kind) || step.kind === 'conditional');
  if (loopable.length > 0) return cloneSteps(loopable.slice(-3));
  return previousProcessSteps(prior);
}

function rewriteDumpRaw(
  step: OracleEffectStep,
  raw: string,
  prior: readonly OracleEffectStep[],
): OracleEffectStep[] | null {
  if (/repeat this process/i.test(raw)) {
    const condition = raw.replace(/^if /i, '').replace(/,?\s*repeat this process(?: until the tie is broken)?$/i, '').trim();
    return [conditionalStep(step, condition || raw, previousProcessSteps(prior))];
  }
  if (/^if you win, creatures that player controls don't untap during the player's next untap step$/i.test(raw)) {
    return [conditionalStep(step, 'you win the clash', [{
      kind: 'skip_next_untap',
      target: { kind: 'raw', text: 'all creatures that opponent controls' },
      raw: "creatures that player controls don't untap during the player's next untap step",
    } as OracleEffectStep])];
  }
  if (/^if two or more players are tied for fewest, each loses half their life, rounded up$/i.test(raw)) {
    return [conditionalStep(step, 'two or more players are tied for fewest', [{
      kind: 'lose_life',
      who: { kind: 'each_player' },
      amount: { kind: 'reference_amount', raw: 'half their life rounded up' },
      raw: 'each loses half their life, rounded up',
    } as OracleEffectStep])];
  }
  if (/^if x is 4 or more, do all of the above$/i.test(raw)) {
    return [conditionalStep(step, 'X is 4 or more', [
      { kind: 'scry', who: { kind: 'you' }, amount: { kind: 'number', value: 1 }, raw: 'scry 1' } as OracleEffectStep,
      { kind: 'draw', who: { kind: 'you' }, amount: { kind: 'number', value: 1 }, raw: 'then draw a card', sequence: 'then' } as OracleEffectStep,
      {
        kind: 'move_zone',
        what: { kind: 'raw', text: 'a creature they control' },
        to: 'hand',
        toRaw: "its owner's hand",
        raw: "They return a creature they control to its owner's hand",
        sequence: 'then',
      } as OracleEffectStep,
      {
        kind: 'create_token',
        who: { kind: 'you' },
        amount: { kind: 'number', value: 1 },
        token: '4/4 blue and red Elemental creature',
        raw: 'create a 4/4 blue and red Elemental creature token',
        sequence: 'then',
      } as OracleEffectStep,
    ])];
  }
  if (/^if you gain control of a creature this way, tap it, and it's attacking that player$/i.test(raw)) {
    return [conditionalStep(step, 'you gain control of a creature this way', [
      { kind: 'tap_or_untap', target: { kind: 'raw', text: 'that creature' }, mode: 'tap', raw: 'tap it' } as OracleEffectStep,
      staticGrant(step, 'that creature', "it's attacking that player"),
    ])];
  }
  if (/^if excess damage would be dealt to that creature this way, instead that damage is dealt to that creature's controller and you convert this permanent$/i.test(raw)) {
    return [
      {
        kind: 'deal_damage',
        amount: { kind: 'reference_amount', raw: 'that excess damage' },
        target: { kind: 'raw', text: "that creature's controller" },
        raw: "instead that damage is dealt to that creature's controller",
        ...sequenceOf(step),
      } as OracleEffectStep,
      { kind: 'turn_face_up', target: { kind: 'raw', text: 'this permanent' }, raw: 'you convert this permanent', sequence: 'then' } as OracleEffectStep,
    ];
  }
  if (/^if no one does, the next time a source of your choice would deal damage to you this turn, prevent that damage$/i.test(raw)) {
    return [conditionalStep(step, 'no one does', [{
      kind: 'prevent_damage',
      amount: 'all',
      target: { kind: 'raw', text: 'you' },
      duration: 'this_turn',
      raw: 'the next time a source of your choice would deal damage to you this turn, prevent that damage',
    } as OracleEffectStep])];
  }
  if (/^if you win the flip, the next time that creature would deal combat damage this turn, it deals double that damage instead$/i.test(raw)
    || /^if you win the flip, the next time that source would deal damage this turn, it deals double that damage instead$/i.test(raw)) {
    return [conditionalStep(step, 'you win the flip', [{
      kind: 'modify_damage',
      mode: 'add',
      amount: { kind: 'reference_amount', raw: 'that damage' },
      damageFilter: /combat/i.test(raw) ? 'combat' : 'any',
      raw: stepRaw(step),
    } as OracleEffectStep])];
  }
  if (/^if you lose the flip, the next time that creature would deal combat damage this turn, prevent that damage$/i.test(raw)
    || /^if you lose the flip, the next time it would deal damage this turn, prevent that damage$/i.test(raw)) {
    return [conditionalStep(step, 'you lose the flip', [{
      kind: 'prevent_damage',
      amount: 'all',
      duration: 'this_turn',
      combatOnly: /combat/i.test(raw),
      raw: stepRaw(step),
    } as OracleEffectStep])];
  }
  if (/^if the card has no delay counters on it, the player puts it onto the stack as a copy of the original spell$/i.test(raw)) {
    return [conditionalStep(step, 'the card has no delay counters on it', [{
      kind: 'copy_spell',
      subject: 'last_moved_card',
      raw: 'the player puts it onto the stack as a copy of the original spell',
    } as OracleEffectStep])];
  }
  if (/^each foe sacrifices an artifact or enchantment of their choice$/i.test(raw)) {
    return [{
      kind: 'sacrifice',
      who: { kind: 'each_opponent' },
      what: { kind: 'raw', text: 'an artifact or enchantment of their choice' },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^each player separates all nontoken lands they control into two piles$/i.test(raw)
    || /^each defending player divides all creatures without flying they control into a "left" pile and a "right" pile$/i.test(raw)
    || /^each creature in a pile that can block the creature that pile is assigned to does so$/i.test(raw)) {
    return [{
      kind: 'separate_into_piles',
      who: { kind: /defending|pile that can block/i.test(raw) ? 'each_opponent' : 'each_player' },
      what: { kind: 'raw', text: /lands/i.test(raw) ? 'nontoken lands they control' : 'creatures they control' },
      pileCount: /attacking creatures/i.test(raw) ? 0 : 2,
      startingWith: { kind: 'you' },
      allowEmptyPiles: true,
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^for each player, one of their piles is chosen by one of their opponents of their choice$/i.test(raw)) {
    return [{
      kind: 'choose_pile',
      chooser: { kind: 'each_opponent' },
      source: 'last_split_piles',
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^each player hides at least one item$/i.test(raw)) {
    return [{
      kind: 'secret_each_player_number',
      choosers: { kind: 'each_player' },
      secret: true,
      minNumber: 1,
      drawCount: 0,
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^for each opponent, assimilate up to one target creature card from that player's graveyard that was put there from the battlefield this turn$/i.test(raw)) {
    return [{
      kind: 'move_zone',
      what: { kind: 'raw', text: "up to one target creature card from that player's graveyard that was put there from the battlefield this turn" },
      to: 'battlefield',
      toRaw: 'the battlefield under your control',
      who: { kind: 'each_opponent' },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^for each creature that died this way, put a creature card from the graveyard of the player who controlled that creature/i.test(raw)) {
    return [{
      kind: 'move_zone',
      what: { kind: 'raw', text: 'a creature card from the graveyard of the player who controlled that creature' },
      to: 'battlefield',
      toRaw: "the battlefield under its owner's control",
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }

  const staticRewrites: Array<[RegExp, string]> = [
    [/^if a creature isn't assigned to a sector, its controller assigns it to one$/i, 'creatures'],
    [/^if any creatures with banding you control are being blocked by a creature, you divide that creature's combat damage, not its controller, among any of the creatures it's blocking$/i, 'creatures with banding you control'],
    [/^if each of those creatures could be blocked by all creatures that the other is blocked by, each creature that's blocking exactly one of those attacking creatures stops blocking it and is blocking the other attacking creature$/i, 'those blocked attacking creatures'],
    [/^if that opponent's speed is greater than each other player's speed, reduce that opponent's speed by 1$/i, 'that opponent'],
    [/^if two or more cards are tied for greatest, the target or targets remain unchanged$/i, 'this enchantment'],
    [/^it's a borg artifact creature and loses all other creature types$/i, 'that assimilated creature'],
  ];
  for (const [pattern, target] of staticRewrites) {
    if (pattern.test(raw)) return [staticGrant(step, target, stepRaw(step))];
  }
  return null;
}

function rewriteSteps(steps: readonly OracleEffectStep[]): readonly OracleEffectStep[] {
  let changed = false;
  const out: OracleEffectStep[] = [];
  for (const step of steps) {
    let current = step;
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
    if (current.kind === 'choose_mode' && Array.isArray((current as { modes?: unknown }).modes)) {
      const modes = (((current as unknown as { modes: Array<{ steps?: readonly OracleEffectStep[] }> }).modes) || []).map((mode) => {
        const nextSteps = rewriteSteps(mode.steps || []);
        return nextSteps === mode.steps ? mode : { ...mode, steps: nextSteps };
      });
      if (modes.some((mode, index) => mode !== (((current as unknown as { modes: unknown[] }).modes) || [])[index])) {
        current = { ...(current as object), modes } as unknown as OracleEffectStep;
        changed = true;
      }
    }
    if (isResidualDump(current) || current.kind === 'unknown') {
      const rewritten = rewriteDumpRaw(current, stepRaw(current), out);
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

function isEmptyRepeatConditional(step: OracleEffectStep): boolean {
  if (step.kind !== 'conditional') return false;
  const raw = stepRaw(step);
  if (!/^repeat this process\b/i.test(raw)) return false;
  const inner = (step as { steps?: readonly OracleEffectStep[] }).steps || [];
  return inner.length === 0;
}

function hydrateEmptyRepeatSteps(
  steps: readonly OracleEffectStep[],
  priorFromEarlierAbilities: readonly OracleEffectStep[],
): OracleEffectStep[] {
  const out: OracleEffectStep[] = [];
  const prior = [...priorFromEarlierAbilities];
  for (const step of steps) {
    if (isEmptyRepeatConditional(step) && prior.length > 0) {
      const filled = {
        ...(step as object),
        steps: previousLoopableProcessSteps(prior),
      } as unknown as OracleEffectStep;
      out.push(filled);
      prior.push(filled);
      continue;
    }
    if (step.kind === 'conditional' && Array.isArray((step as { steps?: readonly OracleEffectStep[] }).steps) && (step as { steps: readonly OracleEffectStep[] }).steps.length > 0) {
      const nestedSteps = hydrateEmptyRepeatSteps((step as { steps: readonly OracleEffectStep[] }).steps, prior);
      const nestedChanged = nestedSteps.some((s, idx) => s !== (step as { steps: readonly OracleEffectStep[] }).steps[idx]);
      const updated = nestedChanged ? ({ ...(step as object), steps: nestedSteps } as unknown as OracleEffectStep) : step;
      out.push(updated);
      prior.push(updated);
      continue;
    }
    out.push(step);
    prior.push(step);
  }
  return out;
}

export function rewriteNextAfterLaterResidualAbilities<T extends {
  readonly steps?: readonly OracleEffectStep[];
}>(
  abilities: readonly T[],
): T[] {
  let changed = false;
  const prior: OracleEffectStep[] = [];
  const rewritten = abilities.map((ability) => {
    const rewrittenSteps = rewriteSteps(ability.steps || []);
    const steps = hydrateEmptyRepeatSteps(rewrittenSteps, prior);
    prior.push(...steps);
    if (steps.length === (ability.steps || []).length
      && steps.every((step, index) => step === (ability.steps || [])[index])) {
      return ability;
    }
    changed = true;
    return { ...ability, steps: [...steps] };
  });
  return changed ? rewritten : [...abilities];
}
