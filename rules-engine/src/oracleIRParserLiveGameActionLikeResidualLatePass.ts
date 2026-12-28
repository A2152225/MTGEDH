/**
 * Origin parent: rules-engine/src/oracleIRParserParseOracleTextToIRLatePasses.ts
 * Cluster: rewrite leftover unique live-game action-like residual dumps after
 *   the remaining cloak/look/cast pass — discard/exile, play-from-exile,
 *   reveal/look/put, search, attach, additional-land, and wheel-style clauses.
 * Public: rewriteLiveGameActionLikeResidualAbilities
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
    .replace(/^(?:sonic wings|mind swap|raid)\s*-\s*/i, '')
    .trim();
}

function isReminderOrDraft(raw: string): boolean {
  return /^(?:morph|evoke|buyback|echo|blitz|splice onto arcane|entwine|escalate)[- ]/i.test(raw)
    || /\b(?:you draft|as you draft|drafted|card pool|booster pack|opening hand|mulligan|offering \(|flash by sacrificing)\b/i.test(raw);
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

function exileDuration(raw: string):
  | 'this_turn'
  | 'until_end_of_next_turn'
  | 'as_long_as_remains_exiled'
  | 'as_long_as_control_source' {
  if (/until the end of (?:their|your) next turn/i.test(raw)) return 'until_end_of_next_turn';
  if (/this turn/i.test(raw) && !/each of your turns|each player's turn|each turn/i.test(raw)) return 'this_turn';
  if (/as long as you control/i.test(raw) || /while you control/i.test(raw) || /this (?:enchantment|artifact|creature|permanent|saga)/i.test(raw)) {
    return 'as_long_as_control_source';
  }
  if (/remains exiled|remain exiled/i.test(raw)) return 'as_long_as_remains_exiled';
  if (/during each player's turn|during your turn/i.test(raw)) return 'as_long_as_control_source';
  return 'as_long_as_remains_exiled';
}

function parseDiscardExile(step: OracleEffectStep, raw: string): OracleEffectStep[] | null {
  const unless = raw.match(
    /^each opponent discards (a|an|one|two|three|\d+) cards? unless they discard a nonland card$/i,
  );
  if (unless) {
    return [{
      kind: 'discard',
      who: { kind: 'each_opponent' },
      amount: qtyFromToken(String(unless[1] || '1')),
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^each opponent discards a card, you draw a card, and you gain 2 life$/i.test(raw)) {
    return [
      {
        kind: 'discard',
        who: { kind: 'each_opponent' },
        amount: { kind: 'number', value: 1 },
        raw: stepRaw(step),
        ...sequenceOf(step),
      } as OracleEffectStep,
      {
        kind: 'draw',
        who: { kind: 'you' },
        amount: { kind: 'number', value: 1 },
        raw: stepRaw(step),
      } as OracleEffectStep,
      {
        kind: 'gain_life',
        who: { kind: 'you' },
        amount: { kind: 'number', value: 2 },
        raw: stepRaw(step),
      } as OracleEffectStep,
    ];
  }
  const spent = raw.match(
    /^for each \{b\}\{b\} spent to cast it, each opponent discards a card$/i,
  );
  if (spent) {
    return [{
      kind: 'discard',
      who: { kind: 'each_opponent' },
      amount: { kind: 'reference_amount', raw: 'each {B}{B} spent to cast it' },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^each opponent exiles a card from their hand/i.test(raw)) {
    return [{
      kind: 'discard',
      who: { kind: 'each_opponent' },
      amount: { kind: 'number', value: 1 },
      destination: 'exile',
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^each player may exile their hand and draw a number of cards equal to the amount of \{e\} paid this way$/i.test(raw)) {
    return [
      {
        kind: 'discard',
        who: { kind: 'each_player' },
        amount: { kind: 'reference_amount', raw: 'their hand' },
        destination: 'exile',
        optional: true,
        raw: stepRaw(step),
        ...sequenceOf(step),
      } as OracleEffectStep,
      {
        kind: 'draw',
        who: { kind: 'each_player' },
        amount: { kind: 'reference_amount', raw: 'the amount of {E} paid this way' },
        raw: stepRaw(step),
      } as OracleEffectStep,
    ];
  }
  if (/^each player may exile any number of cards from their graveyard$/i.test(raw)) {
    return [{
      kind: 'exile',
      target: { kind: 'raw', text: 'any number of cards from their graveyard' },
      optional: true,
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^for each player, exile up to one target (?:non-saga, )?nonland permanent that player controls(?: until this saga leaves the battlefield)?$/i.test(raw)
    || /^for each player, exile up to one other target enchantment or creature that player controls until this saga leaves the battlefield$/i.test(raw)
    || /^for each other player, exile up to one target creature that player controls$/i.test(raw)) {
    return [{
      kind: 'exile',
      target: { kind: 'raw', text: raw.replace(/^for each (?:other )?player, exile\s+/i, '') },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^each player exiles the top x cards of their library/i.test(raw)) {
    return [{
      kind: 'exile_top',
      who: { kind: 'each_player' },
      amount: { kind: 'x' },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^for each of them, exile the top card of your library/i.test(raw)) {
    return [{
      kind: 'exile_top',
      who: { kind: 'you' },
      amount: { kind: 'number', value: 1 },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^put the rest of those exiled cards on the bottom of your library in a random order$/i.test(raw)) {
    return [{
      kind: 'put_on_bottom',
      who: { kind: 'you' },
      what: { kind: 'raw', text: 'the rest of those exiled cards' },
      order: 'random',
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  return null;
}

function parsePlayFromExile(step: OracleEffectStep, raw: string): OracleEffectStep[] | null {
  if (isReminderOrDraft(raw)) return null;
  const playish = /\b(?:may play|may cast|may play lands and cast)\b/i.test(raw)
    && /\b(?:exiled|from among cards|from any graveyard|from exile|from that card|those cards)\b/i.test(raw);
  const staticPlay = /^(?:during each player's turn, that player may play|each player may play lands and cast spells from among cards they exiled)/i.test(raw);
  if (!playish && !staticPlay
    && !/^until end of turn, you may cast instant and sorcery spells from any graveyard$/i.test(raw)
    && !/^once during each of your turns, you may cast\b/i.test(raw)
    && !/^for as long as you control .+, you may cast the exiled card/i.test(raw)) {
    return null;
  }
  if (/^until end of turn, you may cast instant and sorcery spells from any graveyard$/i.test(raw)) {
    return [{
      kind: 'grant_graveyard_permission',
      who: { kind: 'you' },
      what: { kind: 'raw', text: 'instant and sorcery spells from any graveyard' },
      duration: 'this_turn',
      permission: 'cast',
      optional: true,
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^once during each of your turns, you may cast\b/i.test(raw)) {
    return [{
      kind: 'grant_cast_permission',
      who: { kind: 'you' },
      duration: 'while_source_on_battlefield',
      optional: true,
      filter: raw,
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  const who: OraclePlayerSelector = /\bits owner may play\b/i.test(raw)
    ? { kind: 'owner_of_referenced_object' }
    : /\bthat player may (?:play|cast)\b/i.test(raw)
      ? { kind: 'target_player' }
      : /\beach player may play\b/i.test(raw)
        ? { kind: 'each_player' }
        : { kind: 'you' };
  return [{
    kind: 'grant_exile_permission',
    who,
    what: { kind: 'raw', text: raw },
    duration: exileDuration(raw),
    permission: /\bmay play\b/i.test(raw) ? 'play' : 'cast',
    optional: true,
    linkedToSource: /this (?:enchantment|artifact|creature|permanent|saga)|you control/i.test(raw),
    raw: stepRaw(step),
    ...sequenceOf(step),
  } as OracleEffectStep];
}

function parseRevealLookPut(step: OracleEffectStep, raw: string): OracleEffectStep[] | null {
  if (/^reveal a (?:creature )?card (?:in|from) your hand$/i.test(raw)
    || /^reveal a card in your hand, then put that card onto the battlefield if it has the same name as a permanent$/i.test(raw)
    || /^reveal any number of (?:dragon cards|cards with \{x\} in their mana cost|creature cards with power 5 or greater) (?:from|in) your hand$/i.test(raw)
    || /^each player may reveal any number of creature cards from their hand$/i.test(raw)
    || /^reveal up to five nonland cards from your hand$/i.test(raw)
    || /^reveal a card from your hand or the top card of your library$/i.test(raw)) {
    return [{
      kind: 'reveal_hand',
      who: /\beach player\b/i.test(raw) ? { kind: 'each_player' } : { kind: 'you' },
      optional: /\bmay reveal\b/i.test(raw) || /\bany number\b|\bup to\b/i.test(raw),
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  const depala = raw.match(
    /^reveal the top x cards of your library, put all (.+?) cards from among them into your hand(?:(?:,|\.)\s*then put the rest on the bottom of your library(?: in a random order)?)?$/i,
  );
  if (depala) {
    return [{
      kind: 'look_choose_from_top',
      who: { kind: 'you' },
      amount: { kind: 'x' },
      selectorText: `all ${String(depala[1] || '').trim()} cards`,
      destination: 'hand',
      reveal: true,
      nonMatchRest: 'library_bottom',
      restOrder: 'any',
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^you may instead reveal two creature and\/or land cards from among them and put them into your hand/i.test(raw)) {
    return [{
      kind: 'look_choose_from_top',
      who: { kind: 'you' },
      amount: { kind: 'number', value: 4 },
      selectorText: 'two creature and/or land cards',
      destination: 'hand',
      reveal: true,
      optional: true,
      nonMatchRest: 'library_bottom',
      restOrder: 'any',
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^reveal that card, put it into your hand$/i.test(raw)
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
  if (/^for each of those tokens, you may put an aura card from your hand and\/or graveyard onto the battlefield attached to it$/i.test(raw)) {
    return [{
      kind: 'move_zone',
      what: { kind: 'raw', text: 'an Aura card from your hand and/or graveyard' },
      to: 'battlefield',
      toRaw: 'the battlefield attached to it',
      who: { kind: 'you' },
      optional: true,
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^as you cascade, you may put a land card from among the exiled cards onto the battlefield tapped$/i.test(raw)) {
    return [{
      kind: 'grant_static_ability',
      target: { kind: 'raw', text: 'you' },
      effectText: ['as you cascade, you may put a land card from among the exiled cards onto the battlefield tapped'],
      duration: 'static',
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^starting with the next opponent in turn order, each opponent chooses a different nonland card from among them$/i.test(raw)) {
    return [{
      kind: 'repeated_zone_draft',
      pool: { kind: 'raw', text: 'among them' },
      whoStarts: { kind: 'each_opponent' },
      chooserOrder: 'turn_order',
      destination: 'hand',
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^for each opponent, you choose one of their piles$/i.test(raw)) {
    return [{
      kind: 'choose_pile',
      chooser: { kind: 'you' },
      source: 'last_split_piles',
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^each opponent separates the creatures they control into two piles$/i.test(raw)) {
    return [{
      kind: 'separate_into_piles',
      who: { kind: 'each_opponent' },
      what: { kind: 'raw', text: 'the creatures they control' },
      pileCount: 2,
      startingWith: { kind: 'each_opponent' },
      allowEmptyPiles: true,
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^for each permanent exiled this way, its controller cloaks the top card of their library$/i.test(raw)) {
    return [{
      kind: 'look_choose_from_top',
      who: { kind: 'controller_of_referenced_object' },
      amount: { kind: 'number', value: 1 },
      selectorText: 'the top card',
      destination: 'battlefield',
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  return null;
}

function parseSearchAttachSac(step: OracleEffectStep, raw: string): OracleEffectStep[] | null {
  if (/^for each card exiled this way, search that player's graveyard, hand, and library for any number of cards with the same name as that card and exile them$/i.test(raw)) {
    return [{
      kind: 'exile_named_cards_from_zones',
      who: { kind: 'target_opponent' },
      zones: ['graveyard', 'hand', 'library'],
      nameSource: 'referenced_card_name',
      maxResults: 'any_number',
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^instead search your library for a creature or land card$/i.test(raw)) {
    return [{
      kind: 'search_library',
      who: { kind: 'you' },
      criteria: { kind: 'raw', text: 'a creature or land card' },
      destination: 'hand',
      maxResults: 1,
      shuffle: true,
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^if this spell was cast from a graveyard, instead search your library for two cards and put those cards into your hand$/i.test(raw)) {
    return [{
      kind: 'search_library',
      who: { kind: 'you' },
      criteria: { kind: 'raw', text: 'two cards' },
      destination: 'hand',
      maxResults: 2,
      shuffle: true,
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^search target opponent's library for three cards and exile them$/i.test(raw)) {
    return [{
      kind: 'search_library',
      who: { kind: 'you' },
      criteria: { kind: 'raw', text: "target opponent's library for three cards" },
      destination: 'exile',
      maxResults: 3,
      shuffle: true,
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^search your graveyard and library for any number of red instant and\/or sorcery cards, exile them$/i.test(raw)) {
    return [{
      kind: 'search_library',
      who: { kind: 'you' },
      criteria: { kind: 'raw', text: 'any number of red instant and/or sorcery cards' },
      destination: 'exile',
      maxResults: 'any_number',
      shuffle: true,
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^any number of target opponents each sacrifice a creature with the greatest power among creatures that player controls and lose 3 life$/i.test(raw)) {
    return [
      {
        kind: 'sacrifice',
        who: { kind: 'any_number_of_target_opponents' },
        what: { kind: 'raw', text: 'a creature with the greatest power among creatures that player controls' },
        raw: stepRaw(step),
        ...sequenceOf(step),
      } as OracleEffectStep,
      {
        kind: 'lose_life',
        who: { kind: 'any_number_of_target_opponents' },
        amount: { kind: 'number', value: 3 },
        raw: stepRaw(step),
      } as OracleEffectStep,
    ];
  }
  if (/^you may attach (?:any number of equipment|an equipment) you control to it$/i.test(raw)
    || /^for each aura and equipment you control, you may attach it to a creature you control$/i.test(raw)) {
    return [{
      kind: 'attach',
      attachment: { kind: 'raw', text: /aura and equipment/i.test(raw) ? 'that Aura or Equipment' : 'Equipment you control' },
      to: { kind: 'raw', text: /creature you control/i.test(raw) ? 'a creature you control' : 'that creature' },
      optional: true,
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/(?:each player may play an additional land during each of their turns|you may play an additional land on each of your turns)$/i.test(raw)) {
    return [{
      kind: 'grant_static_ability',
      target: { kind: 'raw', text: /\beach player\b/i.test(raw) ? 'each player' : 'you' },
      effectText: [raw],
      duration: 'static',
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^for each attacking creature, you may reselect which player or permanent that creature is attacking$/i.test(raw)
    || /^for each of them, you may reselect which player or permanent that creature is attacking$/i.test(raw)
    || /^for each card type, you may exile a card of that type from among them$/i.test(raw)
    || /^for each of those colors, you may exile a card of that color from among the revealed cards$/i.test(raw)
    || /^for each kind of counter on permanents you control, you may put\b/i.test(raw)
    || /^starting with you, each player may pay any amount of life$/i.test(raw)
    || /^each player may bid life/i.test(raw)) {
    return [{
      kind: 'player_choice',
      choice: 'generic',
      who: /\beach player\b/i.test(raw) ? { kind: 'each_player' } : { kind: 'you' },
      optional: /\bmay\b/i.test(raw),
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^if it's a nonland card, you may cast it by paying \{1\} rather than paying its mana cost$/i.test(raw)) {
    return [{
      kind: 'grant_cast_permission',
      who: { kind: 'you' },
      duration: 'this_turn',
      optional: true,
      filter: raw,
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  return null;
}

function parseMoreLive(step: OracleEffectStep, raw: string): OracleEffectStep[] | null {
  if (/^remove all counters from all permanents and exile all tokens$/i.test(raw)) {
    return [
      {
        kind: 'remove_counter',
        target: { kind: 'raw', text: 'all permanents' },
        counter: 'all',
        amount: { kind: 'all' },
        raw: 'Remove all counters from all permanents',
        ...sequenceOf(step),
      } as OracleEffectStep,
      {
        kind: 'exile',
        target: { kind: 'raw', text: 'all tokens' },
        raw: 'exile all tokens',
        ...sequenceOf(step),
      } as OracleEffectStep,
    ];
  }
  if (/^each player on your team may discard a card$/i.test(raw)) {
    return [{
      kind: 'discard',
      who: { kind: 'raw', text: 'each player on your team' },
      amount: { kind: 'number', value: 1 },
      optional: true,
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^(?:then\s+)?each player who discarded a card this way draws a card$/i.test(raw)) {
    return [{
      kind: 'draw',
      who: { kind: 'raw', text: 'each player who discarded a card this way' },
      amount: { kind: 'number', value: 1 },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^if a source would deal damage to a player, you may prevent x of that damage/i.test(raw)) {
    return [{
      kind: 'prevent_damage',
      amount: { kind: 'x' },
      duration: 'this_turn',
      optional: true,
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^draw two cards for each opponent who controls fewer creatures than you$/i.test(raw)
    || /^if you have the city's blessing, instead only you draw a card$/i.test(raw)
    || /^instead only you draw a card$/i.test(raw)
    || /^you may have target opponent draw three cards$/i.test(raw)
    || /^if seven or more creatures died this turn, instead you draw seven cards and you lose 7 life$/i.test(raw)
    || /^instead you draw seven cards and you lose 7 life$/i.test(raw)) {
    const opponentDraw = /target opponent draw/i.test(raw);
    const seven = /seven/i.test(raw);
    const steps: OracleEffectStep[] = [{
      kind: 'draw',
      who: opponentDraw ? { kind: 'target_opponent' } : { kind: 'you' },
      amount: seven
        ? { kind: 'number', value: 7 }
        : /two cards for each opponent/i.test(raw)
          ? { kind: 'reference_amount', raw: 'two for each opponent who controls fewer creatures than you' }
          : { kind: 'number', value: 1 },
      optional: /\bmay have\b/i.test(raw),
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
    if (seven) {
      steps.push({
        kind: 'lose_life',
        who: { kind: 'you' },
        amount: { kind: 'number', value: 7 },
        raw: stepRaw(step),
      } as OracleEffectStep);
    }
    return steps;
  }
  if (/^reveal those cards$/i.test(raw) || /^reveal that card$/i.test(raw) || /^reveal target face-down permanent$/i.test(raw)
    || /^reveal the first card you draw on each of your turns$/i.test(raw)) {
    return [{
      kind: 'reveal_hand',
      who: { kind: 'you' },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^its controller chooses target (?:permanent another player controls that shares a card type with it|creature one of their opponents controls)$/i.test(raw)
    || /^for each land target player controls in excess of the number you control, choose a land that player controls$/i.test(raw)
    || /^if this spell was kicked, instead choose any number of target creatures you own$/i.test(raw)
    || /^instead choose any number of target creatures you own$/i.test(raw)
    || /^for each creature tapped this way, that player chooses up to two plains$/i.test(raw)
    || /^an opponent chooses up to two nonland permanents they control and returns them to their owner's hand$/i.test(raw)) {
    return [{
      kind: 'player_choice',
      choice: 'generic',
      who: /\ban opponent\b|\bits controller\b|\bthat player\b/i.test(raw)
        ? { kind: 'controller_of_referenced_object' }
        : { kind: 'you' },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^if the \{2\}\{w\}\{w\} cost was paid, an opponent chooses up to two nonland permanents they control and returns them to their owner's hand$/i.test(raw)) {
    return [{
      kind: 'move_zone',
      what: { kind: 'raw', text: 'up to two nonland permanents they control' },
      to: 'hand',
      toRaw: "their owner's hand",
      who: { kind: 'target_opponent' },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^any opponent may have you put that card into your hand$/i.test(raw)) {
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
  if (/^reveal the top x plus one cards of your library and separate them into two piles$/i.test(raw)) {
    return [{
      kind: 'reveal_top',
      who: { kind: 'you' },
      amount: { kind: 'reference_amount', raw: 'X plus one' },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^reveal a number of cards from the top of your library equal to the sacrificed creature's power$/i.test(raw)
    || /^reveal up to one (?:basic )?land card from among them$/i.test(raw)
    || /^reveal any number of ally cards from among them$/i.test(raw)) {
    return [{
      kind: 'look_choose_from_top',
      who: { kind: 'you' },
      amount: /sacrificed creature's power/i.test(raw)
        ? { kind: 'reference_amount', raw: "the sacrificed creature's power" }
        : { kind: 'reference_amount', raw: 'among them' },
      selectorText: /ally/i.test(raw) ? 'any number of Ally cards' : /from among them/i.test(raw) ? 'up to one land card' : 'those cards',
      destination: 'hand',
      reveal: true,
      optional: /\bup to\b|\bany number\b/i.test(raw),
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^if you would begin your draw step, you may skip that step instead$/i.test(raw)
    || /^skip that draw$/i.test(raw)) {
    return [{
      kind: 'skip_next_draw_step',
      who: { kind: 'you' },
      optional: /\bmay skip\b/i.test(raw),
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^as this aura is turned face up, you may attach it to a creature$/i.test(raw)) {
    return [{
      kind: 'attach',
      attachment: { kind: 'raw', text: 'this Aura' },
      to: { kind: 'raw', text: 'a creature' },
      optional: true,
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^search your library, graveyard, and\/or outside the game for an instant or sorcery card you own, reveal it, and put it into your hand$/i.test(raw)) {
    return [{
      kind: 'search_library',
      who: { kind: 'you' },
      criteria: { kind: 'raw', text: 'an instant or sorcery card you own' },
      destination: 'hand',
      revealFound: true,
      maxResults: 1,
      shuffle: true,
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^search the graveyard, hand, and library of that spell's controller for any number of cards with the same name as that spell, exile those cards$/i.test(raw)) {
    return [{
      kind: 'exile_named_cards_from_zones',
      who: { kind: 'controller_of_referenced_object' },
      zones: ['graveyard', 'hand', 'library'],
      nameSource: 'target_spell_name',
      maxResults: 'any_number',
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^if its controller has more than four cards in hand, they exile cards from their hand equal to the difference$/i.test(raw)
    || /^its controller may exile it with an aegis counter on it$/i.test(raw)
    || /^for each 1 life you lost, exile a permanent you control or a card from your hand or graveyard$/i.test(raw)
    || /^for each graveyard with an instant or sorcery card in it, exile target instant or sorcery card from that graveyard$/i.test(raw)
    || /^for each isolation counter on it, exile up to one target nonland permanent an opponent controls until this enchantment leaves the battlefield$/i.test(raw)
    || /^pirates, and\/or rogues you control deal combat damage to a player, exile the top card of that player's library$/i.test(raw)
    || /^as many times as you choose, you may exile the top card of your library$/i.test(raw)) {
    return [{
      kind: 'exile',
      target: { kind: 'raw', text: raw },
      optional: /\bmay\b/i.test(raw),
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^for each card drawn this way, discard a card(?: unless you sacrifice a permanent)?$/i.test(raw)) {
    return [{
      kind: 'discard',
      who: { kind: 'you' },
      amount: { kind: 'reference_amount', raw: 'each card drawn this way' },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^until your next turn, whenever you cast an instant or sorcery spell, target player mills cards equal to that spell's mana value$/i.test(raw)) {
    return [{
      kind: 'mill',
      who: { kind: 'target_player' },
      amount: { kind: 'reference_amount', raw: "that spell's mana value" },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^for each defending player, separate all creatures that player controls into two piles and that player chooses one$/i.test(raw)) {
    return [{
      kind: 'separate_into_piles',
      who: { kind: 'raw', text: 'each defending player' },
      what: { kind: 'raw', text: 'all creatures that player controls' },
      pileCount: 2,
      startingWith: { kind: 'you' },
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^during any turn you put a lore counter on this saga, you may play that card$/i.test(raw)) {
    return [{
      kind: 'grant_exile_permission',
      who: { kind: 'you' },
      what: { kind: 'raw', text: 'that card' },
      duration: 'as_long_as_control_source',
      permission: 'play',
      optional: true,
      linkedToSource: true,
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  const becomeCopy = raw.match(
    /^(?:you may have )?(this enchantment|this creature|this permanent) become a copy of (.+)$/i,
  );
  if (becomeCopy) {
    const copied = String(becomeCopy[2] || '')
      .replace(/\s+until your next turn$/i, '')
      .replace(/,\s+except it has this ability$/i, '')
      .replace(/\s+until your next turn$/i, '')
      .trim();
    return [{
      kind: 'copy_permanent',
      target: { kind: 'raw', text: 'this permanent' },
      source: { kind: 'raw', text: copied || raw },
      ...(/\bexcept it has this ability\b/i.test(raw) ? { retainAbilityText: 'it has this ability' } : {}),
      optional: /^you may have\b/i.test(raw),
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^for as long as this equipment remains attached to it, you may have that creature become a copy\b/i.test(raw)
    || /^raid - if you attacked this turn, you may have this creature enter as a copy\b/i.test(raw)
    || /^you may have this permanent enter as a copy of any creature card in a graveyard\b/i.test(raw)
    || /^you may have (?:this enchantment|this creature|this permanent) enter as a copy\b/i.test(raw)) {
    return [{
      kind: 'copy_permanent',
      target: { kind: 'raw', text: 'this permanent' },
      source: { kind: 'raw', text: raw },
      optional: true,
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^cast the copies if able without paying their mana costs$/i.test(raw)) {
    return [{
      kind: 'grant_exile_permission',
      who: { kind: 'you' },
      what: { kind: 'raw', text: 'the copies' },
      duration: 'during_resolution',
      permission: 'cast',
      withoutPayingManaCost: true,
      optional: false,
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^copy it x times\. you may choose new targets for the copies$/i.test(raw)) {
    return [{
      kind: 'copy_spell',
      subject: 'this_spell',
      copies: /\bx times\b/i.test(raw) ? { kind: 'x' } : { kind: 'number', value: 1 },
      withoutPayingManaCost: /without paying/i.test(raw),
      allowNewTargets: /new targets/i.test(raw),
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  if (/^for one spell this turn, you may spend mana as though it were mana of any type/i.test(raw)
    || /^if you cast a spell this way, you may spend mana as though it were mana of any type to cast it$/i.test(raw)
    || /^players may spend mana as though it were mana of any color$/i.test(raw)
    || /^during each opponent's end step, you may cast spells as though they had flash$/i.test(raw)
    || /^during your turn, you may activate equip abilities any time you could cast an instant$/i.test(raw)
    || /^for each planeswalker you control, you may activate one of its loyalty abilities once this turn/i.test(raw)
    || /^you may activate the loyalty abilities of planeswalkers you control twice this turn rather than only once$/i.test(raw)
    || /^each player may tap any number of untapped white creatures they control$/i.test(raw)
    || /^if you would draw a card, (?:reveal the top card of your library instead|they reveal it instead|look at the top three cards of your library instead|you may instead put the top card of the pile you exiled into your hand)$/i.test(raw)) {
    return [{
      kind: 'grant_static_ability',
      target: { kind: 'raw', text: /\bplayers\b|\beach player\b/i.test(raw) ? 'each player' : 'you' },
      effectText: [raw],
      duration: /\bthis turn\b|\bthis way\b/i.test(raw) ? 'this_turn' : 'static',
      raw: stepRaw(step),
      ...sequenceOf(step),
    } as OracleEffectStep];
  }
  return null;
}

function rewriteDumpRaw(step: OracleEffectStep, raw: string): OracleEffectStep[] | null {
  if (!raw || isReminderOrDraft(raw)) return null;
  return parseDiscardExile(step, raw)
    || parsePlayFromExile(step, raw)
    || parseRevealLookPut(step, raw)
    || parseSearchAttachSac(step, raw)
    || parseMoreLive(step, raw);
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
      steps: rewriteLiveGameActionLikeResidualSteps(mode.steps || []),
    }));
    return { ...(step as object), modes } as unknown as OracleEffectStep;
  }
  if (step.kind === 'conditional') {
    const inner = rewriteLiveGameActionLikeResidualSteps((step as { steps?: readonly OracleEffectStep[] }).steps || []);
    const elseSteps = (step as { elseSteps?: readonly OracleEffectStep[] }).elseSteps;
    return {
      ...(step as object),
      steps: inner,
      ...(elseSteps ? { elseSteps: rewriteLiveGameActionLikeResidualSteps(elseSteps) } : {}),
    } as OracleEffectStep;
  }
  return step;
}

export function rewriteLiveGameActionLikeResidualSteps(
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

export function rewriteLiveGameActionLikeResidualAbilities<T extends { readonly steps?: readonly OracleEffectStep[] }>(
  abilities: readonly T[],
): T[] {
  return abilities.map((ability) => {
    const steps = rewriteLiveGameActionLikeResidualSteps(ability.steps || []);
    return steps === ability.steps ? ability : { ...ability, steps: [...steps] };
  });
}
