/**
 * socket/game-actions-handlers/castSpellFromHandMandatoryCostPrompts.ts
 *
 * castSpellFromHand mandatory additional costs: discard, sacrifice, kicker "return a creature",
 * pay life, and the Squad count. Split from gameActionsCastSpellFromHandAdditionalCosts.ts.
 * Public entry symbols: tryPromptCastSpellFromHandMandatoryCost.
 */
import { permanentMatchesAdditionalCostTypeFilter, typeLineMatchesAdditionalCostFilter } from '../additionalCostTypeFilter.js';
import type { GameContext } from "../../state/context.js";
import { canPlayerPayLife } from "../../state/modules/game-state-effects-handlers/gameStateEffectsLifeModifierOraclePatterns.js";
import { playersCannotPayLifeToCastOrActivateNonMana } from "../../state/modules/karnsSylexPayLifeRestriction.js";
import { getDeclarativeLeaveBattlefieldReplacementHint as getLeaveBattlefieldReplacementHint } from "../../state/modules/leaveBattlefieldReplacementHint.js";
import { ResolutionQueueManager, ResolutionStepType } from "../../state/resolution/index.js";
import { debug } from "../../utils/debug.js";
import { persistQueuedSpellCastStepContinuation } from "./gameActionsSpellCopyHeroicTriggers.js";
import { getAvailableMana } from "../../state/modules/mana-check.js";
import { paymentAlreadyResolvedPayLifeCost, queuePayLifeAdditionalCostPrompt } from "./gameActionsPayLifeAdditionalCostPrompt.js";
import type { AdditionalCost, CastSpellFromHandCostPromptContext } from "./castSpellFromHandAdditionalCostState.js";

/** Discard, sacrifice, kicker return, pay life or Squad. True when a prompt is queued or the cost cannot be paid. */
export function tryPromptCastSpellFromHandMandatoryCost(ctx: CastSpellFromHandCostPromptContext, additionalCost: AdditionalCost, additionalCostPaid: boolean, shouldSkipAllPrompts: boolean): boolean {
  const { socket, game, gameId, playerId, cardId, cardInHand, payment, xValue, alternateCostId, convokeTappedCreatures, zones } = ctx;
  const st = ctx.state;
  if (!shouldSkipAllPrompts && additionalCost && additionalCost.type !== 'behold_chosen_type' && !additionalCostPaid) {
    // Need to prompt for additional cost payment
    if (additionalCost.type === 'discard' && (!additionalCost.discardIsX || Number(xValue) > 0)) {
      const discardAmount = additionalCost.discardIsX
        ? Math.max(1, Math.floor(Number(xValue)))
        : additionalCost.amount;
      // Check if player has enough cards to discard
      const handCards = zones.hand.filter((c: any) => c.id !== cardId && typeLineMatchesAdditionalCostFilter(c.type_line, additionalCost.filter)); // Exclude the card being cast
      if (handCards.length < discardAmount) {
        socket.emit("error", {
          code: "CANNOT_PAY_COST",
          message: `Cannot cast ${cardInHand.name}: You need to discard ${discardAmount} ${additionalCost.filter ? `${additionalCost.filter} ` : ''}card(s) but only have ${handCards.length} other card(s) in hand.`,
        });
        return true;
      }
      
      const existing = ResolutionQueueManager
        .getStepsForPlayer(gameId, playerId as any)
        .find((s: any) => s?.type === ResolutionStepType.ADDITIONAL_COST_PAYMENT && String((s as any)?.sourceId || '') === String(cardId) && String((s as any)?.costType || '') === 'discard');

      if (!existing) {
        const discardCostStep = ResolutionQueueManager.addStep(gameId, {
          type: ResolutionStepType.ADDITIONAL_COST_PAYMENT,
          playerId: playerId as any,
          sourceId: cardId,
          sourceName: cardInHand.name,
          sourceImage: cardInHand.image_uris?.small || cardInHand.image_uris?.normal,
          description: `As an additional cost to cast ${cardInHand.name}, discard ${discardAmount} ${additionalCost.filter ? `${additionalCost.filter} ` : ''}card${discardAmount > 1 ? 's' : ''}.`,
          mandatory: true,
          cardId,
          cardName: cardInHand.name,
          costType: 'discard',
          amount: discardAmount,
          filter: additionalCost.filter || undefined,
          title: `Discard ${discardAmount} ${additionalCost.filter ? `${additionalCost.filter} ` : ''}card${discardAmount > 1 ? 's' : ''} to cast ${cardInHand.name}`,
          imageUrl: cardInHand.image_uris?.small || cardInHand.image_uris?.normal,
          availableCards: handCards.map((c: any) => ({
            id: c.id,
            name: c.name,
            imageUrl: c.image_uris?.small || c.image_uris?.normal,
            typeLine: c.type_line,
          })),
          castSpellFromHandArgs: {
            cardId,
            payment,
            targets: st.targets,
            xValue,
            alternateCostId,
            convokeTappedCreatures,
          },
        } as any);

        persistQueuedSpellCastStepContinuation(gameId, game, {
          playerId,
          cardId,
          queuedResolutionStep: {
            ...(discardCostStep as any),
          },
        });
      }

      debug(2, `[castSpellFromHand] Queued discard of ${discardAmount} card(s) for ${cardInHand.name}`);
      return true; // Wait for discard selection via Resolution Queue
    } else if (additionalCost.type === 'sacrifice' && (!additionalCost.sacrificeIsX || Number(xValue) > 0)) {
      const sacrificeAmount = additionalCost.sacrificeIsX ? Math.max(1, Math.floor(Number(xValue))) : additionalCost.amount;
      // Find valid sacrifice st.targets
      const battlefield = game.state?.battlefield || [];
      const validSacrificeTargets = battlefield.filter((p: any) => {
        if (p.controller !== playerId) return false;
        return permanentMatchesAdditionalCostTypeFilter(p, additionalCost.filter, game.state);
      });
      
      if (validSacrificeTargets.length < sacrificeAmount) {
        socket.emit("error", {
          code: "CANNOT_PAY_COST",
          message: `Cannot cast ${cardInHand.name}: You need to sacrifice ${sacrificeAmount} ${additionalCost.filter || 'permanent'}(s) but don't control enough.`,
        });
        return true;
      }
      
      const existing = ResolutionQueueManager
        .getStepsForPlayer(gameId, playerId as any)
        .find((s: any) => s?.type === ResolutionStepType.ADDITIONAL_COST_PAYMENT && String((s as any)?.sourceId || '') === String(cardId) && String((s as any)?.costType || '') === 'sacrifice');

      if (!existing) {
        const sacrificeCostStep = ResolutionQueueManager.addStep(gameId, {
          type: ResolutionStepType.ADDITIONAL_COST_PAYMENT,
          playerId: playerId as any,
          sourceId: cardId,
          sourceName: cardInHand.name,
          sourceImage: cardInHand.image_uris?.small || cardInHand.image_uris?.normal,
          description: `As an additional cost to cast ${cardInHand.name}, sacrifice ${sacrificeAmount} ${additionalCost.filter || 'permanent'}${sacrificeAmount > 1 ? 's' : ''}.`,
          mandatory: true,
          cardId,
          cardName: cardInHand.name,
          costType: 'sacrifice',
          amount: sacrificeAmount,
          filter: additionalCost.filter,
          title: `Sacrifice ${sacrificeAmount} ${additionalCost.filter || 'permanent'}${sacrificeAmount > 1 ? 's' : ''} to cast ${cardInHand.name}`,
          imageUrl: cardInHand.image_uris?.small || cardInHand.image_uris?.normal,
          availableTargets: validSacrificeTargets.map((p: any) => ({
          id: p.id,
          name: p.card?.name || 'Unknown',
          imageUrl: p.card?.image_uris?.small || p.card?.image_uris?.normal,
          typeLine: p.card?.type_line,
          isCommander: Boolean(p.isCommander || p.commander || p?.card?.isCommander || p?.card?.commander),
          ...getLeaveBattlefieldReplacementHint(p, 'graveyard', game.state),
        })),
          castSpellFromHandArgs: {
            cardId,
            payment,
            targets: st.targets,
            xValue,
            alternateCostId,
            convokeTappedCreatures,
          },
        } as any);

        persistQueuedSpellCastStepContinuation(gameId, game, {
          playerId,
          cardId,
          queuedResolutionStep: {
            ...(sacrificeCostStep as any),
          },
        });
      }

      debug(2, `[castSpellFromHand] Queued sacrifice of ${additionalCost.amount} ${additionalCost.filter || 'permanent'}(s) for ${cardInHand.name}`);
      return true; // Wait for sacrifice selection via Resolution Queue
    } else if (additionalCost.type === 'return') {
      const battlefield = game.state?.battlefield || [];
      const validReturnTargets = battlefield.filter((p: any) => {
        if (p.controller !== playerId) return false;
        const tl = (p.card?.type_line || '').toLowerCase();
        if (!additionalCost.filter) return tl.includes('creature');
        return tl.includes(String(additionalCost.filter).toLowerCase());
      });
      if (validReturnTargets.length < additionalCost.amount) {
        socket.emit("error", {
          code: "CANNOT_PAY_COST",
          message: `Cannot cast ${cardInHand.name}: You need to return ${additionalCost.amount} ${additionalCost.filter || 'creature'}(s) you control to their owners' hands.`,
        });
        return true;
      }
      const existingReturn = ResolutionQueueManager
        .getStepsForPlayer(gameId, playerId as any)
        .find((s: any) => s?.type === ResolutionStepType.ADDITIONAL_COST_PAYMENT && String((s as any)?.sourceId || '') === String(cardId) && String((s as any)?.costType || '') === 'return');
      if (!existingReturn) {
        const returnCostStep = ResolutionQueueManager.addStep(gameId, {
          type: ResolutionStepType.ADDITIONAL_COST_PAYMENT,
          playerId: playerId as any,
          sourceId: cardId,
          sourceName: cardInHand.name,
          sourceImage: cardInHand.image_uris?.small || cardInHand.image_uris?.normal,
          description: `As an additional cost to kick ${cardInHand.name}, return ${additionalCost.amount} ${additionalCost.filter || 'creature'}${additionalCost.amount > 1 ? 's' : ''} you control to its owner's hand.`,
          mandatory: true,
          cardId,
          cardName: cardInHand.name,
          costType: 'return',
          amount: additionalCost.amount,
          filter: additionalCost.filter || 'creature',
          title: `Return ${additionalCost.filter || 'creature'} to hand to kick ${cardInHand.name}`,
          imageUrl: cardInHand.image_uris?.small || cardInHand.image_uris?.normal,
          availableTargets: validReturnTargets.map((p: any) => ({
            id: p.id,
            name: p.card?.name || 'Unknown',
            imageUrl: p.card?.image_uris?.small || p.card?.image_uris?.normal,
            typeLine: p.card?.type_line,
          })),
          castSpellFromHandArgs: {
            cardId,
            payment,
            targets: st.targets,
            xValue,
            alternateCostId,
            convokeTappedCreatures,
          },
        } as any);
        persistQueuedSpellCastStepContinuation(gameId, game, {
          playerId,
          cardId,
          queuedResolutionStep: { ...(returnCostStep as any) },
        });
      }
      debug(2, `[castSpellFromHand] Queued return of ${additionalCost.amount} ${additionalCost.filter || 'creature'}(s) for ${cardInHand.name}`);
      return true;
    } else if (additionalCost.type === 'pay_life' && !additionalCost.payLifeIsX && !paymentAlreadyResolvedPayLifeCost(payment) && (cardInHand as any)?.payLifeAdditionalCostResolved !== true) {
      // Confirm pay-life additional costs (Blitz extras, etc.) through AdditionalCostModal
      // before deducting. After confirm, payLifeAmount may still queue a CR 616.1 order.
      const startingLife = game.state.startingLife || 40;
      const currentLife = game.state.life?.[playerId] ?? startingLife;
      
      // Validate that player can pay the life (total + Angel / life-lock restrictions)
      if (!canPlayerPayLife(game as GameContext, String(playerId)) || playersCannotPayLifeToCastOrActivateNonMana(game.state, String(playerId))) {
        socket.emit("error", {
          code: "CANNOT_PAY_COST",
          message: `Cannot cast ${cardInHand.name}: players can't pay life.`,
        });
        return true;
      }
      if (currentLife < additionalCost.amount) {
        socket.emit("error", {
          code: "CANNOT_PAY_COST",
          message: `Cannot cast ${cardInHand.name}: You need to pay ${additionalCost.amount} life but only have ${currentLife} life.`,
        });
        return true;
      }

      if (queuePayLifeAdditionalCostPrompt({
        game,
        gameId,
        playerId,
        cardId,
        cardInHand,
        amount: additionalCost.amount,
        payment,
        targets: st.targets,
        xValue,
        alternateCostId,
        convokeTappedCreatures,
      })) {
        debug(2, `[castSpellFromHand] Queued pay ${additionalCost.amount} life prompt for ${cardInHand.name}`);
        return true;
      }
    } else if (additionalCost.type === 'squad') {
      // Squad: "As an additional cost to cast this spell, you may pay {cost} any number of times"
      // Prompt the player to choose how many times to pay the squad cost
      const existing = ResolutionQueueManager
        .getStepsForPlayer(gameId, playerId as any)
        .find((s: any) => s?.type === ResolutionStepType.SQUAD_COST_PAYMENT && String((s as any)?.sourceId || '') === String(cardId));

      if (!existing) {
        const squadCostStep = ResolutionQueueManager.addStep(gameId, {
          type: ResolutionStepType.SQUAD_COST_PAYMENT,
          playerId: playerId as any,
          sourceId: cardId,
          sourceName: cardInHand.name,
          sourceImage: cardInHand.image_uris?.small || cardInHand.image_uris?.normal,
          description: `Choose how many times to pay Squad for ${cardInHand.name}.`,
          mandatory: true,
          cardId,
          cardName: cardInHand.name,
          squadCost: additionalCost.cost,
          spellManaCost: String((cardInHand as any)?.mana_cost || ''),
          availableMana: getAvailableMana(game.state, playerId as any),
          imageUrl: cardInHand.image_uris?.small || cardInHand.image_uris?.normal,
          castSpellFromHandArgs: {
            cardId,
            payment,
            targets: st.targets,
            xValue,
            alternateCostId,
            convokeTappedCreatures,
          },
        } as any);

        persistQueuedSpellCastStepContinuation(gameId, game, {
          playerId,
          cardId,
          queuedResolutionStep: {
            ...(squadCostStep as any),
          },
        });
      }

      debug(2, `[castSpellFromHand] Queued squad payment for ${cardInHand.name} (cost: ${additionalCost.cost})`);
      return true; // Wait for squad payment selection via Resolution Queue
    }
  }
  return false;
}
