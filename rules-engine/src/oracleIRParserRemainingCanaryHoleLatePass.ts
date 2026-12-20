/**
 * Origin parent: rules-engine/src/oracleIRParserParseOracleTextToIRLatePasses.ts
 * Cluster: remaining commander-canary parse holes that already have executable
 *   follow-up kinds but leftover unknown amounts or selectors (Bellowing
 *   Saddlebrute, Combustion Technique, Triumphant Chomp, Mathemagics, Profane
 *   Transfusion, Desecrator Hag tie choice, Karai sneak instead-return, Lava
 *   Storm attacking-or-blocking modes, Shower of Coals / Sundering Stroke
 *   instead-damage folds, Mega Flare chosen-creature bind, Bolg when-you-do
 *   excess-damage amass folded onto the delayed trigger, Equal Treatment
 *   this-turn damage replacement, Vengeance Mission instead life, Gollum
 *   combat-damage-this-game opponents, Olinda odor grants, Shelob Food
 *   copies, Typhoid Mary random-or-choose modes, Dig Deep milled-this-way
 *   counters, Rise and Shine animate-this-way counters, and Explore the
 *   Vastlands leftover revealed-this-way puts, and Clockspinning counter
 *   add-or-remove choices).
 * Public: rewriteRemainingCanaryHoleAbilities
 */

import type { OracleEffectStep } from './oracleIR-handlers/oracleIREffectStep';

function normalize(text: string): string {
  return String(text || '')
    .replace(/\u2019/g, "'")
    .replace(/\u02e3/g, 'x')
    .replace(/\s+/g, ' ')
    .trim();
}

function rewriteStep(step: OracleEffectStep): OracleEffectStep {
  const raw = normalize(String(step.raw || ''));
  if (step.kind === 'lose_life' && /^you lose (\d+) life unless you attacked this turn\.?$/i.test(raw)) {
    const amount = Number(raw.match(/lose (\d+) life/i)?.[1] || 0);
    return {
      kind: 'conditional',
      condition: { kind: 'if', raw: 'you attacked this turn' },
      steps: [],
      elseSteps: [{
        kind: 'lose_life',
        who: { kind: 'you' },
        amount: { kind: 'number', value: amount },
        raw: `You lose ${amount} life`,
      }],
      raw: step.raw,
    } as OracleEffectStep;
  }
  if (
    step.kind === 'deal_damage'
    && /^if any source would deal 1 or more damage to a permanent or player this turn, it deals 2 damage to that permanent or player instead\.?$/i.test(raw)
  ) {
    return {
      kind: 'grant_static_ability',
      target: { kind: 'raw', text: 'permanents and players' },
      duration: 'this_turn',
      effectText: ['If any source would deal 1 or more damage to a permanent or player this turn, it deals 2 damage to that permanent or player instead'],
      raw: step.raw,
    } as OracleEffectStep;
  }
  if (
    step.kind === 'lose_life'
    && /^each opponent dealt combat damage this game by a creature named .+ loses life equal to the amount of life you gained this turn\.?$/i.test(raw)
  ) {
    const whoRaw = String((step as { who?: { raw?: string; text?: string } }).who?.raw
      || (step as { who?: { raw?: string; text?: string } }).who?.text
      || raw.replace(/\s+loses life equal to the amount of life you gained this turn\.?$/i, ''));
    return {
      ...(step as object),
      who: { kind: 'raw', text: whoRaw },
      amount: { kind: 'reference_amount', raw: 'the amount of life you gained this turn' },
    } as OracleEffectStep;
  }
  if (
    step.kind === 'grant_static_ability'
    && /each of those creatures has ["']at the beginning of your upkeep, you lose 2 life["'] for as long as it has an odor counter on it/i.test(raw)
  ) {
    return {
      ...(step as object),
      kind: 'grant_static_ability',
      target: { kind: 'raw', text: 'each of those creatures' },
      duration: 'static',
      effectText: ['At the beginning of your upkeep, you lose 2 life for as long as it has an odor counter on it'],
      steps: [{
        kind: 'lose_life',
        who: { kind: 'you' },
        amount: { kind: 'number', value: 2 },
        raw: 'you lose 2 life',
      }],
      raw: step.raw,
    } as unknown as OracleEffectStep;
  }
  if (
    step.kind === 'add_counter'
    && /put a \+1\/\+1 counter on that creature for each creature card milled this way/i.test(raw)
  ) {
    return {
      ...(step as object),
      kind: 'add_counter',
      target: { kind: 'raw', text: 'that creature' },
      amount: { kind: 'reference_amount', raw: 'the number of creature cards milled this way' },
      counter: '+1/+1',
      raw: step.raw,
    } as unknown as OracleEffectStep;
  }
  if (
    step.kind === 'add_counter'
    && /put four \+1\/\+1 counters on each artifact that became a creature this way/i.test(raw)
  ) {
    return {
      ...(step as object),
      kind: 'add_counter',
      target: { kind: 'raw', text: 'each artifact that became a creature this way' },
      amount: { kind: 'number', value: 4 },
      counter: '+1/+1',
      raw: step.raw,
    } as unknown as OracleEffectStep;
  }
  if (
    step.kind === 'create_token'
    && /copy of that creature, except it's a Food artifact/i.test(raw)
  ) {
    const { steps: _nested, ...rest } = step as OracleEffectStep & { steps?: readonly OracleEffectStep[] };
    return rest as OracleEffectStep;
  }
  if (step.kind === 'deal_damage') {
    const lesson = raw.match(/deals damage equal to 2 plus the number of Lesson cards in your graveyard/i);
    if (lesson) {
      return {
        ...(step as object),
        amount: { kind: 'reference_amount', raw: '2 plus the number of Lesson cards in your graveyard' },
      } as OracleEffectStep;
    }
    if (/2 or the greatest power among Dinosaurs you control, whichever is greater/i.test(raw)) {
      return {
        ...(step as object),
        amount: { kind: 'reference_amount', raw: '2 or the greatest power among Dinosaurs you control, whichever is greater' },
      } as OracleEffectStep;
    }
    if (/deals damage equal to that creature's power to another target/i.test(raw)) {
      return {
        ...(step as object),
        amount: { kind: 'object_stat', subject: 'the_sacrificed_creature', stat: 'power' },
      } as OracleEffectStep;
    }
  }
  if (step.kind === 'draw' && /draws 2x cards/i.test(raw.replace('²', '2'))) {
    return {
      ...(step as object),
      amount: { kind: 'reference_amount', raw: '2^X' },
    } as OracleEffectStep;
  }
  if (step.kind === 'draw' && /draws 2ˣ cards/i.test(String(step.raw || ''))) {
    return {
      ...(step as object),
      amount: { kind: 'reference_amount', raw: '2^X' },
    } as OracleEffectStep;
  }
  if (String(step.kind) === 'exchange_life' && /^two target players exchange life totals\.?$/i.test(raw)) {
    return {
      ...(step as object),
      who: { kind: 'any_number_of_target_players' },
    } as OracleEffectStep;
  }
  if (step.kind === 'create_token' && /difference between those players' life totals/i.test(raw)) {
    return {
      ...(step as object),
      whereX: { kind: 'where', raw: "the difference between those players' life totals" },
    } as OracleEffectStep;
  }
  if (
    step.kind === 'deal_damage'
    && /deals 2 damage to each attacking creature or .+ deals 2 damage to each blocking creature/i.test(raw)
  ) {
    return {
      kind: 'choose_mode',
      minModes: 1,
      maxModes: 1,
      modes: [
        {
          label: 'each attacking creature',
          raw: 'deals 2 damage to each attacking creature',
          steps: [{
            kind: 'deal_damage',
            amount: { kind: 'number', value: 2 },
            target: { kind: 'raw', text: 'each attacking creature' },
            raw: 'deals 2 damage to each attacking creature',
          }],
        },
        {
          label: 'each blocking creature',
          raw: 'deals 2 damage to each blocking creature',
          steps: [{
            kind: 'deal_damage',
            amount: { kind: 'number', value: 2 },
            target: { kind: 'raw', text: 'each blocking creature' },
            raw: 'deals 2 damage to each blocking creature',
          }],
        },
      ],
      raw: step.raw,
    } as OracleEffectStep;
  }
  if (step.kind === 'conditional') {
    const inner = Array.isArray((step as { steps?: readonly OracleEffectStep[] }).steps)
      ? ((step as { steps: readonly OracleEffectStep[] }).steps).map(rewriteStep)
      : [];
    const elseSteps = Array.isArray((step as { elseSteps?: readonly OracleEffectStep[] }).elseSteps)
      ? ((step as { elseSteps: readonly OracleEffectStep[] }).elseSteps).map(rewriteStep)
      : undefined;
    const conditionRaw = normalize(String((step as { condition?: { raw?: unknown } }).condition?.raw || raw));
    if (/^if her sneak cost was paid this turn, instead return that card to the battlefield\.?$/i.test(conditionRaw)
      || /^her sneak cost was paid this turn$/i.test(conditionRaw)) {
      return {
        kind: 'conditional',
        condition: { kind: 'if', raw: 'her sneak cost was paid this turn' },
        steps: [{
          kind: 'move_zone',
          what: { kind: 'raw', text: 'target creature card from your graveyard' },
          to: 'battlefield',
          toRaw: 'the battlefield',
          who: { kind: 'you' },
          raw: 'return that card to the battlefield',
        }],
        elseSteps: [{
          kind: 'move_zone',
          what: { kind: 'raw', text: 'target creature card from your graveyard' },
          to: 'hand',
          toRaw: 'your hand',
          who: { kind: 'you' },
          raw: 'return target creature card from your graveyard to your hand',
        }],
        raw: step.raw,
      } as unknown as OracleEffectStep;
    }
    return {
      ...(step as object),
      steps: inner,
      ...(elseSteps ? { elseSteps } : {}),
    } as unknown as OracleEffectStep;
  }
  return step;
}

function typhoidMaryModes(): Array<{ label: string; raw: string; steps: OracleEffectStep[] }> {
  return [
    {
      label: 'Mary',
      raw: 'Mary — Create a Treasure token',
      steps: [{
        kind: 'create_token',
        who: { kind: 'you' },
        amount: { kind: 'number', value: 1 },
        token: 'Treasure',
        raw: 'Create a Treasure token',
      } as OracleEffectStep],
    },
    {
      label: 'Typhoid Mary',
      raw: 'Typhoid Mary — Draw a card',
      steps: [{
        kind: 'draw',
        who: { kind: 'you' },
        amount: { kind: 'number', value: 1 },
        raw: 'Draw a card',
      } as OracleEffectStep],
    },
    {
      label: 'Bloody Mary',
      raw: 'Bloody Mary — Each opponent loses 2 life and you gain 2 life',
      steps: [
        {
          kind: 'lose_life',
          who: { kind: 'each_opponent' },
          amount: { kind: 'number', value: 2 },
          raw: 'Each opponent loses 2 life',
        } as OracleEffectStep,
        {
          kind: 'gain_life',
          who: { kind: 'you' },
          amount: { kind: 'number', value: 2 },
          raw: 'you gain 2 life',
        } as OracleEffectStep,
      ],
    },
  ];
}

function rewriteTyphoidMarySteps(steps: readonly OracleEffectStep[]): OracleEffectStep[] | null {
  const joined = steps.map((step) => String(step.raw || '')).join(' ');
  if (!/choose one at random/i.test(joined) || !/if you discarded a card this turn, you choose one instead/i.test(joined)) {
    return null;
  }
  const modes = typhoidMaryModes();
  return [{
    kind: 'conditional',
    condition: { kind: 'if', raw: 'you discarded a card this turn' },
    steps: [{
      kind: 'choose_mode',
      minModes: 1,
      maxModes: 1,
      modes,
      raw: 'you choose one',
    }],
    elseSteps: [{
      kind: 'choose_mode',
      minModes: 1,
      maxModes: 1,
      modes,
      atRandom: true,
      raw: 'choose one at random',
    }],
    raw: 'choose one at random. If you discarded a card this turn, you choose one instead',
  } as unknown as OracleEffectStep];
}

function foldInsteadLifeSiblings(steps: readonly OracleEffectStep[]): OracleEffectStep[] {
  const out: OracleEffectStep[] = [];
  for (let index = 0; index < steps.length; index += 1) {
    const step = steps[index]!;
    const next = steps[index + 1];
    const nextRaw = normalize(String(next?.raw || ''));
    if (
      step.kind === 'lose_life'
      && next?.kind === 'lose_life'
      && /^that player loses 2 life instead if there are seven or more quest counters on this enchantment\.?$/i.test(nextRaw)
    ) {
      out.push({
        kind: 'conditional',
        condition: { kind: 'if', raw: 'there are seven or more quest counters on this enchantment' },
        steps: [{
          kind: 'lose_life',
          who: { kind: 'target_opponent' },
          amount: { kind: 'number', value: 2 },
          raw: 'That player loses 2 life',
        }],
        elseSteps: [step],
        raw: String(next.raw || step.raw || ''),
      } as unknown as OracleEffectStep);
      index += 1;
      continue;
    }
    out.push(step);
  }
  return out;
}

function foldInsteadDamageSiblings(steps: readonly OracleEffectStep[]): OracleEffectStep[] {
  const out: OracleEffectStep[] = [];
  for (let index = 0; index < steps.length; index += 1) {
    const step = steps[index]!;
    const next = steps[index + 1];
    const stepRaw = normalize(String(step.raw || ''));
    const nextRaw = normalize(String(next?.raw || ''));
    if (
      step.kind === 'deal_damage'
      && next?.kind === 'deal_damage'
      && /instead if there are seven or more cards in your graveyard/i.test(nextRaw)
    ) {
      out.push({
        kind: 'conditional',
        condition: { kind: 'if', raw: 'there are seven or more cards in your graveyard' },
        steps: [{
          ...(next as object),
          target: { kind: 'raw', text: 'each of those permanents and/or players' },
          raw: nextRaw.replace(/\s+instead if there are seven or more cards in your graveyard\.?$/i, ''),
        }],
        elseSteps: [step],
        raw: String(next.raw || step.raw || ''),
      } as unknown as OracleEffectStep);
      index += 1;
      continue;
    }
    if (
      step.kind === 'deal_damage'
      && next?.kind === 'conditional'
      && /instead .+ each of those permanents and\/or players/i.test(nextRaw)
      && /divided as you choose among one, two, or three targets/i.test(stepRaw)
    ) {
      out.push({
        ...(next as object),
        elseSteps: [step],
      } as unknown as OracleEffectStep);
      index += 1;
      continue;
    }
    out.push(step);
  }
  if (
    out.some((step) => step.kind === 'deal_damage' && /each of the chosen creatures/i.test(String((step as { target?: { text?: string } }).target?.text || step.raw || '')))
    && !out.some((step) => step.kind === 'choose_target_creature')
  ) {
    const damageIndex = out.findIndex((step) => step.kind === 'deal_damage' && /each of the chosen creatures/i.test(String((step as { target?: { text?: string } }).target?.text || step.raw || '')));
    if (damageIndex >= 0) {
      out.splice(damageIndex, 0, {
        kind: 'choose_target_creature',
        target: { kind: 'raw', text: 'target creature an opponent controls' },
        raw: 'For each opponent, choose up to one target creature that player controls',
      } as unknown as OracleEffectStep);
    }
  }
  return out;
}

function isAmassReminderArmyCreate(step: OracleEffectStep | undefined): boolean {
  if (!step || step.kind !== 'conditional') return false;
  const condition = normalize(String((step as { condition?: { raw?: string } }).condition?.raw || ''));
  const raw = normalize(String(step.raw || ''));
  return /you don't control an army/i.test(condition) && /army creature token/i.test(raw);
}

function foldWhenYouDoExcessFollowups(steps: readonly OracleEffectStep[]): OracleEffectStep[] {
  const out: OracleEffectStep[] = [];
  for (let index = 0; index < steps.length; index += 1) {
    const step = steps[index]!;
    const next = steps[index + 1];
    const nextCondition = normalize(String((next as { condition?: { raw?: string } } | undefined)?.condition?.raw || ''));
    if (
      step.kind === 'schedule_delayed_trigger'
      && /\bwhen you do\b/i.test(String(step.raw || ''))
      && next?.kind === 'conditional'
      && /excess damage was dealt this way/i.test(nextCondition)
    ) {
      const nestedSource = (step as unknown as { steps?: readonly OracleEffectStep[] }).steps;
      const nested = (Array.isArray(nestedSource) ? [...nestedSource] : []).map(rewriteStep);
      const followRaw = normalize(String(next.raw || ''));
      const effect = normalize(String((step as { effect?: string }).effect || ''));
      out.push({
        ...(step as object),
        effect: effect && followRaw && !effect.toLowerCase().includes(followRaw.toLowerCase())
          ? `${effect.replace(/[.\s]+$/, '')}. ${followRaw}`
          : (effect || followRaw),
        steps: [...nested, next],
        raw: `${String(step.raw || '').replace(/[.\s]+$/, '')}. ${followRaw}`,
      } as unknown as OracleEffectStep);
      index += 1;
      if (isAmassReminderArmyCreate(steps[index + 1])) index += 1;
      continue;
    }
    if (isAmassReminderArmyCreate(step) && out.some((prior) =>
      prior.kind === 'schedule_delayed_trigger' && /amass /i.test(String((prior as { effect?: string }).effect || prior.raw || '')),
    )) {
      continue;
    }
    out.push(step);
  }
  return out;
}

function rewriteClockspinningSteps(steps: readonly OracleEffectStep[]): OracleEffectStep[] | null {
  if (steps.length < 2) return null;
  const choose = steps[0];
  const follow = steps[1];
  if (choose?.kind !== 'player_choice' || follow?.kind !== 'remove_counter') return null;
  if (!/^choose a counter on target permanent or suspended card\.?$/i.test(normalize(String(choose.raw || '')))) {
    return null;
  }
  if (!/remove that counter from that permanent or card or put another of those counters on it/i.test(normalize(String(follow.raw || '')))) {
    return null;
  }
  return [
    choose,
    {
      kind: 'player_choice',
      choice: 'generic',
      raw: 'Remove that counter or put another of those counters on it',
    } as OracleEffectStep,
    {
      ...follow,
      amount: { kind: 'number', value: 1 },
      counter: 'any',
    } as OracleEffectStep,
    ...steps.slice(2),
  ];
}

function rewriteAbilitySteps(steps: readonly OracleEffectStep[]): OracleEffectStep[] {
  const typhoid = rewriteTyphoidMarySteps(steps);
  if (typhoid) return typhoid;
  const clockspinning = rewriteClockspinningSteps(steps);
  if (clockspinning) return clockspinning;
  const rewritten = foldWhenYouDoExcessFollowups(foldInsteadLifeSiblings(foldInsteadDamageSiblings(steps
    .map(rewriteStep)
    .filter((step) => {
      const raw = normalize(String(step.raw || ''));
      return !(
        step.kind === 'player_choice'
        && /^if two or more cards are tied for greatest power, you choose one of them\.?$/i.test(raw)
      );
    }))));
  const withoutRedundantExploreMove = rewritten.filter((step, index) => {
    if (step.kind !== 'move_zone') return true;
    const previous = rewritten[index - 1];
    return !(
      previous?.kind === 'look_choose_from_top'
      && /puts the cards they revealed this way into their hand and the rest on the bottom of their library/i.test(String(step.raw || ''))
    );
  });
  const sneakInstead = withoutRedundantExploreMove.find((step) =>
    step.kind === 'conditional' && /sneak cost was paid this turn/i.test(String(step.raw || '')),
  );
  if (!sneakInstead) return withoutRedundantExploreMove;
  return withoutRedundantExploreMove.filter((step) => {
    if (step === sneakInstead) return true;
    if (step.kind !== 'move_zone') return true;
    const to = String((step as { to?: unknown }).to || '');
    const what = String((step as { what?: { text?: unknown } }).what?.text || step.raw || '');
    return !(to === 'hand' && /graveyard/i.test(what));
  });
}

export function rewriteRemainingCanaryHoleAbilities<T extends { readonly steps?: readonly OracleEffectStep[] }>(
  abilities: readonly T[],
): T[] {
  const rewritten = abilities.map((ability) => ({
    ...ability,
    steps: rewriteAbilitySteps(ability.steps || []),
  }));
  if (rewritten.length < 2) return rewritten;
  const out: T[] = [];
  for (let index = 0; index < rewritten.length; index += 1) {
    const ability = rewritten[index]!;
    const next = rewritten[index + 1];
    const steps = ability.steps || [];
    const nextSteps = next?.steps || [];
    if (
      steps.length === 1
      && nextSteps.length === 1
      && steps[0]?.kind === 'deal_damage'
      && nextSteps[0]?.kind === 'deal_damage'
      && /instead if there are seven or more cards in your graveyard/i.test(String(nextSteps[0]?.raw || ''))
    ) {
      out.push({
        ...ability,
        steps: foldInsteadDamageSiblings([steps[0]!, nextSteps[0]!]),
      });
      index += 1;
      continue;
    }
    out.push(ability);
  }
  return out;
}
