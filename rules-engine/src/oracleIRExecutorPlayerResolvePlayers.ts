// Extracted from oracleIRExecutorPlayerUtils.ts.
// Cluster: resolvePlayers, resolvePlayersFromDamageTarget, and exclusive
// player-selector helpers (life-total / raw-text / land-count / owner-controller).
// Public entries: resolvePlayers, resolvePlayersFromDamageTarget,
// countControlledLands, listEligibleChooseOpponentIds,
// isThatOwnerOrControllerSelector, isThoseOpponentsSelector.

import { readFilterPower } from './oracleIRFilterPowerToughness';
import type { GameState, PlayerID } from '../../shared/src';
import type { OraclePlayerSelector } from './oracleIR';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import {
  resolveReferencedObjectPlayerIds,
  type ReferencedObjectRuntime,
} from './oracleIRExecutorReferenceUtils';
import { hasExecutorClass } from './oracleIRExecutorPermanentUtils';
import { playerHasLeftTheGame } from './playerInGameStatus';

function resolvePlayerByLifeTotal(state: GameState, mode: 'most' | 'least'): readonly PlayerID[] {
  const entries = (state.players || [])
    .filter((player: any) => !playerHasLeftTheGame(player))
    .map((player: any) => ({
      id: String(player?.id || '').trim(),
      life: Number(player?.life ?? 0),
    }))
    .filter(entry => Boolean(entry.id));
  if (entries.length === 0) return [];

  const targetLife =
    mode === 'most'
      ? Math.max(...entries.map(entry => entry.life))
      : Math.min(...entries.map(entry => entry.life));
  const matches = entries.filter(entry => entry.life === targetLife).map(entry => entry.id as PlayerID);
  return matches.length === 1 ? matches : matches.slice(0, 1);
}

function resolvePlayersFromRawSelectorText(
  state: GameState,
  rawText: string,
  ctx: OracleIRExecutionContext,
  runtime?: ReferencedObjectRuntime
): readonly PlayerID[] {
  const normalized = String(rawText || '')
    .replace(/\u2019/g, "'")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
  if (!normalized) return [];

  if (normalized === 'the player with the most life') return resolvePlayerByLifeTotal(state, 'most');
  if (normalized === 'the player with the lowest life total') return resolvePlayerByLifeTotal(state, 'least');
  if (normalized === 'each player other than its owner') {
    const owners = new Set(resolvePlayers(state, { kind: 'owner_of_referenced_object' }, ctx, runtime).map(String));
    if (owners.size === 0) return [];
    return resolvePlayers(state, { kind: 'each_player' }, ctx).filter((id) => !owners.has(String(id)));
  }
  if (normalized === "the exiled card's owner" || normalized === 'the exiled cards owner') {
    return resolvePlayers(state, { kind: 'owner_of_source' }, ctx);
  }
  if (/^each opponent with no cards in (?:their |his or her )?hand$/.test(normalized)) {
    return resolvePlayers(state, { kind: 'each_opponent' }, ctx).filter((playerId) => {
      const player = (state.players || []).find((entry: any) => String(entry?.id || '').trim() === String(playerId));
      const hand = Array.isArray((player as any)?.hand) ? (player as any).hand : [];
      return hand.length === 0;
    });
  }
  const exactLife = normalized.match(/^each player with exactly (\d+) life$/);
  if (exactLife) {
    const life = Number.parseInt(String(exactLife[1] || ''), 10);
    return resolvePlayers(state, { kind: 'each_player' }, ctx).filter((playerId) => {
      const player = (state.players || []).find((entry: any) => String(entry?.id || '').trim() === String(playerId));
      return Number((player as any)?.life) === life;
    });
  }
  if (normalized === 'each player who controls a creature with power 4 or greater') {
    return resolvePlayers(state, { kind: 'each_player' }, ctx).filter((playerId) =>
      ((state.battlefield || []) as any[]).some((perm) => {
        if (String(perm?.controller || '').trim() !== String(playerId)) return false;
        const typeLine = String(perm?.type_line || perm?.card?.type_line || '').toLowerCase();
        if (!typeLine.includes('creature')) return false;
        const power = readFilterPower(perm) ?? Number(perm?.effectivePower ?? perm?.power ?? perm?.basePower ?? perm?.card?.power);
        return Number.isFinite(power) && power >= 4;
      }),
    );
  }
  if (normalized === 'each player who controls a multicolored creature') {
    return resolvePlayers(state, { kind: 'each_player' }, ctx).filter((playerId) =>
      ((state.battlefield || []) as any[]).some((perm) => {
        if (String(perm?.controller || '').trim() !== String(playerId)) return false;
        const typeLine = String(perm?.type_line || perm?.card?.type_line || '').toLowerCase();
        if (!typeLine.includes('creature')) return false;
        const colors = Array.isArray(perm?.colors) ? perm.colors : Array.isArray(perm?.card?.colors) ? perm.card.colors : [];
        return colors.length > 1;
      }),
    );
  }
  if (normalized === "each player who controls a permanent named bonder's ornament") {
    return resolvePlayers(state, { kind: 'each_player' }, ctx).filter((playerId) =>
      ((state.battlefield || []) as any[]).some((perm) =>
        String(perm?.controller || '').trim() === String(playerId)
        && String(perm?.name || perm?.card?.name || '').trim().toLowerCase() === "bonder's ornament",
      ),
    );
  }
  if (normalized === "each opponent who doesn't control a legendary creature or planeswalker") {
    return resolvePlayers(state, { kind: 'each_opponent' }, ctx).filter((playerId) =>
      !((state.battlefield || []) as any[]).some((perm) => {
        if (String(perm?.controller || '').trim() !== String(playerId)) return false;
        const typeLine = String(perm?.type_line || perm?.card?.type_line || '').toLowerCase();
        return /\blegendary\b/.test(typeLine) && (/\bcreature\b/.test(typeLine) || /\bplaneswalker\b/.test(typeLine));
      }),
    );
  }
  if (normalized === "each of its controller's opponents") {
    return resolvePlayers(state, { kind: 'each_opponent' }, ctx);
  }
  if (normalized === 'each player who sacrificed a creature this way') {
    const sacrificed = [
      ...(Array.isArray((ctx as any).lastSacrificedPermanents) ? (ctx as any).lastSacrificedPermanents : []),
    ];
    const ids = new Set(
      sacrificed
        .map((perm: any) => String(perm?.controller || perm?.controllerId || perm?.owner || '').trim())
        .filter(Boolean),
    );
    return resolvePlayers(state, { kind: 'each_player' }, ctx).filter((playerId) => ids.has(String(playerId)));
  }
  if (normalized === "each opponent who can't") {
    const sacrificed = [
      ...(Array.isArray((ctx as any).lastSacrificedPermanents) ? (ctx as any).lastSacrificedPermanents : []),
    ];
    const ids = new Set(
      sacrificed
        .map((perm: any) => String(perm?.controller || perm?.controllerId || perm?.owner || '').trim())
        .filter(Boolean),
    );
    return resolvePlayers(state, { kind: 'each_opponent' }, ctx).filter((playerId) => !ids.has(String(playerId)));
  }
  if (normalized === "each player who doesn't") {
    const discarded = [
      ...(Array.isArray((ctx as any).lastDiscardedCards) ? (ctx as any).lastDiscardedCards : []),
    ];
    const ids = new Set(
      discarded
        .map((card: any) => String(card?.ownerId || card?.owner || card?.controller || '').trim())
        .filter(Boolean),
    );
    return resolvePlayers(state, { kind: 'each_player' }, ctx).filter((playerId) => !ids.has(String(playerId)));
  }
  if (normalized === 'each player who does') {
    const moved = [
      ...(Array.isArray((ctx as any).lastMovedCards) ? (ctx as any).lastMovedCards : []),
    ];
    const ids = new Set(
      moved
        .map((card: any) => String(card?.ownerId || card?.owner || card?.controller || '').trim())
        .filter(Boolean),
    );
    if (ids.size === 0) return resolvePlayers(state, { kind: 'each_player' }, ctx);
    return resolvePlayers(state, { kind: 'each_player' }, ctx).filter((playerId) => ids.has(String(playerId)));
  }
  if (normalized === 'each opponent who lost life this turn') {
    return resolvePlayers(state, { kind: 'each_opponent' }, ctx).filter((playerId) => {
      const lost = (state as any).lifeLostThisTurn?.[playerId] ?? (state as any).playersLostLifeThisTurn?.[playerId];
      return Number(lost || 0) > 0 || Boolean((state as any).players?.find((player: any) => String(player?.id || '') === String(playerId))?.lostLifeThisTurn);
    });
  }
  if (normalized === 'each player who controls the most lands') {
    return resolvePlayers(state, { kind: 'each_player_who_controls_the_most', filter: 'lands' }, ctx);
  }
  if (normalized === 'each player who tapped a land for mana this turn') {
    return resolvePlayers(state, { kind: 'each_player' }, ctx).filter((playerId) =>
      ((state.battlefield || []) as any[]).some((perm) =>
        String(perm?.controller || '') === String(playerId)
        && /\bland\b/i.test(String(perm?.card?.type_line || perm?.type_line || ''))
        && Boolean(perm?.tapped),
      ),
    );
  }
  if (normalized === 'each player whose coin comes up tails') {
    const flips = (ctx as any).lastCoinFlipsByPlayer || (state as any).lastCoinFlipsByPlayer || {};
    return resolvePlayers(state, { kind: 'each_player' }, ctx).filter((playerId) =>
      String(flips[playerId] || '').toLowerCase() === 'tails',
    );
  }
  if (normalized === 'each player with the highest number') {
    const numbers = (ctx as any).lastChosenNumbersByPlayer || (state as any).lastChosenNumbersByPlayer || {};
    const values = resolvePlayers(state, { kind: 'each_player' }, ctx)
      .map((playerId) => Number(numbers[playerId]))
      .filter((value) => Number.isFinite(value));
    if (values.length === 0) return [];
    const highest = Math.max(...values);
    return resolvePlayers(state, { kind: 'each_player' }, ctx).filter((playerId) => Number(numbers[playerId]) === highest);
  }
  if (normalized === 'each player who sacrificed a permanent this way') {
    const sacrificed = [
      ...(Array.isArray((ctx as any).lastSacrificedPermanents) ? (ctx as any).lastSacrificedPermanents : []),
    ];
    const ids = new Set(
      sacrificed
        .map((perm: any) => String(perm?.controller || perm?.controllerId || perm?.owner || '').trim())
        .filter(Boolean),
    );
    return resolvePlayers(state, { kind: 'each_player' }, ctx).filter((playerId) => ids.has(String(playerId)));
  }
  if (normalized === 'each player who discarded a card this way') {
    const discarded = [
      ...(Array.isArray((ctx as any).lastDiscardedCards) ? (ctx as any).lastDiscardedCards : []),
    ];
    const ids = new Set(
      discarded
        .map((card: any) => String(card?.ownerId || card?.owner || card?.controller || '').trim())
        .filter(Boolean),
    );
    return resolvePlayers(state, { kind: 'each_player' }, ctx).filter((playerId) => ids.has(String(playerId)));
  }
  if (normalized === 'each player this creature attacked this turn') {
    const sourceId = String(ctx.sourceId || '').trim();
    const attacked = new Set(
      ((state as any).attackedThisTurnPlayerIdsBySource?.[sourceId]
        || (state as any).combat?.attackedPlayerIdsByAttacker?.[sourceId]
        || [])
        .map((id: unknown) => String(id || '').trim())
        .filter(Boolean),
    );
    if (attacked.size === 0) return [];
    return resolvePlayers(state, { kind: 'each_player' }, ctx).filter((playerId) => attacked.has(String(playerId)));
  }

  return resolvePlayersFromDamageTarget(state, { kind: 'raw', text: rawText }, ctx);
}

export function resolvePlayers(
  state: GameState,
  selector: OraclePlayerSelector,
  ctx: OracleIRExecutionContext,
  runtime?: ReferencedObjectRuntime
): readonly PlayerID[] {
  const normalizeId = (value: unknown): PlayerID | undefined => {
    if (typeof value !== 'string' && typeof value !== 'number') return undefined;
    const normalized = String(value).trim();
    return normalized ? (normalized as PlayerID) : undefined;
  };

  const controllerId = normalizeId(ctx.controllerId) ?? ctx.controllerId;
  const inGamePlayers = (state.players || []).filter((player: any) => {
    const id = normalizeId(player?.id);
    return Boolean(id) && !playerHasLeftTheGame(player);
  });
  const hasValidController = inGamePlayers.some((player: any) => normalizeId(player?.id) === controllerId);
  const opponents = hasValidController
    ? inGamePlayers
        .map((player: any) => normalizeId(player?.id))
        .filter((id: PlayerID | undefined): id is PlayerID => Boolean(id) && id !== controllerId)
    : [];
  const opponentIdSet = new Set(opponents);
  const allPlayerIds = new Set(
    inGamePlayers
      .map((player: any) => normalizeId(player?.id))
      .filter((id: PlayerID | undefined): id is PlayerID => Boolean(id))
  );

  const dedupe = (ids: readonly PlayerID[]): readonly PlayerID[] => {
    const out: PlayerID[] = [];
    const seen = new Set<PlayerID>();
    for (const id of ids) {
      const normalized = normalizeId(id);
      if (!normalized || !allPlayerIds.has(normalized) || seen.has(normalized)) continue;
      seen.add(normalized);
      out.push(normalized);
    }
    return out;
  };

  const dedupeOpponents = (ids: readonly PlayerID[]): readonly PlayerID[] =>
    dedupe(ids).filter(id => opponentIdSet.has(id));

  switch (selector.kind) {
    case 'you':
      // The controller of this effect is always "you". Do not require them to
      // still be in `inGamePlayers`: reconnect-after-restore can leave stale
      // `leftGame` / `conceded` flags that would skip Scry/Surveil and fail
      // all-or-nothing IR. Each-player / each-opponent selectors still filter.
      return controllerId ? [controllerId] : [];
    case 'any_player':
      return inGamePlayers.map((player: any) => player.id);
    case 'each_player':
      return inGamePlayers.map((player: any) => player.id);
    case 'each_opponent':
      return opponents;
    case 'any_number_of_target_opponents': {
      const chosenTargets = Array.isArray(ctx.selectorContext?.chosenObjectIds)
        ? dedupeOpponents(ctx.selectorContext.chosenObjectIds as PlayerID[])
        : [];
      if (chosenTargets.length > 0) return chosenTargets;
      const bound = normalizeId(ctx.selectorContext?.targetOpponentId);
      if (bound && opponentIdSet.has(bound)) return [bound];
      return opponents;
    }
    case 'any_number_of_target_players': {
      const chosenTargets = Array.isArray(ctx.selectorContext?.chosenObjectIds)
        ? dedupe(ctx.selectorContext.chosenObjectIds as PlayerID[])
        : [];
      if (chosenTargets.length > 0) return chosenTargets;
      const bound = normalizeId(ctx.selectorContext?.targetPlayerId) ?? normalizeId(ctx.selectorContext?.targetOpponentId);
      if (bound && allPlayerIds.has(bound)) return [bound];
      return [];
    }
    case 'you_and_target_opponent': {
      const target = normalizeId(ctx.selectorContext?.targetOpponentId) ?? normalizeId(ctx.selectorContext?.targetPlayerId);
      const opponent = target && opponentIdSet.has(target) ? target : opponents.length === 1 ? opponents[0] : undefined;
      return opponent ? dedupe([controllerId, opponent]) : (hasValidController ? [controllerId] : []);
    }
    case 'you_and_target_player': {
      const target = normalizeId(ctx.selectorContext?.targetPlayerId) ?? normalizeId(ctx.selectorContext?.targetOpponentId);
      const player = target && allPlayerIds.has(target) ? target : opponents.length === 1 ? opponents[0] : undefined;
      return player ? dedupe([controllerId, player]) : (hasValidController ? [controllerId] : []);
    }
    case 'each_of_those_opponents': {
      const contextual = ctx.selectorContext?.eachOfThoseOpponents;
      if (Array.isArray(contextual) && contextual.length > 0) {
        return dedupeOpponents(contextual as PlayerID[]);
      }
      return opponents.length === 1 ? [opponents[0]] : [];
    }
    case 'target_opponent': {
      const bound =
        normalizeId(ctx.selectorContext?.targetOpponentId)
        ?? normalizeId(ctx.targetOpponentId);
      if (bound && opponentIdSet.has(bound)) return [bound];
      const boundPlayer =
        normalizeId(ctx.selectorContext?.targetPlayerId)
        ?? normalizeId(ctx.targetPlayerId);
      if (boundPlayer && opponentIdSet.has(boundPlayer)) return [boundPlayer];
      const chosenOpponents = Array.isArray(ctx.selectorContext?.chosenObjectIds)
        ? dedupeOpponents(ctx.selectorContext.chosenObjectIds as PlayerID[])
        : [];
      if (chosenOpponents.length === 1) return [chosenOpponents[0]];
      return opponents.length === 1 ? [opponents[0]] : [];
    }
    case 'enchanted_player': {
      const bound = normalizeId(ctx.selectorContext?.targetPlayerId);
      if (bound && allPlayerIds.has(bound)) return [bound];

      const sourceId = String(ctx.sourceId || '').trim();
      if (sourceId) {
        const sourcePermanent = (state.battlefield || []).find(
          (permanent: any) => String(permanent?.id || '').trim() === sourceId
        ) as any;
        const attachedTo = String(
          sourcePermanent?.attachedTo ||
            sourcePermanent?.enchanting ||
            sourcePermanent?.enchantedPlayerId ||
            ''
        ).trim();
        if (attachedTo && allPlayerIds.has(attachedTo as PlayerID)) {
          return [attachedTo as PlayerID];
        }
      }
      return [];
    }
    case 'target_player': {
      const bound =
        normalizeId(ctx.targetPlayerId) ??
        normalizeId(ctx.selectorContext?.targetPlayerId);
      if (bound && allPlayerIds.has(bound)) return [bound];
      const boundOpponent =
        normalizeId(ctx.selectorContext?.targetOpponentId) ??
        normalizeId(ctx.targetOpponentId);
      if (boundOpponent && allPlayerIds.has(boundOpponent)) return [boundOpponent];
      const boundSpellId = String(ctx.targetSpellId || ctx.selectorContext?.targetSpellId || '').trim();
      if (boundSpellId) {
        const stackItem = (state.stack || []).find((item: any) => String(item?.id || '').trim() === boundSpellId) as any;
        const spellControllerId = normalizeId(stackItem?.controller || stackItem?.owner);
        if (spellControllerId && allPlayerIds.has(spellControllerId)) {
          return [spellControllerId];
        }
      }
      return opponents.length === 1 ? [opponents[0]] : [];
    }
    case 'owner_of_moved_cards':
      return resolveReferencedObjectPlayerIds(state, ctx, 'controller', runtime);
    case 'controller_of_referenced_object':
      return resolveReferencedObjectPlayerIds(state, ctx, 'controller', runtime);
    case 'owner_of_referenced_object':
      return resolveReferencedObjectPlayerIds(state, ctx, 'owner', runtime);
    case 'owner_of_source': {
      const movedCards = Array.isArray(ctx.lastMovedCards) ? ctx.lastMovedCards : [];
      const sacrificed = Array.isArray(ctx.lastSacrificedPermanents) ? ctx.lastSacrificedPermanents : [];
      for (const entry of [...sacrificed, ...movedCards].reverse()) {
        const ownerId = normalizeId((entry as any)?.owner || (entry as any)?.controller);
        if (ownerId && allPlayerIds.has(ownerId)) return [ownerId];
      }
      const sourceId = String(ctx.sourceId || '').trim();
      if (sourceId) {
        for (const player of state.players || []) {
          const playerId = normalizeId((player as any)?.id);
          if (!playerId) continue;
          for (const zone of ['battlefield', 'graveyard', 'hand', 'exile', 'library'] as const) {
            if (zone === 'battlefield') {
              const permanent = (state.battlefield || []).find(
                (entry: any) => String(entry?.id || '').trim() === sourceId
              ) as any;
              if (permanent) {
                const ownerId = normalizeId(permanent?.owner || permanent?.controller);
                if (ownerId && allPlayerIds.has(ownerId)) return [ownerId];
              }
              continue;
            }
            const cards = zone === 'library'
              ? (Array.isArray((player as any)?.library) ? (player as any).library : [])
              : Array.isArray((player as any)?.[zone])
                ? (player as any)[zone]
                : [];
            if (cards.some((card: any) => String(card?.id || '').trim() === sourceId)) {
              return [playerId];
            }
          }
        }
      }
      return hasValidController ? [controllerId] : [];
    }
    case 'high_bidder': {
      const bound = normalizeId((ctx as any).highBidderPlayerId ?? ctx.selectorContext?.highBidderPlayerId);
      if (bound && allPlayerIds.has(bound)) return [bound];
      return hasValidController ? [controllerId] : [];
    }
    case 'source_controller': {
      const sourceId = String(ctx.sourceId || '').trim();
      if (sourceId) {
        const permanent = (state.battlefield || []).find(
          (entry: any) => String(entry?.id || '').trim() === sourceId
        ) as any;
        const sourceController = normalizeId(permanent?.controller || permanent?.controllerId);
        if (sourceController && allPlayerIds.has(sourceController)) return [sourceController];
      }
      const bound = normalizeId(ctx.selectorContext?.targetPlayerId);
      if (bound && allPlayerIds.has(bound)) return [bound];
      return hasValidController ? [controllerId] : [];
    }
    case 'each_player_who_controls_the_most': {
      const filter = String((selector as any).filter || 'creatures')
        .replace(/[.]+$/g, '')
        .trim()
        .toLowerCase();
      const counts = new Map<PlayerID, number>();
      for (const permanent of (state.battlefield || []) as any[]) {
        const typeLine = String(permanent?.type_line || permanent?.typeLine || '').toLowerCase();
        if (filter.includes('creature') && !typeLine.includes('creature')) continue;
        if (filter.includes('land') && !/\bland\b/.test(typeLine) && !/\bland\b/.test(String(permanent?.card?.type_line || '').toLowerCase())) continue;
        const owner = normalizeId(permanent?.controller || permanent?.controllerId);
        if (!owner || !allPlayerIds.has(owner)) continue;
        counts.set(owner, (counts.get(owner) || 0) + 1);
      }
      if (counts.size === 0) return hasValidController ? [controllerId] : [];
      const max = Math.max(...counts.values());
      return [...counts.entries()].filter(([, count]) => count === max).map(([id]) => id);
    }
    case 'each_controller_of_those':
      return [];
    case 'unknown':
    default: {
      const rawText =
        (selector as any).kind === 'raw'
          ? String((selector as any).text || '')
          : String((selector as any).raw || '');
      if (!rawText) return [];
      return resolvePlayersFromRawSelectorText(state, rawText, ctx, runtime);
    }
  }
}

export function countControlledLands(state: GameState, playerId: string): number {
  const id = String(playerId || '').trim();
  if (!id) return 0;
  return (state.battlefield || []).filter((permanent: any) => (
    String(permanent?.controller || '').trim() === id && hasExecutorClass(permanent, 'land')
  )).length;
}

export function listEligibleChooseOpponentIds(
  state: GameState,
  controllerId: string,
  raw: string,
): PlayerID[] {
  const you = String(controllerId || '').trim();
  const opponents = (state.players || [])
    .filter((player: any) => !playerHasLeftTheGame(player))
    .map((player: any) => String(player?.id || '').trim())
    .filter((id: string) => Boolean(id) && id !== you) as PlayerID[];
  if (!/who\s+controls\s+more\s+lands\s+than\s+you/i.test(String(raw || ''))) {
    return opponents;
  }
  const yourLands = countControlledLands(state, you);
  return opponents.filter((id) => countControlledLands(state, id) > yourLands);
}

export function resolvePlayersFromDamageTarget(
  state: GameState,
  target: { readonly kind: 'raw'; readonly text: string } | { readonly kind: 'unknown'; readonly raw: string },
  ctx: OracleIRExecutionContext
): readonly PlayerID[] {
  if (target.kind !== 'raw') return [];

  const normalizeId = (value: unknown): PlayerID | undefined => {
    if (typeof value !== 'string' && typeof value !== 'number') return undefined;
    const normalized = String(value).trim();
    return normalized ? (normalized as PlayerID) : undefined;
  };
  const allPlayerIds = new Set(
    (state.players || [])
      .filter((player: any) => !playerHasLeftTheGame(player))
      .map((player: any) => normalizeId(player?.id))
      .filter((id: PlayerID | undefined): id is PlayerID => Boolean(id))
  );

  const t = String(target.text || '')
    .replace(/\u2019/g, "'")
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[\.!]$/, '')
    .replace(/\s+for each\b.+$/i, '')
    .trim();
  if (!t) return [];

  if (t === 'you') return resolvePlayers(state, { kind: 'you' }, ctx);
  // Bare "target" is how truncated ability text (and some test stubs) spell any-target.
  if (
    t === 'any target'
    || t === 'target'
    || t === 'the permanent or player'
    || t === 'that permanent or player'
  ) {
    // Permanent bindings also set targetPlayerId for pronoun resolution; prefer the
    // chosen permanent when the cast target was a battlefield object.
    const boundPermanentId = normalizeId(ctx.targetPermanentId)
      || normalizeId(ctx.selectorContext?.targetPermanentId);
    if (boundPermanentId) return [];

    const targetPlayerId = normalizeId(ctx.selectorContext?.targetPlayerId)
      ?? normalizeId(ctx.targetPlayerId);
    if (targetPlayerId && allPlayerIds.has(targetPlayerId)) return [targetPlayerId];

    const targetOpponentId = normalizeId(ctx.selectorContext?.targetOpponentId)
      ?? normalizeId(ctx.targetOpponentId);
    if (targetOpponentId && allPlayerIds.has(targetOpponentId)) return [targetOpponentId];
  }
  if (t === 'target player') return resolvePlayers(state, { kind: 'target_player' }, ctx);
  if (t === 'target opponent') return resolvePlayers(state, { kind: 'target_opponent' }, ctx);
  // "target opponent or planeswalker" / "target player or planeswalker":
  // bound PW → leave players empty so permanent damage path runs; else treat as player/opponent.
  if (
    t === 'target opponent or planeswalker'
    || t === 'target player or planeswalker'
  ) {
    const boundPermanentId = normalizeId(ctx.targetPermanentId)
      || normalizeId(ctx.selectorContext?.targetPermanentId);
    if (boundPermanentId) return [];
    return resolvePlayers(
      state,
      { kind: t.startsWith('target player') ? 'target_player' : 'target_opponent' },
      ctx,
    );
  }
  if (
    t === 'that player' ||
    t === 'the player' ||
    t === 'he or she' ||
    t === 'him or her' ||
    t === 'they' ||
    t === 'its controller' ||
    t === 'its owner' ||
    isThatOwnerOrControllerSelector(t)
  ) {
    if (t === 'its owner' || /(?:^| )owner$/.test(t)) {
      return resolvePlayers(state, { kind: 'owner_of_referenced_object' }, ctx);
    }
    return resolvePlayers(state, { kind: 'controller_of_referenced_object' }, ctx);
  }
  if (t === 'defending player' || t === 'the defending player') {
    return resolvePlayers(state, { kind: 'target_opponent' }, ctx);
  }
  if (t === 'that opponent') return resolvePlayers(state, { kind: 'target_opponent' }, ctx);
  if (t === 'a random opponent' || t === 'one random opponent') {
    const opponents = resolvePlayers(state, { kind: 'each_opponent' }, ctx);
    if (opponents.length === 0) return [];
    if (opponents.length === 1) return [opponents[0]];
    const seedSource = String(
      (ctx as any)?.randomSeed
      ?? (ctx as any)?.sourceId
      ?? (state as any)?.turnNumber
      ?? opponents.join('|'),
    );
    let hash = 0;
    for (let i = 0; i < seedSource.length; i++) {
      hash = ((hash << 5) - hash + seedSource.charCodeAt(i)) | 0;
    }
    const index = Math.abs(hash) % opponents.length;
    return [opponents[index]!];
  }
  if (isThoseOpponentsSelector(t)) return resolvePlayers(state, { kind: 'each_of_those_opponents' }, ctx);
  if (t === 'each player') return resolvePlayers(state, { kind: 'each_player' }, ctx);
  if (t === 'each player on your team') {
    const controller = (state.players || []).find((p: any) => String(p?.id || '') === String(ctx.controllerId || '')) as any;
    const team = controller?.team;
    if (team !== undefined && team !== null && team !== '') {
      return (state.players || [])
        .filter((p: any) => p && !p.eliminated && p.team === team)
        .map((p: any) => String(p.id) as PlayerID);
    }
    return ctx.controllerId ? [ctx.controllerId] : [];
  }
  if (t === 'each opponent with no cards in hand') {
    return resolvePlayers(state, { kind: 'each_opponent' }, ctx).filter((pid) => {
      const player = (state.players || []).find((p: any) => String(p?.id || '') === String(pid)) as any;
      const hand = Array.isArray(player?.hand) ? player.hand : [];
      return hand.length === 0;
    });
  }
  if (t === 'each player whose coin comes up tails') {
    return resolvePlayersFromRawSelectorText(state, t, ctx);
  }
  if (t === 'each of your opponents' || t === 'each of the opponents') return resolvePlayers(state, { kind: 'each_opponent' }, ctx);
  if (t === 'each opponent') return resolvePlayers(state, { kind: 'each_opponent' }, ctx);
  if (t === 'each other opponent' || t === 'each of your other opponents' || t === 'all other opponents') {
    // "that much damage to each other opponent": opponents minus the already damaged / bound player(s).
    const damaged = new Set(
      [
        (ctx.selectorContext as any)?.damagedPlayerId,
        (ctx as any)?.damagedPlayerId,
        ctx.selectorContext?.targetOpponentId,
        ctx.selectorContext?.targetPlayerId,
        ctx.targetOpponentId,
        ctx.targetPlayerId,
      ]
        .map(normalizeId)
        .filter((id): id is PlayerID => Boolean(id)),
    );
    return resolvePlayers(state, { kind: 'each_opponent' }, ctx).filter((id) => !damaged.has(id));
  }
  if (t === 'your opponents') return resolvePlayers(state, { kind: 'each_opponent' }, ctx);
  if (t === 'all opponents' || t === 'all of your opponents' || t === 'all of the opponents') {
    return resolvePlayers(state, { kind: 'each_opponent' }, ctx);
  }
  if (t === 'all your opponents') return resolvePlayers(state, { kind: 'each_opponent' }, ctx);

  const combatDamageThisGame = t.match(
    /^each opponent dealt combat damage this game by a creature named (.+)$/,
  );
  if (combatDamageThisGame) {
    const named = String(combatDamageThisGame[1] || '').trim().toLowerCase();
    const ledger = (state as { combatDamageThisGameByName?: Record<string, Record<string, unknown>> }).combatDamageThisGameByName || {};
    const damaged = new Set<string>();
    for (const [creatureName, players] of Object.entries(ledger)) {
      if (creatureName.trim().toLowerCase() !== named && named !== 'this permanent' && named !== 'this creature') continue;
      if (named === 'this permanent' || named === 'this creature') {
        const sourceName = String(ctx.sourceName || '').trim().toLowerCase();
        if (sourceName && creatureName.trim().toLowerCase() !== sourceName) continue;
      }
      if (!players || typeof players !== 'object') continue;
      for (const [playerId, hit] of Object.entries(players)) {
        if (hit) damaged.add(String(playerId));
      }
    }
    return resolvePlayers(state, { kind: 'each_opponent' }, ctx).filter((id) => damaged.has(String(id)));
  }

  return [];
}

export function isThatOwnerOrControllerSelector(raw: string | undefined): boolean {
  const s = String(raw || '')
    .replace(/[’]/g, "'")
    .trim()
    .toLowerCase();
  return /^(?:that|the|target) [a-z0-9][a-z0-9 -]*'s (?:controller|owner)$/i.test(s);
}

export function isThoseOpponentsSelector(raw: string | undefined): boolean {
  const s = String(raw || '')
    .replace(/[’]/g, "'")
    .trim()
    .toLowerCase();
  return s === 'each of those opponents' || s === 'those opponents' || s === 'all of those opponents' || s === 'all those opponents';
}

export function isConditionalPlayerSelector(selector: OraclePlayerSelector | undefined): boolean {
  if (!selector || selector.kind !== 'raw') return false;
  const normalized = String(selector.text || '').replace(/\u2019/g, "'").trim().toLowerCase().replace(/\s+/g, ' ');
  return /^each (?:player|opponent) (?:who|with|that)\b/.test(normalized);
}
