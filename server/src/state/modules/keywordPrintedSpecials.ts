/**
 * Origin parent: keywordAbilityGapRules.ts (stamp-only copies of the remaining abilities).
 * Cluster moved: forecast, companion, aura swap, hidden agenda, solved, freerunning,
 * undaunted, offering, compleated, splice. Spree, tiered, fuse, madness, and visit
 * already have live handlers; this module is the printed-text half those handlers call.
 * Public entry symbols: undauntedGenericReduction, freerunningAlternateCost,
 * applyOfferingSacrifice, applyCompleatedCommanderEntry, applyForecastFromHand,
 * queueForecastFromUpkeep, applySpliceOntoArcane, takeCompanion, companionDeckMeetsRestriction,
 * activateAuraSwap, exchangeAuraWithHandCard, queueAuraSwapExchange,
 * nameHiddenAgenda, queueHiddenAgendaNameChoices, tryRevealHiddenAgenda, offerMadnessFromDiscard.
 */

import type { GameContext } from '../context.js';
import { ResolutionQueueManager, ResolutionStepType } from '../resolution/index.js';
import { sacrificePermanent } from './upkeep-triggers.js';
import { parseOracleTextToIR } from '../../../../rules-engine/src/oracleIRParser.js';
import { applyOracleIRStepsToGameState } from '../../../../rules-engine/src/oracleIRExecutor.js';
import { queueOptionalPaymentStep } from '../../socket/optional-payment-prompts.js';
import { buildMadnessOptionChoiceStep, parseMadnessOffer } from '../../socket/madnessCastOffer.js';
import { listLocalCardNamesForChoiceSyncIfReady, parseCardNameChoiceCriteriaFromOracleText } from '../../services/localCardLookup.js';

const COLOR_POOL: Record<string, string> = {
  W: 'white', U: 'blue', B: 'black', R: 'red', G: 'green', C: 'colorless',
};

function textOf(obj: any): string {
  return String(obj?.oracle_text || obj?.card?.oracle_text || '');
}

function handOf(state: any, playerId: string): any[] {
  const player = (state?.players || []).find((entry: any) => entry?.id === playerId);
  if (player && Array.isArray(player.hand)) return player.hand;
  state.zones = state.zones || {};
  state.zones[playerId] = state.zones[playerId] || {};
  if (!Array.isArray(state.zones[playerId].hand)) state.zones[playerId].hand = [];
  return state.zones[playerId].hand;
}

function poolOf(state: any, playerId: string): Record<string, number> {
  state.manaPool = state.manaPool || {};
  const pool = state.manaPool[playerId] = state.manaPool[playerId] || {};
  for (const key of Object.values(COLOR_POOL)) pool[key] = Number(pool[key] || 0);
  return pool;
}

function spendManaCost(state: any, playerId: string, cost: string): boolean {
  const symbols = String(cost || '').match(/\{[^}]+\}/g) || [];
  const pool = poolOf(state, playerId);
  const snapshot = { ...pool };
  let generic = 0;
  const colors: Record<string, number> = {};
  for (const symbol of symbols) {
    const inner = symbol.slice(1, -1);
    if (/^\d+$/.test(inner)) generic += Number(inner);
    else if (COLOR_POOL[inner]) colors[COLOR_POOL[inner]] = (colors[COLOR_POOL[inner]] || 0) + 1;
    else {
      Object.assign(pool, snapshot);
      return false;
    }
  }
  for (const [key, count] of Object.entries(colors)) {
    if (pool[key] < count) {
      Object.assign(pool, snapshot);
      return false;
    }
    pool[key] -= count;
  }
  const order = ['colorless', 'white', 'blue', 'black', 'red', 'green'];
  for (const key of order) {
    if (generic <= 0) break;
    const spend = Math.min(generic, pool[key]);
    pool[key] -= spend;
    generic -= spend;
  }
  if (generic > 0) {
    Object.assign(pool, snapshot);
    return false;
  }
  return true;
}

function applyPrintedSentence(state: any, sentence: string, playerId: string, sourceName: string): void {
  const steps = parseOracleTextToIR(sentence, sourceName).abilities.flatMap((ability: any) => ability.steps || []);
  if (steps.length === 0) return;
  const result = applyOracleIRStepsToGameState(state, steps, {
    controllerId: playerId,
    sourceName,
  });
  const next = result?.state;
  if (!next || next === state) return;
  if (next.life) state.life = next.life;
  if (Array.isArray(next.players)) {
    for (const player of state.players || []) {
      const updated = next.players.find((entry: any) => entry?.id === player.id);
      if (updated && updated.life != null) player.life = updated.life;
    }
  }
}

export function undauntedGenericReduction(oracle: string, opponentCount: number): number {
  if (!/\bundaunted\b/i.test(oracle)) return 0;
  return Math.max(0, Math.floor(opponentCount));
}

export function freerunningAlternateCost(state: any, playerId: string, oracle: string): string | null {
  const match = String(oracle || '').match(/\bfreerunning\s+((?:\{[^}]+\})+)/i);
  if (!match) return null;
  const tracker = state?.creaturesThatDealtDamageToPlayer || {};
  const dealt = new Set<string>();
  for (const perPlayer of Object.values(tracker) as any[]) {
    if (perPlayer && typeof perPlayer === 'object') {
      for (const id of Object.keys(perPlayer)) dealt.add(id);
    }
  }
  const legal = (state?.battlefield || []).some((permanent: any) => (
    dealt.has(String(permanent?.id || ''))
    && String(permanent?.controller || '') === String(playerId)
    && (
      /assassin/i.test(String(permanent?.card?.type_line || ''))
      || permanent?.isCommander === true
      || permanent?.card?.isCommander === true
    )
  ));
  return legal ? match[1] : null;
}

export function applyOfferingSacrifice(ctx: GameContext, playerId: string, creatureId: string, offeringType: string): number {
  const state: any = (ctx as any).state;
  const creature = (state?.battlefield || []).find((entry: any) => entry?.id === creatureId);
  if (!creature || String(creature.controller) !== String(playerId)) return 0;
  if (offeringType && !new RegExp(offeringType, 'i').test(String(creature.card?.type_line || ''))) return 0;
  const manaValue = Math.max(0, Number(creature.card?.manaValue || creature.card?.cmc || 0));
  const sacrificed = sacrificePermanent(ctx, creatureId, playerId);
  return sacrificed ? manaValue : 0;
}

export function applyCompleatedCommanderEntry(state: any, permanent: any): number {
  if (!permanent || !/\bcompleated\b/i.test(textOf(permanent)) || permanent.compleatedLoyaltyApplied) return 0;
  if (permanent.isCommander !== true && permanent.card?.isCommander !== true) return 0;
  const cardId = String(permanent.card?.id || permanent.id || '');
  const payments = Math.max(0, Number(state?.phyrexianLifePaymentsByCard?.[cardId] || permanent.phyrexianLifePayments || 0));
  if (payments <= 0) return 0;
  const current = Number(permanent.counters?.loyalty ?? permanent.card?.loyalty ?? 0);
  permanent.counters = permanent.counters || {};
  permanent.counters.loyalty = Math.max(0, current - (2 * payments));
  permanent.compleatedLoyaltyApplied = true;
  return payments;
}

export function forecastEffectText(oracle: string): string {
  const match = String(oracle || '').match(/\bforecast\b[^:]*:\s*([\s\S]+)/i);
  return match ? match[1].trim() : '';
}

export function forecastManaCost(oracle: string): string {
  const match = String(oracle || '').match(/\bforecast\b[^:]*?((?:\{[^}]+\})+)/i);
  return match ? match[1].replace(/\s+/g, '') : '';
}

export function applyForecastFromHand(state: any, playerId: string, cardId: string, alreadyPaid = false): boolean {
  if (!state || state.forecastUsedThisTurn?.[playerId]) return false;
  const card = handOf(state, playerId).find((entry) => entry?.id === cardId);
  const effect = forecastEffectText(textOf(card));
  const cost = forecastManaCost(textOf(card));
  if (!card || !effect || !cost) return false;
  if (!alreadyPaid && !spendManaCost(state, playerId, cost)) return false;
  applyPrintedSentence(state, effect, playerId, String(card.name || 'Forecast'));
  state.forecastUsedThisTurn = { ...(state.forecastUsedThisTurn || {}), [playerId]: true };
  return true;
}

export function queueForecastFromUpkeep(ctx: GameContext, playerId: string): boolean {
  const state: any = (ctx as any).state;
  const gameId = String((ctx as any).gameId || '').trim();
  if (!state || !gameId || gameId === 'unknown' || state.forecastUsedThisTurn?.[playerId] || state.forecastOfferedThisTurn?.[playerId]) return false;
  const cards = handOf(state, playerId).filter((card) => forecastEffectText(textOf(card)) && forecastManaCost(textOf(card)));
  if (cards.length === 0) return false;
  const card = cards[0];
  const cost = forecastManaCost(textOf(card));
  state.forecastOfferedThisTurn = { ...(state.forecastOfferedThisTurn || {}), [playerId]: true };
  queueOptionalPaymentStep(gameId, {
    playerId,
    sourceName: String(card.name || 'Forecast'),
    sourceId: String(card.id),
    description: `Forecast: pay ${cost} and reveal ${card.name || 'this card'} from your hand.`,
    mandatory: false,
    payChoiceId: 'pay_forecast',
    payLabel: `Pay ${cost}`,
    payDescription: forecastEffectText(textOf(card)),
    declineChoiceId: 'decline',
    declineLabel: 'Skip forecast',
    declineDescription: 'Do not use forecast this turn.',
    validationKind: 'mana',
    manaCost: cost,
    onPay: async () => {
      applyForecastFromHand(state, playerId, String(card.id), true);
    },
    onDecline: async () => {},
  });
  return true;
}

function manaValueOf(card: any): number {
  const value = card?.manaValue ?? card?.cmc ?? card?.mana_value;
  return value == null || value === '' ? 0 : Number(value) || 0;
}

function cardTypeLine(card: any): string {
  return String(card?.type_line || card?.type || '').toLowerCase();
}

function companionRequirement(oracle: string): string {
  const match = String(oracle || '').split('\n')[0].match(/\bcompanion\s*[—–-]\s*([^(]+)/i);
  return match ? match[1].trim().replace(/\.$/, '') : '';
}

function startingDeckCards(state: any, playerId: string): any[] {
  const listed = state?.startingDeck?.[playerId];
  if (Array.isArray(listed)) return listed.filter((card: any) => card && card.isToken !== true);
  const player = (state?.players || []).find((entry: any) => entry?.id === playerId);
  const cards: any[] = [];
  for (const name of ['library', 'hand', 'graveyard', 'exile']) {
    const list = player && Array.isArray(player[name]) ? player[name] : state?.zones?.[playerId]?.[name];
    if (Array.isArray(list)) cards.push(...list);
  }
  return cards.filter((card) => card && card.isToken !== true);
}

function repeatsManaSymbol(cost: string): boolean {
  const counts: Record<string, number> = {};
  for (const symbol of String(cost || '').match(/\{[^}]+\}/g) || []) {
    for (const part of symbol.slice(1, -1).toUpperCase().split('/')) {
      if (/^\d+$/.test(part)) continue;
      counts[part] = (counts[part] || 0) + 1;
      if (counts[part] > 1) return true;
    }
  }
  return false;
}

/** True when the printed companion restriction holds for this deck. Unknown restrictions are not met. */
export function companionDeckMeetsRestriction(card: any, deck: any[]): boolean {
  const requirement = companionRequirement(textOf(card));
  if (!requirement || !Array.isArray(deck) || deck.length === 0) return false;
  const land = (entry: any) => /\bland\b/.test(cardTypeLine(entry));
  const creature = (entry: any) => /\bcreature\b/.test(cardTypeLine(entry));
  const permanent = (entry: any) => !/\b(?:instant|sorcery)\b/.test(cardTypeLine(entry));
  let match: RegExpMatchArray | null;
  if (/only cards with even mana values/i.test(requirement)) return deck.every((entry) => manaValueOf(entry) % 2 === 0);
  if (/only cards with odd mana values and land cards/i.test(requirement)) {
    return deck.every((entry) => land(entry) || manaValueOf(entry) % 2 === 1);
  }
  if ((match = requirement.match(/mana value (\d+) or greater and land cards/i))) {
    const floor = Number(match[1]);
    return deck.every((entry) => land(entry) || manaValueOf(entry) >= floor);
  }
  if ((match = requirement.match(/each permanent card .* mana value (\d+) or less/i))) {
    const cap = Number(match[1]);
    return deck.every((entry) => !permanent(entry) || manaValueOf(entry) <= cap);
  }
  if ((match = requirement.match(/each creature card .* is an? (.+) card/i))) {
    const types = match[1].split(/,|\bor\b/i).map((part) => part.trim().toLowerCase()).filter(Boolean);
    return deck.every((entry) => !creature(entry) || types.some((type) => cardTypeLine(entry).includes(type)));
  }
  if (/more than one of the same mana symbol/i.test(requirement)) {
    return deck.every((entry) => !repeatsManaSymbol(String(entry?.mana_cost || entry?.manaCost || '')));
  }
  if (/each nonland card .* different name/i.test(requirement)) {
    const names = deck.filter((entry) => !land(entry)).map((entry) => String(entry?.name || '').toLowerCase());
    return names.length > 0 && new Set(names).size === names.length;
  }
  if (/each nonland card .* shares a card type/i.test(requirement)) {
    const kinds = ['creature', 'instant', 'sorcery', 'artifact', 'enchantment', 'planeswalker', 'battle'];
    const nonlands = deck.filter((entry) => !land(entry));
    return kinds.some((kind) => nonlands.length > 0 && nonlands.every((entry) => cardTypeLine(entry).includes(kind)));
  }
  if ((match = requirement.match(/at least (\d+|twenty) cards more than the minimum deck size/i))) {
    const extra = match[1].toLowerCase() === 'twenty' ? 20 : Number(match[1]);
    return deck.length >= 100 + extra;
  }
  if (/each permanent card .* activated ability/i.test(requirement)) {
    return deck.every((entry) => !permanent(entry) || /\{[^}]+\}:/.test(textOf(entry)));
  }
  if (/expansion symbol/i.test(requirement)) {
    return deck.every((entry) => entry?.expansionSymbol && !/silver|gold|orange|purple/i.test(String(entry.expansionSymbol)));
  }
  if (/only nostalgic cards/i.test(requirement)) {
    return deck.every((entry) => entry?.nostalgic === true || entry?.retroFrame === true);
  }
  return false;
}

export function applySpliceOntoArcane(spell: any, spliceCard: any): string {
  const oracle = textOf(spliceCard);
  const match = oracle.match(/\bsplice onto arcane\s+((?:\{[^}]+\})+)/i);
  if (!spell || !spliceCard || !match) return '';
  if (!/arcane/i.test(String(spell.type_line || spell.card?.type_line || ''))) return '';
  const effect = oracle.replace(/^[\s\S]*?\bsplice onto arcane\s+(?:\{[^}]+\})+\s*/i, '').trim();
  const host = spell.card && typeof spell.card === 'object' ? spell.card : spell;
  const base = String(host.oracle_text || '');
  if (effect && !base.includes(effect)) host.oracle_text = `${base}${base ? '\n' : ''}${effect}`;
  const cost = match[1].replace(/\s+/g, '');
  spell.spliceManaCost = `${String(spell.spliceManaCost || '')}${cost}`;
  host.spliceManaCost = spell.spliceManaCost;
  spell.splicedFromHand = spell.splicedFromHand || [];
  spell.splicedFromHand.push(String(spliceCard.id || spliceCard.name || 'spliced'));
  const splicedName = String(spliceCard.name || spliceCard.card?.name || '').trim();
  if (splicedName) {
    spell.splicedCardNames = Array.isArray(spell.splicedCardNames) ? spell.splicedCardNames : [];
    spell.splicedCardNames.push(splicedName);
    host.splicedCardNames = spell.splicedCardNames;
  }
  return cost;
}

export function takeCompanion(state: any, playerId: string): boolean {
  if (!state || state.companionTaken?.[playerId]) return false;
  const pool = poolOf(state, playerId);
  if (pool.colorless < 3) return false;
  const side = Array.isArray(state.sideboard?.[playerId]) ? state.sideboard[playerId] : [];
  const card = side.find((entry: any) => /\bcompanion\b/i.test(textOf(entry)));
  if (!card || !companionDeckMeetsRestriction(card, startingDeckCards(state, playerId))) return false;
  pool.colorless -= 3;
  state.sideboard[playerId] = side.filter((entry: any) => entry !== card);
  handOf(state, playerId).push(card);
  state.companionTaken = { ...(state.companionTaken || {}), [playerId]: true };
  return true;
}

function handListContaining(state: any, playerId: string, cardId: string): any[] {
  const lists = [handOf(state, playerId)];
  const zoned = state?.zones?.[playerId]?.hand;
  if (Array.isArray(zoned) && zoned !== lists[0]) lists.push(zoned);
  return lists.find((list) => list.some((card) => card?.id === cardId)) || lists[0];
}

/** Swap the Aura with an Aura card already in hand. The activation cost is paid separately. */
export function exchangeAuraWithHandCard(state: any, permanent: any, handCardId: string): boolean {
  if (!permanent || !/\baura swap\b/i.test(textOf(permanent))) return false;
  const controller = String(permanent.controller || '');
  const hand = handListContaining(state, controller, handCardId);
  const idx = hand.findIndex((card) => card?.id === handCardId);
  const incoming = idx >= 0 ? hand[idx] : null;
  if (!incoming || !/aura/i.test(String(incoming.type_line || incoming.card?.type_line || ''))) return false;
  hand.splice(idx, 1);
  hand.push({ ...(permanent.card || {}), zone: 'hand' });
  permanent.card = { ...incoming, zone: 'battlefield' };
  return true;
}

export function activateAuraSwap(state: any, permanent: any, handCardId: string): boolean {
  const cost = textOf(permanent).match(/\baura swap\s+((?:\{[^}]+\})+)/i);
  if (!permanent || !cost || !/\baura swap\b/i.test(textOf(permanent))) return false;
  const incoming = handListContaining(state, String(permanent.controller || ''), handCardId)
    .find((card) => card?.id === handCardId);
  if (!incoming || !/aura/i.test(String(incoming.type_line || incoming.card?.type_line || ''))) return false;
  if (!spendManaCost(state, String(permanent.controller || ''), cost[1])) return false;
  return exchangeAuraWithHandCard(state, permanent, handCardId);
}

/** The activation cost is already paid. Ask which Aura card in hand to exchange, if any. */
export function queueAuraSwapExchange(ctx: GameContext, item: any): boolean {
  const text = [item?.activatedAbilityText, item?.description, item?.effect].filter(Boolean).join('\n');
  if (!/exchange this aura with an aura card in your hand/i.test(text)) return false;
  const state: any = (ctx as any).state;
  const gameId = String((ctx as any).gameId || '').trim();
  const controller = String(item?.controller || '');
  const permanent = (state?.battlefield || []).find((entry: any) => entry?.id === item?.source);
  if (!permanent || !gameId || gameId === 'unknown') return true;
  const hand = handOf(state, controller);
  const zoned = state?.zones?.[controller]?.hand;
  const cards = (Array.isArray(zoned) && zoned.length ? zoned : hand)
    .filter((card: any) => /aura/i.test(String(card?.type_line || card?.card?.type_line || '')));
  if (cards.length === 0) return true;
  const existing = ResolutionQueueManager.getStepsForPlayer(gameId, controller as any)
    .find((step: any) => step?.auraSwapChoice === true && String(step?.permanentId || '') === String(permanent.id));
  if (existing) return true;
  ResolutionQueueManager.addStep(gameId, {
    type: ResolutionStepType.OPTION_CHOICE,
    playerId: controller,
    sourceId: String(permanent.id),
    sourceName: String(permanent.card?.name || 'Aura'),
    description: 'Aura swap: choose an Aura card in your hand to exchange with this Aura.',
    mandatory: false,
    options: cards.map((card: any) => ({ id: String(card.id), label: String(card.name || 'Aura') })),
    auraSwapChoice: true,
    permanentId: String(permanent.id),
  } as any);
  return true;
}

export function nameHiddenAgenda(permanent: any, name: string): boolean {
  if (!permanent || !/\bhidden agenda\b/i.test(textOf(permanent)) || !name) return false;
  permanent.faceDown = true;
  permanent.hiddenAgendaName = name;
  permanent.hiddenAgendaNamed = true;
  return true;
}

function hiddenAgendaObjects(state: any, playerId?: string): any[] {
  const objects: any[] = [];
  for (const permanent of state?.battlefield || []) {
    if (!playerId || String(permanent?.controller || '') === playerId) objects.push(permanent);
  }
  const zones = playerId ? [state?.commandZone?.[playerId]] : Object.values(state?.commandZone || {});
  for (const info of zones) {
    const cards = (info as any)?.commanderCards;
    if (Array.isArray(cards)) objects.push(...cards);
  }
  if (!playerId && Array.isArray(state?.conspiracies)) objects.push(...state.conspiracies);
  return objects.filter(Boolean);
}

export function findHiddenAgendaObject(state: any, objectId: string): any | null {
  return hiddenAgendaObjects(state).find((entry) => String(entry?.id || entry?.card?.id || '') === objectId) || null;
}

/** Ask for the secret card name when a Hidden agenda conspiracy is in the game and still unnamed. */
export function queueHiddenAgendaNameChoices(ctx: GameContext, playerId: string): number {
  const state: any = (ctx as any).state;
  const gameId = String((ctx as any).gameId || '').trim();
  if (!state || !playerId || !gameId || gameId === 'unknown') return 0;
  let queued = 0;
  for (const permanent of hiddenAgendaObjects(state, playerId)) {
    if (!/\bhidden agenda\b/i.test(textOf(permanent))) continue;
    if (permanent.hiddenAgendaNamed || permanent.hiddenAgendaPrompted) continue;
    const objectId = String(permanent.id || permanent.card?.id || '');
    if (!objectId) continue;
    permanent.hiddenAgendaPrompted = true;
    let candidateNames: string[] | undefined;
    try {
      candidateNames = listLocalCardNamesForChoiceSyncIfReady(parseCardNameChoiceCriteriaFromOracleText('choose a card name'));
    } catch { /* the choice still accepts a typed name */ }
    ResolutionQueueManager.addStep(gameId, {
      type: ResolutionStepType.CARD_NAME_CHOICE,
      playerId,
      sourceId: objectId,
      permanentId: objectId,
      sourceName: String(permanent.card?.name || permanent.name || 'Conspiracy'),
      description: `Hidden agenda: secretly choose a card name.`,
      mandatory: true,
      hiddenAgendaNameChoice: true,
      ...(candidateNames && candidateNames.length > 0 ? { candidateNames } : {}),
    } as any);
    queued += 1;
  }
  return queued;
}

export function tryRevealHiddenAgenda(state: any, castName: string): number {
  const name = String(castName || '').trim().toLowerCase();
  if (!name) return 0;
  let revealed = 0;
  for (const permanent of hiddenAgendaObjects(state)) {
    if (!permanent?.faceDown || !permanent.hiddenAgendaNamed) continue;
    if (!/\bhidden agenda\b/i.test(textOf(permanent))) continue;
    if (String(permanent.hiddenAgendaName || '').trim().toLowerCase() !== name) continue;
    permanent.faceDown = false;
    revealed += 1;
  }
  return revealed;
}

export function resolveQueuedVisitEffect(state: any, playerId: string): boolean {
  const item = (state?.stack || []).find((entry: any) => entry?.triggerType === 'attraction_visit');
  if (!item?.effect) return false;
  applyPrintedSentence(state, String(item.effect), playerId, String(item.sourceName || 'Attraction'));
  return true;
}

export function offerMadnessFromDiscard(state: any, playerId: string, card: any): any | null {
  const offer = parseMadnessOffer(String(card?.oracle_text || ''));
  if (!offer) return null;
  const zones = state?.zones?.[playerId];
  const hand = Array.isArray(zones?.hand) ? zones.hand : null;
  if (hand) {
    const idx = hand.findIndex((entry: any) => entry?.id === card.id);
    if (idx >= 0) hand.splice(idx, 1);
  }
  const exiled = { ...card, zone: 'exile' };
  if (zones) {
    if (!Array.isArray(zones.exile)) zones.exile = [];
    zones.exile.push(exiled);
  }
  return buildMadnessOptionChoiceStep({ playerId, exiledCard: exiled, discarded: card });
}

export function queueFreerunningChoice(gameId: string, playerId: string, cardId: string, cardName: string, cost: string): boolean {
  if (!gameId || gameId === 'unknown') return false;
  const existing = ResolutionQueueManager.getStepsForPlayer(gameId, playerId as any)
    .find((step: any) => step?.modeSelectionPurpose === 'freerunning' && String(step?.sourceId || '') === cardId);
  if (existing) return true;
  ResolutionQueueManager.addStep(gameId, {
    type: ResolutionStepType.MODE_SELECTION,
    playerId,
    sourceId: cardId,
    sourceName: cardName,
    description: `Cast ${cardName} for its freerunning cost ${cost}?`,
    mandatory: true,
    modes: [
      { id: 'normal', label: 'Normal', description: `Cast ${cardName} for its mana cost.` },
      { id: 'freerunning', label: 'Freerunning', description: `Cast ${cardName} for ${cost}.` },
    ],
    minModes: 1,
    maxModes: 1,
    modeSelectionPurpose: 'freerunning',
    castSpellFromHandArgs: { cardId },
  } as any);
  return true;
}

export function queueOfferingPrompt(args: {
  gameId: string;
  playerId: string;
  cardId: string;
  cardName: string;
  offeringType: string;
  targets: any[];
}): boolean {
  if (!args.gameId || args.targets.length === 0) return false;
  const existing = ResolutionQueueManager.getStepsForPlayer(args.gameId, args.playerId as any)
    .find((step: any) => step?.additionalCostKeyword === 'offering' && String(step?.sourceId || '') === args.cardId);
  if (existing) return true;
  ResolutionQueueManager.addStep(args.gameId, {
    type: ResolutionStepType.ADDITIONAL_COST_PAYMENT,
    playerId: args.playerId,
    sourceId: args.cardId,
    sourceName: args.cardName,
    description: `${args.offeringType} offering: you may sacrifice a ${args.offeringType} creature. This spell costs that much less.`,
    mandatory: false,
    cardId: args.cardId,
    cardName: args.cardName,
    costType: 'sacrifice',
    additionalCostKeyword: 'offering',
    availableTargets: args.targets.map((permanent) => ({
      id: permanent.id,
      name: permanent.card?.name || permanent.id,
      typeLine: permanent.card?.type_line,
    })),
  } as any);
  return true;
}

export function queueSplicePrompt(args: {
  gameId: string;
  playerId: string;
  cardId: string;
  cardName: string;
  cards: any[];
}): boolean {
  if (!args.gameId || args.cards.length === 0) return false;
  const existing = ResolutionQueueManager.getStepsForPlayer(args.gameId, args.playerId as any)
    .find((step: any) => step?.additionalCostKeyword === 'splice' && String(step?.sourceId || '') === args.cardId);
  if (existing) return true;
  ResolutionQueueManager.addStep(args.gameId, {
    type: ResolutionStepType.ADDITIONAL_COST_PAYMENT,
    playerId: args.playerId,
    sourceId: args.cardId,
    sourceName: args.cardName,
    description: `You may reveal a card with splice onto Arcane and pay its splice cost as you cast ${args.cardName}.`,
    mandatory: false,
    cardId: args.cardId,
    cardName: args.cardName,
    costType: 'reveal',
    additionalCostKeyword: 'splice',
    availableCards: args.cards.map((card) => ({ id: card.id, name: card.name || card.id })),
  } as any);
  return true;
}
