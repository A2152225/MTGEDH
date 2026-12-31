/**
 * socket/game-actions-handlers/spellAdditionalCostOrPayChoice.ts
 *
 * Additional costs with a paid alternative: "As an additional cost to cast this spell, discard a
 * card or pay {5}" (Lightning Axe), "sacrifice a creature or pay 3 life", and the like. Once the
 * targets are locked (CR 601.2c), the caster chooses which way to pay with an OPTION_CHOICE:
 * - the printed cost: the cast restarts and asks for the discard / sacrifice as usual;
 * - pay {N}: the mana is added to the spell's total cost (pending cast additionalCostTax);
 * - pay N life: paid at once, recorded so a cancelled payment refunds it.
 * The choice is stamped on the card so a restart (or a replay) does not ask again.
 * Public entry symbols: queueAdditionalCostOrPayChoice, tryHandleSpellAdditionalCostOrPayChoice.
 */

import type { Server } from "socket.io";
import { ResolutionQueueManager, ResolutionStepType, type ResolutionStep, type ResolutionStepResponse } from "../../state/resolution/index.js";
import { debugWarn } from "../../utils/debug.js";
import { permanentMatchesAdditionalCostTypeFilter, typeLineMatchesAdditionalCostFilter } from "../additionalCostTypeFilter.js";
import { appendCastSpellContinuationEvent } from "../resolutionSyntheticCastSocketUtils.js";
import { broadcastGame, emitToPlayer } from "../util.js";
import { extractOptionChoiceSelectionId } from "../resolution-handlers/resolutionOptionChoiceSelectionIds.js";
import { restartSpellCastAfterAdditionalCost } from "../resolution-handlers/spellCastRestartAfterAdditionalCost.js";
import { findSpellSourceCard, withoutLockedTargets } from "./spellTargetsBeforeAdditionalCosts.js";
import { tryPayInlineCastAdditionalLifeCost } from "./payCastSpellAdditionalLifeCost.js";
import { ANY_NUMBER_SACRIFICE, queueAnyNumberSacrificeCost } from "./spellAnyNumberSacrificeCost.js";
import { queueKickerReturnCost } from "./nonManaKickerCastCost.js";

const PAY_COST_OPTION = 'pay_additional_cost';
const PAY_INSTEAD_OPTION = 'pay_instead';

function describePrintedCost(additionalCost: any): string {
  const amount = Math.max(1, Number(additionalCost?.amount || 1));
  const filter = String(additionalCost?.filter || '').trim();
  if (additionalCost?.type === 'discard') {
    return `Discard ${amount === 1 ? 'a' : amount} ${filter ? `${filter} ` : ''}card${amount === 1 ? '' : 's'}`;
  }
  if (additionalCost?.type === 'reveal') {
    return `Reveal ${amount === 1 ? 'a' : amount} ${filter ? `${filter} ` : ''}card${amount === 1 ? '' : 's'} from your hand`;
  }
  return `Sacrifice ${amount === 1 ? (/^[aeiou]/i.test(filter || 'permanent') ? 'an' : 'a') : amount} ${filter || 'permanent'}${amount === 1 ? '' : 's'}`;
}

function canPayPrintedCost(game: any, playerId: string, cardId: string, additionalCost: any, lockedTargets: string[] | null, oracleText?: unknown): boolean {
  const amount = Math.max(1, Number(additionalCost?.amount || 1));
  if (additionalCost?.type === 'discard') {
    const hand = Array.isArray(game.state?.zones?.[playerId]?.hand) ? game.state.zones[playerId].hand : [];
    return hand.filter((card: any) => card && String(card.id) !== String(cardId)
      && typeLineMatchesAdditionalCostFilter(card.type_line, additionalCost?.filter)).length >= amount;
  }
  if (additionalCost?.type === 'reveal') {
    const filter = String(additionalCost?.filter || '').toLowerCase();
    const hand = Array.isArray(game.state?.zones?.[playerId]?.hand) ? game.state.zones[playerId].hand : [];
    return hand.filter((card: any) => {
      if (!card || String(card.id) === String(cardId)) return false;
      if (!filter) return true;
      const name = String(card.name || '').toLowerCase();
      const typeLine = String(card.type_line || '').toLowerCase();
      return name.includes(filter) || typeLine.includes(filter);
    }).length >= amount;
  }
  const pool = (game.state?.battlefield || []).filter((p: any) =>
    p && String(p.controller || '') === String(playerId) && permanentMatchesAdditionalCostTypeFilter(p, additionalCost?.filter, game.state));
  return withoutLockedTargets(pool, lockedTargets, oracleText).length >= amount;
}

/** Queues the "printed cost or pay instead" choice; returns a copy of the step, or null when it does not apply. */
export function queueAdditionalCostOrPayChoice(args: {
  game: any;
  gameId: string;
  playerId: string;
  cardId: string;
  cardName: string;
  card: any;
  additionalCost: any;
  effectId: string;
  lockedTargets: string[] | null;
  sourceImage?: string;
}): any | null {
  const { game, gameId, playerId, cardId, cardName, card, additionalCost, effectId } = args;
  const type = String(additionalCost?.type || '');
  if (type === ANY_NUMBER_SACRIFICE) return queueAnyNumberSacrificeCost(args);
  if (type === 'return') {
    const pending = game.state?.pendingSpellCasts?.[effectId] || {};
    const step = queueKickerReturnCost({
      game, gameId, playerId, cardId, cardName, cardInHand: card, cardForCast: pending.card,
      effectId, additionalCost, selectedFaceIndex: pending.faceIndex, castSourceZone: pending.fromZone,
      chosenXValue: pending.xValue, options: { forcedAlternateCostId: pending.forcedAlternateCostId || 'kicker' },
      isFreeCast: pending.castWithoutPayingManaCost === true,
      bypassExilePermissionCheck: pending.bypassExilePermissionCheck,
      ignoreTimingRestrictions: pending.ignoreTimingRestrictions,
    });
    // No legal return: stop this cast without paying or casting the kicked spell.
    if (!step) return { cancelledKickerReturnCost: true };
    return { ...(step as any) };
  }
  if (type !== 'discard' && type !== 'sacrifice' && type !== 'reveal') return null;
  if (String(card?.additionalCostOrPayChoice || '') === 'cost') return null;
  const orPayMana = String(additionalCost?.orPayMana || '').trim();
  const orPayLife = Math.max(0, Math.floor(Number(additionalCost?.orPayLife || 0)));
  if (!orPayMana && orPayLife <= 0) return null;

  const printed = describePrintedCost(additionalCost);
  const payLabel = orPayMana ? `Pay ${orPayMana}` : `Pay ${orPayLife} life`;
  const options = [
    ...(canPayPrintedCost(game, playerId, cardId, additionalCost, args.lockedTargets, args.card?.oracle_text)
      ? [{ id: PAY_COST_OPTION, label: printed, description: `${printed} as the additional cost.` }]
      : []),
    { id: PAY_INSTEAD_OPTION, label: payLabel, description: `${payLabel} instead${orPayMana ? ' (added to the spell\'s mana cost)' : ''}.` },
  ];
  const step = ResolutionQueueManager.addStep(gameId, {
    type: ResolutionStepType.OPTION_CHOICE,
    playerId: playerId as any,
    description: `Additional cost for ${cardName}: ${printed.toLowerCase()} or ${payLabel.toLowerCase()}`,
    mandatory: true,
    sourceId: effectId,
    sourceName: cardName,
    sourceImage: args.sourceImage,
    cardId,
    cardName,
    options,
    minSelections: 1,
    maxSelections: 1,
    spellAdditionalCostOrPayChoice: true,
    spellAdditionalCostEffectId: effectId,
    additionalCostType: type,
    ...(orPayMana ? { orPayMana } : { orPayLife }),
  } as any);
  return { ...(step as any) };
}

/** OPTION_CHOICE response for queueAdditionalCostOrPayChoice. True when the step was this choice. */
export async function tryHandleSpellAdditionalCostOrPayChoice(
  io: Server,
  game: any,
  gameId: string,
  step: ResolutionStep,
  response: ResolutionStepResponse,
): Promise<boolean> {
  const stepData = step as any;
  if (stepData?.spellAdditionalCostOrPayChoice !== true) return false;
  const playerId = String(response.playerId);
  const choice = extractOptionChoiceSelectionId(response.selections);
  const effectId = String(stepData.spellAdditionalCostEffectId || stepData.sourceId || '');
  const pendingCast = (game.state as any)?.pendingSpellCasts?.[effectId];
  if (!pendingCast || (choice !== PAY_COST_OPTION && choice !== PAY_INSTEAD_OPTION)) {
    debugWarn(1, `[Resolution] additional cost or-pay choice: no pending cast for ${effectId} or unknown choice ${choice}`);
    return true;
  }
  const cardId = String(pendingCast.cardId || stepData.cardId || '');
  const cardName = String(pendingCast.cardName || stepData.cardName || 'Spell');
  const fromZone = String(pendingCast.fromZone || 'hand');
  const card = findSpellSourceCard(game, playerId, cardId, fromZone);
  if (!card) return true;

  const orPayMana = String(stepData.orPayMana || '').trim();
  const orPayLife = Math.max(0, Math.floor(Number(stepData.orPayLife || 0)));
  let updates: Record<string, unknown>;
  if (choice === PAY_COST_OPTION) {
    updates = { additionalCostOrPayChoice: 'cost' };
  } else if (orPayMana) {
    updates = { additionalCostOrPayChoice: 'pay', additionalCostPaid: true, additionalCostMethod: 'pay_mana', additionalCostTax: orPayMana };
  } else {
    const paid = tryPayInlineCastAdditionalLifeCost({
      io, game, gameId, playerId, cardId, cardName, amount: orPayLife, card, effectId,
      emitError: (payload) => emitToPlayer(io, playerId as any, 'error', payload),
    });
    if (!paid) {
      broadcastGame(io, game, gameId);
      return true;
    }
    updates = {
      additionalCostOrPayChoice: 'pay',
      additionalCostPaid: true,
      additionalCostMethod: 'pay_life',
      additionalCostRollback: card.additionalCostRollback,
    };
  }
  Object.assign(card, updates);
  appendCastSpellContinuationEvent(gameId, game, {
    playerId,
    cardId,
    resolvedStepId: String(stepData.id || ''),
    resolvedStepType: String(stepData.type || ''),
    cardUpdates: updates,
    ...(updates.additionalCostMethod === 'pay_life' ? { lifePaid: orPayLife } : {}),
  });
  delete (game.state as any).pendingSpellCasts[effectId];
  await restartSpellCastAfterAdditionalCost(io, gameId, playerId, cardId, fromZone, undefined, pendingCast);
  broadcastGame(io, game, gameId);
  return true;
}
