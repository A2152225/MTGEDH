// Count phrases behind "draw a card for each ..." / "the number of ..." that the where-X evaluator
// does not read directly: the singular head noun after "for each" ("creature you control with
// power 4 or greater"), another player's board ("tapped creatures target player controls",
// "... its controller controls"), "... plus one", and a few board filters (permanents you control
// but don't own, Auras you control attached to a creature, differently named creature tokens,
// opponents with more cards in hand than you, other creatures sharing a creature type with the
// source, permanents of the chosen type, cards exiled from a player's hand this way).
//
// Public entry: evaluateForEachCountPhraseFallbacks

import type { GameState, PlayerID } from '../../shared/src';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import { countLedgerExiledFromZone, evaluateActedThisWayCount } from './oracleIRExecutorActedThisWayCounts';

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
