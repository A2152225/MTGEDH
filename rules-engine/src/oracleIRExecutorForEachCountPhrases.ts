// Count phrases behind "draw a card for each ..." / "the number of ..." that the where-X evaluator
// does not read directly: the singular head noun after "for each" ("creature you control with
// power 4 or greater"), another player's board ("tapped creatures target player controls",
// "... its controller controls"), "... plus one", and a few board filters (permanents you control
// but don't own, Auras you control attached to a creature, differently named creature tokens,
// opponents with more cards in hand than you, other creatures sharing a creature type with the
// source, permanents of the chosen type, cards exiled from a player's hand this way).
//
// Public entry: evaluateForEachCountPhraseFallbacks

import { readFilterPower, readFilterToughness } from './oracleIRFilterPowerToughness';
import type { GameState, PlayerID } from '../../shared/src';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import { countLedgerExiledFromZone, evaluateActedThisWayCount } from './oracleIRExecutorActedThisWayCounts';
import { getCardManaValue } from './oracleIRExecutorPlayerExileUntilAmount';
import { getSourceLastKnownPermanent } from './oracleIRExecutorSourceLastKnown';

export type CountPhraseEvaluator = (playerId: PlayerID, expr: string) => number | null;

const SMALL_NUMBERS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5 };
const HEAD_BOUNDARY = new Set([
  'you', 'target', 'its', 'their', 'that', 'who', 'with', 'without', 'destroyed', 'sacrificed',
  'exiled', 'returned', 'on', 'in', 'attached', 'an', 'your', 'among', 'from', 'named', 'tapped',
  'under', 'each', 'other',
]);

function pluralizeWord(word: string): string {
  if (/(?:s|x|ch|sh)$/i.test(word)) return word;
  if (/[^aeiou]y$/i.test(word)) return `${word.slice(0, -1)}ies`;
  return `${word}s`;
}

/** "tapped creature target player controls" -> "tapped creatures target player controls". */
export function pluralizeForEachHead(expr: string): string {
  const words = expr.split(' ');
  let headIndex = words.length - 1;
  for (let i = 1; i < words.length; i += 1) {
    if (HEAD_BOUNDARY.has(words[i])) {
      headIndex = i - 1;
      break;
    }
  }
  if (headIndex < 0 || HEAD_BOUNDARY.has(words[headIndex])) return expr;
  const next = [...words];
  next[headIndex] = pluralizeWord(words[headIndex]);
  return next.join(' ');
}

function battlefieldOf(state: GameState): any[] {
  return Array.isArray((state as any)?.battlefield) ? (state as any).battlefield : [];
}

function typeLineOf(perm: any): string {
  return String(perm?.card?.type_line || perm?.type_line || '').toLowerCase();
}

function isToken(perm: any): boolean {
  return Boolean(perm?.isToken || perm?.card?.isToken) || /\btoken\b/.test(typeLineOf(perm));
}

function handCount(state: GameState, playerId: string): number {
  const zone = (state as any)?.zones?.[playerId];
  if (Array.isArray(zone?.hand)) return zone.hand.length;
  if (typeof zone?.handCount === 'number') return zone.handCount;
  const player = (state.players || []).find((p: any) => String(p?.id || '') === playerId) as any;
  return Array.isArray(player?.hand) ? player.hand.length : 0;
}

function resolveReferencedPlayer(
  state: GameState,
  who: string,
  ctx: OracleIRExecutionContext,
  actingPlayerId?: string,
): string {
  const selector = (ctx.selectorContext || {}) as Record<string, unknown>;
  // "each player draws a card for each creature that player controls": the player acting now.
  if (who === 'that player' && actingPlayerId) return actingPlayerId;
  if (who === 'its controller' || who === 'their controller') {
    const id = String(ctx.targetPermanentId || ctx.targetCreatureId || '').trim();
    const perm = battlefieldOf(state).find((p: any) => String(p?.id || '') === id);
    return String(perm?.controller || '').trim();
  }
  return String(selector.abilityTargetPlayerId || selector.targetPlayerId || selector.targetOpponentId || '').trim();
}

function creatureSubtypes(perm: any): Set<string> {
  const typeLine = typeLineOf(perm);
  const dash = typeLine.split(/\s+[—-]\s+/)[1] || '';
  return new Set(dash.split(/\s+/).map((word) => word.trim()).filter(Boolean));
}

function collectId(bag: Set<string>, value: unknown): void {
  const id = String(value || '').trim();
  if (id) bag.add(id);
}

/** Permanents just returned / moved that later text calls "those permanents". */
function thosePermanentsOnBattlefield(state: GameState, ctx: OracleIRExecutionContext): any[] | null {
  const ids = new Set<string>();
  const lists = [
    (ctx as any).lastMovedBattlefieldPermanentIds,
    (ctx as any).lastMovedCards,
    (ctx as any).lastEnteredPermanents,
    (ctx as any).selectorContext?.chosenObjectIds,
    (ctx as any).targetIds,
    (ctx as any).targets,
  ];
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const entry of list) {
      if (entry && typeof entry === 'object') {
        collectId(ids, (entry as any).id);
        collectId(ids, (entry as any).permanentId);
        collectId(ids, (entry as any).card?.id);
      } else {
        collectId(ids, entry);
      }
    }
  }
  if (ids.size === 0) return null;
  return battlefieldOf(state).filter((perm: any) =>
    ids.has(String(perm?.id || '').trim())
    || ids.has(String(perm?.card?.id || '').trim())
  );
}

function evaluateContextFilter(
  state: GameState,
  controllerId: string,
  expr: string,
  ctx: OracleIRExecutionContext,
  actingPlayerId?: string,
): number | null {
  const exiledFromHand = expr.match(/^cards? exiled from (their|your|his or her|that player's) hand this way$/);
  if (exiledFromHand) {
    const ownerId = exiledFromHand[1] === 'your' ? controllerId : String(actingPlayerId || controllerId);
    const exiled = Array.isArray((ctx as any).lastExiledCards) ? (ctx as any).lastExiledCards : [];
    const tagged = exiled.filter((card: any) =>
      String(card?.exiledFromZone || '') === 'hand'
      && String(card?.owner ?? card?.ownerId ?? ownerId) === ownerId).length;
    if (tagged > 0) return tagged;
    // Server path: the bridged exile step left its cards in the step ledger instead.
    return countLedgerExiledFromZone(ctx, 'hand', ownerId) ?? tagged;
  }
  const actedThisWay = evaluateActedThisWayCount(controllerId, expr, ctx, state as any);
  if (actedThisWay !== null) return actedThisWay;
  if (/^times? (?:this permanent|this spell|it) was kicked$/.test(expr)) {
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
    return Number.isFinite(times) ? Math.max(0, Math.floor(times)) : 0;
  }
  if (/^colors among other artifacts you control$/.test(expr)) {
    const sourceId = String(ctx.sourceId || '').trim();
    const seen = new Set<string>();
    for (const perm of battlefieldOf(state)) {
      if (String((perm as any)?.controller || '') !== controllerId) continue;
      if (sourceId && String((perm as any)?.id || '') === sourceId) continue;
      if (!typeLineOf(perm).includes('artifact')) continue;
      const colors = (perm as any)?.colors || (perm as any)?.card?.colors;
      if (!Array.isArray(colors)) continue;
      for (const color of colors) {
        const name = String(color || '').trim().toLowerCase();
        if (name && name !== 'c' && name !== 'colorless') seen.add(name);
      }
    }
    return seen.size;
  }
  const graveyardArtifacts = expr.match(
    /^(mountains|artifacts|creatures|lands|permanents|enchantments) (?:that were )?put into (?:a graveyard|graveyards)(?: from the battlefield(?: this turn)?)?(?: this way)?$/,
  );
  if (graveyardArtifacts || /^artifacts that were put into graveyards from the battlefield this turn$/.test(expr)) {
    const head = (graveyardArtifacts?.[1] || 'artifact').replace(/s$/, '');
    const moved = [
      ...(Array.isArray(ctx.lastMovedCards) ? ctx.lastMovedCards : []),
      ...(Array.isArray((ctx as unknown as { lastDestroyedPermanents?: unknown[] }).lastDestroyedPermanents)
        ? (ctx as unknown as { lastDestroyedPermanents: unknown[] }).lastDestroyedPermanents
        : []),
    ];
    if (moved.length === 0) return null;
    const seen = new Set<string>();
    return moved.filter((card: any) => {
      const id = String(card?.id || card?.card?.id || '').trim();
      if (id) {
        if (seen.has(id)) return false;
        seen.add(id);
      }
      const typeLine = typeLineOf(card);
      if (head === 'permanent') return true;
      return typeLine.includes(head);
    }).length;
  }
  if (/^counters on it$/.test(expr)) {
    const sourceId = String(ctx.sourceId || '').trim();
    const live = battlefieldOf(state).find((perm: any) =>
      String(perm?.id || '') === sourceId || String(perm?.card?.id || '') === sourceId);
    const permanent = live || getSourceLastKnownPermanent(state, ctx);
    if (!permanent) return null;
    const counters = (permanent as any).counters || (permanent as any).card?.counters;
    if (!counters || typeof counters !== 'object') return 0;
    let sum = 0;
    for (const value of Object.values(counters as Record<string, unknown>)) {
      const parsed = Number(value);
      if (Number.isFinite(parsed) && parsed > 0) sum += parsed;
    }
    return sum;
  }
  if (/^creatures you control named this permanent$/.test(expr)) {
    const sourceName = String(ctx.sourceName || '').trim().toLowerCase();
    if (!sourceName) return null;
    return battlefieldOf(state).filter((perm: any) =>
      String(perm?.controller || '') === controllerId
      && typeLineOf(perm).includes('creature')
      && String(perm?.card?.name || perm?.name || '').trim().toLowerCase() === sourceName).length;
  }
  const otherMv = expr.match(/^other permanents you control with mana value (\d+) or greater$/);
  if (otherMv) {
    const minimum = Number(otherMv[1]);
    const sourceId = String(ctx.sourceId || '').trim();
    return battlefieldOf(state).filter((perm: any) => {
      if (String(perm?.controller || '') !== controllerId) return false;
      if (sourceId && String(perm?.id || '') === sourceId) return false;
      const manaValue = getCardManaValue(perm);
      return manaValue !== null && manaValue >= minimum;
    }).length;
  }
  if (/^other creatures you control that shares? a creature type with (?:it|this creature)$/.test(expr)) {
    const sourceId = String(ctx.sourceId || '').trim();
    const source = battlefieldOf(state).find((p: any) => String(p?.id || '') === sourceId);
    if (!source) return null;
    const mine = creatureSubtypes(source);
    return battlefieldOf(state).filter((p: any) => {
      if (String(p?.id || '') === sourceId || String(p?.controller || '') !== controllerId) return false;
      if (!typeLineOf(p).includes('creature')) return false;
      for (const type of creatureSubtypes(p)) if (mine.has(type)) return true;
      return false;
    }).length;
  }
  if (/^permanents you control of (?:that|the chosen) type$/.test(expr)) {
    const selector = (ctx.selectorContext || {}) as Record<string, unknown>;
    const sourceId = String(ctx.sourceId || '').trim();
    const source = battlefieldOf(state).find((p: any) => String(p?.id || '') === sourceId);
    const chosen = String(
      selector.chosenCreatureType || (ctx as any).chosenCreatureType || source?.chosenCreatureType || '',
    ).trim().toLowerCase();
    if (!chosen) return null;
    return battlefieldOf(state).filter((p: any) =>
      String(p?.controller || '') === controllerId && creatureSubtypes(p).has(chosen)).length;
  }
  if (/^different mana values? among nonland cards in your graveyard$/.test(expr)) {
    const player = (state.players || []).find((entry: any) => String(entry?.id || '') === controllerId) as any;
    const fromPlayer = Array.isArray(player?.graveyard) ? player.graveyard : [];
    const fromZones = (state as any)?.zones?.[controllerId]?.graveyard;
    const graveyard = fromPlayer.length > 0 ? fromPlayer : (Array.isArray(fromZones) ? fromZones : []);
    const values = new Set<number>();
    for (const card of graveyard) {
      if (typeLineOf(card).includes('land')) continue;
      const manaValue = getCardManaValue(card);
      if (manaValue !== null) values.add(manaValue);
    }
    return values.size;
  }
  if (/^opponents? who control(?:s)? (?:one or more of )?(?:those|the chosen) permanents?$/.test(expr)) {
    const those = thosePermanentsOnBattlefield(state, ctx);
    if (!those) return null;
    const opponents = new Set(
      those
        .map((perm: any) => String(perm?.controller || '').trim())
        .filter((id: string) => id && id !== String(controllerId || '').trim()),
    );
    return opponents.size;
  }
  return null;
}

function evaluateBoardFilter(state: GameState, controllerId: string, expr: string): number | null {
  const ownedElsewhere = expr.match(/^(\w+?)s? you control but (?:don't|do not) own$/);
  if (ownedElsewhere) {
    const type = ownedElsewhere[1];
    return battlefieldOf(state).filter((p: any) =>
      String(p?.controller || '') === controllerId
      && String(p?.owner || p?.controller || '') !== controllerId
      && (type === 'permanent' || typeLineOf(p).includes(type))).length;
  }
  if (/^auras? you control that(?:'s| is| are) attached to a creature$/.test(expr)) {
    const byId = new Map(battlefieldOf(state).map((p: any) => [String(p?.id || ''), p]));
    return battlefieldOf(state).filter((p: any) => {
      if (String(p?.controller || '') !== controllerId || !typeLineOf(p).includes('aura')) return false;
      const host = byId.get(String(p?.attachedTo || ''));
      return Boolean(host) && typeLineOf(host).includes('creature');
    }).length;
  }
  if (/^creatures you control with toughness greater than (?:its|their) power$/.test(expr)) {
    return battlefieldOf(state).filter((perm: any) => {
      if (String(perm?.controller || '') !== controllerId) return false;
      if (!typeLineOf(perm).includes('creature')) return false;
      const card = perm?.card || {};
      const power = readFilterPower(perm, state) ?? Number(perm?.power ?? card.power);
      const toughness = readFilterToughness(perm, state) ?? Number(perm?.toughness ?? card.toughness);
      return Number.isFinite(power) && Number.isFinite(toughness) && toughness > power;
    }).length;
  }
  const basePt = expr.match(/^creatures you control with base power and toughness (\d+)\/(\d+)$/);
  if (basePt) {
    const power = Number(basePt[1]);
    const toughness = Number(basePt[2]);
    return battlefieldOf(state).filter((perm: any) => {
      if (String(perm?.controller || '') !== controllerId) return false;
      if (!typeLineOf(perm).includes('creature')) return false;
      const card = perm?.card || {};
      const printedPower = Number(perm?.basePower ?? card.power ?? perm?.power);
      const printedToughness = Number(perm?.baseToughness ?? card.toughness ?? perm?.toughness);
      return printedPower === power && printedToughness === toughness;
    }).length;
  }
  const namedCreatures = expr.match(/^creatures you control named (.+)$/);
  if (namedCreatures && namedCreatures[1] !== 'this permanent') {
    const name = namedCreatures[1].trim().toLowerCase();
    return battlefieldOf(state).filter((perm: any) =>
      String(perm?.controller || '') === controllerId
      && typeLineOf(perm).includes('creature')
      && String(perm?.card?.name || perm?.name || '').trim().toLowerCase() === name).length;
  }
  if (/^different powers? among creatures you control$/.test(expr)) {
    const powers = new Set<number>();
    for (const perm of battlefieldOf(state)) {
      if (String((perm as any)?.controller || '') !== controllerId) continue;
      if (!typeLineOf(perm).includes('creature')) continue;
      const power = readFilterPower(perm, state) ?? Number((perm as any)?.power ?? (perm as any)?.card?.power);
      if (Number.isFinite(power)) powers.add(power);
    }
    return powers.size;
  }
  if (/^tapped creatures (?:your opponents|an opponent) controls?$/.test(expr)) {
    return battlefieldOf(state).filter((perm: any) =>
      String(perm?.controller || '') !== controllerId
      && perm?.tapped === true
      && typeLineOf(perm).includes('creature')).length;
  }
  if (/^differently named creature tokens you control$/.test(expr)) {
    const names = new Set(battlefieldOf(state)
      .filter((p: any) => String(p?.controller || '') === controllerId && isToken(p) && typeLineOf(p).includes('creature'))
      .map((p: any) => String(p?.card?.name || p?.name || '').trim().toLowerCase())
      .filter(Boolean));
    return names.size;
  }
  if (/^opponents? who (?:has|have) more cards in (?:their|his or her) hands? than you$/.test(expr)) {
    const mine = handCount(state, controllerId);
    return (state.players || []).filter((p: any) => {
      const id = String(p?.id || '');
      return id && id !== controllerId && !p?.hasLost && handCount(state, id) > mine;
    }).length;
  }
  if (/^different mana values? among nonland permanents you control$/.test(expr)) {
    const values = new Set<number>();
    for (const perm of battlefieldOf(state)) {
      if (String((perm as any)?.controller || '') !== controllerId) continue;
      if (typeLineOf(perm).includes('land')) continue;
      const manaValue = getCardManaValue(perm);
      if (manaValue !== null) values.add(manaValue);
    }
    return values.size;
  }
  if (/^tapped artifacts?, creatures?, and lands? you control$/.test(expr)) {
    return battlefieldOf(state).filter((perm: any) => {
      if (String(perm?.controller || '') !== controllerId || perm?.tapped !== true) return false;
      const typeLine = typeLineOf(perm);
      return typeLine.includes('artifact') || typeLine.includes('creature') || typeLine.includes('land');
    }).length;
  }
  if (/^opponents? who controls? fewer creatures than you$/.test(expr)) {
    const mine = battlefieldOf(state).filter((perm: any) =>
      String(perm?.controller || '') === controllerId && typeLineOf(perm).includes('creature')).length;
    return (state.players || []).filter((player: any) => {
      const id = String(player?.id || '');
      if (!id || id === controllerId || player?.hasLost) return false;
      const theirs = battlefieldOf(state).filter((perm: any) =>
        String(perm?.controller || '') === id && typeLineOf(perm).includes('creature')).length;
      return theirs < mine;
    }).length;
  }
  if (/^nontoken permanents? you control that entered(?: the battlefield)? this turn$/.test(expr)) {
    return battlefieldOf(state).filter((perm: any) =>
      String(perm?.controller || '') === controllerId
      && perm?.isToken !== true
      && perm?.enteredThisTurn === true
    ).length;
  }
  if (/^cards? you(?:'ve| have)? discarded this turn$/.test(expr)) {
    const map = (state as any)?.cardsDiscardedThisTurn;
    const count = Number(map?.[controllerId] ?? 0);
    return Number.isFinite(count) ? Math.max(0, count) : 0;
  }
  const gyThreshold = expr.match(/^graveyards? with (\d+|one|two|three|four|five|six|seven|eight|nine|ten) or more cards in (?:it|them)$/);
  if (gyThreshold) {
    const gyWords: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
    const need = gyWords[gyThreshold[1]] ?? Number.parseInt(gyThreshold[1], 10);
    if (Number.isFinite(need)) {
      const players = Array.isArray((state as any)?.players) ? (state as any).players : [];
      const zones = (state as any)?.zones || {};
      return players.filter((p: any) => {
        const pid = String(p?.id || '').trim();
        const gy = Array.isArray(zones?.[pid]?.graveyard)
          ? zones[pid].graveyard
          : Array.isArray(p?.graveyard)
            ? p.graveyard
            : [];
        return gy.length >= need;
      }).length;
    }
  }
  return null;
}

export function evaluateForEachCountPhraseFallbacks(
  state: GameState,
  controllerId: PlayerID,
  exprRaw: string,
  ctx: OracleIRExecutionContext,
  evaluate: CountPhraseEvaluator,
  actingPlayerId?: PlayerID,
): number | null {
  const expr = String(exprRaw || '').trim().replace(/^the number of /, '').replace(/[\u2019]/g, "'");
  if (!expr) return null;
  const variants = Array.from(new Set([expr, pluralizeForEachHead(expr)]));
  for (const variant of variants) {
    const board = evaluateBoardFilter(state, String(controllerId), variant)
      ?? evaluateContextFilter(state, String(controllerId), variant, ctx, actingPlayerId ? String(actingPlayerId) : undefined);
    if (board !== null) return board;

    const plus = variant.match(/^(.+?) plus (one|two|three|four|five|\d+)$/);
    if (plus) {
      const base = evaluate(controllerId, plus[1]);
      const extra = SMALL_NUMBERS[plus[2]] ?? Number.parseInt(plus[2], 10);
      if (base !== null && Number.isFinite(extra)) return base + extra;
    }

    const rebind = variant.match(/^(.+?) (target player|target opponent|that player|its controller|their controller) controls?(.*)$/);
    if (rebind) {
      const playerId = resolveReferencedPlayer(state, rebind[2], ctx, actingPlayerId ? String(actingPlayerId) : undefined);
      if (playerId) {
        const rebound = `${rebind[1]} you control${rebind[3]}`;
        const value = evaluate(playerId as PlayerID, rebound) ?? evaluateBoardFilter(state, playerId, rebound);
        if (value !== null) return value;
      }
    }

    if (variant !== expr) {
      const plural = evaluate(controllerId, variant);
      if (plural !== null) return plural;
    }
  }
  return null;
}
