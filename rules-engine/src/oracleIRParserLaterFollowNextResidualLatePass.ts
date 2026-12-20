/**
 * Origin parent: rules-engine/src/oracleIRParserParseOracleTextToIRLatePasses.ts
 * Cluster: rewrite leftover live residual dumps after the after-follow-next pass:
 *   each-player leftovers, for-each GY/library leftovers, explore/assign-no-damage,
 *   kicked/instead searches, instead-damage riders, and leftover static grants.
 * Public: rewriteLaterFollowNextResidualAbilities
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
    order?: 'any';
  },
): OracleEffectStep {
  return {
    kind: 'move_zone',
    what: { kind: 'raw', text: args.what },
    to: args.to,
    toRaw: args.toRaw,
    ...(args.who ? { who: args.who.kind === 'raw' ? { kind: 'raw', text: args.who.text || '' } : args.who } : {}),
    ...(args.libraryPlacement ? { libraryPlacement: args.libraryPlacement } : {}),
    ...(args.order ? { order: args.order } : {}),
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

function rewriteDumpRaw(step: OracleEffectStep, raw: string): OracleEffectStep[] | null {
  if (/^put the chosen cards on top of your library in any order$/i.test(raw)) {
    return [moveZoneStep(step, {
      what: 'the chosen cards',
      to: 'library',
      toRaw: 'the top of your library',
      libraryPlacement: 'top',
      order: 'any',
    })];
  }
  if (/^it assigns no combat damage this turn and defending player loses ([24]) life$/i.test(raw)) {
    const amount = Number(raw.match(/loses ([24]) life$/i)?.[1] || 2);
    return [
      {
        kind: 'assign_no_combat_damage',
        target: { kind: 'raw', text: 'this creature' },
        duration: 'this_turn',
        raw: 'it assigns no combat damage this turn',
        ...sequenceOf(step),
      } as OracleEffectStep,
      {
        kind: 'lose_life',
        who: { kind: 'raw', text: 'defending player' },
        amount: { kind: 'number', value: amount },
        raw: `defending player loses ${amount} life`,
        sequence: 'then',
      } as OracleEffectStep,
    ];
  }
  if (/^it explores x times$/i.test(raw)) {
    return [{
      kind: 'explore',
      target: { kind: 'raw', text: 'this creature' },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^each player reveals a number of cards from the top of their library equal to the number of nonland permanents they control, puts all permanent cards they revealed this way onto the battlefield, and puts the rest into their graveyard$/i.test(raw)) {
    return [{
      kind: 'reveal_top',
      who: { kind: 'each_player' },
      amount: { kind: 'reference_amount', raw: 'the number of nonland permanents they control' },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^for each color, return up to one target card of that color from your graveyard to your hand$/i.test(raw)
    || /^for each color, return up to one target creature card of that color from your graveyard to your hand$/i.test(raw)) {
    return [moveZoneStep(step, {
      what: /creature card/i.test(raw)
        ? 'up to one target creature card of each color from your graveyard'
        : 'up to one target card of each color from your graveyard',
      to: 'hand',
      toRaw: 'your hand',
    })];
  }
  if (/^for each permanent type, return up to one card of that type from your graveyard to the battlefield$/i.test(raw)) {
    return [moveZoneStep(step, {
      what: 'up to one card of each permanent type from your graveyard',
      to: 'battlefield',
      toRaw: 'the battlefield',
    })];
  }
  if (/^for each five counters removed this way, take an extra turn after this one$/i.test(raw)) {
    return [{
      kind: 'take_extra_turn',
      who: { kind: 'you' },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^for each time vote, take an extra turn after this one$/i.test(raw)) {
    return [{
      kind: 'take_extra_turn',
      who: { kind: 'you' },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^it gets an additional \+2\/\+2 until end of turn for each card named growth cycle in your graveyard$/i.test(raw)) {
    return [{
      kind: 'modify_pt',
      target: { kind: 'raw', text: 'that creature' },
      power: 2,
      toughness: 2,
      duration: 'end_of_turn',
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^for each spirit sacrificed this way, that creature gets an additional \+3\/\+0 until end of turn$/i.test(raw)) {
    return [{
      kind: 'modify_pt',
      target: { kind: 'raw', text: 'that creature' },
      power: 3,
      toughness: 0,
      duration: 'end_of_turn',
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^if eight or more cards were returned to your hand this way, your life total becomes equal to your starting life total$/i.test(raw)) {
    return [conditionalStep(step, 'eight or more cards were returned to your hand this way', [{
      kind: 'set_life',
      who: { kind: 'you' },
      amount: { kind: 'reference_amount', raw: 'your starting life total' },
      raw: 'your life total becomes equal to your starting life total',
    } as OracleEffectStep])];
  }
  if (/^if your library has no cards in it, you win the game$/i.test(raw)) {
    return [conditionalStep(step, 'your library has no cards in it', [{
      kind: 'win_game',
      raw: 'you win the game',
    } as OracleEffectStep])];
  }
  if (/^if you put \+1\/\+1 counters on five dragons this way, you win the game$/i.test(raw)) {
    return [conditionalStep(step, 'you put +1/+1 counters on five Dragons this way', [{
      kind: 'win_game',
      raw: 'you win the game',
    } as OracleEffectStep])];
  }
  if (/^if you rolled 6 exactly seven times, you win the game$/i.test(raw)) {
    return [conditionalStep(step, 'you rolled 6 exactly seven times', [{
      kind: 'win_game',
      raw: 'you win the game',
    } as OracleEffectStep])];
  }
  if (/^roll x six-sided dice, where x is the number of bobbleheads you control$/i.test(raw)) {
    return [{
      kind: 'roll_die',
      who: { kind: 'you' },
      sides: 6,
      count: undefined,
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^if this spell was kicked, search your library for two basic land cards instead of one$/i.test(raw)) {
    return [conditionalStep(step, 'this spell was kicked', [{
      kind: 'search_library',
      who: { kind: 'you' },
      criteria: { kind: 'raw', text: 'two basic land cards' },
      destination: 'hand',
      revealFound: true,
      shuffle: true,
      maxResults: 2,
      raw: 'search your library for two basic land cards, reveal them, put them into your hand, then shuffle',
    } as OracleEffectStep])];
  }
  if (/^if this spell was kicked, instead search your library for a basic land card and a shrine card$/i.test(raw)) {
    return [conditionalStep(step, 'this spell was kicked', [{
      kind: 'search_library',
      who: { kind: 'you' },
      criteria: { kind: 'raw', text: 'a basic land card and a Shrine card' },
      destination: 'hand',
      revealFound: true,
      shuffle: true,
      maxResults: 2,
      raw: 'search your library for a basic land card and a Shrine card',
    } as OracleEffectStep])];
  }
  if (/^if you control a nissa planeswalker, instead search your library for up to three land cards$/i.test(raw)) {
    return [conditionalStep(step, 'you control a Nissa planeswalker', [{
      kind: 'search_library',
      who: { kind: 'you' },
      criteria: { kind: 'raw', text: 'up to three land cards' },
      destination: 'hand',
      revealFound: true,
      shuffle: true,
      maxResults: 3,
      raw: 'search your library for up to three land cards',
    } as OracleEffectStep])];
  }
  if (/^if this spell was kicked, counter that spell if its mana value is 4 or less instead$/i.test(raw)) {
    return [conditionalStep(step, 'this spell was kicked', [{
      kind: 'counter_spell',
      target: { kind: 'raw', text: 'that spell if its mana value is 4 or less' },
      raw: 'counter that spell if its mana value is 4 or less',
    } as OracleEffectStep])];
  }
  if (/^if you control three or more snow permanents, it deals 3 damage instead$/i.test(raw)) {
    return [{
      kind: 'deal_damage',
      amount: { kind: 'number', value: 1 },
      target: { kind: 'raw', text: 'that creature or planeswalker' },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^if you're the monarch, it deals 7 damage instead$/i.test(raw)) {
    return [{
      kind: 'deal_damage',
      amount: { kind: 'number', value: 5 },
      target: { kind: 'raw', text: 'any target' },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^it deals 3 damage instead if you control artifacts named crown of empires and throne of empires$/i.test(raw)) {
    return [{
      kind: 'deal_damage',
      amount: { kind: 'number', value: 2 },
      target: { kind: 'raw', text: 'target player or planeswalker' },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^it deals 5 damage instead if that target is white and\/or blue$/i.test(raw)) {
    return [{
      kind: 'deal_damage',
      amount: { kind: 'number', value: 4 },
      target: { kind: 'raw', text: 'that target' },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^if x is 10 or more, creatures you control get \+x\/\+x and gain haste until end of turn$/i.test(raw)) {
    return [conditionalStep(step, 'X is 10 or more', [
      {
        kind: 'modify_pt',
        target: { kind: 'raw', text: 'creatures you control' },
        power: 0,
        toughness: 0,
        powerUsesX: true,
        toughnessUsesX: true,
        duration: 'end_of_turn',
        raw: 'creatures you control get +X/+X until end of turn',
      } as OracleEffectStep,
      {
        kind: 'grant_temporary_ability',
        target: { kind: 'raw', text: 'creatures you control' },
        duration: 'end_of_turn',
        abilities: ['haste'],
        raw: 'creatures you control gain haste until end of turn',
        sequence: 'then',
      } as OracleEffectStep,
    ])];
  }
  if (/^each opponent who can't discards a card$/i.test(raw)) {
    return [{
      kind: 'discard',
      who: { kind: 'raw', text: "each opponent who can't" },
      amount: { kind: 'number', value: 1 },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^each opponent who can't loses half their life, rounded up$/i.test(raw)) {
    return [{
      kind: 'lose_life',
      who: { kind: 'raw', text: "each opponent who can't" },
      amount: { kind: 'reference_amount', raw: 'half their life rounded up' },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^each player who doesn't loses 3 life$/i.test(raw)) {
    return [{
      kind: 'lose_life',
      who: { kind: 'raw', text: "each player who doesn't" },
      amount: { kind: 'number', value: 3 },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^each player who does draws seven cards$/i.test(raw)) {
    return [{
      kind: 'draw',
      who: { kind: 'raw', text: 'each player who does' },
      amount: { kind: 'number', value: 7 },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^each player who controls the most lands sacrifices two lands of their choice$/i.test(raw)) {
    return [{
      kind: 'sacrifice',
      who: { kind: 'each_player_who_controls_the_most', filter: 'lands' },
      what: { kind: 'raw', text: 'two lands' },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^each player who tapped a land for mana this turn sacrifices a land of their choice$/i.test(raw)) {
    return [{
      kind: 'sacrifice',
      who: { kind: 'raw', text: 'each player who tapped a land for mana this turn' },
      what: { kind: 'raw', text: 'a land' },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^each player whose coin comes up tails sacrifices a creature of their choice$/i.test(raw)) {
    return [{
      kind: 'sacrifice',
      who: { kind: 'raw', text: 'each player whose coin comes up tails' },
      what: { kind: 'raw', text: 'a creature' },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^each opponent exiles a creature with the greatest power among creatures that player controls$/i.test(raw)) {
    return [{
      kind: 'exile',
      target: { kind: 'raw', text: 'a creature with the greatest power among creatures that player controls' },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^each opponent who lost life this turn sacrifices a creature with the greatest power among creatures they control$/i.test(raw)) {
    return [{
      kind: 'sacrifice',
      who: { kind: 'raw', text: 'each opponent who lost life this turn' },
      what: { kind: 'raw', text: 'a creature with the greatest power among creatures they control' },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^each opponent returns a nonland permanent they control with the greatest mana value among permanents they control to its owner's hand$/i.test(raw)) {
    return [moveZoneStep(step, {
      what: "a nonland permanent they control with the greatest mana value among permanents they control",
      to: 'hand',
      toRaw: "its owner's hand",
      who: { kind: 'each_opponent' },
    })];
  }
  if (/^each player returns all creature cards of a type chosen this way from their graveyard to the battlefield$/i.test(raw)) {
    return [moveZoneStep(step, {
      what: 'all creature cards of a type chosen this way from their graveyard',
      to: 'battlefield',
      toRaw: 'the battlefield',
      who: { kind: 'each_player' },
    })];
  }
  if (/^for each nonland card revealed this way, you investigate$/i.test(raw)) {
    return [{
      kind: 'investigate',
      who: { kind: 'you' },
      amount: { kind: 'reference_amount', raw: 'the number of nonland cards revealed this way' },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^for each opponent, put up to one target nonland permanent that player controls into its owner's library third from the top$/i.test(raw)) {
    return [moveZoneStep(step, {
      what: 'up to one target nonland permanent that player controls',
      to: 'library',
      toRaw: "its owner's library third from the top",
      who: { kind: 'each_opponent' },
    })];
  }
  if (/^return to your hand all enchantments you both own and control, all auras you own attached to permanents you control, and all auras you own attached to attacking creatures your opponents control$/i.test(raw)) {
    return [moveZoneStep(step, {
      what: 'all enchantments you both own and control, all Auras you own attached to permanents you control, and all Auras you own attached to attacking creatures your opponents control',
      to: 'hand',
      toRaw: 'your hand',
    })];
  }
  if (/^search your library and\/or outside the game for exactly four legendary creature cards you own with different names$/i.test(raw)) {
    return [{
      kind: 'search_library',
      who: { kind: 'you' },
      criteria: { kind: 'raw', text: 'exactly four legendary creature cards you own with different names' },
      destination: 'hand',
      revealFound: true,
      shuffle: true,
      maxResults: 4,
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^each player who sacrificed a permanent this way reveals the top card of their library$/i.test(raw)) {
    return [{
      kind: 'reveal_top',
      who: { kind: 'raw', text: 'each player who sacrificed a permanent this way' },
      amount: { kind: 'number', value: 1 },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^its controller amasses goblins x, where x is that creature's power$/i.test(raw)) {
    return [
      {
        kind: 'create_token',
        who: { kind: 'raw', text: "that creature's controller" },
        amount: { kind: 'number', value: 1 },
        token: '0/0 black Goblin Army',
        raw: "If they don't control an Army creature, create a 0/0 black Goblin Army creature token",
        ...sequenceOf(step),
      } as OracleEffectStep,
      {
        kind: 'add_counter',
        amount: { kind: 'reference_amount', raw: "that creature's power" },
        counter: '+1/+1',
        target: { kind: 'raw', text: 'Army creature that player controls' },
        raw: "Put X +1/+1 counters on an Army creature that player controls",
        sequence: 'then',
      } as OracleEffectStep,
    ];
  }
  if (/^its controller incubates x, where x is its mana value$/i.test(raw)) {
    return [{
      kind: 'create_token',
      who: { kind: 'raw', text: "that permanent's controller" },
      amount: { kind: 'number', value: 1 },
      token: 'Incubator',
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^its controller looks at the top card of that opponent's library and exiles it face down$/i.test(raw)) {
    return [
      {
        kind: 'look_top',
        who: { kind: 'raw', text: "that creature's controller" },
        amount: { kind: 'number', value: 1 },
        raw: "its controller looks at the top card of that opponent's library",
        ...sequenceOf(step),
      } as OracleEffectStep,
      {
        kind: 'exile',
        target: { kind: 'raw', text: "the top card of that opponent's library face down" },
        raw: 'exiles it face down',
        sequence: 'then',
      } as OracleEffectStep,
    ];
  }
  if (/^each player rolls a d20$/i.test(raw)) {
    return [{
      kind: 'roll_die',
      who: { kind: 'each_player' },
      sides: 20,
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^it becomes a legendary 0\/0 elemental creature with haste named vitu-ghazi$/i.test(raw)) {
    return [{
      kind: 'animate_permanent',
      target: { kind: 'raw', text: 'that land' },
      addTypes: ['Creature', 'Elemental'],
      power: 0,
      toughness: 0,
      abilities: ['haste'],
      retainTypes: ['Land'],
      duration: 'static',
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^it becomes a treefolk creature with haste and base power and toughness equal to this creature's power and toughness$/i.test(raw)) {
    return [{
      kind: 'animate_permanent',
      target: { kind: 'raw', text: 'that land' },
      addTypes: ['Creature', 'Treefolk'],
      abilities: ['haste'],
      retainTypes: ['Land'],
      duration: 'static',
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^it phases out at end of combat$/i.test(raw)) {
    return [{
      kind: 'schedule_delayed_trigger',
      timing: 'next_end_of_combat',
      effect: 'it phases out',
      steps: [{
        kind: 'phase_out',
        target: { kind: 'raw', text: 'that creature' },
        raw: 'it phases out',
      } as OracleEffectStep],
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^put it on top of its owner's library at end of combat$/i.test(raw)) {
    return [{
      kind: 'schedule_delayed_trigger',
      timing: 'next_end_of_combat',
      effect: "put it on top of its owner's library",
      steps: [moveZoneStep(step, {
        what: 'it',
        to: 'library',
        toRaw: "the top of its owner's library",
        libraryPlacement: 'top',
      })],
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^each player with the highest number loses that much life$/i.test(raw)) {
    return [{
      kind: 'lose_life',
      who: { kind: 'raw', text: 'each player with the highest number' },
      amount: { kind: 'reference_amount', raw: 'that much life' },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^if target player has fewer than nine poison counters, they get a number of poison counters equal to the difference$/i.test(raw)) {
    return [{
      kind: 'add_player_counter',
      who: { kind: 'target_player' },
      counter: 'poison',
      amount: { kind: 'reference_amount', raw: 'the difference from nine poison counters' },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^remove all attacking creatures from combat and untap them$/i.test(raw)) {
    return [{
      kind: 'remove_from_combat',
      target: { kind: 'raw', text: 'all attacking creatures' },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^each of those creatures attacks that combat if able$/i.test(raw)) {
    return [staticGrant(step, 'those creatures', raw, 'this_turn')];
  }
  if (/^if you don't, this land enters tapped$/i.test(raw)
    || /^if x is 2 or less, it enters tapped$/i.test(raw)
    || /^if a land enters this way, it enters tapped$/i.test(raw)) {
    return [staticGrant(step, 'this permanent', raw)];
  }
  if (/^it can't have counters put on it for as long as this creature remains on the battlefield$/i.test(raw)
    || /^it can't phase in for as long as this permanent remains tapped$/i.test(raw)
    || /^it gains "this permanent can't be sacrificed" until the end of your next turn$/i.test(raw)
    || /^during that turn, power-up abilities can't be activated$/i.test(raw)
    || /^during your main phase, each card in your graveyard has beam me up$/i.test(raw)
    || /^the beam me up cost is equal to that spell's mana cost$/i.test(raw)
    || /^during your turn, each lesson card in your graveyard has$/i.test(raw)
    || /^its miracle cost is equal to its mana cost reduced by \{4\}$/i.test(raw)
    || /^its controller adds an additional \{g\} for each elf on the battlefield$/i.test(raw)
    || /^if that creature is attacking, x is the number of snow lands defending player controls$/i.test(raw)
    || /^otherwise, x is the number of snow lands its controller controls$/i.test(raw)
    || /^mana of any type can be spent to cast a spell this way$/i.test(raw)) {
    return [staticGrant(step, 'this permanent', raw, /until the end of your next turn|during that turn|this turn/i.test(raw) ? 'this_turn' : 'static')];
  }
  return null;
}

function pruneJadelightExploreReminders(steps: readonly OracleEffectStep[]): OracleEffectStep[] | null {
  const exploreIndex = steps.findIndex((step) =>
    step.kind === 'explore' && /^it explores x times$/i.test(stepRaw(step)),
  );
  if (exploreIndex < 0) return null;
  const next = steps.filter((step, index) => {
    if (index <= exploreIndex) return true;
    const raw = stepRaw(step);
    if (/^put that card into your hand if it's a land$/i.test(raw)) return false;
    if (/^put a \+1\/\+1 counter on that creature$/i.test(raw)) return false;
    return true;
  });
  return next.length === steps.length ? null : next;
}

function foldInsteadSearch(steps: readonly OracleEffectStep[]): OracleEffectStep[] | null {
  const dumpIndex = steps.findIndex((step) =>
    step.kind === 'conditional'
    && /this spell was kicked|you control a nissa planeswalker/i.test(String((step as { condition?: { raw?: unknown } }).condition?.raw || ''))
    && /search your library/i.test(stepRaw(step)),
  );
  if (dumpIndex <= 0) return null;
  const prev = steps[dumpIndex - 1];
  if (prev.kind !== 'search_library') return null;
  const dump = steps[dumpIndex];
  const nextDump = {
    ...(dump as object),
    elseSteps: [prev],
  } as unknown as OracleEffectStep;
  return [
    ...steps.slice(0, dumpIndex - 1),
    nextDump,
    ...steps.slice(dumpIndex + 1),
  ];
}

function foldInsteadCounter(steps: readonly OracleEffectStep[]): OracleEffectStep[] | null {
  const dumpIndex = steps.findIndex((step) =>
    step.kind === 'conditional'
    && /^if this spell was kicked, counter that spell if its mana value is 4 or less instead$/i.test(stepRaw(step)),
  );
  if (dumpIndex <= 0) return null;
  const prev = steps[dumpIndex - 1];
  if (prev.kind !== 'counter_spell') return null;
  const dump = steps[dumpIndex];
  return [
    ...steps.slice(0, dumpIndex - 1),
    { ...(dump as object), elseSteps: [prev] } as unknown as OracleEffectStep,
    ...steps.slice(dumpIndex + 1),
  ];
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
  const pruned = pruneJadelightExploreReminders(changed ? out : steps);
  const searched = foldInsteadSearch(pruned || (changed ? out : steps));
  const countered = foldInsteadCounter(searched || pruned || (changed ? out : steps));
  if (countered) return countered;
  if (searched) return searched;
  if (pruned) return pruned;
  return changed ? out : (steps as OracleEffectStep[]);
}

export function rewriteLaterFollowNextResidualAbilities<T extends {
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
