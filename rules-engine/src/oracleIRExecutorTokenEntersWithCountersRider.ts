// Resolves a "the token enters with half that many / that many / N <kind> counters" rider that
// oracleIRParserTokenEntersWithCounters.ts attached to a token-creating step.
// "That many" counts that kind of counter on the source, using its last-known state when it has left the
// battlefield (CR 608.2h; Ochre Jelly: "if it had two or more +1/+1 counters on it ... half that many").
// Origin parents: oracleIRExecutorBattlefieldDelayedTriggerSteps.ts (schedule time) and
// oracleIRExecutorMainLoopMillPtTokenSteps.ts ('create_token'). Public entries: delayedEffectWithTokenCounterRider,
// withResolvedTokenCounterRider.

import type { GameState } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import type { TokenEntersWithCountersRider } from './oracleIRParserTokenEntersWithCounters';

function riderOf(step: OracleEffectStep): TokenEntersWithCountersRider | null {
  const rider = (step as any)?.tokenEntersWithCountersRider;
  return rider && typeof rider === 'object' && rider.counter ? rider as TokenEntersWithCountersRider : null;
}

function sourceCounterCount(state: GameState, ctx: OracleIRExecutionContext, counter: string): number | null {
  const sourceId = String(ctx.sourceId || '').trim();
  const live = sourceId ? ((state as any).battlefield || []).find((perm: any) => String(perm?.id || '') === sourceId) : null;
  const known = live || (ctx as any).sourceLastKnownPermanent;
  if (!known || typeof known !== 'object') return null;
  const value = Number((known as any).counters?.[counter] ?? 0);
  return Number.isFinite(value) ? value : null;
}

export function resolveTokenCounterRiderAmount(
  rider: TokenEntersWithCountersRider,
  state: GameState,
  ctx: OracleIRExecutionContext,
): number | null {
  if (rider.amount) return rider.amount;
  const base = sourceCounterCount(state, ctx, rider.counter);
  if (base === null) return null;
  const scaled = base * Number(rider.thatManyFactor ?? 1);
  return Math.max(0, rider.round === 'up' ? Math.ceil(scaled) : Math.floor(scaled));
}

/** The delayed trigger's effect text, with the rider resolved now into a fixed count. */
export function delayedEffectWithTokenCounterRider(
  step: Extract<OracleEffectStep, { kind: 'schedule_delayed_trigger' }>,
  state: GameState,
  ctx: OracleIRExecutionContext,
): string {
  const effect = String(step.effect || '');
  const rider = riderOf(step);
  if (!rider) return effect;
  const amount = resolveTokenCounterRiderAmount(rider, state, ctx);
  if (!amount || amount <= 0) return effect;
  const noun = amount === 1 ? 'counter' : 'counters';
  return effect.replace(/[.\s]+$/, '') + '. The token enters with ' + amount + ' ' + rider.counter + ' ' + noun + ' on it';
}

/** create_token with a "that many" rider: the count becomes withCounters for this execution. */
export function withResolvedTokenCounterRider<T extends OracleEffectStep>(step: T, state: GameState, ctx: OracleIRExecutionContext): T {
  const rider = step.kind === 'create_token' ? riderOf(step) : null;
  if (!rider) return step;
  const amount = resolveTokenCounterRiderAmount(rider, state, ctx);
  if (!amount || amount <= 0) return step;
  const withCounters = { ...((step as any).withCounters || {}) } as Record<string, number>;
  withCounters[rider.counter] = (withCounters[rider.counter] || 0) + amount;
  return { ...(step as any), withCounters } as T;
}
