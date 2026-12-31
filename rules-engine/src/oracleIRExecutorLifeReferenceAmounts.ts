/**
 * Origin parent: oracleIRExecutorResolveQuantity.ts
 * Cluster moved: life-gain reference amounts that are not where-X clauses.
 * Public: resolveLifeReferenceAmount.
 */

import type { GameState } from '../../shared/src';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import { tryEvaluateModifyPtWhereTurnStats } from './oracleIRExecutorModifyPtWhereTurnStats';
import { getSourceLastKnownPermanent } from './oracleIRExecutorSourceLastKnown';
import { getCardManaValue } from './oracleIRExecutorPlayerExileUntilAmount';
import { resolveDestroyedThisWayAmount } from './oracleIRExecutorDestroyedThisWayAmount';
import { collectSacrificedPermanentsLedgerFirst } from './oracleIRLedgerCardAccess';
import { readPlayerZoneCards } from './oracleIRExecutorPlayerZoneAccess';

const COLOR_CODES: ReadonlyArray<readonly [string, string]> = [
  ['white', 'W'],
  ['blue', 'U'],
  ['black', 'B'],
  ['red', 'R'],
  ['green', 'G'],
];

function colorCodesOf(card: any): Set<string> {
  const colors = new Set<string>();
  const listed = card?.colors || card?.card?.colors || card?.color_identity;
  if (Array.isArray(listed)) {
    for (const color of listed) {
      const code = String(color || '').trim().toUpperCase();
      if (/^[WUBRG]$/.test(code)) colors.add(code);
    }
  }
  const typeLine = String(card?.type_line || card?.card?.type_line || '').toLowerCase();
  const mana = String(card?.mana_cost || card?.card?.mana_cost || card?.manaCost || '');
  for (const [name, code] of COLOR_CODES) {
    if (new RegExp(`\\b${name}\\b`).test(typeLine) || mana.includes(`{${code}}`)) colors.add(code);
  }
  return colors;
}

function colorsOf(card: any): number {
  return colorCodesOf(card).size;
}

function handSize(state: GameState, playerId: string): number | null {
  if (!playerId) return null;
  const player = (state.players || []).find((entry) => String((entry as any)?.id || '') === playerId);
  if (!player && !(state as any)?.zones?.[playerId]) return null;
  return readPlayerZoneCards(state, playerId as any, player, 'hand').length;
}

function cardPower(card: any): number | null {
  const raw = card?.power ?? card?.card?.power;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? Math.max(0, parsed) : null;
}

function findCardById(state: GameState, id: string): any | null {
  const pools: any[][] = [];
  const players = Array.isArray(state.players) ? state.players : [];
  for (const player of players as any[]) {
    for (const zone of ['hand', 'graveyard', 'library', 'exile']) {
      if (Array.isArray(player?.[zone])) pools.push(player[zone]);
    }
  }
  const zones = (state as any).zones;
  if (zones && typeof zones === 'object') {
    for (const playerZones of Object.values(zones) as any[]) {
      for (const zone of ['hand', 'graveyard', 'library', 'exile']) {
        if (Array.isArray(playerZones?.[zone])) pools.push(playerZones[zone]);
      }
    }
  }
  if (Array.isArray(state.battlefield)) pools.push(state.battlefield as any[]);
  for (const cards of pools) {
    const hit = cards.find((card: any) => String(card?.id || card?.card?.id || '').trim() === id);
    if (hit) return hit.card && hit.power == null && hit.card.power != null ? hit.card : hit;
  }
  return null;
}

function revealedCostIds(state: GameState, ctx: OracleIRExecutionContext): string[] {
  const bySpell = (state as any).revealedCardIdsForCostBySpell;
  if (!bySpell || typeof bySpell !== 'object') return [];
  const sourceId = String(ctx.sourceId || '').trim();
  const direct = bySpell[sourceId];
  if (Array.isArray(direct) && direct.length > 0) return direct.map((id: unknown) => String(id || '').trim()).filter(Boolean);
  const stack = Array.isArray((state as any).stack) ? (state as any).stack : [];
  const spell = stack.find((item: any) => String(item?.id || '').trim() === sourceId);
  const cardId = String(spell?.card?.id || spell?.cardId || '').trim();
  if (cardId && Array.isArray(bySpell[cardId])) {
    return bySpell[cardId].map((id: unknown) => String(id || '').trim()).filter(Boolean);
  }
  return Object.values(bySpell)
    .flatMap((value: any) => (Array.isArray(value) ? value : []))
    .map((id: unknown) => String(id || '').trim())
    .filter(Boolean);
}

function revealedCostCard(state: GameState, ctx: OracleIRExecutionContext): any | null {
  const revealed = [
    ...(Array.isArray(ctx.lastRevealedCards) ? ctx.lastRevealedCards : []),
  ];
  if (revealed.length > 0) return revealed[revealed.length - 1];
  for (const id of revealedCostIds(state, ctx)) {
    const card = findCardById(state, id);
    if (card) return card;
  }
  return null;
}

function revealedCostCardPower(state: GameState, ctx: OracleIRExecutionContext): number | null {
  const card = revealedCostCard(state, ctx);
  return card ? cardPower(card) : null;
}

function boundPermanent(state: GameState, ctx: OracleIRExecutionContext): any | null {
  const ids = [
    String(ctx.targetPermanentId || '').trim(),
    String(ctx.targetCreatureId || '').trim(),
    String(ctx.selectorContext?.targetPermanentId || '').trim(),
    ...(Array.isArray(ctx.selectorContext?.chosenObjectIds) ? ctx.selectorContext.chosenObjectIds : []),
  ].map((id) => String(id || '').trim()).filter(Boolean);
  const battlefield = (state.battlefield || []) as any[];
  for (const id of ids) {
    const perm = battlefield.find((entry) => String(entry?.id || '').trim() === id);
    if (perm) return perm;
  }
  return null;
}

function totalCounters(card: any): number | null {
  const counters = card?.counters || card?.card?.counters;
  if (counters && typeof counters === 'object') {
    let sum = 0;
    let saw = false;
    for (const value of Object.values(counters as Record<string, unknown>)) {
      const parsed = Number(value);
      if (!Number.isFinite(parsed) || parsed <= 0) continue;
      sum += parsed;
      saw = true;
    }
    if (saw) return sum;
  }
  const loyalty = Number(card?.loyalty ?? card?.card?.loyalty);
  return Number.isFinite(loyalty) ? Math.max(0, loyalty) : null;
}

function chargeCountersOnSource(state: GameState, ctx: OracleIRExecutionContext): number | null {
  const sourceId = String(ctx.sourceId || '').trim();
  const live = ((state.battlefield || []) as any[]).find((perm) => String(perm?.id || '').trim() === sourceId);
  const perm = live || getSourceLastKnownPermanent(state, ctx);
  if (!perm) return null;
  const counters = (perm as any).counters || (perm as any).card?.counters;
  if (!counters || typeof counters !== 'object') return null;
  const raw = (counters as any).charge ?? (counters as any).Charge;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? Math.max(0, parsed) : null;
}

export function resolveLifeReferenceAmount(
  state: GameState,
  normalized: string,
  ctx: OracleIRExecutionContext,
  runtime: { lastMovedCards?: readonly unknown[] } | undefined,
  controllerId: string,
): number | null {
  const allButMatch = normalized.match(/^all but (\d+|one|two|three|four|five)(?: life)?$/i);
  if (allButMatch) {
    const words: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5 };
    const keep = words[allButMatch[1].toLowerCase()] ?? Number.parseInt(allButMatch[1], 10);
    if (Number.isFinite(keep)) {
      const lifeMap = (state as any)?.life || {};
      const player = (state.players || []).find((entry: any) => String(entry?.id || '') === controllerId) as any;
      const currentLife = Number(lifeMap[controllerId] ?? player?.life ?? NaN);
      if (Number.isFinite(currentLife)) {
        return Math.max(0, currentLife - keep);
      }
    }
  }

  if (/^the total life lost by all players this turn$/i.test(normalized)) {
    const lostMap = (state as any)?.lifeLostThisTurn;
    if (lostMap && typeof lostMap === 'object') {
      let total = 0;
      for (const val of Object.values(lostMap)) {
        const n = Number(val);
        if (Number.isFinite(n) && n > 0) total += n;
      }
      return total;
    }
    return 0;
  }

  const destroyedThisWay = resolveDestroyedThisWayAmount(normalized, ctx, runtime);
  if (destroyedThisWay !== null) return destroyedThisWay;

  // "[Each opponent who doesn't] loses N life for each <type>[ and/or <type>] card(s) in your graveyard"
  // (Fandaniel, Telophoroi Ascian): N times the count of matching cards in the controller's graveyard.
  const perGraveyardCard = normalized.match(/\bloses? (\d+) life for each ([a-z]+(?:(?:,? (?:and|or) )[a-z]+)*) cards? in your graveyard\.?$/i);
  if (perGraveyardCard) {
    const per = Number(perGraveyardCard[1]);
    const types = perGraveyardCard[2].toLowerCase().split(/,? (?:and|or) |, /).map((s) => s.trim()).filter(Boolean);
    const controller = (state.players || []).find((entry) => String((entry as any)?.id || '') === controllerId);
    if (!Number.isFinite(per) || per <= 0 || types.length === 0 || (!controller && !(state as any)?.zones?.[controllerId])) return null;
    const cards = readPlayerZoneCards(state, controllerId as any, controller as any, 'graveyard');
    const count = cards.filter((card: any) => {
      const typeLine = String(card?.type_line || card?.card?.type_line || card?.typeLine || '').toLowerCase().split(/\u2014|\s-\s|\u2013/)[0];
      return types.some((type) => new RegExp('\\b' + type + '\\b').test(typeLine));
    }).length;
    return per * count;
  }

  if (/^(?:you gain )?(\d+) life if at least one creature card was exiled this way$/i.test(normalized)) {
    const lifeMatch = normalized.match(/(\d+) life if at least one creature card was exiled this way/i);
    const per = Number(lifeMatch?.[1] || 0);
    if (!Number.isFinite(per) || per <= 0) return null;
    const exiled = Array.isArray(ctx.lastExiledCards) ? ctx.lastExiledCards : [];
    if (exiled.length === 0) return null;
    const creature = exiled.some((card: any) =>
      String(card?.type_line || card?.card?.type_line || '').toLowerCase().includes('creature'));
    return creature ? per : 0;
  }

  if (/greatest power among creatures sacrificed this way/i.test(normalized)) {
    const sacrificed = collectSacrificedPermanentsLedgerFirst(ctx, runtime as { lastSacrificedPermanents?: readonly unknown[] });
    if (sacrificed.length === 0) return null;
    let greatest: number | null = null;
    for (const card of sacrificed) {
      const typeLine = String((card as any)?.type_line || (card as any)?.typeLine || (card as any)?.card?.type_line || '').toLowerCase();
      if (!typeLine.includes('creature')) continue;
      const power = Number((card as any)?.power ?? (card as any)?.card?.power);
      if (!Number.isFinite(power)) continue;
      greatest = greatest === null ? power : Math.max(greatest, power);
    }
    return greatest;
  }

  const putIntoGraveyardThisWay = normalized.match(
    /^the number of ([a-z]+) put into a graveyard this way$/,
  );
  if (putIntoGraveyardThisWay) {
    const head = putIntoGraveyardThisWay[1].replace(/s$/, '');
    const fromCtx = Array.isArray(ctx.lastMovedCards) ? ctx.lastMovedCards : [];
    const fromRuntime = Array.isArray(runtime?.lastMovedCards) ? runtime.lastMovedCards : [];
    const cards = fromCtx.length > 0 ? fromCtx : fromRuntime;
    if (cards.length === 0) return null;
    return cards.filter((card: any) => {
      const typeLine = String(card?.type_line || card?.card?.type_line || card?.typeLine || '').toLowerCase();
      return typeLine.includes(head);
    }).length;
  }

  const perColor = normalized.match(/^(\d+) life for each of its colors$/i);
  if (perColor) {
    const cards = [
      ...(Array.isArray(runtime?.lastMovedCards) ? runtime.lastMovedCards : []),
      ...(Array.isArray(ctx.lastMovedCards) ? ctx.lastMovedCards : []),
    ];
    const card = cards.length > 0 ? cards[cards.length - 1] : null;
    if (!card) return null;
    return colorsOf(card) * Number(perColor[1]);
  }

  if (
    /revealed card's power$/i.test(normalized)
    || /^the power of the (?:chosen creature or card|creature you chose or the card you revealed)$/i.test(normalized)
  ) {
    const power = revealedCostCardPower(state, ctx);
    if (power !== null) return power;
  }

  if (/^that card's mana value$/i.test(normalized)) {
    const fromCtx = Array.isArray(ctx.lastMovedCards) ? ctx.lastMovedCards : [];
    const fromRuntime = Array.isArray(runtime?.lastMovedCards) ? runtime.lastMovedCards : [];
    const discarded = [
      ...(Array.isArray((ctx as { lastDiscardedCards?: readonly unknown[] }).lastDiscardedCards)
        ? (ctx as { lastDiscardedCards?: readonly unknown[] }).lastDiscardedCards!
        : []),
    ];
    const cards = fromCtx.length > 0 ? fromCtx : fromRuntime.length > 0 ? fromRuntime : discarded;
    const card = cards.length > 0 ? cards[cards.length - 1] : null;
    if (!card) return null;
    const manaValue = getCardManaValue(card);
    if (manaValue === null) return null;
    return Math.max(0, manaValue);
  }

  if (/^the greatest mana value among creatures you control$/i.test(normalized)) {
    let greatest = 0;
    let saw = false;
    for (const perm of (state.battlefield || []) as any[]) {
      if (String(perm?.controller || '') !== controllerId) continue;
      const typeLine = String(perm?.card?.type_line || perm?.type_line || '').toLowerCase();
      if (!typeLine.includes('creature')) continue;
      const manaValue = getCardManaValue(perm?.card || perm);
      if (manaValue === null) continue;
      saw = true;
      greatest = Math.max(greatest, manaValue);
    }
    return saw ? greatest : 0;
  }

  if (/revealed card's mana value$/i.test(normalized)) {
    const card = revealedCostCard(state, ctx);
    if (!card) return null;
    const manaValue = getCardManaValue(card);
    if (manaValue === null) return null;
    return Math.max(0, manaValue);
  }

  if (/^(?:that creature's|its) power plus its toughness$/i.test(normalized)) {
    const moved = [
      ...(Array.isArray(runtime?.lastMovedCards) ? runtime.lastMovedCards : []),
      ...(Array.isArray(ctx.lastMovedCards) ? ctx.lastMovedCards : []),
    ].filter((card: any) => {
      const typeLine = String(card?.type_line || card?.card?.type_line || '').toLowerCase();
      return typeLine.includes('creature') || Number.isFinite(Number(card?.power ?? card?.card?.power));
    });
    const permanent = moved.length > 0 ? moved[moved.length - 1] : boundPermanent(state, ctx);
    if (!permanent) return null;
    const power = Number((permanent as any)?.power ?? (permanent as any)?.card?.power);
    const toughness = Number((permanent as any)?.toughness ?? (permanent as any)?.card?.toughness);
    if (!Number.isFinite(power) || !Number.isFinite(toughness)) return null;
    return Math.max(0, power) + Math.max(0, toughness);
  }

  if (/^the greatest power among creature cards put into (?:your |a )?graveyard this way$/i.test(normalized)) {
    const cards = [
      ...(Array.isArray(runtime?.lastMovedCards) ? runtime.lastMovedCards : []),
      ...(Array.isArray(ctx.lastMovedCards) ? ctx.lastMovedCards : []),
    ];
    if (cards.length === 0) return null;
    const creatures = cards.filter((card: any) => {
      const zone = String(card?.zone || '').toLowerCase();
      if (zone && zone !== 'graveyard') return false;
      const typeLine = String(card?.type_line || card?.card?.type_line || '').toLowerCase();
      return typeLine.includes('creature');
    });
    let greatest = 0;
    for (const card of creatures as any[]) {
      const power = Number(card?.power ?? card?.card?.power);
      if (Number.isFinite(power)) greatest = Math.max(greatest, power);
    }
    return greatest;
  }

  if (/^the number of counters on it$/i.test(normalized)) {
    const cards = [
      ...(Array.isArray(runtime?.lastMovedCards) ? runtime.lastMovedCards : []),
      ...(Array.isArray(ctx.lastMovedCards) ? ctx.lastMovedCards : []),
      ...(Array.isArray(ctx.lastExiledCards) ? ctx.lastExiledCards : []),
    ];
    const card = cards.length > 0 ? cards[cards.length - 1] : boundPermanent(state, ctx);
    if (!card) return null;
    const counters = totalCounters(card);
    if (counters !== null) return counters;
  }

  if (/^the number of (?:\+1\/\+1 |elixir |charge )?counters removed this way$/i.test(normalized)) {
    const removed = Number((ctx as { countersRemovedThisWay?: number }).countersRemovedThisWay);
    if (Number.isFinite(removed)) return Math.max(0, removed);
  }

  if (/^the number of charge counters on it$/i.test(normalized)) {
    const counters = chargeCountersOnSource(state, ctx);
    if (counters !== null) return counters;
  }

  if (normalized === 'its power' || normalized === "this creature's power" || normalized === "this permanent's power") {
    const sourceId = String(ctx.sourceId || '').trim();
    const live = ((state.battlefield || []) as any[]).find((perm) =>
      String(perm?.id || '') === sourceId || String(perm?.card?.id || '') === sourceId);
    const source = live || getSourceLastKnownPermanent(state, ctx);
    const power = Number((source as any)?.power ?? (source as any)?.card?.power);
    return Number.isFinite(power) ? Math.max(0, power) : null;
  }

  if (normalized === 'among them') {
    const moved = Array.isArray(ctx.lastMovedCards) ? ctx.lastMovedCards : [];
    return moved.length > 0 ? moved.length : null;
  }

  if (normalized === 'that amount') {
    const value = Number((ctx as { referenceAmount?: number }).referenceAmount);
    return Number.isFinite(value) ? Math.max(0, value) : null;
  }

  if (/^(?:a|one|cards) (?:card )?for each card drawn this way$/i.test(normalized)) {
    const value = Number((ctx as { referenceAmount?: number }).referenceAmount);
    return Number.isFinite(value) ? Math.max(0, value) : null;
  }

  if (/^(?:cards equal to )?the number of cards in your hand$/i.test(normalized)) {
    return handSize(state, controllerId);
  }

  const halfLibrary = normalized.match(/^half the number of cards in their library(?: rounded (up|down))?$/i);
  if (halfLibrary) {
    const playerId = String(
      ctx.selectorContext?.targetPlayerId
      || ctx.selectorContext?.targetOpponentId
      || (ctx as { targetPlayerId?: string }).targetPlayerId
      || '',
    ).trim();
    if (!playerId) return null;
    const player = (state.players || []).find((entry: any) => String(entry?.id || '') === playerId);
    const count = readPlayerZoneCards(state, playerId as any, player, 'library').length;
    const half = count / 2;
    return Math.max(0, halfLibrary[1] === 'down' ? Math.floor(half) : Math.ceil(half));
  }

  if (/^the amount of (?:\{s\}|snow mana) spent to cast this spell$/i.test(normalized)) {
    const spent = Number((ctx as { snowManaSpent?: number }).snowManaSpent);
    return Number.isFinite(spent) && spent > 0 ? Math.floor(spent) : 0;
  }

  if (/^the number of colors among permanents you control and spells you've cast this turn$/i.test(normalized)) {
    const seen = new Set<string>();
    for (const perm of (state.battlefield || []) as any[]) {
      if (String(perm?.controller || '') !== controllerId) continue;
      for (const color of colorCodesOf(perm)) seen.add(color);
    }
    const spells = (state as { spellsCastThisTurn?: readonly any[] }).spellsCastThisTurn;
    if (Array.isArray(spells)) {
      for (const spell of spells) {
        if (String(spell?.casterId || spell?.controller || '') !== controllerId) continue;
        for (const color of colorCodesOf(spell?.card || spell)) seen.add(color);
      }
    }
    return seen.size;
  }

  if (/^cards equal to your life total$/i.test(normalized) || /^your life total$/i.test(normalized)) {
    const player = (state.players || []).find((entry) => String((entry as any)?.id || '') === controllerId) as any;
    const life = Number(player?.life ?? (state as any)?.life?.[controllerId]);
    return Number.isFinite(life) ? Math.max(0, life) : null;
  }

  const halfHand = normalized.match(/^half_hand_rounded_(up|down)$/i);
  if (halfHand) {
    const playerId = String(
      ctx.selectorContext?.targetPlayerId || ctx.targetPlayerId || controllerId || '',
    ).trim();
    const zone = (state as any)?.zones?.[playerId];
    const player = (state.players || []).find((entry) => String((entry as any)?.id || '') === playerId) as any;
    const hand = Array.isArray(zone?.hand) ? zone.hand.length
      : Array.isArray(player?.hand) ? player.hand.length
        : Number(zone?.handCount);
    if (!Number.isFinite(hand)) return null;
    return halfHand[1].toLowerCase() === 'down' ? Math.floor(hand / 2) : Math.ceil(hand / 2);
  }

  const thirdHand = normalized.match(/^third_hand_rounded_(up|down)$/i);
  if (thirdHand) {
    const playerId = String(
      ctx.selectorContext?.targetPlayerId || ctx.targetPlayerId || controllerId || '',
    ).trim();
    const zone = (state as any)?.zones?.[playerId];
    const player = (state.players || []).find((entry) => String((entry as any)?.id || '') === playerId) as any;
    const hand = Array.isArray(zone?.hand) ? zone.hand.length
      : Array.isArray(player?.hand) ? player.hand.length
        : Number(zone?.handCount);
    if (!Number.isFinite(hand)) return null;
    return thirdHand[1].toLowerCase() === 'down' ? Math.floor(hand / 3) : Math.ceil(hand / 3);
  }

  if (/^the greatest power among creatures you controlled as you cast this spell$/i.test(normalized)) {
    let greatest = 0;
    let saw = false;
    for (const perm of (state.battlefield || []) as any[]) {
      if (String(perm?.controller || '') !== controllerId) continue;
      const typeLine = String(perm?.card?.type_line || perm?.type_line || '').toLowerCase();
      if (!typeLine.includes('creature')) continue;
      const power = Number(perm?.power ?? perm?.card?.power);
      if (!Number.isFinite(power)) continue;
      saw = true;
      greatest = Math.max(greatest, power);
    }
    return saw ? greatest : 0;
  }

  if (/^the damage dealt to you this turn$/i.test(normalized)) {
    const bags = [
      (state as any)?.damageDealtToPlayerThisTurn,
      (state as any)?.damageTakenThisTurnByPlayer,
      (state as any)?.noncombatDamageReceivedThisTurn,
    ];
    for (const bag of bags) {
      const value = Number(bag?.[controllerId]);
      if (Number.isFinite(value)) return Math.max(0, value);
    }
    return 0;
  }

  if (/^twice the number of times it was kicked$/i.test(normalized)) {
    const sourceId = String(ctx.sourceId || '').trim();
    const source = ((state.battlefield || []) as any[]).find((perm) =>
      String(perm?.id || '') === sourceId || String(perm?.card?.id || '') === sourceId)
      || getSourceLastKnownPermanent(state, ctx);
    const times = Number(
      (source as any)?.timesKicked
      ?? (source as any)?.card?.timesKicked
      ?? (source as any)?.kickerPaidCount
      ?? (ctx as { timesKicked?: number }).timesKicked
      ?? 0,
    );
    return Number.isFinite(times) ? Math.max(0, times) * 2 : 0;
  }

  if (/^one plus the mana value of the sacrificed artifact$/i.test(normalized)) {
    const sacrificed = [
      ...(Array.isArray(ctx.lastSacrificedPermanents) ? ctx.lastSacrificedPermanents : []),
      ...(Array.isArray(runtime?.lastMovedCards) ? runtime.lastMovedCards : []),
    ];
    const artifact = [...sacrificed].reverse().find((card: any) =>
      String(card?.type_line || card?.typeLine || card?.card?.type_line || '').toLowerCase().includes('artifact'));
    if (!artifact) return null;
    const manaValue = getCardManaValue(artifact);
    return manaValue === null ? null : manaValue + 1;
  }

  if (/^the life you(?:'ve| have) lost this turn$/i.test(normalized)) {
    const lost = tryEvaluateModifyPtWhereTurnStats({
      state,
      controllerId,
      raw: "x is the amount of life you've lost this turn",
      ctx,
    });
    return lost === null ? 0 : lost;
  }

  if (/^the amount of life you gained this turn$/i.test(normalized)) {
    const gained = tryEvaluateModifyPtWhereTurnStats({
      state,
      controllerId,
      raw: 'x is the amount of life you gained this turn',
      ctx,
    });
    return gained === null ? 0 : gained;
  }

  // Milled-card mana value totals and maximums (Heretic's Punishment, Fateful Tempest)
  if (/^the greatest mana value among the milled cards$/i.test(normalized) || /^the total mana value of cards milled this way$/i.test(normalized)) {
    const milled = [
      ...(Array.isArray((ctx as any).lastMilledCards) ? (ctx as any).lastMilledCards : []),
      ...(Array.isArray((runtime as any)?.lastMilledCards) ? (runtime as any).lastMilledCards : []),
      ...(Array.isArray(runtime?.lastMovedCards) ? runtime.lastMovedCards : []),
    ];
    const mvs = milled.map((c: any) => getCardManaValue(c)).filter((v: number | null): v is number => v !== null);
    if (mvs.length === 0) return 0;
    return /^the greatest\b/i.test(normalized) ? Math.max(...mvs) : mvs.reduce((a: number, b: number) => a + b, 0);
  }

  // Devoured count multiplier (Voracious Dragon)
  const devoured = normalized.match(/^(?:(twice) )?the number of [a-z]+ it devoured$/i);
  if (devoured) {
    const sid = String(ctx.sourceId || '').trim();
    const perm = ((state.battlefield || []) as any[]).find((p) => String(p?.id || '').trim() === sid);
    const cnt = Number((perm as any)?.devouredCount ?? (perm as any)?.counters?.['+1/+1'] ?? 0);
    const mult = devoured[1] ? 2 : 1;
    return Math.max(0, Math.floor((Number.isFinite(cnt) ? cnt : 0) * mult));
  }

  // Counter count on referenced creature/permanent (Study the Classics)
  const counterOnRef = normalized.match(/^the number of ([a-z0-9/+ -]+?) counters on (?:that|the) (?:creature|permanent)$/);
  if (counterOnRef) {
    const cName = counterOnRef[1]!.trim();
    const tid = String(ctx.targetCreatureId ?? ctx.targetPermanentId ?? ctx.selectorContext?.targetCreatureId ?? ctx.selectorContext?.targetPermanentId ?? '').trim();
    const perm = ((state.battlefield || []) as any[]).find((p) => String(p?.id || '').trim() === tid);
    const count = Number((perm as any)?.counters?.[cName] ?? 0);
    return Number.isFinite(count) ? Math.max(0, count) : 0;
  }

  // Snow mana spent (Search for Glory)
  const snowLife = normalized.match(/^(\d+) life for each \{s\} spent to cast this spell$/i);
  if (snowLife) {
    const mult = Number(snowLife[1]) || 1;
    const snow = Number((ctx as any).snowManaSpent ?? (ctx.selectorContext as any)?.snowManaSpent ?? 0);
    return Math.max(0, (Number.isFinite(snow) ? snow : 0) * mult);
  }

  // Colored mana symbols in revealed cards (Phosphorescent Feast)
  const symLife = normalized.match(/^(\d+) life for each (white|blue|black|red|green) mana symbol in those cards' mana costs$/i);
  if (symLife) {
    const mult = Number(symLife[1]) || 1;
    const codeMap: Record<string, string> = { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' };
    const code = codeMap[symLife[2]!.toLowerCase()] || 'G';
    const cards = Array.isArray((ctx as any).lastRevealedCards) ? (ctx as any).lastRevealedCards : [];
    let total = 0;
    for (const c of cards) {
      const mc = String(c?.mana_cost || c?.card?.mana_cost || '');
      const matches = mc.match(new RegExp('\\{' + code + '\\}', 'gi'));
      total += matches ? matches.length : 0;
    }
    return total * mult;
  }

  if (/^the number of cards in (?:their|that player's) hand$/i.test(normalized)) {
    const tid = String(ctx.targetPlayerId ?? ctx.selectorContext?.targetPlayerId ?? ctx.targetOpponentId ?? ctx.selectorContext?.targetOpponentId ?? '').trim();
    if (tid) { const hs = handSize(state, tid); if (hs !== null) return hs; }
    const opp = ((state.players || []) as any[]).map((p) => String(p?.id || '').trim()).find((pid) => pid && pid !== controllerId);
    if (opp) { const hs = handSize(state, opp); if (hs !== null) return hs; }
    return 0;
  }

  return null;
}
