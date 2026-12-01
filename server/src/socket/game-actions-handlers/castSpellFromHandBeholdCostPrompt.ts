/**
 * socket/game-actions-handlers/castSpellFromHandBeholdCostPrompt.ts
 *
 * castSpellFromHand "behold N creatures of the chosen type" additional cost: the optional choice,
 * the creature type, then the reveal/choose payment. Split from gameActionsCastSpellFromHandAdditionalCosts.ts.
 * Public entry symbols: tryPromptCastSpellFromHandBeholdCost.
 */
import { buildBeholdSelectionOptions } from "../../state/modules/chosen-creature-type.js";
import { ResolutionQueueManager, ResolutionStepType } from "../../state/resolution/index.js";
import { debug } from "../../utils/debug.js";
import { persistQueuedSpellCastStepContinuation } from "./gameActionsSpellCopyHeroicTriggers.js";
import type { AdditionalCost, CastSpellFromHandCostPromptContext } from "./castSpellFromHandAdditionalCostState.js";

/** Behold N creatures of a chosen type (optional choice, type choice, then payment). True when it stops the cast. */
export function tryPromptCastSpellFromHandBeholdCost(ctx: CastSpellFromHandCostPromptContext, additionalCost: AdditionalCost, additionalCostPaid: boolean, shouldSkipAllPrompts: boolean): boolean {
  const { socket, game, gameId, playerId, cardId, cardInHand, payment, xValue, alternateCostId, convokeTappedCreatures, zones } = ctx;
  const st = ctx.state;
  if (!shouldSkipAllPrompts && additionalCost?.type === 'behold_chosen_type') {
    const beholdMarker = (payment as any[])?.find((p: any) => p && p.beholdResolved === true);
    const beholdResolved =
      beholdMarker?.beholdResolved === true ||
      (st.targets as any)?.beholdResolved === true ||
      (cardInHand as any)?.beholdResolved === true;
    const chosenTypeForBehold = String(
      (cardInHand as any)?.chosenCreatureType ||
      (st.targets as any)?.chosenCreatureType ||
      beholdMarker?.chosenCreatureType ||
      '',
    ).trim();

    if (!beholdResolved) {
      const existingBeholdPrompt = ResolutionQueueManager
        .getStepsForPlayer(gameId, playerId as any)
        .find((s: any) =>
          String((s as any)?.spellBeholdCastCardId || (s as any)?.beholdCastCardId || '') === String(cardId) &&
          (
            (s as any)?.spellBeholdCastPrompt === true ||
            (s as any)?.type === ResolutionStepType.CREATURE_TYPE_CHOICE ||
            (
              (s as any)?.type === ResolutionStepType.ADDITIONAL_COST_PAYMENT &&
              String((s as any)?.costType || '') === 'behold'
            )
          ),
        );

      if (existingBeholdPrompt) {
        debug(2, `[castSpellFromHand] Waiting on behold prompt for ${cardInHand.name}`);
        return true;
      }

      if (!chosenTypeForBehold && additionalCost.beholdIsOptional !== false) {
        const beholdOptionStep = ResolutionQueueManager.addStep(gameId, {
          type: ResolutionStepType.OPTION_CHOICE,
          playerId: playerId as any,
          sourceId: cardId,
          sourceName: cardInHand.name,
          sourceImage: cardInHand.image_uris?.small || cardInHand.image_uris?.normal,
          description: `Optional additional cost for ${cardInHand.name}: You may choose a creature type and behold ${additionalCost.amount} creatures of that type.`,
          mandatory: false,
          options: [
            { id: 'behold', label: `Behold ${additionalCost.amount} creatures` },
            { id: 'skip', label: 'Skip behold' },
          ],
          minSelections: 1,
          maxSelections: 1,
          spellBeholdCastPrompt: true,
          spellBeholdCastCardId: cardId,
          spellBeholdCount: additionalCost.amount,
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
            ...(beholdOptionStep as any),
          },
        });
        debug(2, `[castSpellFromHand] Queued optional behold prompt for ${cardInHand.name}`);
        return true;
      }

      if (!chosenTypeForBehold) {
        const beholdTypeStep = ResolutionQueueManager.addStep(gameId, {
          type: ResolutionStepType.CREATURE_TYPE_CHOICE,
          playerId: playerId as any,
          sourceId: cardId,
          sourceName: cardInHand.name,
          sourceImage: cardInHand.image_uris?.small || cardInHand.image_uris?.normal,
          description: `Choose a creature type to behold for ${cardInHand.name}`,
          mandatory: true,
          beholdCastCardId: cardId,
          cardName: cardInHand.name,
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
            ...(beholdTypeStep as any),
          },
        });
        debug(2, `[castSpellFromHand] Queued behold creature type choice for ${cardInHand.name}`);
        return true;
      }

      if (!additionalCostPaid) {
        const beholdCount = Math.max(1, Number(additionalCost.amount || 2));
        const { handCards, battlefieldCreatures } = buildBeholdSelectionOptions(
          game.state,
          String(playerId),
          chosenTypeForBehold,
          zones.hand,
          cardId,
        );
        const totalBeholdOptions = handCards.length + battlefieldCreatures.length;
        if (totalBeholdOptions < beholdCount) {
          socket.emit('error', {
            code: 'CANNOT_PAY_COST',
            message: `Cannot behold ${beholdCount} ${chosenTypeForBehold} creature(s) for ${cardInHand.name}: you only have ${totalBeholdOptions} available.`,
          });
          return true;
        }

        const beholdPaymentStep = ResolutionQueueManager.addStep(gameId, {
          type: ResolutionStepType.ADDITIONAL_COST_PAYMENT,
          playerId: playerId as any,
          sourceId: cardId,
          sourceName: cardInHand.name,
          sourceImage: cardInHand.image_uris?.small || cardInHand.image_uris?.normal,
          description: `Behold ${beholdCount} ${chosenTypeForBehold} creature${beholdCount === 1 ? '' : 's'} to cast ${cardInHand.name}. Reveal matching cards from your hand and/or choose creatures you control.`,
          mandatory: true,
          cardId,
          cardName: cardInHand.name,
          costType: 'behold',
          amount: beholdCount,
          chosenCreatureType: chosenTypeForBehold,
          title: `Behold ${beholdCount} ${chosenTypeForBehold} creature${beholdCount === 1 ? '' : 's'}`,
          imageUrl: cardInHand.image_uris?.small || cardInHand.image_uris?.normal,
          availableCards: handCards.map((c: any) => ({
            id: c.id,
            name: c.name,
            imageUrl: c.image_uris?.small || c.image_uris?.normal,
            typeLine: c.type_line,
            zone: 'hand',
          })),
          availableTargets: battlefieldCreatures.map((p: any) => ({
            id: p.id,
            name: p.card?.name || 'Unknown',
            imageUrl: p.card?.image_uris?.small || p.card?.image_uris?.normal,
            typeLine: p.card?.type_line,
            zone: 'battlefield',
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
            ...(beholdPaymentStep as any),
          },
        });
        debug(2, `[castSpellFromHand] Queued behold payment for ${cardInHand.name} (${chosenTypeForBehold})`);
        return true;
      }
    }
  }
  return false;
}
