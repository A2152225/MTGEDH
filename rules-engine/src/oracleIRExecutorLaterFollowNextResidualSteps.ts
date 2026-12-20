/**
 * Origin parent: rules-engine/src/oracleIRExecutorMainLoop.ts
 * Cluster: leftover later-follow-next residual executions — Over the Top,
 *   Jadelight explore X, instead-damage, extra-turn counts, investigate,
 *   leftover each-player sacrifice/exile/draw/life, Turtles search, and
 *   leftover condition predicates.
 * Public: tryApplyLaterFollowNextResidualStep, evaluateLaterFollowNextCondition
 */

import type { GameState, PlayerID } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import { applyExploreStep } from './oracleIRExecutorPlayerExploreLifeDrawSteps';
import { applyDealDamageStep } from './oracleIRExecutorDamageStepHandlers';
import { applyInvestigateStep } from './oracleIRExecutorKeywordStepHandlers';
import { applyTakeExtraTurn } from './oracleIRExecutorTurnStepHandlers';
import { applyDrawStep, applyLoseLifeStep } from './oracleIRExecutorPlayerExploreLifeDrawSteps';
import { applySacrificeStep } from './oracleIRExecutorBattlefieldSacrificeSteps';
import { readPlayerZoneCards, writePlayerZoneCards } from './oracleIRExecutorPlayerZoneAccess';
import { resolvePlayers } from './oracleIRExecutorPlayerUtils';
import { moveTopCardFromLibrary } from './oracleIRExecutorZoneOps';

export type LaterFollowNextStepResult = {
  readonly applied: boolean;
  readonly state?: GameState;
  readonly log?: readonly string[];
  readonly message?: string;
  readonly reason?: string;
  readonly lastMovedCards?: readonly any[];
  readonly lastRevealedCards?: readonly any[];
  readonly lastExiledCards?: readonly any[];
  readonly lastSacrificedPermanents?: readonly any[];
  readonly createdTokenIds?: readonly string[];
};

function rawOf(step: OracleEffectStep): string {
  return String((step as { raw?: unknown }).raw || '')
    .replace(/\u2019/g, "'")
    .replace(/\s+/g, ' ')
    .replace(/[.]+$/g, '')
    .trim();
}

function cardId(card: any): string {
  return String(card?.id || card?.card?.id || '').trim();
}

function typeLineOf(card: any): string {
  return String(card?.type_line || card?.card?.type_line || card?.typeLine || '').toLowerCase();
}

function colorsOf(card: any): string[] {
  const colors = Array.isArray(card?.colors) ? card.colors : Array.isArray(card?.card?.colors) ? card.card.colors : [];
  if (colors.length > 0) return colors.map((color: unknown) => String(color || '').toUpperCase());
  const mana = String(card?.mana_cost || card?.card?.mana_cost || '');
  return ['W', 'U', 'B', 'R', 'G'].filter((color) => mana.includes(`{${color}}`));
}

function manaValueOf(card: any): number {
  const raw = card?.cmc ?? card?.manaValue ?? card?.card?.cmc ?? card?.card?.manaValue;
  if (Number.isFinite(Number(raw))) return Number(raw);
  const mana = String(card?.mana_cost || card?.card?.mana_cost || '');
  return [...mana.matchAll(/\{([^}]+)\}/g)].reduce((sum, match) => {
    const token = String(match[1] || '');
    if (/^\d+$/.test(token)) return sum + Number(token);
    return sum + 1;
  }, 0);
}

function powerOf(perm: any): number {
  return Number(perm?.power ?? perm?.basePower ?? perm?.card?.power ?? 0) || 0;
}

function nonlandPermanentCount(state: GameState, playerId: string): number {
  return ((state.battlefield || []) as any[]).filter((perm) => {
    if (String(perm?.controller || '').trim() !== playerId) return false;
    const typeLine = typeLineOf(perm?.card || perm);
    return !/\bland\b/.test(typeLine);
  }).length;
}

function countNamedGraveyard(state: GameState, playerId: string, name: string): number {
  const player = (state.players || []).find((entry) => String(entry?.id || '') === playerId) as any;
  return readPlayerZoneCards(state, playerId as PlayerID, player, 'graveyard')
    .filter((card) => String(card?.name || card?.card?.name || '').toLowerCase() === name.toLowerCase())
    .length;
}

function countSacrificedThisWay(ctx: OracleIRExecutionContext, filter?: (perm: any) => boolean): number {
  const sacrificed = Array.isArray((ctx as any).lastSacrificedPermanents) ? (ctx as any).lastSacrificedPermanents : [];
  return sacrificed.filter((perm: any) => (filter ? filter(perm) : true)).length;
}

export function evaluateLaterFollowNextCondition(
  step: Extract<OracleEffectStep, { kind: 'conditional' }>,
  state: GameState,
  controllerId: string,
  ctx: OracleIRExecutionContext,
): boolean | null {
  const raw = String(step.condition?.raw || '').replace(/\u2019/g, "'").trim().toLowerCase();
  if (raw === 'eight or more cards were returned to your hand this way') {
    const moved = Array.isArray((ctx as any).lastMovedCards) ? (ctx as any).lastMovedCards : [];
    return moved.length >= 8;
  }
  if (raw === 'you put +1/+1 counters on five dragons this way') {
    return Number((ctx as any).lastAddedCounterCount || (ctx as any).referenceAmount || 0) >= 5
      || ((state as any).lastCountersPutOnDragonsThisWay || 0) >= 5;
  }
  if (raw === 'you rolled 6 exactly seven times') {
    const rolls = Array.isArray((ctx as any).lastDieRolls) ? (ctx as any).lastDieRolls : [];
    return rolls.filter((value: unknown) => Number(value) === 6).length === 7;
  }
  if (raw === 'you control a nissa planeswalker') {
    return ((state.battlefield || []) as any[]).some((perm) =>
      String(perm?.controller || '') === controllerId
      && /planeswalker/i.test(typeLineOf(perm?.card || perm))
      && /nissa/i.test(String(perm?.card?.name || perm?.name || '')),
    );
  }
  if (raw === 'x is 10 or more') {
    return Number(ctx.xValue) >= 10;
  }
  if (raw === 'this spell was kicked') return null;
  if (raw === 'your library has no cards in it') return null;
  return null;
}

function applied(state: GameState, log: readonly string[], extra: Partial<LaterFollowNextStepResult> = {}): LaterFollowNextStepResult {
  return { applied: true, state, log, ...extra };
}

function tryApplyOverTheTop(
  state: GameState,
  step: OracleEffectStep,
  ctx: OracleIRExecutionContext,
): LaterFollowNextStepResult | undefined {
  if (step.kind !== 'reveal_top') return undefined;
  if (!/^each player reveals a number of cards from the top of their library equal to the number of nonland permanents they control/i.test(rawOf(step))) {
    return undefined;
  }
  const players = resolvePlayers(state, { kind: 'each_player' }, ctx);
  let nextState = state;
  const log: string[] = [];
  const revealed: any[] = [];
  for (const playerId of players) {
    const count = nonlandPermanentCount(nextState, String(playerId));
    const player = (nextState.players || []).find((entry) => String(entry?.id || '') === String(playerId)) as any;
    const library = readPlayerZoneCards(nextState, playerId as PlayerID, player, 'library');
    const taken = library.slice(0, count);
    revealed.push(...taken.map((card) => ({ ...card, ownerId: playerId })));
    const restLibrary = library.slice(taken.length);
    writePlayerZoneCards(nextState, playerId as PlayerID, player, 'library', restLibrary);
    const permanents = taken.filter((card) => /\b(?:creature|artifact|enchantment|planeswalker|land|battle)\b/i.test(typeLineOf(card)));
    const rest = taken.filter((card) => !permanents.includes(card));
    const battlefield = [...((nextState.battlefield || []) as any[])];
    for (const card of permanents) {
      battlefield.push({
        id: `bf_${cardId(card)}`,
        controller: playerId,
        owner: playerId,
        card,
        tapped: false,
      });
    }
    nextState = { ...(nextState as any), battlefield } as GameState;
    const gyPlayer = (nextState.players || []).find((entry) => String(entry?.id || '') === String(playerId)) as any;
    writePlayerZoneCards(nextState, playerId as PlayerID, gyPlayer, 'graveyard', [
      ...readPlayerZoneCards(nextState, playerId as PlayerID, gyPlayer, 'graveyard'),
      ...rest,
    ]);
    log.push(`${playerId} revealed ${taken.length} card(s)`);
  }
  return applied(nextState, log, { lastMovedCards: revealed, lastRevealedCards: revealed });
}

function tryApplyExploreXTimes(
  state: GameState,
  step: OracleEffectStep,
  ctx: OracleIRExecutionContext,
): LaterFollowNextStepResult | undefined {
  if (step.kind !== 'explore' || !/^it explores x times$/i.test(rawOf(step))) return undefined;
  const times = Math.max(0, Math.floor(Number(ctx.xValue) || 0));
  let nextState = state;
  const log: string[] = [];
  for (let index = 0; index < times; index += 1) {
    const result = applyExploreStep(nextState, step as Extract<OracleEffectStep, { kind: 'explore' }>, ctx);
    if (!result.applied) {
      return { applied: false, message: (result as { message?: string }).message, reason: (result as { reason?: string }).reason };
    }
    nextState = result.state;
    log.push(...(result.log || []));
  }
  return applied(nextState, log.length > 0 ? log : ['Explored 0 times']);
}

function snowPermanentCount(state: GameState, playerId: string): number {
  return ((state.battlefield || []) as any[]).filter((perm) =>
    String(perm?.controller || '') === playerId && /\bsnow\b/i.test(typeLineOf(perm?.card || perm)),
  ).length;
}

function tryApplyInsteadDamage(
  state: GameState,
  step: OracleEffectStep,
  ctx: OracleIRExecutionContext,
): LaterFollowNextStepResult | undefined {
  if (step.kind !== 'deal_damage') return undefined;
  const raw = rawOf(step);
  const controllerId = String(ctx.controllerId || '');
  let shouldApply = false;
  if (/^if you control three or more snow permanents, it deals 3 damage instead$/i.test(raw)) {
    shouldApply = snowPermanentCount(state, controllerId) >= 3;
  } else if (/^if you're the monarch, it deals 7 damage instead$/i.test(raw)) {
    shouldApply = String((state as any).monarch || (state as any).monarchPlayerId || '') === controllerId;
  } else if (/^it deals 3 damage instead if you control artifacts named crown of empires and throne of empires$/i.test(raw)) {
    const names = new Set(((state.battlefield || []) as any[])
      .filter((perm) => String(perm?.controller || '') === controllerId)
      .map((perm) => String(perm?.card?.name || perm?.name || '').toLowerCase()));
    shouldApply = names.has('crown of empires') && names.has('throne of empires');
  } else if (/^it deals 5 damage instead if that target is white and\/or blue$/i.test(raw)) {
    const targetId = String(ctx.targetPermanentId || ctx.targetCreatureId || (ctx as any).selectorContext?.targetPermanentId || '');
    const target = ((state.battlefield || []) as any[]).find((perm) => String(perm?.id || '') === targetId);
    const colors = colorsOf(target?.card || target);
    shouldApply = colors.includes('W') || colors.includes('U');
  } else {
    return undefined;
  }
  if (!shouldApply) return applied(state, [`Skipped instead-damage rider: ${raw}`]);
  const result = applyDealDamageStep(state, step as Extract<OracleEffectStep, { kind: 'deal_damage' }>, ctx, {});
  if (!result.applied) return { applied: false, message: (result as { message?: string }).message, reason: (result as { reason?: string }).reason };
  return applied(result.state, result.log || []);
}

function tryApplyInvestigateRevealed(
  state: GameState,
  step: OracleEffectStep,
  ctx: OracleIRExecutionContext,
): LaterFollowNextStepResult | undefined {
  if (step.kind !== 'investigate') return undefined;
  if (!/^for each nonland card revealed this way, you investigate$/i.test(rawOf(step))) return undefined;
  const revealed = Array.isArray((ctx as any).lastRevealedCards) ? (ctx as any).lastRevealedCards : [];
  const amount = revealed.filter((card: any) => !/\bland\b/i.test(typeLineOf(card))).length;
  const result = applyInvestigateStep(state, {
    ...(step as object),
    amount: { kind: 'number', value: amount },
  } as Extract<OracleEffectStep, { kind: 'investigate' }>, ctx);
  if (!result.applied) return { applied: false, message: (result as { message?: string }).message, reason: (result as { reason?: string }).reason };
  return applied(result.state, result.log || [], { createdTokenIds: (result as any).createdTokenIds });
}

function tryApplyExtraTurns(
  state: GameState,
  step: OracleEffectStep,
  ctx: OracleIRExecutionContext,
): LaterFollowNextStepResult | undefined {
  if (step.kind !== 'take_extra_turn') return undefined;
  const raw = rawOf(step);
  let count = 1;
  if (/^for each five counters removed this way/i.test(raw)) {
    count = Math.floor(Number((ctx as any).countersRemovedThisWay || 0) / 5);
  } else if (/^for each time vote/i.test(raw)) {
    count = Math.max(0, Number((state as any).lastVoteResults?.time ?? (ctx as any).lastVoteResults?.time ?? 0));
  } else {
    return undefined;
  }
  let nextState = state;
  const log: string[] = [];
  for (let index = 0; index < count; index += 1) {
    const result = applyTakeExtraTurn(nextState, step as Extract<OracleEffectStep, { kind: 'take_extra_turn' }>, ctx);
    if (!result.applied) return { applied: false, message: (result as { message?: string }).message, reason: (result as { reason?: string }).reason };
    nextState = result.state;
    log.push(...(result.log || []));
  }
  return applied(nextState, log.length > 0 ? log : ['No extra turns']);
}

function tryApplyModifyPtRiders(
  state: GameState,
  step: OracleEffectStep,
  ctx: OracleIRExecutionContext,
): LaterFollowNextStepResult | undefined {
  if (step.kind !== 'modify_pt') return undefined;
  const raw = rawOf(step);
  const targetId = String(ctx.targetCreatureId || ctx.targetPermanentId || (ctx as any).selectorContext?.targetCreatureId || '');
  const battlefield = [...((state.battlefield || []) as any[])];
  const index = battlefield.findIndex((perm) => String(perm?.id || '') === targetId);
  if (/^it gets an additional \+2\/\+2 until end of turn for each card named growth cycle in your graveyard$/i.test(raw)) {
    if (index < 0) return { applied: false, message: 'Growth Cycle target missing', reason: 'no_deterministic_target' };
    const extra = countNamedGraveyard(state, String(ctx.controllerId || ''), 'Growth Cycle') * 2;
    const perm = { ...battlefield[index] };
    perm.power = Number(perm.power ?? perm.card?.power ?? 0) + extra;
    perm.toughness = Number(perm.toughness ?? perm.card?.toughness ?? 0) + extra;
    battlefield[index] = perm;
    return applied({ ...(state as any), battlefield } as GameState, [`Growth Cycle added +${extra}/+${extra}`]);
  }
  if (/^for each spirit sacrificed this way, that creature gets an additional \+3\/\+0 until end of turn$/i.test(raw)) {
    if (index < 0) return { applied: false, message: 'Devouring Rage target missing', reason: 'no_deterministic_target' };
    const extra = countSacrificedThisWay(ctx, (perm) => /spirit/i.test(typeLineOf(perm?.card || perm))) * 3;
    const perm = { ...battlefield[index] };
    perm.power = Number(perm.power ?? perm.card?.power ?? 0) + extra;
    battlefield[index] = perm;
    return applied({ ...(state as any), battlefield } as GameState, [`Devouring Rage added +${extra}/+0`]);
  }
  return undefined;
}

function greatestBy<T>(items: readonly T[], score: (item: T) => number): T | undefined {
  if (items.length === 0) return undefined;
  return [...items].sort((a, b) => score(b) - score(a))[0];
}

function tryApplyGreatestExile(
  state: GameState,
  step: OracleEffectStep,
  ctx: OracleIRExecutionContext,
): LaterFollowNextStepResult | undefined {
  if (step.kind !== 'exile') return undefined;
  if (!/^each opponent exiles a creature with the greatest power among creatures that player controls$/i.test(rawOf(step))) {
    return undefined;
  }
  const opponents = resolvePlayers(state, { kind: 'each_opponent' }, ctx);
  let nextState = state;
  const log: string[] = [];
  const exiled: any[] = [];
  for (const playerId of opponents) {
    const creatures = ((nextState.battlefield || []) as any[]).filter((perm) =>
      String(perm?.controller || '') === String(playerId) && /\bcreature\b/i.test(typeLineOf(perm?.card || perm)),
    );
    const chosen = greatestBy(creatures, powerOf);
    if (!chosen) continue;
    const battlefield = ((nextState.battlefield || []) as any[]).filter((perm) => String(perm?.id || '') !== String(chosen.id));
    nextState = { ...(nextState as any), battlefield } as GameState;
    const player = (nextState.players || []).find((entry) => String(entry?.id || '') === String(playerId)) as any;
    const card = chosen.card || chosen;
    writePlayerZoneCards(nextState, playerId as PlayerID, player, 'exile', [
      ...readPlayerZoneCards(nextState, playerId as PlayerID, player, 'exile'),
      card,
    ]);
    exiled.push(card);
    log.push(`${playerId} exiled ${card?.name || chosen.id}`);
  }
  return applied(nextState, log, { lastExiledCards: exiled, lastMovedCards: exiled });
}

function tryApplyGontiExile(
  state: GameState,
  step: OracleEffectStep,
  ctx: OracleIRExecutionContext,
): LaterFollowNextStepResult | undefined {
  if (step.kind !== 'exile') return undefined;
  if (!/^the top card of that opponent's library face down$/i.test(String((step.target as any)?.text || ''))
    && !/^exiles it face down$/i.test(rawOf(step))) {
    return undefined;
  }
  const opponentId = String((ctx as any).targetPlayerId || (ctx as any).selectorContext?.targetPlayerId || 'p2');
  const result = moveTopCardFromLibrary(state, opponentId as PlayerID, 'exile', undefined, undefined, true);
  if (result.kind !== 'applied') return { applied: false, message: 'Gonti exile failed', reason: 'failed_to_apply' };
  return applied(result.state, result.log || [], { lastExiledCards: result.movedCards, lastMovedCards: result.movedCards });
}

function tryApplyLeftoverDrawLifeDiscard(
  state: GameState,
  step: OracleEffectStep,
  ctx: OracleIRExecutionContext,
): LaterFollowNextStepResult | undefined {
  const raw = rawOf(step);
  if (step.kind === 'draw' && /^each player who does draws seven cards$/i.test(raw)) {
    const moved = Array.isArray((ctx as any).lastMovedCards) ? (ctx as any).lastMovedCards : [];
    const ids = new Set(moved.map((card: any) => String(card?.ownerId || card?.owner || '')).filter(Boolean));
    const players = resolvePlayers(state, { kind: 'each_player' }, ctx).filter((id) => ids.size === 0 || ids.has(String(id)));
    const result = applyDrawStep(state, {
      ...(step as object),
      who: { kind: 'you' },
    } as Extract<OracleEffectStep, { kind: 'draw' }>, { ...ctx, controllerId: players[0] || ctx.controllerId });
    // Fall through to per-player draws below if multi.
    if (players.length <= 1 && result.applied) return applied(result.state, result.log || []);
    let nextState = state;
    const log: string[] = [];
    for (const playerId of players) {
      const drawn = applyDrawStep(nextState, {
        kind: 'draw',
        who: { kind: 'you' },
        amount: { kind: 'number', value: 7 },
        raw: 'draw seven cards',
      } as Extract<OracleEffectStep, { kind: 'draw' }>, { ...ctx, controllerId: playerId });
      if (drawn.applied) {
        nextState = drawn.state;
        log.push(...(drawn.log || []));
      }
    }
    return applied(nextState, log);
  }
  if (step.kind === 'lose_life' && (/^each opponent who can't loses half their life, rounded up$/i.test(raw)
    || /^each player who doesn't loses 3 life$/i.test(raw)
    || /^each player with the highest number loses that much life$/i.test(raw)
    || /^defending player loses [24] life$/i.test(raw))) {
    const result = applyLoseLifeStep(state, step as Extract<OracleEffectStep, { kind: 'lose_life' }>, ctx, String(ctx.controllerId || 'p1') as PlayerID, {});
    if (!result.applied) return undefined;
    return applied(result.state, result.log || []);
  }
  return undefined;
}

function tryApplyLeftoverSacrifice(
  state: GameState,
  step: OracleEffectStep,
  ctx: OracleIRExecutionContext,
): LaterFollowNextStepResult | undefined {
  if (step.kind !== 'sacrifice') return undefined;
  const raw = rawOf(step);
  if (!/each player who controls the most lands|each player who tapped a land|each player whose coin comes up tails|each opponent who lost life this turn/i.test(raw)) {
    return undefined;
  }
  const result = applySacrificeStep(state, step as Extract<OracleEffectStep, { kind: 'sacrifice' }>, ctx);
  if (!result.applied) return undefined;
  return applied(result.state, result.log || [], { lastSacrificedPermanents: (result as any).lastSacrificedPermanents });
}

function tryApplyTurtlesSearch(
  state: GameState,
  step: OracleEffectStep,
  ctx: OracleIRExecutionContext,
): LaterFollowNextStepResult | undefined {
  if (step.kind !== 'search_library') return undefined;
  if (!/exactly four legendary creature cards you own with different names/i.test(rawOf(step))) return undefined;
  const playerId = String(ctx.controllerId || 'p1') as PlayerID;
  const player = (state.players || []).find((entry) => String(entry?.id || '') === playerId) as any;
  const library = readPlayerZoneCards(state, playerId, player, 'library');
  const chosen: any[] = [];
  const names = new Set<string>();
  for (const card of library) {
    if (!/\blegendary\b/i.test(typeLineOf(card)) || !/\bcreature\b/i.test(typeLineOf(card))) continue;
    const name = String(card?.name || '').toLowerCase();
    if (!name || names.has(name)) continue;
    names.add(name);
    chosen.push(card);
    if (chosen.length === 4) break;
  }
  const chosenIds = new Set(chosen.map(cardId));
  const nextLibrary = library.filter((card) => !chosenIds.has(cardId(card)));
  writePlayerZoneCards(state, playerId, player, 'library', nextLibrary);
  writePlayerZoneCards(state, playerId, player, 'hand', [
    ...readPlayerZoneCards(state, playerId, player, 'hand'),
    ...chosen,
  ]);
  return applied(state, [`Searched ${chosen.length} legendary creature card(s)`], { lastMovedCards: chosen });
}

function tryApplyIncubateOrAmassToken(
  state: GameState,
  step: OracleEffectStep,
  ctx: OracleIRExecutionContext,
): LaterFollowNextStepResult | undefined {
  if (step.kind !== 'create_token') return undefined;
  const raw = rawOf(step);
  if (!/^its controller incubates x, where x is its mana value$/i.test(raw)
    && !/^if they don't control an army creature, create a 0\/0 black goblin army creature token$/i.test(raw)) {
    return undefined;
  }
  const who = String((ctx as any).targetPlayerId || ctx.controllerId || 'p1');
  const tokenName = /incubates/i.test(raw) ? 'Incubator' : 'Goblin Army';
  const xValue = /incubates/i.test(raw)
    ? manaValueOf((ctx as any).lastExiledCards?.[0] || {})
    : 0;
  const token = {
    id: `tok_${tokenName}_${Date.now()}_${Math.random().toString(16).slice(2)}`,
    controller: who,
    owner: who,
    card: {
      name: tokenName,
      type_line: /incubator/i.test(tokenName) ? 'Token Artifact — Incubator' : 'Token Creature — Goblin Army',
      power: '0',
      toughness: '0',
    },
    power: 0,
    toughness: 0,
    counters: /incubator/i.test(tokenName) ? { '+1/+1': xValue } : {},
  };
  return applied({
    ...(state as any),
    battlefield: [...((state.battlefield || []) as any[]), token],
  } as GameState, [`Created ${tokenName}`], { createdTokenIds: [token.id] });
}

function tryApplyVraskaPoison(
  state: GameState,
  step: OracleEffectStep,
  ctx: OracleIRExecutionContext,
): LaterFollowNextStepResult | undefined {
  if (step.kind !== 'add_player_counter') return undefined;
  if (!/^if target player has fewer than nine poison counters/i.test(rawOf(step))) return undefined;
  const playerId = String((ctx as any).targetPlayerId || (ctx as any).selectorContext?.targetPlayerId || 'p2');
  const players = (state.players || []).map((player: any) => {
    if (String(player?.id || '') !== playerId) return player;
    const current = Number(player?.poisonCounters ?? player?.poison ?? 0) || 0;
    if (current >= 9) return player;
    return { ...player, poisonCounters: 9, poison: 9 };
  });
  return applied({ ...(state as any), players } as GameState, [`${playerId} poison counters set toward 9`]);
}

function tryApplyLuckRoll(
  state: GameState,
  step: OracleEffectStep,
  ctx: OracleIRExecutionContext,
): LaterFollowNextStepResult | undefined {
  if (step.kind !== 'roll_die') return undefined;
  if (!/^roll x six-sided dice, where x is the number of bobbleheads you control$/i.test(rawOf(step))) return undefined;
  const count = ((state.battlefield || []) as any[]).filter((perm) =>
    String(perm?.controller || '') === String(ctx.controllerId || '')
    && /bobblehead/i.test(String(perm?.card?.name || perm?.name || '')),
  ).length;
  const rolls = Array.from({ length: count }, () => 1 + Math.floor(Math.random() * 6));
  (ctx as any).lastDieRolls = rolls;
  return applied(state, [`Rolled ${rolls.join(', ') || 'no dice'}`]);
}

export function tryApplyLaterFollowNextResidualStep(
  state: GameState,
  step: OracleEffectStep,
  ctx: OracleIRExecutionContext,
): LaterFollowNextStepResult | undefined {
  return tryApplyOverTheTop(state, step, ctx)
    ?? tryApplyExploreXTimes(state, step, ctx)
    ?? tryApplyInsteadDamage(state, step, ctx)
    ?? tryApplyInvestigateRevealed(state, step, ctx)
    ?? tryApplyExtraTurns(state, step, ctx)
    ?? tryApplyModifyPtRiders(state, step, ctx)
    ?? tryApplyGreatestExile(state, step, ctx)
    ?? tryApplyGontiExile(state, step, ctx)
    ?? tryApplyLeftoverDrawLifeDiscard(state, step, ctx)
    ?? tryApplyLeftoverSacrifice(state, step, ctx)
    ?? tryApplyTurtlesSearch(state, step, ctx)
    ?? tryApplyIncubateOrAmassToken(state, step, ctx)
    ?? tryApplyVraskaPoison(state, step, ctx)
    ?? tryApplyLuckRoll(state, step, ctx);
}
