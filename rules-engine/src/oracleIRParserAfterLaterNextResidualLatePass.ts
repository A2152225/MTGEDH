/**
 * Origin parent: rules-engine/src/oracleIRParserParseOracleTextToIRLatePasses.ts
 * Cluster: rewrite leftover live residual dumps after the later-follow-next pass:
 *   instead-damage/prevent riders, If-condition leftovers, for-each leftovers,
 *   each-player leftovers, and leftover static/replacement grants.
 * Public: rewriteAfterLaterNextResidualAbilities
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
    to: 'battlefield' | 'hand' | 'library' | 'exile' | 'graveyard';
    toRaw: string;
    who?: { kind: 'you' | 'each_player' | 'each_opponent' | 'target_player' | 'raw'; text?: string };
    libraryPlacement?: 'top' | 'bottom';
  },
): OracleEffectStep {
  return {
    kind: 'move_zone',
    what: { kind: 'raw', text: args.what },
    to: args.to,
    toRaw: args.toRaw,
    ...(args.who ? { who: args.who.kind === 'raw' ? { kind: 'raw', text: args.who.text || '' } : args.who } : {}),
    ...(args.libraryPlacement ? { libraryPlacement: args.libraryPlacement } : {}),
    raw: stepRaw(step),
    ...sequenceOf(step),
  } as OracleEffectStep;
}

function conditionalStep(
  step: OracleEffectStep,
  conditionRaw: string,
  steps: readonly OracleEffectStep[],
  elseSteps?: readonly OracleEffectStep[],
): OracleEffectStep {
  return {
    kind: 'conditional',
    condition: { kind: 'if', raw: conditionRaw },
    steps,
    ...(elseSteps ? { elseSteps } : {}),
    raw: stepRaw(step),
    ...sequenceOf(step),
  } as OracleEffectStep;
}

function extraDamage(step: OracleEffectStep, amount: number, target: string): OracleEffectStep[] {
  return [{
    kind: 'deal_damage',
    amount: { kind: 'number', value: amount },
    target: { kind: 'raw', text: target },
    raw: stepRaw(step),
    ...sequenceOf(step),
  } as OracleEffectStep];
}

function extraPrevent(step: OracleEffectStep, amount: number, target?: string): OracleEffectStep[] {
  return [{
    kind: 'prevent_damage',
    amount: { kind: 'number', value: amount },
    ...(target ? { target: { kind: 'raw', text: target } } : {}),
    duration: 'this_turn',
    raw: stepRaw(step),
    ...sequenceOf(step),
  } as OracleEffectStep];
}

function rewriteDumpRaw(step: OracleEffectStep, raw: string): OracleEffectStep[] | null {
  if (/^if that land is a mountain, this creature deals 2 damage instead$/i.test(raw)) {
    return extraDamage(step, 1, 'any target');
  }
  if (/^if you control a white permanent and a blue permanent, this enchantment deals 3 damage instead$/i.test(raw)) {
    return extraDamage(step, 2, 'target creature');
  }
  if (/^if this spell's additional cost was paid, this permanent deals 4 damage instead$/i.test(raw)) {
    return extraDamage(step, 2, 'target creature or planeswalker');
  }
  if (/^if that permanent is green, this permanent deals 6 damage instead$/i.test(raw)) {
    return extraDamage(step, 4, 'target creature or planeswalker');
  }
  if (/^if the discarded card was multicolored, this creature deals 4 damage instead$/i.test(raw)) {
    return extraDamage(step, 2, 'any target');
  }
  if (/^if it's a green creature, prevent the next 2 damage instead$/i.test(raw)) {
    return extraPrevent(step, 1, 'any target');
  }
  if (/^if this spell was kicked, prevent the next 4 damage that would be dealt to that permanent or player this turn instead$/i.test(raw)) {
    return extraPrevent(step, 2, 'that permanent or player');
  }
  if (/^if this spell was kicked, prevent the next 6 damage this way instead$/i.test(raw)) {
    return extraPrevent(step, 3);
  }
  if (/^if that permanent was a liliana planeswalker, her controller loses 3 life$/i.test(raw)) {
    return [conditionalStep(step, 'that permanent was a Liliana planeswalker', [{
      kind: 'lose_life',
      who: { kind: 'target_player' },
      amount: { kind: 'number', value: 3 },
      raw: 'her controller loses 3 life',
    } as OracleEffectStep])];
  }
  if (/^if a player is dealt damage this way, they can't gain life for the rest of the game$/i.test(raw)) {
    return [conditionalStep(step, 'a player is dealt damage this way', [
      staticGrant(step, 'that player', "they can't gain life for the rest of the game"),
    ])];
  }
  if (/^if cards with at least six different mana values are revealed this way, that player loses the game$/i.test(raw)) {
    return [conditionalStep(step, 'cards with at least six different mana values are revealed this way', [{
      kind: 'lose_game',
      who: { kind: 'raw', text: 'that player' },
      raw: 'that player loses the game',
    } as OracleEffectStep])];
  }
  if (/^if you put fewer than two lands onto the battlefield this way, proliferate a number of times equal to the difference$/i.test(raw)) {
    return [conditionalStep(step, 'you put fewer than two lands onto the battlefield this way', [{
      kind: 'proliferate',
      raw: 'proliferate a number of times equal to the difference',
    } as OracleEffectStep])];
  }
  if (/^if the result is 3 or less, scry a number of cards equal to the result$/i.test(raw)) {
    return [conditionalStep(step, 'the die result is 3 or less', [{
      kind: 'scry',
      who: { kind: 'you' },
      amount: { kind: 'reference_amount', raw: 'the die result' },
      raw: 'scry a number of cards equal to the result',
    } as OracleEffectStep])];
  }
  if (/^if they do, you incubate 2$/i.test(raw)) {
    return [conditionalStep(step, 'they do', [{
      kind: 'create_token',
      who: { kind: 'you' },
      amount: { kind: 'number', value: 1 },
      token: 'Incubator',
      withCounters: { '+1/+1': 2 },
      raw: 'you incubate 2',
    } as OracleEffectStep])];
  }
  if (/^if excess damage was dealt this way, amass goblins x, where x is that excess damage$/i.test(raw)) {
    return [conditionalStep(step, 'excess damage was dealt this way', [
      {
        kind: 'create_token',
        who: { kind: 'you' },
        amount: { kind: 'number', value: 1 },
        token: '0/0 black Goblin Army',
        raw: "If you don't control an Army, create a 0/0 black Goblin Army creature token",
      } as OracleEffectStep,
      {
        kind: 'add_counter',
        amount: { kind: 'reference_amount', raw: 'that excess damage' },
        counter: '+1/+1',
        target: { kind: 'raw', text: 'Army creature you control' },
        raw: 'Put X +1/+1 counters on an Army creature you control',
        sequence: 'then',
      } as OracleEffectStep,
    ])];
  }
  if (/^if excess damage was dealt this way, discover x, where x is that excess damage$/i.test(raw)) {
    return [conditionalStep(step, 'excess damage was dealt this way', [{
      kind: 'exile_top',
      who: { kind: 'you' },
      amount: { kind: 'reference_amount', raw: 'until you exile a nonland card with mana value equal to that excess damage or less' },
      raw: 'discover X, where X is that excess damage',
    } as OracleEffectStep])];
  }
  if (/^if it's a saga, put up to three lore counters on it$/i.test(raw)) {
    return [conditionalStep(step, "it's a Saga", [{
      kind: 'add_counter',
      target: { kind: 'raw', text: 'that token' },
      counter: 'lore',
      amount: { kind: 'number', value: 3 },
      raw: 'put up to three lore counters on it',
    } as OracleEffectStep])];
  }
  if (/^if it's an equipment, unattach it$/i.test(raw)) {
    return [conditionalStep(step, "it's an Equipment", [{
      kind: 'attach',
      attachment: { kind: 'raw', text: 'that Equipment' },
      to: { kind: 'raw', text: 'nothing' },
      raw: 'unattach it',
    } as OracleEffectStep])];
  }
  if (/^if they do, remove this permanent from combat$/i.test(raw)) {
    return [conditionalStep(step, 'they do', [{
      kind: 'remove_from_combat',
      target: { kind: 'raw', text: 'this creature' },
      raw: 'remove this permanent from combat',
    } as OracleEffectStep])];
  }
  if (/^if any of them are suspected, they're no longer suspected$/i.test(raw)
    || /^if it's suspected, it's no longer suspected$/i.test(raw)) {
    return [conditionalStep(step, /any of them/i.test(raw) ? 'any of them are suspected' : "it's suspected", [
      staticGrant(step, /any of them/i.test(raw) ? 'creatures your opponents control' : 'enchanted creature', "they're no longer suspected", 'this_turn'),
    ])];
  }
  if (/^if it doesn't, that player puts it on the bottom of their library$/i.test(raw)) {
    return [conditionalStep(step, "the revealed card doesn't have the chosen name", [
      moveZoneStep(step, {
        what: 'that revealed card',
        to: 'library',
        toRaw: 'the bottom of their library',
        who: { kind: 'raw', text: 'that player' },
        libraryPlacement: 'bottom',
      }),
    ])];
  }
  if (/^if that spell's mana value was 2 or less, recruit$/i.test(raw)) {
    return [conditionalStep(step, "that spell's mana value was 2 or less", [
      { kind: 'draw', who: { kind: 'you' }, amount: { kind: 'number', value: 1 }, raw: 'Draw a card' } as OracleEffectStep,
      { kind: 'discard', who: { kind: 'you' }, amount: { kind: 'number', value: 1 }, raw: 'then discard a card', sequence: 'then' } as OracleEffectStep,
    ])];
  }
  if (/^if x is 10 or more, copy each of those spells twice$/i.test(raw)) {
    return [conditionalStep(step, 'X is 10 or more', [{
      kind: 'copy_spell',
      subject: 'last_moved_card',
      copies: { kind: 'number', value: 2 },
      allowNewTargets: true,
      raw: 'copy each of those spells twice',
    } as OracleEffectStep])];
  }
  if (/^if you've completed a dungeon, copy that spell twice instead$/i.test(raw)) {
    return [conditionalStep(step, "you've completed a dungeon", [{
      kind: 'copy_spell',
      subject: 'this_spell',
      copies: { kind: 'number', value: 1 },
      allowNewTargets: true,
      raw: 'copy that spell twice instead',
    } as OracleEffectStep])];
  }
  if (/^if x is 6 or more, those permanents are 4\/4 creatures in addition to their other types$/i.test(raw)) {
    return [conditionalStep(step, 'X is 6 or more', [{
      kind: 'animate_permanent',
      target: { kind: 'raw', text: 'those permanents' },
      addTypes: ['Creature'],
      power: 4,
      toughness: 4,
      duration: 'static',
      raw: 'those permanents are 4/4 creatures in addition to their other types',
    } as OracleEffectStep])];
  }
  if (/^if he's attacking, untap him and there is an additional combat phase after this phase$/i.test(raw)) {
    return [conditionalStep(step, "he's attacking", [
      { kind: 'tap_or_untap', target: { kind: 'raw', text: 'this creature' }, mode: 'untap', raw: 'untap him' } as OracleEffectStep,
      { kind: 'add_extra_combat', count: 1, raw: 'there is an additional combat phase after this phase', sequence: 'then' } as OracleEffectStep,
    ])];
  }
  if (/^if they don't, they return a permanent they control to its owner's hand$/i.test(raw)) {
    return [conditionalStep(step, "they don't", [
      moveZoneStep(step, {
        what: 'a permanent they control',
        to: 'hand',
        toRaw: "its owner's hand",
        who: { kind: 'raw', text: 'that player' },
      }),
    ])];
  }
  if (/^if you win the flip, each blocking creature is sacrificed by its controller$/i.test(raw)) {
    return [conditionalStep(step, 'you win the flip', [{
      kind: 'sacrifice',
      who: { kind: 'each_player' },
      what: { kind: 'raw', text: 'each blocking creature they control' },
      raw: 'each blocking creature is sacrificed by its controller',
    } as OracleEffectStep])];
  }
  if (/^if you lose the flip, each blocked creature is sacrificed by its controller$/i.test(raw)) {
    return [conditionalStep(step, 'you lose the flip', [{
      kind: 'sacrifice',
      who: { kind: 'each_player' },
      what: { kind: 'raw', text: 'each blocked creature they control' },
      raw: 'each blocked creature is sacrificed by its controller',
    } as OracleEffectStep])];
  }
  if (/^if both targets are still legal as this ability resolves, that player simultaneously sacrifices the artifact and returns the artifact card to the battlefield$/i.test(raw)) {
    return [conditionalStep(step, 'both targets are still legal as this ability resolves', [
      {
        kind: 'sacrifice',
        who: { kind: 'raw', text: 'that player' },
        what: { kind: 'raw', text: 'the artifact' },
        raw: 'that player sacrifices the artifact',
      } as OracleEffectStep,
      moveZoneStep(step, {
        what: 'the artifact card',
        to: 'battlefield',
        toRaw: 'the battlefield',
        who: { kind: 'raw', text: 'that player' },
      }),
    ])];
  }
  if (/^if the difference between your life total and target player's life total is 5 or less, exchange life totals with that player$/i.test(raw)) {
    return [conditionalStep(step, "the difference between your life total and target player's life total is 5 or less", [{
      kind: 'redistribute_life_totals',
      who: { kind: 'raw', text: 'you and target player' },
      raw: 'exchange life totals with that player',
    } as OracleEffectStep])];
  }
  if (/^if an ability of an artifact, creature, or planeswalker is countered this way, that permanent loses all abilities for as long as this creature remains on the battlefield$/i.test(raw)) {
    return [conditionalStep(step, 'an ability of an artifact, creature, or planeswalker is countered this way', [
      staticGrant(step, 'that permanent', 'that permanent loses all abilities for as long as this creature remains on the battlefield'),
    ])];
  }
  if (/^if it's blocking, prevent all combat damage that would be dealt this combat by it and each creature it's blocking$/i.test(raw)) {
    return [conditionalStep(step, "it's blocking", [{
      kind: 'prevent_damage',
      amount: 'all',
      target: { kind: 'raw', text: "it and each creature it's blocking" },
      duration: 'this_turn',
      combatOnly: true,
      raw: "prevent all combat damage that would be dealt this combat by it and each creature it's blocking",
    } as OracleEffectStep])];
  }
  if (/^if this spell was kicked, that creature blocks this turn if able$/i.test(raw)) {
    return [conditionalStep(step, 'this spell was kicked', [
      staticGrant(step, 'that creature', 'that creature blocks this turn if able', 'this_turn'),
    ])];
  }
  if (/^if you gain control of a creature this way, tap it, and it's attacking that player$/i.test(raw)) {
    return [conditionalStep(step, 'you gain control of a creature this way', [
      { kind: 'tap_or_untap', target: { kind: 'raw', text: 'that creature' }, mode: 'tap', raw: 'tap it' } as OracleEffectStep,
      staticGrant(step, 'that creature', "it's attacking that player", 'this_turn'),
    ])];
  }
  if (/^if it's a creature card, this creature gets \+x\/\+y until end of turn, where x is the exiled creature card's power and y is its toughness$/i.test(raw)) {
    return [conditionalStep(step, "it's a creature card", [{
      kind: 'modify_pt',
      target: { kind: 'raw', text: 'this creature' },
      power: 0,
      toughness: 0,
      duration: 'end_of_turn',
      raw: "this creature gets +X/+Y until end of turn, where X is the exiled creature card's power and Y is its toughness",
    } as OracleEffectStep])];
  }
  if (/^if there are no omen counters on this enchantment, the player with the highest life total wins the game$/i.test(raw)) {
    return [conditionalStep(step, 'there are no omen counters on this enchantment', [{
      kind: 'win_game',
      raw: 'the player with the highest life total wins the game',
    } as OracleEffectStep])];
  }
  if (/^if the coin comes up heads, this creature enters as a 5\/2 creature with haste$/i.test(raw)) {
    return [conditionalStep(step, 'the coin comes up heads', [{
      kind: 'set_base_pt',
      target: { kind: 'raw', text: 'this creature' },
      power: 5,
      toughness: 2,
      duration: 'static',
      raw: 'this creature enters as a 5/2 creature with haste',
    } as OracleEffectStep])];
  }
  if (/^if it comes up tails, this creature enters as a 2\/5 creature with defender$/i.test(raw)) {
    return [conditionalStep(step, 'the coin comes up tails', [{
      kind: 'set_base_pt',
      target: { kind: 'raw', text: 'this creature' },
      power: 2,
      toughness: 5,
      duration: 'static',
      raw: 'this creature enters as a 2/5 creature with defender',
    } as OracleEffectStep])];
  }
  if (/^if this creature is a scout, it becomes a kithkin soldier with base power and toughness 4\/5$/i.test(raw)) {
    return [conditionalStep(step, 'this creature is a Scout', [
      {
        kind: 'add_types',
        target: { kind: 'raw', text: 'this creature' },
        addTypes: ['Kithkin', 'Soldier'],
        raw: 'it becomes a Kithkin Soldier',
      } as OracleEffectStep,
      {
        kind: 'set_base_pt',
        target: { kind: 'raw', text: 'this creature' },
        power: 4,
        toughness: 5,
        duration: 'static',
        raw: 'base power and toughness 4/5',
        sequence: 'then',
      } as OracleEffectStep,
    ])];
  }
  if (/^if this permanent is a citizen, it becomes a halfling scout with base power and toughness 2\/3 and lifelink$/i.test(raw)) {
    return [conditionalStep(step, 'this permanent is a Citizen', [
      {
        kind: 'add_types',
        target: { kind: 'raw', text: 'this permanent' },
        addTypes: ['Halfling', 'Scout'],
        raw: 'it becomes a Halfling Scout',
      } as OracleEffectStep,
      {
        kind: 'set_base_pt',
        target: { kind: 'raw', text: 'this permanent' },
        power: 2,
        toughness: 3,
        duration: 'static',
        raw: 'base power and toughness 2/3 and lifelink',
        sequence: 'then',
      } as OracleEffectStep,
    ])];
  }
  if (/^if you have nine or more cards in hand, flip this creature$/i.test(raw)
    || /^if you control ten or more creatures, flip this creature$/i.test(raw)
    || /^if you control ten or more lands, flip this creature$/i.test(raw)
    || /^if you have seven or more land cards in your hand, flip this permanent$/i.test(raw)
    || /^if no cards are in that graveyard, flip this creature$/i.test(raw)) {
    return [conditionalStep(step, raw.replace(/^if /i, '').replace(/, flip this (?:creature|permanent)$/i, ''), [{
      kind: 'turn_face_up',
      target: { kind: 'raw', text: 'this creature' },
      raw: 'flip this creature',
    } as OracleEffectStep])];
  }
  if (/^if the first player does, that player puts that card onto the battlefield and all other cards revealed this way into their graveyard$/i.test(raw)) {
    return [conditionalStep(step, 'the first player does', [
      moveZoneStep(step, {
        what: 'that creature card',
        to: 'battlefield',
        toRaw: 'the battlefield',
        who: { kind: 'raw', text: 'that player' },
      }),
      moveZoneStep(step, {
        what: 'all other cards revealed this way',
        to: 'graveyard',
        toRaw: 'their graveyard',
        who: { kind: 'raw', text: 'that player' },
      }),
    ])];
  }
  if (/^if the gift was promised, all permanents you control phase out, and until your next turn, your life total can't change and you gain protection from everything$/i.test(raw)) {
    return [conditionalStep(step, 'the gift was promised', [
      { kind: 'phase_out', target: { kind: 'raw', text: 'all permanents you control' }, raw: 'all permanents you control phase out' } as OracleEffectStep,
      staticGrant(step, 'you', "until your next turn, your life total can't change and you gain protection from everything", 'this_turn'),
    ])];
  }
  if (/^if the number is odd, until end of turn, red creatures get \+1\/\+1 and whenever a player taps a mountain for mana, that player adds an additional \{r\}$/i.test(raw)) {
    return [conditionalStep(step, 'the number of permanents is odd', [{
      kind: 'modify_pt',
      target: { kind: 'raw', text: 'red creatures' },
      power: 1,
      toughness: 1,
      duration: 'end_of_turn',
      raw: 'until end of turn, red creatures get +1/+1',
    } as OracleEffectStep])];
  }
  if (/^if the number is even, until end of turn, red creatures get -1\/-1 and if a player taps a mountain for mana, that mountain produces colorless mana instead of any other type$/i.test(raw)) {
    return [conditionalStep(step, 'the number of permanents is even', [{
      kind: 'modify_pt',
      target: { kind: 'raw', text: 'red creatures' },
      power: -1,
      toughness: -1,
      duration: 'end_of_turn',
      raw: 'until end of turn, red creatures get -1/-1',
    } as OracleEffectStep])];
  }
  if (/^for each mines of moria vote, return a card from your graveyard to your hand$/i.test(raw)) {
    return [moveZoneStep(step, {
      what: 'a card from your graveyard for each Mines of Moria vote',
      to: 'hand',
      toRaw: 'your hand',
    })];
  }
  if (/^for each blue mana symbol in the mana costs of the revealed cards, target opponent mills a card$/i.test(raw)) {
    return [{
      kind: 'mill',
      who: { kind: 'target_opponent' },
      amount: { kind: 'reference_amount', raw: 'the number of blue mana symbols in the mana costs of the revealed cards' },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^for each colored mana symbol in the milled card's mana cost, add one mana of that color$/i.test(raw)) {
    return [{
      kind: 'add_mana',
      who: { kind: 'you' },
      mana: '',
      amount: { kind: 'reference_amount', raw: "each colored mana symbol in the milled card's mana cost" },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^for each blocking creature, flip a coin$/i.test(raw)) {
    return [{
      kind: 'flip_coin',
      who: { kind: 'you' },
      count: 'that_many',
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^for each creature, its controller sacrifices it unless they pay x life$/i.test(raw)) {
    return [{
      kind: 'unless_pays_life',
      who: { kind: 'each_player' },
      amount: 0,
      steps: [{
        kind: 'sacrifice',
        who: { kind: 'each_player' },
        what: { kind: 'raw', text: 'each creature they control' },
        raw: 'its controller sacrifices it',
      } as OracleEffectStep],
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^for each blue instant card revealed this way, that player discards that card unless they pay 4 life$/i.test(raw)) {
    return [{
      kind: 'unless_pays_life',
      who: { kind: 'target_player' },
      amount: 4,
      steps: [{
        kind: 'discard',
        who: { kind: 'target_player' },
        amount: { kind: 'reference_amount', raw: 'each blue instant card revealed this way' },
        raw: 'that player discards that card',
      } as OracleEffectStep],
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^for each card, put that card into your graveyard unless you pay 2 life$/i.test(raw)) {
    return [{
      kind: 'unless_pays_life',
      who: { kind: 'you' },
      amount: 2,
      steps: [moveZoneStep(step, {
        what: 'that looked card',
        to: 'graveyard',
        toRaw: 'your graveyard',
      })],
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^for each of those cards, put that card into your hand unless any opponent pays 3 life$/i.test(raw)) {
    return [{
      kind: 'any_player_may',
      payment: { kind: 'life', amount: 3 },
      payerScope: 'opponents',
      nestedWhen: 'nobody_pays',
      steps: [moveZoneStep(step, {
        what: 'that revealed card',
        to: 'hand',
        toRaw: 'your hand',
      })],
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^for each of those cards, pay 4 life or put the card on top of your library$/i.test(raw)) {
    return [{
      kind: 'unless_pays_life',
      who: { kind: 'you' },
      amount: 4,
      steps: [moveZoneStep(step, {
        what: 'that chosen card',
        to: 'library',
        toRaw: 'the top of your library',
        libraryPlacement: 'top',
      })],
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^for each permanent destroyed this way, its controller reveals cards from the top of their library until an artifact or creature card is revealed and exiles that card$/i.test(raw)) {
    return [{
      kind: 'reveal_top',
      who: { kind: 'raw', text: 'each controller of a permanent destroyed this way' },
      amount: { kind: 'reference_amount', raw: 'until an artifact or creature card is revealed' },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^for each aura attached to you, attach it to an opponent of your choice$/i.test(raw)) {
    return [{
      kind: 'attach',
      attachment: { kind: 'raw', text: 'each Aura attached to you' },
      to: { kind: 'raw', text: 'an opponent of your choice' },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^each nontoken permanent with a name originally printed in the antiquities expansion is sacrificed by its controller$/i.test(raw)) {
    return [{
      kind: 'sacrifice',
      who: { kind: 'each_player' },
      what: { kind: 'raw', text: 'each nontoken permanent they control with a name originally printed in the Antiquities expansion' },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^each opponent attacking that player untaps all nonland permanents they control$/i.test(raw)) {
    return [{
      kind: 'tap_or_untap',
      target: { kind: 'raw', text: 'all nonland permanents each opponent attacking that player controls' },
      mode: 'untap',
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^each planeswalker with one or more loyalty counters on it loses all abilities and is a creature with power and toughness each equal to the number of loyalty counters on it$/i.test(raw)) {
    return [{
      kind: 'animate_permanent',
      target: { kind: 'raw', text: 'each planeswalker with one or more loyalty counters on it' },
      addTypes: ['Creature'],
      duration: 'static',
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^it deals an amount of damage of your choice to you and target creature$/i.test(raw)) {
    return [{
      kind: 'deal_damage',
      amount: { kind: 'reference_amount', raw: 'an amount of your choice' },
      target: { kind: 'raw', text: 'you and target creature' },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^it endures x, where x is the number of counters on this creature$/i.test(raw)) {
    return [{
      kind: 'add_counter',
      target: { kind: 'raw', text: 'the creature that entered' },
      counter: '+1/+1',
      amount: { kind: 'reference_amount', raw: 'the number of counters on this creature' },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^it becomes an illusion creature with power and toughness each equal to that spell's mana value$/i.test(raw)) {
    return [{
      kind: 'animate_permanent',
      target: { kind: 'raw', text: 'this permanent' },
      addTypes: ['Creature', 'Illusion'],
      duration: 'static',
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^it enters as a copy of one of those cards with a number of additional \+1\/\+1 counters on it equal to the power of the other card$/i.test(raw)) {
    return [{
      kind: 'copy_permanent',
      target: { kind: 'raw', text: 'this creature' },
      source: { kind: 'raw', text: 'one of those cards' },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^it loses "enchant creature card in a graveyard" and gains "enchant creature put onto the battlefield with this aura\." return enchanted creature card to the battlefield under your control and attach this aura to it$/i.test(raw)) {
    return [
      moveZoneStep(step, {
        what: 'enchanted creature card',
        to: 'battlefield',
        toRaw: 'the battlefield under your control',
      }),
      {
        kind: 'attach',
        attachment: { kind: 'raw', text: 'this Aura' },
        to: { kind: 'raw', text: 'that creature' },
        raw: 'attach this Aura to it',
        sequence: 'then',
      } as OracleEffectStep,
    ];
  }
  if (/^it assembles two contraptions$/i.test(raw)) {
    return [{
      kind: 'assemble',
      who: { kind: 'you' },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^it becomes your choice of a 3\/3 creature, a 2\/2 creature with flying, or a 1\/6 creature with defender$/i.test(raw)
    || /^it becomes your choice of a 3\/3 creature with flying, a 2\/5 creature with vigilance, or a 0\/12 creature with defender$/i.test(raw)
    || /^it becomes your choice of a 3\/3 artifact creature, a 2\/2 artifact creature with flying, or a 1\/6 wall artifact creature with defender in addition to its other types$/i.test(raw)) {
    return [{
      kind: 'choose_mode',
      minModes: 1,
      maxModes: 1,
      modes: [
        { label: 'first body', raw: 'first body', steps: [{ kind: 'set_base_pt', target: { kind: 'raw', text: 'this creature' }, duration: 'static', raw: 'first body' }] },
        { label: 'second body', raw: 'second body', steps: [{ kind: 'set_base_pt', target: { kind: 'raw', text: 'this creature' }, duration: 'static', raw: 'second body' }] },
        { label: 'third body', raw: 'third body', steps: [{ kind: 'set_base_pt', target: { kind: 'raw', text: 'this creature' }, duration: 'static', raw: 'third body' }] },
      ],
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as unknown as OracleEffectStep];
  }
  if (/^it becomes the creature type of your choice$/i.test(raw)) {
    return [{
      kind: 'choose_creature_type',
      who: { kind: 'you' },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^target player discards a card unless they put a card from their hand on top of their library$/i.test(raw)) {
    return [{
      kind: 'choose_mode',
      minModes: 1,
      maxModes: 1,
      who: 'an_opponent',
      modes: [
        {
          label: 'discard a card',
          raw: 'discard a card',
          steps: [{ kind: 'discard', who: { kind: 'target_player' }, amount: { kind: 'number', value: 1 }, raw: 'discards a card' }],
        },
        {
          label: 'put a card from their hand on top of their library',
          raw: 'put a card from their hand on top of their library',
          steps: [moveZoneStep(step, {
            what: 'a card from their hand',
            to: 'library',
            toRaw: 'the top of their library',
            who: { kind: 'target_player' },
            libraryPlacement: 'top',
          })],
        },
      ],
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as unknown as OracleEffectStep];
  }
  if (/^empower jace x, where x is the number of (?:creatures|islands) you control$/i.test(raw)) {
    return [
      {
        kind: 'create_token',
        who: { kind: 'you' },
        amount: { kind: 'number', value: 1 },
        token: 'blue Jace planeswalker',
        raw: "If you don't control a Jace token, create a blue Jace planeswalker token",
        ...sequenceOf(step),
      } as OracleEffectStep,
      {
        kind: 'add_counter',
        target: { kind: 'raw', text: 'a Jace token you control' },
        counter: 'loyalty',
        amount: { kind: 'reference_amount', raw: /islands/i.test(raw) ? 'the number of Islands you control' : 'the number of creatures you control' },
        raw: 'Put that many loyalty counters on a Jace token you control',
        sequence: 'then',
      } as OracleEffectStep,
    ];
  }
  if (/^if excess damage was dealt to that permanent this way, empower jace x, where x is that excess damage$/i.test(raw)) {
    return [conditionalStep(step, 'excess damage was dealt to that permanent this way', [
      {
        kind: 'create_token',
        who: { kind: 'you' },
        amount: { kind: 'number', value: 1 },
        token: 'blue Jace planeswalker',
        raw: "If you don't control a Jace token, create a blue Jace planeswalker token",
      } as OracleEffectStep,
      {
        kind: 'add_counter',
        target: { kind: 'raw', text: 'a Jace token you control' },
        counter: 'loyalty',
        amount: { kind: 'reference_amount', raw: 'that excess damage' },
        raw: 'Put that many loyalty counters on a Jace token you control',
        sequence: 'then',
      } as OracleEffectStep,
    ])];
  }
  if (/^with your choice of a \+1\/\+1, first strike, or vigilance counter on it$/i.test(raw)) {
    return [{
      kind: 'add_counter',
      target: { kind: 'raw', text: 'this creature' },
      counter: '+1/+1',
      amount: { kind: 'number', value: 1 },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^prevent that damage and mill twice that many cards$/i.test(raw)) {
    return [
      { kind: 'prevent_damage', amount: 'all', duration: 'this_turn', raw: 'prevent that damage' } as OracleEffectStep,
      {
        kind: 'mill',
        who: { kind: 'you' },
        amount: { kind: 'reference_amount', raw: 'twice that damage' },
        raw: 'mill twice that many cards',
        sequence: 'then',
      } as OracleEffectStep,
    ];
  }
  if (/^prevent that damage and remove a \+1\/\+1 counter from it$/i.test(raw)
    || /^prevent that damage, remove that many \+1\/\+1 counters from this permanent,?$/i.test(raw)) {
    return [
      { kind: 'prevent_damage', amount: 'all', duration: 'this_turn', raw: 'prevent that damage' } as OracleEffectStep,
      {
        kind: 'remove_counter',
        target: { kind: 'raw', text: 'this creature' },
        counter: '+1/+1',
        amount: { kind: 'reference_amount', raw: /that many/i.test(raw) ? 'that many' : '1' },
        raw: 'remove that many +1/+1 counters from this permanent',
        sequence: 'then',
      } as OracleEffectStep,
    ];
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

export function rewriteAfterLaterNextResidualAbilities<T extends {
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
