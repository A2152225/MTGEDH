/**
 * socket/game-actions-handlers/castSpellFromHandOptionalCostPrompts.ts
 *
 * castSpellFromHand additional-cost prompts for optional or keyword costs: Bargain, collect evidence
 * and Teamwork. Split from gameActionsCastSpellFromHandAdditionalCosts.ts (size limit).
 * Public entry symbols: tryPromptCastSpellFromHandBargainCost, tryPromptCastSpellFromHandCollectEvidenceCost,
 * tryPromptCastSpellFromHandTeamworkCost.
 */
import { getDeclarativeLeaveBattlefieldReplacementHint as getLeaveBattlefieldReplacementHint } from "../../state/modules/leaveBattlefieldReplacementHint.js";
import { ResolutionQueueManager, ResolutionStepType } from "../../state/resolution/index.js";
import { debug } from "../../utils/debug.js";
import { getEffectivePower } from "../util";
import { persistQueuedSpellCastStepContinuation } from "./gameActionsSpellCopyHeroicTriggers.js";
import type { AdditionalCost, CastSpellFromHandCostPromptContext } from "./castSpellFromHandAdditionalCostState.js";

/** Bargain (WOE): optional sacrifice of an artifact, enchantment or token. True when a prompt is queued. */
export function tryPromptCastSpellFromHandBargainCost(ctx: CastSpellFromHandCostPromptContext, hasBargain: boolean, shouldSkipAllPrompts: boolean): boolean {
  const { game, gameId, playerId, cardId, cardInHand, payment, xValue, alternateCostId, convokeTappedCreatures } = ctx;
  const st = ctx.state;
  if (!shouldSkipAllPrompts && hasBargain && !st.bargainResolved) {
    const battlefield = game.state?.battlefield || [];
    const validBargainTargets = battlefield.filter((p: any) => {
      if (!p) return false;
      if (p.controller !== playerId) return false;
      if (p.isToken === true) return true;
      const tl = String(p.card?.type_line || '').toLowerCase();
      return tl.includes('artifact') || tl.includes('enchantment');
    });

    // If there are no legal permanents to sacrifice, Bargain is deterministically not paid.
    if (validBargainTargets.length === 0) {
      st.targets = st.targets || {};
      (st.targets as any).bargainResolved = true;
      (st.targets as any).wasBargained = false;
      st.bargainResolved = true;
      st.wasBargained = false;
    } else {
      const existing = ResolutionQueueManager
        .getStepsForPlayer(gameId, playerId as any)
        .find((s: any) =>
          s?.type === ResolutionStepType.ADDITIONAL_COST_PAYMENT &&
          String((s as any)?.sourceId || '') === String(cardId) &&
          String((s as any)?.costType || '') === 'sacrifice' &&
          String((s as any)?.additionalCostKeyword || '').toLowerCase().trim() === 'bargain'
        );

      if (!existing) {
        const bargainStep = ResolutionQueueManager.addStep(gameId, {
          type: ResolutionStepType.ADDITIONAL_COST_PAYMENT,
          playerId: playerId as any,
          sourceId: cardId,
          sourceName: cardInHand.name,
          sourceImage: cardInHand.image_uris?.small || cardInHand.image_uris?.normal,
          description: `Bargain (optional): You may sacrifice an artifact, enchantment, or token as you cast ${cardInHand.name}. Submit with 0 selections to decline.`,
          mandatory: false,
          cardId,
          cardName: cardInHand.name,
          costType: 'sacrifice',
          amount: 1,
          additionalCostKeyword: 'bargain',
          title: `Bargain (optional) — ${cardInHand.name}`,
          imageUrl: cardInHand.image_uris?.small || cardInHand.image_uris?.normal,
          availableTargets: validBargainTargets.map((p: any) => ({
            id: p.id,
            name: p.card?.name || 'Unknown',
            imageUrl: p.card?.image_uris?.small || p.card?.image_uris?.normal,
            typeLine: p.card?.type_line,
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
            ...(bargainStep as any),
          },
        });
      }

      debug(2, `[castSpellFromHand] Queued Bargain (optional) prompt for ${cardInHand.name}`);
      return true; // Wait for Bargain selection via Resolution Queue
    }
  }
  return false;
}

/** Collect evidence N: exile graveyard cards with total mana value N or more. True when it stops the cast. */
export function tryPromptCastSpellFromHandCollectEvidenceCost(ctx: CastSpellFromHandCostPromptContext, additionalCost: AdditionalCost, collectEvidenceResolved: boolean, shouldSkipAllPrompts: boolean): boolean {
  const { socket, game, gameId, playerId, cardId, cardInHand, payment, xValue, alternateCostId, convokeTappedCreatures, zones } = ctx;
  const st = ctx.state;
  if (!shouldSkipAllPrompts && additionalCost?.type === 'collect_evidence' && !collectEvidenceResolved) {
    const required = Number((additionalCost as any).collectEvidenceValue || 0);
    const optional = Boolean((additionalCost as any).collectEvidenceIsOptional);

    if (!Number.isFinite(required) || required <= 0) {
      socket.emit('error', {
        code: 'UNSUPPORTED_ADDITIONAL_COST',
        message: `Additional cost "Collect evidence" is not supported yet for ${cardInHand.name}.`,
      });
      return true;
    }

    const gy = Array.isArray(zones.graveyard) ? zones.graveyard : [];
    const validTargets = gy.map((c: any) => ({
      id: String(c?.id || ''),
      name: String(c?.name || c?.id || 'Card'),
      typeLine: c?.type_line,
      manaCost: c?.mana_cost,
      imageUrl: c?.image_uris?.small || c?.image_uris?.normal,
    })).filter((t: any) => Boolean(t.id));

    const effectId = cardId;
    const existing = ResolutionQueueManager
      .getStepsForPlayer(gameId, playerId as any)
      .find((s: any) => (s as any)?.type === ResolutionStepType.GRAVEYARD_SELECTION && String((s as any)?.effectId || '') === String(effectId));

    if (!existing) {
      const collectEvidenceStep = ResolutionQueueManager.addStep(gameId, {
        type: ResolutionStepType.GRAVEYARD_SELECTION,
        playerId: playerId as any,
        sourceId: effectId,
        sourceName: cardInHand.name,
        sourceImage: cardInHand.image_uris?.small || cardInHand.image_uris?.normal,
        description: optional
          ? `You may collect evidence ${required} for ${cardInHand.name} by exiling cards from your graveyard (total mana value ${required} or more). Submit with 0 selections to decline.`
          : `Collect evidence ${required} for ${cardInHand.name} by exiling cards from your graveyard (total mana value ${required} or more).`,
        mandatory: !optional,
        effectId,
        cardName: cardInHand.name,
        title: `Collect evidence ${required} (${cardInHand.name})`,
        targetPlayerId: playerId,
        minTargets: optional ? 0 : 1,
        maxTargets: Math.max(optional ? 0 : 1, validTargets.length),
        destination: 'exile',
        purpose: 'collectEvidence',
        collectEvidenceMinManaValue: required,
        validTargets,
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
          ...(collectEvidenceStep as any),
        },
      });
    }

    debug(2, `[castSpellFromHand] Queued collect evidence ${required} prompt for ${cardInHand.name}`);
    return true; // Wait for graveyard selection via Resolution Queue
  }
  return false;
}

/** Teamwork: optional tap of untapped creatures with enough total power. True when a prompt is queued. */
export function tryPromptCastSpellFromHandTeamworkCost(ctx: CastSpellFromHandCostPromptContext, additionalCost: AdditionalCost, shouldSkipAllPrompts: boolean): boolean {
  const { game, gameId, playerId, cardId, cardInHand, payment, xValue, alternateCostId, convokeTappedCreatures } = ctx;
  const st = ctx.state;
  if (!shouldSkipAllPrompts && additionalCost?.type === 'teamwork' && !st.teamworkResolved) {
    const minPower = Math.max(0, Number((additionalCost as any).teamworkMinPower || 0));
    const teamworkCreatures = (game.state?.battlefield || []).filter((p: any) => {
      if (!p || String(p.controller || '') !== String(playerId)) return false;
      if ((p as any).tapped) return false;
      const typeLine = String(p?.card?.type_line || '').toLowerCase();
      return typeLine.includes('creature');
    });
    const totalUntappedPower = teamworkCreatures.reduce(
      (sum: number, permanent: any) => sum + getEffectivePower(permanent, game.state),
      0,
    );

    if (minPower <= 0 || totalUntappedPower < minPower) {
      st.targets = st.targets || {};
      (st.targets as any).teamworkResolved = true;
      (st.targets as any).teamworkWasPaid = false;
      st.teamworkResolved = true;
      st.teamworkWasPaid = false;
    } else {
      const existing = ResolutionQueueManager
        .getStepsForPlayer(gameId, playerId as any)
        .find((s: any) =>
          s?.type === ResolutionStepType.ADDITIONAL_COST_PAYMENT &&
          String((s as any)?.sourceId || '') === String(cardId) &&
          String((s as any)?.costType || '') === 'teamwork',
        );

      if (!existing) {
        const teamworkStep = ResolutionQueueManager.addStep(gameId, {
          type: ResolutionStepType.ADDITIONAL_COST_PAYMENT,
          playerId: playerId as any,
          sourceId: cardId,
          sourceName: cardInHand.name,
          sourceImage: cardInHand.image_uris?.small || cardInHand.image_uris?.normal,
          description: `Teamwork (optional): Tap creatures with total power ${minPower} or more to cast ${cardInHand.name}. Submit with no selections to decline.`,
          mandatory: false,
          cardId,
          cardName: cardInHand.name,
          costType: 'teamwork',
          amount: 0,
          teamworkMinPower: minPower,
          title: `Teamwork — ${cardInHand.name}`,
          imageUrl: cardInHand.image_uris?.small || cardInHand.image_uris?.normal,
          availableTargets: teamworkCreatures.map((p: any) => ({
            id: p.id,
            name: p.card?.name || 'Creature',
            imageUrl: p.card?.image_uris?.small || p.card?.image_uris?.normal,
            typeLine: p.card?.type_line,
            power: getEffectivePower(p, game.state),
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
            ...(teamworkStep as any),
          },
        });
      }

      debug(2, `[castSpellFromHand] Queued Teamwork (optional) prompt for ${cardInHand.name}`);
      return true;
    }
  }
  return false;
}
