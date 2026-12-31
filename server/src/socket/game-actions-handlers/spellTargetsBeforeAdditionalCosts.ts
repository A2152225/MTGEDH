/**
 * socket/game-actions-handlers/spellTargetsBeforeAdditionalCosts.ts
 *
 * CR 601.2c / 601.2h for spells with an additional cost and targets (Bone Splinters, Thud,
 * Lightning Axe, blight N, ...): targets are chosen and locked first, then the additional cost is paid, then mana.
 *
 * 1. First request: the additional-cost prompt is skipped and only the target steps are queued.
 *    The pending cast is marked additionalCostsAfterTargets.
 * 2. Targets locked (spellCastLockTargetsForAdditionalCosts.ts): the targets are stamped on the card
 *    (lockedSpellTargets) and the cast restarts. This time the additional-cost prompt is queued and
 *    no target step is. The cost choices exclude the locked targets, so Thud can't sacrifice the
 *    creature it targets.
 * 3. The cost is paid and the usual cast restart runs: the locked targets are re-validated, the
 *    lock is cleared, and the mana payment is queued with them. Inline costs (pay N life) and
 *    "no step needed" outcomes go straight to step 3.
 * Cancelling the cost step drops the lock and the pending cast; nothing has been paid by then.
 * Public entry symbols: readLockedSpellTargets, shouldChooseTargetsBeforeAdditionalCosts,
 * costExcludesSpellTargets, withoutLockedTargets, findSpellSourceCard, clearLockedSpellTargets, isTargetsFirstSpellCostStep,
 * finishCastWithLockedSpellTargets, rollbackTargetsFirstSpellCostStep.
 */

import type { Server, Socket } from "socket.io";
import { ResolutionQueueManager, ResolutionStepType } from "../../state/resolution/index.js";
import { debug } from "../../utils/debug.js";
import { appendCastSpellContinuationEvent } from "../resolutionSyntheticCastSocketUtils.js";
import { maybeQueueDamageDivisionAfterSpellTargets } from "../resolution-handlers/queueDamageDivisionAfterSpellTargets.js";
import { queuePendingCastManaPaymentAfterTargets } from "../resolution-handlers/queuePendingCastManaPaymentAfterTargets.js";
import { isCancellableSpellCostStep, isSpellCastCostPromptStep, isTargetsFirstSpellCostStep } from "../resolution-handlers/persistPlayerInitiatedStepCancel.js";

export { isTargetsFirstSpellCostStep };

/** Additional costs paid through a cast restart (or inline) that can wait for the targets. */
const TARGETS_FIRST_COST_TYPES = new Set(['pay_life', 'discard', 'reveal', 'sacrifice', 'return', 'remove_counters', 'teamwork', 'blight', 'exile_graveyard', 'sacrifice_any_number']);

export function readLockedSpellTargets(card: any): string[] | null {
  const raw = card?.lockedSpellTargets;
  return Array.isArray(raw) && raw.length > 0 ? raw.map((id: any) => String(id)) : null;
}

export function shouldChooseTargetsBeforeAdditionalCosts(
  additionalCost: any,
  additionalCostPaid: boolean,
  lockedTargets: string[] | null,
): boolean {
  if (additionalCostPaid || lockedTargets) return false;
  const type = String(additionalCost?.type || '');
  if (!TARGETS_FIRST_COST_TYPES.has(type)) return false;
  return !(type === 'pay_life' && additionalCost?.payLifeIsX) && !(type === 'blight' && additionalCost?.blightIsX);
}

/**
 * CR 601.2h: a cost can be paid with an object the spell targets (Scapegoat can sacrifice one of the
 * creatures it returns; Thud that sacrifices its own target just fizzles, CR 608.2b). Only cost text
 * that says so ("a creature other than the target") keeps the spell's targets out.
 */
export function costExcludesSpellTargets(oracleText: unknown): boolean {
  return /\b(?:other than|that isn't|that is not|not) (?:the|that|its|this spell's|a) target\b/i.test(String(oracleText || ''));
}

/** Cost choices with the spell's locked targets left in, unless the card's text excludes them. */
export function withoutLockedTargets<T>(entries: T[], lockedTargets: string[] | null, oracleText?: unknown): T[] {
  if (!lockedTargets || !costExcludesSpellTargets(oracleText)) return entries;
  const locked = new Set(lockedTargets);
  return entries.filter((entry: any) => !locked.has(String(entry?.id ?? '')));
}

/** The card being cast, wherever it is being cast from. */
export function findSpellSourceCard(game: any, playerId: string, cardId: string, fromZone?: string): any {
  const zones = game?.state?.zones?.[playerId] || {};
  const library = typeof game?.libraries?.get === 'function' ? game.libraries.get(playerId) : undefined;
  const command = game?.state?.commandZone?.[playerId]?.commanderCards;
  const pools: Record<string, any> = {
    hand: zones.hand,
    exile: zones.exile,
    graveyard: zones.graveyard,
    library: Array.isArray(library) ? library : zones.library,
    command,
  };
  const order = [String(fromZone || 'hand'), 'hand', 'exile', 'graveyard', 'library', 'command'];
  for (const zone of order) {
    const list = pools[zone];
    if (!Array.isArray(list)) continue;
    const card = list.find((entry: any) => entry && String(entry.id) === String(cardId));
    if (card) return card;
  }
  return undefined;
}

/** Drops the target lock and the or-pay choice (live and for replay); an or-pay {N} tax stays until the cast commits. */
export function clearLockedSpellTargets(game: any, gameId: string, playerId: string, cardId: string, fromZone?: string): void {
  const card = findSpellSourceCard(game, playerId, cardId, fromZone);
  if (!card) return;
  const cardUpdates: Record<string, null> = {};
  for (const key of ['lockedSpellTargets', 'additionalCostOrPayChoice']) {
    if (card[key] === undefined) continue;
    delete card[key];
    cardUpdates[key] = null;
  }
  if (Object.keys(cardUpdates).length === 0) return;
  appendCastSpellContinuationEvent(gameId, game, { playerId, cardId, cardUpdates });
}

function stampCostSteps(gameId: string, costSteps: any[], lockedTargets: string[]): boolean {
  const queue = ResolutionQueueManager.getQueue(gameId);
  let stamped = false;
  for (const copy of costSteps) {
    if (!isSpellCastCostPromptStep(copy)) continue;
    const live: any = queue.steps.find((step: any) => String(step?.id) === String(copy.id));
    const fields = { lockedSpellTargets: lockedTargets.slice(), spellCostsAfterTargets: true };
    Object.assign(copy, fields);
    if (live) Object.assign(live, fields);
    stamped = true;
  }
  return stamped;
}

/**
 * The cast is running with locked targets. Queue the additional-cost step without a target step,
 * or (cost already paid / paid inline / nothing to choose) queue the mana payment with the locked targets.
 */
export function finishCastWithLockedSpellTargets(args: {
  io: Server;
  socket: Socket;
  game: any;
  gameId: string;
  playerId: string;
  cardId: string;
  cardName: string;
  effectId: string;
  oracleText: string;
  manaCost: string;
  imageUrl?: string;
  lockedTargets: string[];
  costSteps: any[];
}): void {
  const { io, socket, game, gameId, playerId, cardId, cardName, effectId, lockedTargets, costSteps } = args;
  const pendingCast = (game.state as any).pendingSpellCasts?.[effectId];
  if (!pendingCast) {
    if (costSteps.some((step: any) => step?.cancelledKickerReturnCost)) {
      clearLockedSpellTargets(game, gameId, playerId, cardId, 'hand');
      socket.emit('error', { code: 'CANNOT_PAY_COST', message: 'Cannot cast ' + cardName + ': nothing to return to hand.' });
    }
    return;
  }
  if (stampCostSteps(gameId, costSteps, lockedTargets)) {
    appendCastSpellContinuationEvent(gameId, game, {
      playerId,
      cardId,
      effectId,
      pendingSpellCast: { ...pendingCast },
      queuedResolutionSteps: costSteps,
    });
    debug(2, `[requestCastSpell] ${cardName}: targets locked (${lockedTargets.join(', ')}); paying additional cost next`);
    return;
  }
  // Additional cost done (or paid inline): re-check the locked targets, then pay mana.
  const fromZone = String(pendingCast.fromZone || 'hand');
  const sourceCard = findSpellSourceCard(game, playerId, cardId, fromZone);
  const orPayTax = sourceCard?.additionalCostPaid === true ? String(sourceCard?.additionalCostTax || '').trim() : '';
  if (orPayTax) pendingCast.additionalCostTax = orPayTax;
  clearLockedSpellTargets(game, gameId, playerId, cardId, fromZone);
  const legal = new Set((pendingCast.validTargetIds || []).map((id: any) => String(id)));
  const illegal = lockedTargets.filter((id) => !legal.has(id));
  if (illegal.length > 0) {
    delete (game.state as any).pendingSpellCasts[effectId];
    socket.emit('error', {
      code: 'INVALID_TARGETS',
      message: `Cannot cast ${cardName}: its chosen target${illegal.length > 1 ? 's are' : ' is'} no longer legal.`,
    });
    return;
  }
  pendingCast.targets = lockedTargets.slice();
  const spellCastContext = {
    cardId,
    cardName,
    manaCost: args.manaCost,
    rawManaCost: pendingCast.rawManaCost,
    playerId,
    faceIndex: pendingCast.faceIndex,
    effectId,
    oracleText: args.oracleText,
    imageUrl: args.imageUrl,
    forcedAlternateCostId: pendingCast.forcedAlternateCostId,
    castWithoutPayingManaCost: pendingCast.castWithoutPayingManaCost,
    xValue: pendingCast.xValue,
  };
  if (maybeQueueDamageDivisionAfterSpellTargets({ io, game, gameId, playerId, pendingCast, spellCastContext, finalTargets: lockedTargets })) return;
  queuePendingCastManaPaymentAfterTargets({ io, game, gameId, playerId, pendingCast, spellCastContext, finalTargets: lockedTargets });
}

/** Cancel side effect: the cost step was cancelled after the targets were locked. Nothing was paid. */
export function rollbackTargetsFirstSpellCostStep(io: Server, game: any, gameId: string, step: any, playerId: string): void {
  if (!isCancellableSpellCostStep(step)) return;
  const effectId = String(step?.sourceId || step?.effectId || '');
  const cardId = String(step?.cardId || step?.castSpellFromHandArgs?.cardId || '');
  const casterId = String(step?.playerId || playerId);
  const pending = (game.state as any)?.pendingSpellCasts;
  const fromZone = String(pending?.[effectId]?.fromZone || step?.castSpellFromHandArgs?.fromZone || 'hand');
  if (effectId && pending?.[effectId]) delete pending[effectId];
  if (cardId) clearLockedSpellTargets(game, gameId, casterId, cardId, fromZone);
  io.to(gameId).emit('chat', {
    id: `m_${Date.now()}`,
    gameId,
    from: 'system',
    message: `${String(step?.cardName || step?.sourceName || 'Spell')}: cast cancelled before paying its additional cost.`,
    ts: Date.now(),
  });
}
