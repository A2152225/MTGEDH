/**
 * server/src/state/modules/unlessActionCostPayment.ts
 *
 * Applies a "sacrifice it unless you <action cost>" / "you may <action cost>. If you don't, <effect>" outcome
 * (see rules-engine oracleIRExecutorUnlessActionCost.ts): pay the cost with the chosen objects (return to hand,
 * sacrifice, discard, tap, exile, return from graveyard), or run the decline effect (sacrifice the source, or
 * the persisted "if you don't" steps through the Oracle IR resume path). Shared by the live OPTION_CHOICE
 * handler and replay of the persisted 'unlessActionCostResolve' event.
 *
 * Discards follow the live discard path: a madness card is exiled (the handler offers the madness cast),
 * other cards enter the graveyard with replacements and graveyard-entry triggers, and the turn's discard
 * flags are set. The handler queues "whenever you discard" triggers from the returned cards.
 *
 * Public entry symbols: performUnlessActionCost, resolveUnlessActionCostOutcome, UnlessActionCostOutcome.
 * Replay: apply-event-handlers/applyEventUnlessActionCostEvents.ts.
 */

import type { GameContext } from '../context.js';
import type { UnlessActionCost } from '../../../../rules-engine/src/oracleIRExecutorUnlessActionCost.js';
import type { OracleEffectStep } from '../../../../rules-engine/src/oracleIR.js';
import { parseMadnessOffer } from '../../socket/madnessCastOffer.js';
import { applyDeferredGraveyardEntryTriggers, pushCardToPlayerGraveyardWithReplacements } from './graveyardEntryUtils.js';
import { resumeOracleIRRemainingStepsFromResolution } from './oracleIrServerZoneSync-handlers/oracleIrServerResumeAndChoiceApply.js';
import { sacrificePermanent } from './upkeep-triggers.js';
import { movePermanentToHand } from './zones-handlers/zonesMovePermanentToHand.js';
import { movePermanentToExile } from './counters_tokens-handlers/countersTokensMoveToExile.js';

export interface UnlessActionCostOutcome {
  readonly used: string[];
  /** Cards discarded to pay the cost (for "whenever you discard" triggers). */
  readonly discarded: any[];
  /** Discarded madness cards now in exile (for the madness cast offer). */
  readonly madnessExiled: any[];
}

function playerZones(ctx: GameContext, playerId: string): any {
  const state = ctx.state as any;
  state.zones = state.zones || {};
  const zones = (state.zones[playerId] = state.zones[playerId] || {});
  for (const key of ['hand', 'graveyard', 'exile']) zones[key] = Array.isArray(zones[key]) ? zones[key] : [];
  return zones;
}

function syncCounts(zones: any): void {
  zones.handCount = zones.hand.length;
  zones.graveyardCount = zones.graveyard.length;
  zones.exileCount = zones.exile.length;
}

function moveCardBetweenZones(ctx: GameContext, playerId: string, from: 'hand' | 'graveyard', to: 'hand' | 'graveyard' | 'exile', cardId: string): boolean {
  const zones = playerZones(ctx, playerId);
  const idx = (zones[from] as any[]).findIndex((card) => String(card?.id || '') === cardId);
  if (idx < 0) return false;
  const [card] = (zones[from] as any[]).splice(idx, 1);
  (zones[to] as any[]).push({ ...card, zone: to });
  syncCounts(zones);
  return true;
}

function discardFromHand(ctx: GameContext, playerId: string, ids: readonly string[], out: { used: string[]; discarded: any[]; madnessExiled: any[] }): void {
  const state = ctx.state as any;
  const zones = playerZones(ctx, playerId);
  const turn = Number(state.turnNumber ?? state.turn ?? 0) || 0;
  const extra = { discardedByPlayerId: playerId, discardedOnTurn: turn };
  const deferred: Array<{ card: any; ownerId: string; sourceZone: string }> = [];
  for (const id of ids) {
    const idx = (zones.hand as any[]).findIndex((card) => String(card?.id || '') === id);
    if (idx < 0) continue;
    const [card] = (zones.hand as any[]).splice(idx, 1);
    out.used.push(id);
    out.discarded.push(card);
    if (parseMadnessOffer(String(card?.oracle_text || ''))) {
      const exiled = { ...card, ...extra, zone: 'exile' };
      zones.exile.push(exiled);
      out.madnessExiled.push(exiled);
      continue;
    }
    if (pushCardToPlayerGraveyardWithReplacements(ctx, playerId, card, zones.graveyard, { deferGraveyardTriggers: true, extraFields: extra })) {
      deferred.push({ card: zones.graveyard[zones.graveyard.length - 1], ownerId: playerId, sourceZone: 'hand' });
    }
  }
  if (!(ctx as any).isReplaying) applyDeferredGraveyardEntryTriggers(ctx, deferred);
  syncCounts(zones);
  if (out.discarded.length > 0) {
    state.discardedCardThisTurn = state.discardedCardThisTurn || {};
    state.discardedCardThisTurn[playerId] = true;
    state.anyPlayerDiscardedCardThisTurn = true;
  }
}

/** Pay the cost with the given object ids. */
export function performUnlessActionCost(ctx: GameContext, playerId: string, cost: UnlessActionCost, ids: readonly string[]): UnlessActionCostOutcome {
  const out = { used: [] as string[], discarded: [] as any[], madnessExiled: [] as any[] };
  const state = ctx.state as any;
  const cleanIds = ids.map((id) => String(id || '').trim()).filter(Boolean);
  if (cost.zone === 'hand' && cost.verb === 'discard') {
    discardFromHand(ctx, playerId, cleanIds, out);
    return out;
  }
  for (const id of cleanIds) {
    let ok = false;
    if (cost.zone === 'battlefield') {
      const perm = ((state.battlefield || []) as any[]).find((p) => String(p?.id || '') === id);
      if (!perm) continue;
      if (cost.verb === 'return') ok = movePermanentToHand(ctx, id);
      else if (cost.verb === 'sacrifice') ok = Boolean(sacrificePermanent(ctx, id, playerId));
      else if (cost.verb === 'tap') { perm.tapped = true; ok = true; }
      else if (cost.verb === 'exile') { movePermanentToExile(ctx, id); ok = true; }
    } else if (cost.zone === 'graveyard') {
      ok = moveCardBetweenZones(ctx, playerId, 'graveyard', cost.verb === 'exile' ? 'exile' : 'hand', id);
    }
    if (ok) out.used.push(id);
  }
  return out;
}

function parseDeclineSteps(raw: unknown): OracleEffectStep[] {
  try {
    const parsed = JSON.parse(String(raw || '[]'));
    return Array.isArray(parsed) ? parsed as OracleEffectStep[] : [];
  } catch {
    return [];
  }
}

/** Apply the outcome: pay with ids, or run the decline effect (persisted steps, else sacrifice the source). */
export function resolveUnlessActionCostOutcome(
  ctx: GameContext,
  args: {
    playerId: string;
    permanentId: string;
    cost: UnlessActionCost;
    paid: boolean;
    ids: readonly string[];
    declineStepsJson?: string;
    sourceName?: string;
  },
): UnlessActionCostOutcome {
  if (args.paid) return performUnlessActionCost(ctx, args.playerId, args.cost, args.ids);
  const declineSteps = parseDeclineSteps(args.declineStepsJson);
  if (declineSteps.length > 0) {
    resumeOracleIRRemainingStepsFromResolution(ctx, {
      controller: args.playerId as any,
      sourceId: args.permanentId || undefined,
      sourceName: args.sourceName,
      steps: declineSteps,
    });
  } else {
    sacrificePermanent(ctx, args.permanentId, args.playerId);
  }
  return { used: [], discarded: [], madnessExiled: [] };
}
