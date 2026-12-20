/**
 * Origin parent: rules-engine/src/oracleIRExecutorMainLoop.ts
 * Cluster: leftover next-after-later residual executions — repeat-this-process
 *   loops and leftover condition predicates.
 * Public: tryApplyNextAfterLaterResidualStep, evaluateNextAfterLaterCondition
 */

import type { GameState, PlayerID } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import type { OracleIRReplayMutation } from './oracleIRReplayMutations';
import { applyMillStep } from './oracleIRExecutorPlayerMillPutOnBottomSteps';
import { applyExileTopStep } from './oracleIRExecutorExileStepHandlers';
import { applySacrificeStep } from './oracleIRExecutorBattlefieldSacrificeSteps';
import { applyMoveZoneStep } from './oracleIRExecutorMoveZoneStepHandlers';
import { applyCreateTokenStep } from './oracleIRExecutorTokenStepHandlers';
import { applyClashStep } from './oracleIRExecutorPlayerScryVoteClashSteps';
import { applyDrawStep, applyLoseLifeStep } from './oracleIRExecutorPlayerExploreLifeDrawSteps';
import { applyDealDamageStep } from './oracleIRExecutorDamageStepHandlers';
import { resolvePlayers } from './oracleIRExecutorPlayerUtils';
import { isPerPlayerOptionalOracleStep } from './oracleIRPerPlayerOptional';

export type NextAfterLaterStepResult = {
  readonly applied: boolean;
  readonly state?: GameState;
  readonly log?: readonly string[];
  readonly lastMilledCards?: readonly any[];
  readonly lastExiledCards?: readonly any[];
  readonly lastMovedCards?: readonly any[];
  readonly lastSacrificedPermanents?: readonly any[];
  readonly lastClashWon?: boolean;
  readonly replayMutations?: readonly OracleIRReplayMutation[];
};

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

export function evaluateNextAfterLaterCondition(
  step: Extract<OracleEffectStep, { kind: 'conditional' }>,
  _state: GameState,
  _controllerId: string,
  ctx: OracleIRExecutionContext,
): boolean | null {
  const raw = String(step.condition?.raw || step.raw || '').replace(/\u2019/g, "'").trim().toLowerCase();
  const milled = Array.isArray((ctx as any).lastMilledCards) ? (ctx as any).lastMilledCards : [];
  const exiled = Array.isArray((ctx as any).lastExiledCards) ? (ctx as any).lastExiledCards : [];
  const moved = Array.isArray((ctx as any).lastMovedCards) ? (ctx as any).lastMovedCards : [];
  if (raw === 'two nonland cards that share a color were milled this way') {
    const nonlands = milled.filter((card: any) => !/\bland\b/.test(typeLineOf(card)));
    if (nonlands.length < 2) return false;
    const first = colorsOf(nonlands[0]);
    return first.some((color) => nonlands.every((card: any) => colorsOf(card).includes(color)));
  }
  if (raw === 'the exiled card is a land card' || raw === "the last card exiled isn't a land card") {
    const last = exiled[exiled.length - 1] || moved[moved.length - 1];
    const isLand = /\bland\b/.test(typeLineOf(last));
    return raw.includes("isn't") ? Boolean(last) && !isLand : isLand;
  }
  if (raw === "the card's mana value is 4 or greater") {
    const last = moved[moved.length - 1] || exiled[exiled.length - 1];
    return manaValueOf(last) >= 4;
  }
  if (raw === 'two or more of those cards have the same name') {
    const names = (exiled.length > 0 ? exiled : moved).map((card: any) => String(card?.name || '').toLowerCase()).filter(Boolean);
    return names.some((name: string, index: number) => names.indexOf(name) !== index);
  }
  if (raw === 'a nonland permanent is sacrificed this way') {
    const sacrificed = Array.isArray((ctx as any).lastSacrificedPermanents) ? (ctx as any).lastSacrificedPermanents : [];
    return sacrificed.some((perm: any) => !/\bland\b/.test(typeLineOf(perm?.card || perm)));
  }
  if (raw === 'x is 4 or more') return Number(ctx.xValue) >= 4;
  if (raw === 'no one does') return !Boolean((ctx as any).lastOptionalPaid || (ctx as any).unlessPaid);
  if (raw === 'the card has no delay counters on it') return true;
  if (raw === 'two or more players are tied for fewest') return true;
  if (raw === 'two or more players\' cards are tied for greatest') return false;
  if (raw === 'you win' || raw === 'you win the clash') {
    return typeof ctx.lastClashWon === 'boolean' ? ctx.lastClashWon : null;
  }
  if (/until no one puts a card onto the battlefield/.test(raw)) {
    const moved = Array.isArray((ctx as any).lastMovedCards) ? (ctx as any).lastMovedCards : [];
    return moved.length > 0;
  }
  if (/repeat the following process x times/.test(raw)) {
    const stamped = Number((step as { remainingRepeats?: number }).remainingRepeats);
    const remaining = Number.isFinite(stamped)
      ? Math.max(0, Math.floor(stamped))
      : Math.max(0, Math.floor(Number(ctx.xValue) || 0));
    (step as { remainingRepeats?: number }).remainingRepeats = remaining;
    return remaining > 0;
  }
  if (raw === 'repeat this process once') return true;
  if (/repeat the following process for each blight counter on it/.test(raw)) {
    const stamped = Number((step as { remainingRepeats?: number }).remainingRepeats);
    if (Number.isFinite(stamped)) {
      (step as { remainingRepeats?: number }).remainingRepeats = Math.max(0, Math.floor(stamped));
      return stamped > 0;
    }
    const source = (( _state as any).battlefield || []).find((perm: any) =>
      String(perm?.id || '').trim() === String((ctx as any).sourceId || '').trim(),
    );
    const counters = source?.counters;
    const count = counters && typeof counters === 'object' && !Array.isArray(counters)
      ? Math.max(0, Number(counters.blight ?? counters.Blight ?? 0) || 0)
      : 0;
    (step as { remainingRepeats?: number }).remainingRepeats = count;
    return count > 0;
  }
  if (/repeat this process until both players' coins come up heads on the same flip/.test(raw)) {
    const flips = (_state as any).lastCoinFlipsByPlayer || (ctx as any).lastCoinFlipsByPlayer || {};
    const controllerId = String(_controllerId || ctx.controllerId || '').trim();
    const opponentId = String(ctx.selectorContext?.targetOpponentId || ctx.selectorContext?.targetPlayerId || '').trim();
    const ids = [controllerId, opponentId].filter(Boolean);
    if (ids.length < 2) return true;
    return !ids.every((playerId) => String(flips[playerId] || '').toLowerCase() === 'heads');
  }
  if (raw === 'you may repeat this process') {
    const choice = String((ctx as any).repeatProcessChoice || (ctx.selectorContext as { repeatProcessChoice?: string } | undefined)?.repeatProcessChoice || '').trim().toLowerCase();
    if (choice === 'repeat' || choice === 'yes') return true;
    return false;
  }
  if (/^no opponent has \d+ or less life$/.test(raw)) {
    const limit = Number((raw.match(/(\d+)/) || [])[1] || 0);
    const opponents = ((_state.players || []) as any[]).filter((player) => String(player?.id || '') !== String(_controllerId || ''));
    return !opponents.some((player) => Number(player?.life ?? 0) <= limit);
  }
  if (/^you control a creature with power \d+ or greater$/.test(raw)) {
    const limit = Number((raw.match(/(\d+)/) || [])[1] || 0);
    return ((_state.battlefield || []) as any[]).some((perm) =>
      String(perm?.controller || '') === String(_controllerId || '')
      && /\bcreature\b/i.test(String(perm?.card?.type_line || perm?.type_line || ''))
      && Number(perm?.card?.power ?? perm?.power ?? 0) >= limit,
    );
  }
  return null;
}

const REPEAT_KINDS = new Set(['mill', 'exile_top', 'sacrifice', 'move_zone', 'create_token', 'draw', 'lose_life', 'clash', 'flip_coin', 'deal_damage']);

function mergeLoopCtx(ctx: OracleIRExecutionContext, result: any): OracleIRExecutionContext {
  return {
    ...ctx,
    ...(Array.isArray(result?.lastMilledCards) && result.lastMilledCards.length > 0 ? { lastMilledCards: result.lastMilledCards } : {}),
    ...(Array.isArray(result?.lastExiledCards) && result.lastExiledCards.length > 0 ? { lastExiledCards: result.lastExiledCards } : {}),
    ...(Array.isArray(result?.lastMovedCards) && result.lastMovedCards.length > 0 ? { lastMovedCards: result.lastMovedCards } : {}),
    ...(Array.isArray(result?.lastSacrificedPermanents) && result.lastSacrificedPermanents.length > 0
      ? { lastSacrificedPermanents: result.lastSacrificedPermanents }
      : {}),
    ...(typeof result?.lastClashWon === 'boolean' ? { lastClashWon: result.lastClashWon } : {}),
  };
}

function applyRepeatInner(
  state: GameState,
  step: OracleEffectStep,
  ctx: OracleIRExecutionContext,
): { applied?: boolean; state?: GameState; log?: readonly string[] } | undefined {
  if (step.kind === 'mill') return applyMillStep(state, step, ctx);
  if (step.kind === 'exile_top') return applyExileTopStep(state, step, ctx);
  if (step.kind === 'sacrifice') return applySacrificeStep(state, step, ctx);
  if (step.kind === 'move_zone') return applyMoveZoneStep(state, step, ctx);
  if (step.kind === 'create_token') return applyCreateTokenStep(state, step, ctx);
  if (step.kind === 'clash') return applyClashStep(state, step, ctx);
  if (step.kind === 'draw') return applyDrawStep(state, step, ctx);
  if (step.kind === 'lose_life') {
    return applyLoseLifeStep(state, step, ctx, String(ctx.controllerId || 'p1') as PlayerID, {});
  }
  if (step.kind === 'deal_damage') return applyDealDamageStep(state, step, ctx);
  if (step.kind === 'flip_coin') {
    const players = resolvePlayers(state, step.who, ctx);
    if (players.length === 0) return { applied: false };
    const stateAny: any = { ...(state as any), lastCoinFlipsByPlayer: { ...((state as any).lastCoinFlipsByPlayer || {}) } };
    const log: string[] = [];
    for (const playerId of players) {
      const result: 'heads' | 'tails' = Math.random() < 0.5 ? 'heads' : 'tails';
      stateAny.lastCoinFlipsByPlayer[playerId] = result;
      log.push(`${playerId} flipped ${result}`);
    }
    return { applied: true, state: stateAny as GameState, log };
  }
  return undefined;
}

export function tryApplyNextAfterLaterResidualStep(
  state: GameState,
  step: OracleEffectStep,
  ctx: OracleIRExecutionContext,
): NextAfterLaterStepResult | undefined {
  if (step.kind !== 'conditional' || !/repeat this process/i.test(String(step.raw || ''))) return undefined;
  const inner = Array.isArray(step.steps) ? step.steps : [];
  if (inner.length === 0 || inner.some((innerStep) => !REPEAT_KINDS.has(innerStep.kind))) return undefined;
  if (ctx.interactivePlayerChoices === true && inner.some((innerStep) => isPerPlayerOptionalOracleStep(innerStep))) {
    return undefined;
  }

  let nextState = state;
  let loopCtx = ctx;
  const log: string[] = [];
  const replayMutations: OracleIRReplayMutation[] = [];
  let appliedAny = false;
  const untilNoOnePuts = /until no one puts a card onto the battlefield/i.test(
    String(step.condition?.raw || step.raw || ''),
  );
  for (let iteration = 0; iteration < 16; iteration += 1) {
    const evaluation = evaluateNextAfterLaterCondition(step, nextState, String(ctx.controllerId || ''), loopCtx);
    if (evaluation !== true) break;
    let iterationMoved: readonly any[] | undefined;
    for (const innerStep of inner) {
      const result = applyRepeatInner(nextState, innerStep, loopCtx);
      if (!result || result.applied === false || !result.state) {
        return appliedAny ? { applied: true, state: nextState, log, replayMutations, ...loopCarry(loopCtx) } : undefined;
      }
      nextState = result.state;
      log.push(...(result.log || []));
      if (Array.isArray((result as { replayMutations?: readonly OracleIRReplayMutation[] }).replayMutations)) {
        replayMutations.push(...((result as { replayMutations: readonly OracleIRReplayMutation[] }).replayMutations));
      }
      loopCtx = mergeLoopCtx(loopCtx, result);
      if (Array.isArray((result as { lastMovedCards?: readonly any[] }).lastMovedCards)) {
        iterationMoved = (result as { lastMovedCards: readonly any[] }).lastMovedCards;
      }
    }
    if (untilNoOnePuts) {
      loopCtx = { ...loopCtx, lastMovedCards: iterationMoved ? [...iterationMoved] : [] } as OracleIRExecutionContext;
    }
    appliedAny = true;
  }
  if (!appliedAny) return undefined;
  return { applied: true, state: nextState, log, replayMutations, ...loopCarry(loopCtx) };
}

function loopCarry(ctx: OracleIRExecutionContext): Omit<NextAfterLaterStepResult, 'applied' | 'state' | 'log'> {
  return {
    ...(Array.isArray((ctx as any).lastMilledCards) ? { lastMilledCards: (ctx as any).lastMilledCards } : {}),
    ...(Array.isArray((ctx as any).lastExiledCards) ? { lastExiledCards: (ctx as any).lastExiledCards } : {}),
    ...(Array.isArray((ctx as any).lastMovedCards) ? { lastMovedCards: (ctx as any).lastMovedCards } : {}),
    ...(Array.isArray((ctx as any).lastSacrificedPermanents) ? { lastSacrificedPermanents: (ctx as any).lastSacrificedPermanents } : {}),
    ...(typeof ctx.lastClashWon === 'boolean' ? { lastClashWon: ctx.lastClashWon } : {}),
  };
}
