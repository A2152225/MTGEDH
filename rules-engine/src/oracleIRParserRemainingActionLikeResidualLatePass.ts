/**
 * Origin parent: rules-engine/src/oracleIRParserParseOracleTextToIRLatePasses.ts
 * Cluster: rewrite remaining unique action-like residual dumps after the first
 *   look/reveal/each-player pass — cloak look-choose, leftover reveal-until,
 *   look-hand, named as-enters / each-player choices, leftover may-put/cast,
 *   continuous skip-untap/upkeep, and name-exile searches.
 * Public: rewriteRemainingActionLikeResidualAbilities
 * Leaf must not import oracleIR.ts or oracleIRParserParseOracleTextToIRLatePasses.ts.
 */

import type { OracleEffectStep } from './oracleIR-handlers/oracleIREffectStep';
import type { OraclePlayerSelector, OracleQuantity } from './oracleIR-handlers/oracleIRSharedTypes';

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

function isResidualDump(step: OracleEffectStep): boolean {
  return step.kind === 'grant_static_ability' || step.kind === 'unknown';
}

function sequenceOf(step: OracleEffectStep): { sequence?: 'then' } {
  return (step as { sequence?: 'then' }).sequence ? { sequence: 'then' } : {};
}

function stripChapterPrefix(raw: string): string {
  return raw
    .replace(/^(?:[ivx]+(?:,\s*[ivx]+)*)\s*-\s*/i, '')
    .replace(/^(?:sonic wings|mind swap)\s*-\s*/i, '')
    .trim();
}

const COUNT_WORDS: Record<string, number> = {
  a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5,
  six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twenty: 20,
};

function qtyFromToken(token: string): OracleQuantity {
  if (/^x$/i.test(token)) return { kind: 'x' };
  const word = COUNT_WORDS[token.toLowerCase()];
  if (word != null) return { kind: 'number', value: word };
  const parsed = Number.parseInt(token, 10);
  return Number.isFinite(parsed) && parsed > 0
    ? { kind: 'number', value: parsed }
    : { kind: 'reference_amount', raw: token };
}

function whoFromEachSubject(raw: string): OraclePlayerSelector {
  const text = raw.toLowerCase();
  if (/\beach other player\b|\beach opponent\b/.test(text)) return { kind: 'each_opponent' };
  if (/\beach player\b/.test(text)) return { kind: 'each_player' };
  return { kind: 'each_player' };
}

function parseCloakLookChoose(step: OracleEffectStep, raw: string): OracleEffectStep[] | null {
  const match = raw.match(
    /^look at the top (a|an|one|two|three|four|five|six|seven|eight|nine|ten|\d+) cards of your library, cloak (one|two|three|\d+) of them,?\s*(?:and\s+)?put the rest on the bottom of your library/i,
  );
  if (!match) return null;
  return [{
    kind: 'look_choose_from_top',
    who: { kind: 'you' },
    amount: qtyFromToken(String(match[1] || '1')),
    selectorText: `${String(match[2] || 'one').toLowerCase()} of them`,
    destination: 'battlefield',
    nonMatchRest: 'library_bottom',
    restOrder: 'any',
    raw: stepRaw(step),
    ...sequenceOf(step),
  } as OracleEffectStep];
}

function parseLookHand(step: OracleEffectStep, raw: string): OracleEffectStep[] | null {
  if (/^look at its controller's hand$/i.test(raw)) {
    return [{
      kind: 'look_hand',
      who: { kind: 'controller_of_referenced_object' },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  return null;
}

function parseLookEachTop(step: OracleEffectStep, raw: string): OracleEffectStep[] | null {
  const match = raw.match(/^look at the top (?:(a|an|one|two|three|\d+) cards?|card) of each player's library$/i);
  if (!match) return null;
  return [{
    kind: 'look_top',
    who: { kind: 'each_player' },
    amount: qtyFromToken(String(match[1] || '1')),
    raw: stepRaw(step),
    ...sequenceOf(step),
  } as OracleEffectStep];
}

function parseLookPiles(step: OracleEffectStep, raw: string): OracleEffectStep[] | null {
  if (!/^look at the cards in (?:the other pile|each pile)$/i.test(raw)) return null;
  return [{
    kind: 'player_choice',
    choice: 'generic',
    who: { kind: 'you' },
    raw: stepRaw(step),
    ...sequenceOf(step),
  } as OracleEffectStep];
}

function revealUntilSteps(
  step: OracleEffectStep,
  who: OraclePlayerSelector,
  until: string,
  put?: { destination: 'hand' | 'battlefield'; restBottom?: boolean },
): OracleEffectStep[] {
  const untilRaw = /^x /i.test(until) ? `until they reveal X ${until.replace(/^x /i, '')}` : `until they reveal ${until}`;
  const steps: OracleEffectStep[] = [{
    kind: 'reveal_top',
    who,
    amount: { kind: 'reference_amount', raw: untilRaw },
    raw: stepRaw(step),
    ...sequenceOf(step),
  } as OracleEffectStep];
  if (put) {
    steps.push({
      kind: 'move_zone',
      what: { kind: 'raw', text: 'that card' },
      to: put.destination,
      toRaw: put.destination === 'hand' ? 'your hand' : 'the battlefield',
      who,
      raw: stepRaw(step),
    } as OracleEffectStep);
    if (put.restBottom) {
      steps.push({
        kind: 'put_on_bottom',
        who,
        what: { kind: 'raw', text: 'the rest' },
        order: 'random',
        raw: stepRaw(step),
      } as OracleEffectStep);
    }
  }
  return steps;
}

function parseRevealUntilRemaining(step: OracleEffectStep, raw: string): OracleEffectStep[] | null {
  const self = raw.match(
    /^reveal cards from the top of your library until you reveal (.+?)(?:\. put that card into your hand(?: and the rest on the bottom of your library(?: in a random order)?)?)?$/i,
  );
  if (self) {
    const putHand = /put that card into your hand/i.test(raw);
    return revealUntilSteps(step, { kind: 'you' }, String(self[1] || '').trim(), putHand
      ? { destination: 'hand', restBottom: /bottom of your library/i.test(raw) }
      : undefined);
  }

  const forEach = raw.match(
    /^for each (?:of those creatures|(?:creature|permanent) exiled this way), its controller reveals cards from the top of their library until they reveal (.+?)(?:,| and) puts that card onto the battlefield/i,
  );
  if (forEach) {
    return revealUntilSteps(
      step,
      { kind: 'controller_of_referenced_object' },
      String(forEach[1] || '').trim(),
      { destination: 'battlefield', restBottom: /bottom of their library/i.test(raw) },
    );
  }

  const eachWho = raw.match(
    /^each player who shuffled a nontoken creature into their library this way reveals cards from the top of their library until they reveal (.+)$/i,
  );
  if (eachWho) {
    return revealUntilSteps(step, { kind: 'each_player' }, String(eachWho[1] || '').trim());
  }

  const named = raw.match(
    /^if that player does, they reveal cards from the top of that library until a card named (.+) is revealed$/i,
  );
  if (named) {
    return revealUntilSteps(step, { kind: 'target_player' }, `a card named ${String(named[1] || '').trim()}`);
  }
  return null;
}

function parseMayPutRemaining(step: OracleEffectStep, raw: string): OracleEffectStep[] | null {
  if (/^(?:each other player|each player|each opponent) may put .+\bonto the battlefield from (?:their|your) hand$/i.test(raw)
    || /^(?:each other player|each player|each opponent) may put .+\bfrom (?:their|your) hand onto the battlefield$/i.test(raw)) {
    return [{
      kind: 'move_zone',
      what: { kind: 'raw', text: raw.replace(/^.*may put\s+/i, '').replace(/\s+(?:onto the battlefield.*|from (?:their|your) hand.*)$/i, '') },
      to: 'battlefield',
      toRaw: 'the battlefield',
      who: whoFromEachSubject(raw),
      optional: true,
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^each player who received no votes may put a permanent card from their hand onto the battlefield$/i.test(raw)) {
    return [{
      kind: 'move_zone',
      what: { kind: 'raw', text: 'a permanent card from their hand' },
      to: 'battlefield',
      toRaw: 'the battlefield',
      who: { kind: 'each_player' },
      optional: true,
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^its controller may put a creature card from their hand onto the battlefield$/i.test(raw)
    || /^the player may put it onto the battlefield$/i.test(raw)) {
    return [{
      kind: 'move_zone',
      what: { kind: 'raw', text: /put it onto/i.test(raw) ? 'it' : 'a creature card from their hand' },
      to: 'battlefield',
      toRaw: 'the battlefield',
      who: { kind: 'controller_of_referenced_object' },
      optional: true,
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^for each opponent, you may put up to one target creature card from that player's graveyard onto the battlefield under your control$/i.test(raw)) {
    return [{
      kind: 'move_zone',
      what: { kind: 'raw', text: 'up to one target creature card from that player\'s graveyard' },
      to: 'battlefield',
      toRaw: 'the battlefield under your control',
      who: { kind: 'you' },
      optional: true,
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^each other player may return a creature card from their graveyard to the battlefield$/i.test(raw)) {
    return [{
      kind: 'move_zone',
      what: { kind: 'raw', text: 'a creature card from their graveyard' },
      to: 'battlefield',
      toRaw: 'the battlefield',
      who: { kind: 'each_opponent' },
      optional: true,
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  return null;
}

function parseChooseRemaining(step: OracleEffectStep, raw: string): OracleEffectStep[] | null {
  const asEnters = raw.match(/^as this (?:enchantment|creature|permanent|aura|equipment) enters, choose (.+)$/i);
  if (asEnters) {
    const options = String(asEnters[1] || '')
      .split(/\s+or\s+/i)
      .map((part) => part.trim())
      .filter(Boolean);
    return [{
      kind: 'player_choice',
      choice: 'generic',
      who: { kind: 'you' },
      ...(options.length >= 2 ? { options } : {}),
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^choose a creature you control$/i.test(raw)) {
    return [{
      kind: 'choose_target_creature',
      target: { kind: 'raw', text: 'a creature you control' },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^(?:starting with you, )?each player (?:secretly )?(?:may )?chooses?\b/i.test(raw)
    || /^each opponent chooses (?:fame or fortune|money, friends, or secrets|one untapped creature)/i.test(raw)) {
    const fame = /fame or fortune/i.test(raw);
    const motives = /money, friends, or secrets/i.test(raw);
    return [{
      kind: 'player_choice',
      choice: 'generic',
      who: /\beach opponent\b/i.test(raw) ? { kind: 'each_opponent' } : { kind: 'each_player' },
      ...(fame ? { options: ['fame', 'fortune'] } : {}),
      ...(motives ? { options: ['money', 'friends', 'secrets'] } : {}),
      optional: /\bmay choose\b/i.test(raw),
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^an opponent chooses (?:one of them|a card at random in your graveyard|target creature they control)$/i.test(raw)) {
    return [{
      kind: 'player_choice',
      choice: 'generic',
      who: { kind: 'target_opponent' },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^for each player, you choose\b/i.test(raw) || /^for each different power among creatures/i.test(raw)) {
    return [{
      kind: 'player_choice',
      choice: 'generic',
      who: { kind: 'you' },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^choose target opponent$/i.test(raw)) {
    return [{
      kind: 'choose_opponent',
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^choose a color$/i.test(raw)) {
    return [{
      kind: 'choose_color',
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (
    /^(?:you may )?choose\b/i.test(raw)
    || /^(?:starting with .+?, )?each (?:player|opponent|foe) (?:secretly )?(?:may )?chooses?\b/i.test(raw)
    || /^for each fellowship vote, the voter chooses\b/i.test(raw)
    || /^(?:if two or more .+?, )?(?:you|that player) chooses?\b/i.test(raw)
    || /^as this (?:equipment|aura) becomes attached to a creature, choose\b/i.test(raw)
    || /^as this creature transforms into .+, choose an opponent$/i.test(raw)
    || /^as this enchantment enters, you and an opponent each choose a card name/i.test(raw)
    || /^you and an opponent each choose a card name/i.test(raw)
  ) {
    const who = /\beach opponent\b|\beach foe\b/i.test(raw)
      ? { kind: 'each_opponent' as const }
      : /\beach player\b|\beach graveyard\b/i.test(raw)
        ? { kind: 'each_player' as const }
        : { kind: 'you' as const };
    return [{
      kind: 'player_choice',
      choice: 'generic',
      who,
      optional: /\bmay choose\b/i.test(raw),
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  return null;
}

function parseMayCastRemaining(step: OracleEffectStep, raw: string): OracleEffectStep[] | null {
  if (/^(?:otherwise, )?you may cast (?:it|the exiled nonland card|that card)\b/i.test(raw)
    || /^if you don't, you may cast the exiled nonland card\b/i.test(raw)
    || /^if you cast a spell this way, mana of any type can be spent to cast it$/i.test(raw)) {
    if (/mana of any type can be spent/i.test(raw) && !/\bmay cast\b/i.test(raw)) {
      return [{
        kind: 'grant_cast_permission',
        who: { kind: 'you' },
        duration: 'until_end_of_turn',
        raw: stepRaw(step),
        ...sequenceOf(step),
      } as OracleEffectStep];
    }
    return [{
      kind: 'grant_cast_permission',
      who: { kind: 'you' },
      duration: /next turn/i.test(raw) ? 'until_end_of_your_next_turn' : 'until_end_of_turn',
      optional: true,
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }

  if (
    /^(?:once each turn, |once during each of your turns, |during your turn, |during each of your turns, |during each player's turn, )?you may (?:cast|play)\b/i.test(raw)
    || /^for as long as (?:those cards remain exiled|they remain exiled|you control this permanent), you may\b/i.test(raw)
    || /^coven - as long as .+, you may cast\b/i.test(raw)
    || /^as long as you control .+, you may cast\b/i.test(raw)
  ) {
    if (/\bdraft|\bopening hand|\bmulligan|\boffering\b|\bemerge\b|\bevoke\b|flash by sacrificing|rather than pay/i.test(raw)) {
      return null;
    }
    // "You may play N additional lands this turn" raises the land-play limit; it is not a cast permission.
    if (/^you may play (?:up to )?(?:a|an|one|two|three|four|five|\d+) additional lands? this turn$/i.test(raw)) {
      return [{ kind: 'grant_static_ability', target: { kind: 'raw', text: 'you' }, effectText: [raw], duration: 'this_turn', raw: stepRaw(step), ...sequenceOf(step) } as OracleEffectStep];
    }
    // A standing flash permission (Vedalken Orrery) is a static ability.
    if (/^you may cast (?:[a-z ,-]+ )?spells as though they had flash$/i.test(raw)) {
      return [{ kind: 'grant_static_ability', target: { kind: 'raw', text: 'you' }, effectText: [raw], duration: 'static', raw: stepRaw(step), ...sequenceOf(step) } as OracleEffectStep];
    }
    return [{
      kind: 'grant_cast_permission',
      who: { kind: 'you' },
      duration: /\bthis turn\b/i.test(raw) ? 'this_turn' : 'while_source_on_battlefield',
      optional: true,
      filter: raw,
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  return null;
}

function parseSkipContinuous(step: OracleEffectStep, raw: string): OracleEffectStep[] | null {
  if (/^(?:each player|players) skips? their untap steps?$/i.test(raw)) {
    return [{
      kind: 'grant_static_ability',
      target: { kind: 'raw', text: 'each player' },
      effectText: ['skips their untap step'],
      duration: 'static',
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^players skip their upkeep steps$/i.test(raw)) {
    return [{
      kind: 'grant_static_ability',
      target: { kind: 'raw', text: 'each player' },
      effectText: ['skips their upkeep step'],
      duration: 'static',
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  return null;
}

function parseSearchNameExile(step: OracleEffectStep, raw: string): OracleEffectStep[] | null {
  if (!/^search (?:its (?:controller|owner)|that player's|target opponent's|that spell's controller)(?:'s)? graveyard, hand, and library for (?:all|any number of) cards with the same name as .+/i.test(raw)) {
    return null;
  }
  const who: OraclePlayerSelector = /its owner/i.test(raw)
    ? { kind: 'owner_of_referenced_object' }
    : /target opponent/i.test(raw)
      ? { kind: 'target_opponent' }
      : /that player/i.test(raw)
        ? { kind: 'target_player' }
        : { kind: 'controller_of_referenced_object' };
  return [{
    kind: 'exile_named_cards_from_zones',
    who,
    zones: ['graveyard', 'hand', 'library'],
    nameSource: /that spell/i.test(raw) ? 'target_spell_name' : /chosen card/i.test(raw) ? 'chosen_card_name' : 'referenced_card_name',
    maxResults: 'any_number',
    raw: stepRaw(step),
    ...sequenceOf(step),
  } as OracleEffectStep];
}

function parseMiscRemaining(step: OracleEffectStep, raw: string): OracleEffectStep[] | null {
  if (/^if that enchantment is an aura, you may attach it to the token$/i.test(raw)) {
    return [{
      kind: 'attach',
      attachment: { kind: 'raw', text: 'that Aura' },
      to: { kind: 'raw', text: 'the token' },
      optional: true,
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^if it shares a card type with that permanent, you may reveal that card and put it into your hand$/i.test(raw)) {
    return [{
      kind: 'move_zone',
      what: { kind: 'raw', text: 'that card' },
      to: 'hand',
      toRaw: 'your hand',
      who: { kind: 'you' },
      optional: true,
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^for each card type, you may put a card of that type from among the revealed cards into your hand/i.test(raw)
    || /^for each color pair, choose a card that's exactly those colors from among them$/i.test(raw)
    || /^for each card type among noncreature spells you've cast this turn, you may put a card of that type from among the revealed cards into your hand/i.test(raw)) {
    return [{
      kind: 'move_zone',
      what: { kind: 'raw', text: 'a card of each matching type from among the revealed cards' },
      to: 'hand',
      toRaw: 'your hand',
      who: { kind: 'you' },
      optional: /\bmay\b/i.test(raw),
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^each player looks at the top (?:five|five) cards of their library and may reveal\b/i.test(raw)
    || /^each player looks at the top five cards of their library and may reveal a land card/i.test(raw)) {
    return [{
      kind: 'look_choose_from_top',
      who: { kind: 'each_player' },
      amount: { kind: 'number', value: 5 },
      selectorText: 'a land card and/or an instant or sorcery card',
      destination: 'hand',
      optional: true,
      nonMatchRest: 'library_bottom',
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^each player puts the cards they revealed this way into their hand and the rest on the bottom of their library/i.test(raw)) {
    return [{
      kind: 'move_zone',
      what: { kind: 'raw', text: 'the cards they revealed this way' },
      to: 'hand',
      toRaw: 'their hand',
      who: { kind: 'each_player' },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^you may play an additional land this turn$/i.test(raw)) {
    return [{
      kind: 'grant_static_ability',
      target: { kind: 'raw', text: 'you' },
      effectText: ['you may play an additional land this turn'],
      duration: 'this_turn',
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^mana of any type can be spent to cast those spells$/i.test(raw)) {
    return [{
      kind: 'grant_cast_permission',
      who: { kind: 'you' },
      duration: 'while_source_on_battlefield',
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^reveal that card, put it into your hand$/i.test(raw)
    || /^otherwise, reveal the aura card and put it into your hand$/i.test(raw)
    || /^reveal the aura card and put it into your hand$/i.test(raw)) {
    return [{
      kind: 'move_zone',
      what: { kind: 'raw', text: /aura/i.test(raw) ? 'the Aura card' : 'that card' },
      to: 'hand',
      toRaw: 'your hand',
      who: { kind: 'you' },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^copy those cards$/i.test(raw)) {
    return [{
      kind: 'copy_spell',
      subject: 'last_moved_card',
      copies: { kind: 'reference_amount', raw: 'those cards' },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^if they guessed right, remove .+ from combat$/i.test(raw)) {
    return [{
      kind: 'remove_from_combat',
      target: { kind: 'raw', text: 'this permanent' },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^if a player would draw a card, they reveal it instead$/i.test(raw)
    || /^play with your hand revealed$/i.test(raw)
    || /^players play with their hands revealed$/i.test(raw)
    || /^repeat this process for artifacts and creatures$/i.test(raw)) {
    return [{
      kind: 'grant_static_ability',
      target: { kind: 'raw', text: /\bplayers\b/i.test(raw) ? 'each player' : 'you' },
      effectText: [raw],
      duration: 'static',
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^flip a coin until you lose a flip or choose to stop flipping$/i.test(raw)
    || /^flip a coin that many times or until you lose a flip, whichever comes first$/i.test(raw)) {
    return [{
      kind: 'flip_coin',
      who: { kind: 'you' },
      repeatUntil: 'lose_flip',
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^copy them$/i.test(raw)) {
    return [{
      kind: 'copy_spell',
      subject: 'last_moved_card',
      copies: { kind: 'reference_amount', raw: 'them' },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^if you lose a flip, this permanent has no effect$/i.test(raw)) {
    return [{
      kind: 'grant_static_ability',
      target: { kind: 'raw', text: 'this permanent' },
      effectText: [raw],
      duration: 'this_turn',
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^roll a six-sided die twice$/i.test(raw)) {
    return [{
      kind: 'roll_die',
      who: { kind: 'you' },
      sides: 6,
      count: 2,
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^its base power becomes the first result and its base toughness becomes the second result$/i.test(raw)) {
    return [{
      kind: 'set_base_pt',
      target: { kind: 'raw', text: 'this creature' },
      duration: 'static',
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^as many times as you choose, you may pay 1 life, put those cards on the bottom of your library in any order$/i.test(raw)) {
    return [{
      kind: 'put_on_bottom',
      who: { kind: 'you' },
      what: { kind: 'raw', text: 'those cards' },
      order: 'any',
      optional: true,
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^repeat this process until you put a card into your hand or you exile two cards with the same name, whichever comes first$/i.test(raw)
    || /^if two cards that share a card type were milled this way, draw a card and repeat this process$/i.test(raw)
    || /^if you win all the flips, draw two cards for each flip$/i.test(raw)) {
    return [{
      kind: 'draw',
      who: { kind: 'you' },
      amount: /two cards for each flip/i.test(raw)
        ? { kind: 'reference_amount', raw: 'two for each flip' }
        : { kind: 'number', value: 1 },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^if a spell or ability an opponent controls causes you to discard a card, you may reveal that card and put it on top of your library instead of putting it anywhere else$/i.test(raw)) {
    return [{
      kind: 'move_zone',
      what: { kind: 'raw', text: 'that card' },
      to: 'library',
      toRaw: 'top of your library',
      who: { kind: 'you' },
      optional: true,
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^for each 1 life you lost, sacrifice a permanent other than this enchantment unless you discard a card$/i.test(raw)) {
    return [{
      kind: 'sacrifice',
      who: { kind: 'you' },
      what: { kind: 'raw', text: 'a permanent other than this enchantment' },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^its controller may add an additional \{u\}$/i.test(raw)
    || /^if that island is snow, its controller may add an additional \{u\}\{u\} instead$/i.test(raw)) {
    return [{
      kind: 'add_mana',
      who: { kind: 'controller_of_referenced_object' },
      mana: /\{u\}\{u\}/i.test(raw) ? '{U}{U}' : '{U}',
      optional: true,
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^its controller may exile three cards from their graveyard for that player to ignore this effect until end of turn$/i.test(raw)
    || /^sanctum of nature, exile them$/i.test(raw)) {
    return [{
      kind: 'exile',
      target: { kind: 'raw', text: /sanctum/i.test(raw) ? 'them' : 'three cards from their graveyard' },
      optional: /\bmay exile\b/i.test(raw),
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^for each \{r\}\{r\} spent to cast it, it gets \+1\/\+0 and gains trample and haste until end of turn$/i.test(raw)) {
    return [{
      kind: 'modify_pt',
      target: { kind: 'raw', text: 'it' },
      power: 1,
      toughness: 0,
      duration: 'end_of_turn',
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^if this spell was cast from a graveyard, amass goblins 3 instead$/i.test(raw)
    || /^otherwise, target opponent may choose that for each 1 damage that would be dealt to you until your next upkeep, you remove an echo counter from this enchantment instead$/i.test(raw)
    || /^restart the game, leaving in exile all non-aura permanent cards exiled with this permanent$/i.test(raw)
    || /^note the mana value of each card as it's put into exile$/i.test(raw)
    || /^for each mana in this ability's activation cost, you may tap an untapped creature you control rather than pay that mana$/i.test(raw)
    || /^once each turn, you may pay \{1\} to reroll one or more dice you rolled$/i.test(raw)
    || /^roll them and you may exchange one result with this creature's base power or base toughness$/i.test(raw)) {
    return [{
      kind: 'player_choice',
      choice: 'generic',
      who: /\btarget opponent\b/i.test(raw) ? { kind: 'target_opponent' } : { kind: 'you' },
      optional: /\bmay\b/i.test(raw),
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  return null;
}

function rewriteDumpRaw(step: OracleEffectStep, raw: string): OracleEffectStep[] | null {
  return parseCloakLookChoose(step, raw)
    || parseLookHand(step, raw)
    || parseLookEachTop(step, raw)
    || parseLookPiles(step, raw)
    || parseRevealUntilRemaining(step, raw)
    || parseMayPutRemaining(step, raw)
    || parseChooseRemaining(step, raw)
    || parseMayCastRemaining(step, raw)
    || parseSkipContinuous(step, raw)
    || parseSearchNameExile(step, raw)
    || parseMiscRemaining(step, raw);
}

function tryRewriteDump(step: OracleEffectStep): OracleEffectStep[] | null {
  if (!isResidualDump(step)) return null;
  const raw = stripChapterPrefix(stepRaw(step));
  if (!raw) return null;
  const direct = rewriteDumpRaw(step, raw);
  if (direct) return direct;
  if (/^otherwise,?\s+/i.test(raw)) {
    const inner = rewriteDumpRaw(step, raw.replace(/^otherwise,?\s+/i, ''));
    if (inner) {
      return [{
        kind: 'conditional',
        condition: { kind: 'if', raw: 'otherwise' },
        steps: inner,
        raw: stepRaw(step),
        ...sequenceOf(step),
      } as OracleEffectStep];
    }
  }
  const wrapped = raw.match(/^(if|otherwise,?)\s+(.+)$/i);
  if (!wrapped) return null;
  const rest = String(wrapped[2] || '');
  let comma = rest.lastIndexOf(',');
  while (comma >= 0) {
    const condition = rest.slice(0, comma).trim();
    const action = rest.slice(comma + 1).trim();
    const inner = condition && action ? rewriteDumpRaw(step, action) : null;
    if (inner) {
      return [{
        kind: 'conditional',
        condition: { kind: 'if', raw: condition },
        steps: inner,
        raw: stepRaw(step),
        ...sequenceOf(step),
      } as OracleEffectStep];
    }
    comma = rest.lastIndexOf(',', comma - 1);
  }
  return null;
}

function rewriteOneStep(step: OracleEffectStep): OracleEffectStep {
  if (step.kind === 'choose_mode') {
    const modes = ((step as { modes?: readonly { steps?: readonly OracleEffectStep[] }[] }).modes || []).map((mode) => ({
      ...mode,
      steps: rewriteRemainingActionLikeResidualSteps(mode.steps || []),
    }));
    return { ...(step as object), modes } as unknown as OracleEffectStep;
  }
  if (step.kind === 'conditional') {
    const inner = rewriteRemainingActionLikeResidualSteps((step as { steps?: readonly OracleEffectStep[] }).steps || []);
    const elseSteps = (step as { elseSteps?: readonly OracleEffectStep[] }).elseSteps;
    return {
      ...(step as object),
      steps: inner,
      ...(elseSteps ? { elseSteps: rewriteRemainingActionLikeResidualSteps(elseSteps) } : {}),
    } as OracleEffectStep;
  }
  return step;
}

export function rewriteRemainingActionLikeResidualSteps(
  steps: readonly OracleEffectStep[],
): readonly OracleEffectStep[] {
  if (!Array.isArray(steps) || steps.length === 0) return steps;
  const out: OracleEffectStep[] = [];
  let changed = false;
  for (const step of steps) {
    const current = rewriteOneStep(step);
    if (current !== step) changed = true;
    const rewritten = tryRewriteDump(current);
    if (!rewritten) {
      out.push(current);
      continue;
    }
    out.push(...rewritten);
    changed = true;
  }
  return changed ? out : steps;
}

export function rewriteRemainingActionLikeResidualAbilities<T extends { readonly steps?: readonly OracleEffectStep[] }>(
  abilities: readonly T[],
): T[] {
  return abilities.map((ability) => {
    const steps = rewriteRemainingActionLikeResidualSteps(ability.steps || []);
    return steps === ability.steps ? ability : { ...ability, steps: [...steps] };
  });
}
