/**
 * Origin parent: rules-engine/src/oracleIRExecutorMainLoop.ts
 * Cluster: applyTargetedPlayerActionStep — targeted opponent/player choose / may /
 *   exile / counters / control instructions rewritten from residual grants.
 * Public: applyTargetedPlayerActionStep
 * Leaf must not import oracleIRExecutor.ts or oracleIRExecutorMainLoop.ts.
 */

import type { GameState, PlayerID } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR-handlers/oracleIREffectStep';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import { resolvePlayers } from './oracleIRExecutorPlayerResolvePlayers';
import { readPlayerZoneCards, writePlayerZoneCards } from './oracleIRExecutorPlayerZoneAccess';

type ActionStep = Extract<OracleEffectStep, { kind: 'targeted_player_action' }>;

export type TargetedPlayerActionResult = {
  readonly applied: boolean;
  readonly state: GameState;
  readonly log: readonly string[];
  readonly message?: string;
  readonly reason?: string;
  readonly options?: Record<string, unknown>;
  readonly lastMovedCards?: readonly unknown[];
  readonly lastExiledCards?: readonly unknown[];
  readonly lastMovedBattlefieldPermanentIds?: readonly string[];
  readonly lastGuessCorrect?: boolean;
};

function cloneState(state: GameState): GameState {
  const players = (state.players || []).map((player: any) => ({
    ...player,
    hand: Array.isArray(player?.hand) ? [...player.hand] : player?.hand,
    library: Array.isArray(player?.library) ? [...player.library] : player?.library,
    graveyard: Array.isArray(player?.graveyard) ? [...player.graveyard] : player?.graveyard,
    exile: Array.isArray(player?.exile) ? [...player.exile] : player?.exile,
    counters: player?.counters ? { ...player.counters } : player?.counters,
  }));
  const zones = (state as any).zones && typeof (state as any).zones === 'object'
    ? Object.fromEntries(Object.entries((state as any).zones).map(([id, zone]: [string, any]) => [id, { ...(zone || {}) }]))
    : (state as any).zones;
  return {
    ...(state as any),
    players,
    battlefield: Array.isArray(state.battlefield) ? [...state.battlefield] : state.battlefield,
    ...(zones ? { zones } : {}),
  } as GameState;
}

function playerOf(state: GameState, playerId: string): any {
  return (state.players || []).find((entry: any) => String(entry?.id || '') === playerId);
}

function zoneCards(state: GameState, playerId: string, zone: 'hand' | 'graveyard' | 'library' | 'exile'): any[] {
  const player = playerOf(state, playerId);
  return [...(readPlayerZoneCards(state, playerId as PlayerID, player, zone) as any[])];
}

function chosenIds(ctx: OracleIRExecutionContext): string[] {
  const raw = Array.isArray(ctx.selectorContext?.chosenObjectIds) ? ctx.selectorContext.chosenObjectIds : [];
  return raw.map((id) => String(id || '').trim()).filter(Boolean);
}

function selectorFlag(ctx: OracleIRExecutionContext, key: string): boolean {
  return (ctx.selectorContext as Record<string, unknown> | undefined)?.[key] === true;
}

function declined(ctx: OracleIRExecutionContext): boolean {
  if (selectorFlag(ctx, 'targetedPlayerActionDeclined')) return true;
  const ids = chosenIds(ctx).map((id) => id.toLowerCase());
  return ids.includes('no') || ids.includes('decline') || ids.includes('declined');
}

function accepted(ctx: OracleIRExecutionContext): boolean {
  if (selectorFlag(ctx, 'targetedPlayerActionAccepted')) return true;
  const ids = chosenIds(ctx).map((id) => id.toLowerCase());
  return ids.includes('yes') || ids.includes('accept') || ids.includes('accepted');
}

function answered(ctx: OracleIRExecutionContext): boolean {
  return declined(ctx) || accepted(ctx) || chosenIds(ctx).length > 0
    || Boolean((ctx.selectorContext as { targetedPlayerActionGuess?: string } | undefined)?.targetedPlayerActionGuess)
    || Boolean((ctx.selectorContext as { chosenCardName?: string } | undefined)?.chosenCardName);
}

/** Resume after Yes/No or a card/permanent pick must reach the handler, not the optional-step skip. */
export function targetedPlayerActionHasAnswer(ctx: OracleIRExecutionContext): boolean {
  return answered(ctx);
}

function halt(step: ActionStep, extra: Record<string, unknown> = {}): TargetedPlayerActionResult {
  const { state: _ignored, ...metadata } = extra;
  return {
    applied: false,
    state: extra.state as GameState,
    log: [],
    message: `Targeted player action requires a choice: ${step.raw}`,
    reason: 'player_choice_required',
    options: {
      classification: 'player_choice',
      metadata: {
        haltForPlayerChoice: true,
        action: step.action,
        ...metadata,
      },
    },
  };
}

function resolveActionPlayerId(
  state: GameState,
  step: ActionStep,
  ctx: OracleIRExecutionContext,
): string {
  const raw = String(step.raw || '').toLowerCase();
  const targetPermanentId = String(ctx.targetPermanentId || ctx.targetCreatureId || '').trim();
  if (targetPermanentId && /\bits (?:owner|controller)\b|\bthat (?:creature's|permanent's) controller\b/.test(raw)) {
    const perm = ((state.battlefield || []) as any[]).find((entry) => String(entry?.id || '') === targetPermanentId);
    if (perm) {
      if (/\bowner\b/.test(raw)) return String(perm.owner || perm.controller || '').trim();
      return String(perm.controller || perm.owner || '').trim();
    }
  }
  if (/\bwhose turn it is\b/.test(raw)) {
    const active = String((state as any).turnPlayer || (state as any).activePlayer || '').trim();
    if (active && active !== String(ctx.controllerId || '')) return active;
  }
  const players = resolvePlayers(state, step.who || { kind: 'target_opponent' }, ctx)
    .map((id) => String(id || '').trim())
    .filter(Boolean);
  return players[0] || String(ctx.targetPlayerId || ctx.targetOpponentId || '').trim();
}

function matchesFilter(card: any, filterRaw: string | undefined): boolean {
  const filter = String(filterRaw || '').toLowerCase();
  if (!filter || filter === 'card' || filter === 'it') return true;
  const typeLine = String(card?.type_line || card?.card?.type_line || '').toLowerCase();
  const name = String(card?.name || card?.card?.name || '').toLowerCase();
  if (/\bcreature\b/.test(filter) && !typeLine.includes('creature')) return false;
  if (/\bartifact\b/.test(filter) && !typeLine.includes('artifact')) return false;
  if (/\bnonlegendary\b/.test(filter) && typeLine.includes('legendary')) return false;
  if (/\bnonland\b/.test(filter) && typeLine.includes('land') && !/\bcreature\b/.test(typeLine)) return false;
  if (/\bnontoken\b/.test(filter) && (card?.isToken === true || card?.card?.isToken === true)) return false;
  if (/\bland\b/.test(filter) && !/\bnonland\b/.test(filter) && !typeLine.includes('land')) return false;
  void name;
  return true;
}

function amountValue(step: ActionStep, ctx: OracleIRExecutionContext): number {
  const amount = step.amount;
  if (!amount) return 1;
  if (amount.kind === 'number') return Math.max(0, Math.floor(Number(amount.value) || 0));
  if (amount.kind === 'x') {
    const x = Number(ctx.xValue);
    return Number.isFinite(x) ? Math.max(0, Math.floor(x)) : 0;
  }
  if (amount.kind === 'reference_amount' && /any number/i.test(String(amount.raw || ''))) return 99;
  return 1;
}

function moveCards(
  state: GameState,
  fromPlayerId: string,
  fromZone: 'hand' | 'graveyard' | 'library' | 'exile',
  toPlayerId: string,
  toZone: 'hand' | 'graveyard' | 'library' | 'exile',
  ids: readonly string[],
): { state: GameState; moved: any[] } {
  const fromPlayer = playerOf(state, fromPlayerId);
  const toPlayer = playerOf(state, toPlayerId);
  const source = zoneCards(state, fromPlayerId, fromZone);
  const idSet = new Set(ids);
  const moved = source.filter((card) => idSet.has(String(card?.id || '')));
  const remain = source.filter((card) => !idSet.has(String(card?.id || '')));
  writePlayerZoneCards(state, fromPlayerId as PlayerID, fromPlayer, fromZone, remain);
  const destPlayer = playerOf(state, toPlayerId) || toPlayer;
  const dest = [...zoneCards(state, toPlayerId, toZone), ...moved];
  writePlayerZoneCards(state, toPlayerId as PlayerID, destPlayer, toZone, dest);
  return { state, moved };
}

function battlefieldPermanents(state: GameState, controllerId: string, filterRaw?: string): any[] {
  return ((state.battlefield || []) as any[]).filter((perm) => {
    if (String(perm?.controller || '') !== controllerId) return false;
    return matchesFilter(perm?.card || perm, filterRaw);
  });
}

function sacrificePermanents(state: GameState, ids: readonly string[]): { state: GameState; moved: any[] } {
  const idSet = new Set(ids);
  const sacrificed: any[] = [];
  const battlefield = ((state.battlefield || []) as any[]).filter((perm) => {
    if (!idSet.has(String(perm?.id || ''))) return true;
    sacrificed.push(perm);
    return false;
  });
  const next: GameState = { ...(state as any), battlefield } as GameState;
  for (const perm of sacrificed) {
    const owner = String(perm?.owner || perm?.controller || '');
    const card = perm?.card || perm;
    writePlayerZoneCards(next, owner as PlayerID, playerOf(next, owner), 'graveyard', [...zoneCards(next, owner, 'graveyard'), card]);
  }
  return { state: next, moved: sacrificed };
}

function putOntoBattlefield(state: GameState, card: any, controllerId: string, ownerId: string): GameState {
  const permanent = {
    id: `perm_${String(card?.id || Date.now())}`,
    controller: controllerId,
    owner: ownerId,
    tapped: false,
    summoningSickness: true,
    counters: {},
    card,
  };
  return {
    ...(state as any),
    battlefield: [...((state.battlefield || []) as any[]), permanent],
  } as GameState;
}

function applyChoiceAction(
  state: GameState,
  step: ActionStep,
  ctx: OracleIRExecutionContext,
  playerId: string,
): TargetedPlayerActionResult {
  if (!answered(ctx)) {
    return { ...halt(step, { playerId }), state };
  }
  if (declined(ctx) && (step.optional || step.action.startsWith('may_'))) {
    return { applied: false, state, log: [`${playerId} declined: ${step.raw}`], reason: 'impossible_action', message: `Declined: ${step.raw}` };
  }

  const ids = chosenIds(ctx);
  const controllerId = String(ctx.controllerId || '');

  if (step.action === 'choose_cards' || step.action === 'choose_revealed') {
    const pool = step.action === 'choose_cards'
      ? zoneCards(state, playerId, 'hand')
      : [
          ...(Array.isArray(ctx.lastRevealedCards) ? ctx.lastRevealedCards : []),
          ...(Array.isArray(ctx.lastMovedCards) ? ctx.lastMovedCards : []),
        ];
    const chosen = (pool as any[]).filter((card) => ids.includes(String(card?.id || '')));
    return {
      applied: true,
      state: {
        ...(state as any),
        lastChosenCardIds: ids,
      } as GameState,
      log: [`${playerId} chose ${ids.length} card(s)`],
      lastMovedCards: chosen.length > 0 ? chosen : ids,
    };
  }

  if (step.action === 'choose_and_discard_rest') {
    const hand = zoneCards(state, playerId, 'hand');
    const keep = new Set(ids);
    const discard = hand.filter((card) => !keep.has(String(card?.id || '')));
    const kept = hand.filter((card) => keep.has(String(card?.id || '')));
    writePlayerZoneCards(state, playerId as PlayerID, playerOf(state, playerId), 'hand', kept);
    writePlayerZoneCards(state, playerId as PlayerID, playerOf(state, playerId), 'graveyard', [
      ...zoneCards(state, playerId, 'graveyard'),
      ...discard,
    ]);
    const next = state;
    return { applied: true, state: next, log: [`${playerId} discarded ${discard.length} card(s)`], lastMovedCards: discard };
  }

  if (step.action === 'choose_from_graveyard') {
    const ownerId = /your graveyard/i.test(step.raw) ? String(ctx.controllerId || playerId) : playerId;
    const gy = zoneCards(state, ownerId, 'graveyard');
    const chosen = gy.filter((card) => ids.includes(String(card?.id || '')));
    return { applied: true, state, log: [`${playerId} chose a graveyard card`], lastMovedCards: chosen.length > 0 ? chosen : ids };
  }

  if (step.action === 'add_or_remove_each_counter_kind') {
    const targetId = String(ctx.targetPermanentId || ctx.targetCreatureId || ids[0] || '').trim();
    const battlefield = ((state.battlefield || []) as any[]);
    const permanent = battlefield.find((entry) => String(entry?.id || '') === targetId);
    if (!permanent) {
      return { applied: false, state, log: ['No permanent chosen for counter add/remove'], reason: 'impossible_action', message: step.raw };
    }
    const kinds = Object.entries((permanent.counters || {}) as Record<string, number>)
      .filter(([, count]) => Number(count) > 0)
      .map(([kind]) => kind);
    if (kinds.length === 0) {
      return { applied: true, state, log: ['Target permanent has no counters'] };
    }
    const choices = new Map<string, 'add' | 'remove'>();
    for (const id of ids) {
      const match = /^(add|remove):(.+)$/i.exec(id);
      if (!match) continue;
      choices.set(String(match[2]), match[1].toLowerCase() as 'add' | 'remove');
    }
    if (kinds.some((kind) => !choices.has(kind))) {
      return { ...halt(step, { playerId }), state };
    }
    const nextCounters = { ...((permanent.counters || {}) as Record<string, number>) };
    for (const kind of kinds) {
      const choice = choices.get(kind);
      if (choice === 'add') nextCounters[kind] = Number(nextCounters[kind] || 0) + 1;
      else {
        const next = Number(nextCounters[kind] || 0) - 1;
        if (next > 0) nextCounters[kind] = next;
        else delete nextCounters[kind];
      }
    }
    const nextBattlefield = battlefield.map((entry) =>
      String(entry?.id || '') === targetId ? { ...entry, counters: nextCounters } : entry,
    );
    return {
      applied: true,
      state: { ...(state as any), battlefield: nextBattlefield } as GameState,
      log: [`${playerId} added or removed a counter of each kind on ${targetId}`],
    };
  }

  if (step.action === 'choose_permanents') {
    return {
      applied: true,
      state,
      log: [`${playerId} chose ${ids.length} permanent(s)`],
      lastMovedBattlefieldPermanentIds: ids,
    };
  }

  if (step.action === 'choose_creature_put_counters') {
    const targetId = ids[0];
    const amount = amountValue(step, ctx);
    const battlefield = ((state.battlefield || []) as any[]).map((perm) => {
      if (String(perm?.id || '') !== targetId) return perm;
      const counters = { ...(perm.counters || {}) };
      counters['+1/+1'] = (Number(counters['+1/+1']) || 0) + amount;
      return { ...perm, counters };
    });
    return { applied: true, state: { ...(state as any), battlefield } as GameState, log: [`Put ${amount} +1/+1 counter(s)`] };
  }

  if (step.action === 'may_sacrifice') {
    const targetId = String(ctx.targetPermanentId || ctx.targetCreatureId || '').trim();
    const sacrificeIds = ids.length > 0 ? ids : (accepted(ctx) && /\bsacrifice it\b/i.test(step.raw) && targetId ? [targetId] : []);
    if (sacrificeIds.length === 0) {
      return { applied: false, state, log: [`${playerId} did not sacrifice`], reason: 'impossible_action', message: `Declined sacrifice: ${step.raw}` };
    }
    ids.splice(0, ids.length, ...sacrificeIds);
    const sacrificed = sacrificePermanents(state, ids);
    return { applied: true, state: sacrificed.state, log: [`${playerId} sacrificed ${ids.length} permanent(s)`], lastMovedCards: sacrificed.moved };
  }

  if (step.action === 'may_put_on_library') {
    const targetId = String(ctx.targetPermanentId || ctx.targetCreatureId || ids[0] || '');
    const perm = ((state.battlefield || []) as any[]).find((entry) => String(entry?.id || '') === targetId);
    if (!perm) return { applied: false, state, log: ['No permanent to put on library'], reason: 'impossible_action', message: step.raw };
    const owner = String(perm.owner || perm.controller || playerId);
    const card = perm.card || perm;
    const next: GameState = { ...(state as any), battlefield: ((state.battlefield || []) as any[]).filter((entry) => String(entry?.id || '') !== targetId) } as GameState;
    writePlayerZoneCards(next, owner as PlayerID, playerOf(next, owner), 'library', [card, ...zoneCards(next, owner, 'library')]);
    return { applied: true, state: next, log: [`${owner} put ${card?.name || 'it'} on top of their library`], lastMovedCards: [card] };
  }

  if (step.action === 'may_put_revealed_in_hand') {
    const revealed = [
      ...(Array.isArray(ctx.lastRevealedCards) ? ctx.lastRevealedCards : []),
      ...(Array.isArray(ctx.lastMovedCards) ? ctx.lastMovedCards : []),
    ] as any[];
    const cards = revealed;
    let next = state;
    for (const card of cards) {
      const owner = String(card?.ownerId || card?.owner || controllerId);
      const fromZone = String(card?.zone || 'library') === 'hand' ? 'hand' : 'library';
      const moved = moveCards(next, owner, fromZone as 'hand' | 'library', controllerId, 'hand', [String(card?.id || '')]);
      next = moved.state;
    }
    return { applied: true, state: next, log: [`Put ${cards.length} revealed card(s) into hand`], lastMovedCards: cards };
  }

  if (step.action === 'may_pay_life') {
    const amount = amountValue(step, ctx) || 1;
    const players = (state.players || []).map((player: any) =>
      String(player?.id || '') === playerId ? { ...player, life: Number(player.life || 0) - amount } : player,
    );
    return { applied: true, state: { ...(state as any), players } as GameState, log: [`${playerId} paid ${amount} life`] };
  }

  if (step.action === 'put_creature_from_hand' || step.action === 'choose_exiled_put_battlefield') {
    const fromZone = step.action === 'put_creature_from_hand' ? 'hand' : 'exile';
    const ownerId = step.action === 'put_creature_from_hand' ? playerId : controllerId;
    const source = zoneCards(state, ownerId, fromZone);
    const card = source.find((entry) => ids.includes(String(entry?.id || ''))) || source.find((entry) => matchesFilter(entry, step.filterRaw || 'creature card'));
    if (!card) {
      return { applied: false, state, log: ['No card to put onto the battlefield'], reason: 'impossible_action', message: step.raw };
    }
    writePlayerZoneCards(
      state,
      ownerId as PlayerID,
      playerOf(state, ownerId),
      fromZone,
      source.filter((entry) => String(entry?.id || '') !== String(card.id)),
    );
    const next = putOntoBattlefield(state, card, playerId, ownerId);
    return { applied: true, state: next, log: [`Put ${card.name || 'a card'} onto the battlefield`], lastMovedCards: [card] };
  }

  if (step.action === 'guess_in_hand') {
    const guess = String(
      (ctx.selectorContext as { targetedPlayerActionGuess?: string }).targetedPlayerActionGuess
      || chosenIds(ctx)[0]
      || '',
    ).toLowerCase();
    const chosenName = String(ctx.selectorContext?.chosenCardName || '').trim().toLowerCase();
    const hand = zoneCards(state, controllerId, 'hand');
    const present = hand.some((card) => String(card?.name || '').trim().toLowerCase() === chosenName);
    const guessedYes = guess === 'yes' || guess === 'in_hand' || guess === 'true';
    const guessedWrong = guessedYes !== present;
    return {
      applied: true,
      state: { ...(state as any), opponentGuessedWrong: guessedWrong } as GameState,
      lastGuessCorrect: !guessedWrong,
      log: [`${playerId} guessed ${guessedYes ? 'yes' : 'no'}; ${guessedWrong ? 'wrong' : 'correct'}`],
    };
  }

  void controllerId;
  return { applied: true, state, log: [`Applied ${step.action}`] };
}

function applyAutomaticAction(
  state: GameState,
  step: ActionStep,
  ctx: OracleIRExecutionContext,
  playerId: string,
): TargetedPlayerActionResult {
  const controllerId = String(ctx.controllerId || '');

  if (step.action === 'exile_creature_and_graveyard') {
    if (!answered(ctx) && battlefieldPermanents(state, playerId, 'creature').length > 1) {
      return { ...halt(step, { playerId }), state };
    }
    const creatures = battlefieldPermanents(state, playerId, 'creature');
    const chosen = chosenIds(ctx)[0] || (creatures.length === 1 ? String(creatures[0]?.id || '') : '');
    let next = state;
    const lastExiled: any[] = [];
    if (chosen) {
      const perm = ((next.battlefield || []) as any[]).find((entry) => String(entry?.id || '') === chosen);
      if (perm) {
        next = { ...(next as any), battlefield: ((next.battlefield || []) as any[]).filter((entry) => String(entry?.id || '') !== chosen) } as GameState;
        const owner = String(perm.owner || perm.controller || playerId);
        const card = perm.card || perm;
        writePlayerZoneCards(next, owner as PlayerID, playerOf(next, owner), 'exile', [...zoneCards(next, owner, 'exile'), card]);
        lastExiled.push(card);
      }
    }
    const gy = zoneCards(next, playerId, 'graveyard');
    writePlayerZoneCards(next, playerId as PlayerID, playerOf(next, playerId), 'graveyard', []);
    writePlayerZoneCards(next, playerId as PlayerID, playerOf(next, playerId), 'exile', [...zoneCards(next, playerId, 'exile'), ...gy]);
    lastExiled.push(...gy);
    return { applied: true, state: next, log: [`${playerId} exiled a creature and their graveyard`], lastExiledCards: lastExiled };
  }

  if (step.action === 'exile_top_half_library') {
    const library = zoneCards(state, playerId, 'library');
    const count = Math.ceil(library.length / 2);
    const moved = library.slice(0, count);
    writePlayerZoneCards(state, playerId as PlayerID, playerOf(state, playerId), 'library', library.slice(count));
    writePlayerZoneCards(state, playerId as PlayerID, playerOf(state, playerId), 'exile', [...zoneCards(state, playerId, 'exile'), ...moved]);
    const next = state;
    return { applied: true, state: next, log: [`${playerId} exiled the top half of their library (${count})`], lastExiledCards: moved };
  }

  if (step.action === 'lose_all_counters') {
    const players = (state.players || []).map((player: any) =>
      String(player?.id || '') === playerId ? { ...player, counters: {} } : player,
    );
    return { applied: true, state: { ...(state as any), players } as GameState, log: [`${playerId} loses all counters`] };
  }

  if (step.action === 'gain_control_of_source') {
    const sourceId = String(ctx.sourceId || '');
    const opponents = (state.players || []).map((p: any) => String(p?.id || '')).filter((id) => id && id !== controllerId);
    const chosen = playerId || opponents[Math.floor(Math.random() * Math.max(1, opponents.length))] || opponents[0];
    const battlefield = ((state.battlefield || []) as any[]).map((perm) =>
      String(perm?.id || '') === sourceId ? { ...perm, controller: chosen } : perm,
    );
    return { applied: true, state: { ...(state as any), battlefield } as GameState, log: [`${chosen} gains control of this permanent`] };
  }

  if (step.action === 'put_graveyard_creature_onto_battlefield') {
    if (!answered(ctx)) return { ...halt(step, { playerId: controllerId }), state };
    const ids = chosenIds(ctx);
    const gy = zoneCards(state, controllerId, 'graveyard');
    const card = gy.find((entry) => ids.includes(String(entry?.id || '')));
    if (!card) return { applied: false, state, log: ['No graveyard creature chosen'], reason: 'impossible_action', message: step.raw };
    writePlayerZoneCards(state, controllerId as PlayerID, playerOf(state, controllerId), 'graveyard', gy.filter((entry) => String(entry?.id || '') !== String(card.id)));
    const next = putOntoBattlefield(state, card, playerId, controllerId);
    return { applied: true, state: next, log: [`Put ${card.name || 'creature'} onto the battlefield under ${playerId}`], lastMovedCards: [card] };
  }

  if (step.action === 'look_exile_library') {
    const lookPlayer = /your library/i.test(step.raw) ? controllerId : playerId;
    const count = amountValue(step, ctx) || 1;
    const library = zoneCards(state, lookPlayer, 'library');
    const looked = library.slice(0, count);
    writePlayerZoneCards(state, lookPlayer as PlayerID, playerOf(state, lookPlayer), 'library', library.slice(count));
    writePlayerZoneCards(state, lookPlayer as PlayerID, playerOf(state, lookPlayer), 'exile', [
      ...zoneCards(state, lookPlayer, 'exile'),
      ...looked.map((card) => ({ ...card, faceDown: true })),
    ]);
    const next = state;
    return { applied: true, state: next, log: [`Looked at and exiled ${looked.length} card(s)`], lastExiledCards: looked, lastMovedCards: looked };
  }

  return applyChoiceAction(state, step, ctx, playerId);
}

const CHOICE_ACTIONS = new Set([
  'choose_cards',
  'choose_permanents',
  'choose_from_graveyard',
  'choose_revealed',
  'choose_and_discard_rest',
  'choose_creature_put_counters',
  'may_sacrifice',
  'may_put_onto_battlefield',
  'may_put_on_library',
  'may_pay_life',
  'may_put_revealed_in_hand',
  'guess_in_hand',
  'put_creature_from_hand',
  'choose_exiled_put_battlefield',
  'add_or_remove_each_counter_kind',
]);

export function applyTargetedPlayerActionStep(
  state: GameState,
  step: ActionStep,
  ctx: OracleIRExecutionContext,
): TargetedPlayerActionResult {
  const whoKind = String((step.who as { kind?: unknown } | undefined)?.kind || '');
  const fanoutIds = (whoKind === 'each_opponent' || whoKind === 'each_player')
    ? resolvePlayers(state, step.who, ctx).map((id) => String(id || '').trim()).filter(Boolean)
    : [];
  const playerId = fanoutIds[0] || resolveActionPlayerId(state, step, ctx);
  if (!playerId) {
    return { applied: false, state, log: [], message: `No targeted player: ${step.raw}`, reason: 'unsupported_player_selector' };
  }

  const nextState = cloneState(state);
  if (step.action === 'add_or_remove_each_counter_kind') {
    const targetId = String(ctx.targetPermanentId || ctx.targetCreatureId || '').trim();
    const permanent = ((nextState.battlefield || []) as any[]).find((entry) => String(entry?.id || '') === targetId);
    const kinds = Object.entries((permanent?.counters || {}) as Record<string, number>)
      .filter(([, count]) => Number(count) > 0);
    if (permanent && kinds.length === 0) {
      return { applied: true, state: nextState, log: ['Target permanent has no counters'] };
    }
  }
  if (CHOICE_ACTIONS.has(step.action)) {
    return applyChoiceAction(nextState, step, ctx, playerId);
  }
  if (fanoutIds.length > 1 && step.action === 'lose_all_counters') {
    let current = nextState;
    const log: string[] = [];
    for (const id of fanoutIds) {
      const applied = applyAutomaticAction(current, step, ctx, id);
      if (!applied.applied) return applied;
      current = applied.state;
      log.push(...applied.log);
    }
    return { applied: true, state: current, log };
  }
  return applyAutomaticAction(nextState, step, ctx, playerId);
}
