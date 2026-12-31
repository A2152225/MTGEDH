// Origin parent: gameActionsRequestCastSpellWithTargets.ts
// Queue TARGET_SELECTION steps for a requested spell cast, including multiple target clauses.

import { getCastAuraEnchantRestriction } from "./castAuraHostTargets.js";
import type { PlayerID } from "../../../../shared/src/index.js";
import { ResolutionStepType } from "../../state/resolution/index.js";
import { debug } from "../../utils/debug.js";
import { persistQueuedSpellCastStepContinuation } from "./gameActionsSpellCopyHeroicTriggers.js";
import { getOwnMainPhaseExtraTargetAugmentation } from "./gameActionsSpellTargetSelection.js";
import { addTargetStepWithChooser, chooserControlsTargets, opponentChoosesAllTargets, withChooserRouting } from "../opponentChosenTargets.js";

type RequestCastTargetSelectionContext = {
  multiTargetClauses: any[];
  gameId: string;
  game: any;
  playerId: string;
  cardName: string;
  effectId: string;
  cardInHand: any;
  cardId: string;
  resolvedManaCost: string;
  manaCost: string;
  entwineCost: string | undefined;
  selectedFaceIndex: number | undefined;
  oracleText: string;
  cardForCast: any;
  options: any;
  isFreeCast: boolean;
  bypassExilePermissionCheck: boolean;
  chosenXValue: number | undefined;
  preTargetQueuedSteps: any[];
  isAura: boolean;
  preferParsedTargetReqs: boolean;
  targetReqs: any;
  spellSpec: any;
  validTargetList: any[];
  groupedMinTargets: number;
  groupedMaxTargets: number;
  targetGrouping: any;
};

export function queueRequestCastSpellTargetSelection(context: RequestCastTargetSelectionContext): void {
  const {
    multiTargetClauses,
    gameId,
    game,
    playerId,
    cardName,
    effectId,
    cardInHand,
    cardId,
    resolvedManaCost,
    manaCost,
    entwineCost,
    selectedFaceIndex,
    oracleText,
    cardForCast,
    options,
    isFreeCast,
    bypassExilePermissionCheck,
    chosenXValue,
    preTargetQueuedSteps,
    isAura,
    preferParsedTargetReqs,
    targetReqs,
    spellSpec,
    validTargetList,
    groupedMinTargets,
    groupedMaxTargets,
    targetGrouping,
  } = context;

        if (multiTargetClauses.length > 1) {
          const targetSteps: any[] = [];
          for (const [clauseIndex, clause] of multiTargetClauses.entries()) {
            const targetStep = addTargetStepWithChooser(gameId, game, String(playerId), clause, clauseIndex, {
              type: ResolutionStepType.TARGET_SELECTION,
              playerId: playerId as PlayerID,
              description: `Choose ${clause.targetDescription} for ${cardName}`,
              mandatory: clause.minTargets > 0,
              sourceId: effectId,
              sourceName: cardName,
              sourceImage: cardInHand.image_uris?.small || cardInHand.image_uris?.normal,
              validTargets: clause.validTargetList.map((t: any) => ({
                id: t.id,
                label: t.name,
                description: t.kind,
                imageUrl: t.imageUrl,
                type: t.kind === 'player' ? 'player' : (t.kind === 'stack' ? 'stack' : 'permanent'),
                controller: t.controller,
                typeLine: t.typeLine,
                life: t.life,
                isOpponent: t.isOpponent,
              })),
              targetTypes: ['spell_target'],
              minTargets: clause.minTargets,
              maxTargets: clause.maxTargets,
              targetDescription: clause.targetDescription,
              spellCastContext: {
                cardId,
                cardName,
                manaCost: resolvedManaCost,
                rawManaCost: manaCost,
                entwineCost,
                playerId,
                faceIndex: selectedFaceIndex,
                effectId,
                oracleText,
                imageUrl: cardForCast.image_uris?.small || cardForCast.image_uris?.normal || cardInHand.image_uris?.small || cardInHand.image_uris?.normal,
                forcedAlternateCostId: options?.forcedAlternateCostId,
                castWithoutPayingManaCost: isFreeCast,
                bypassExilePermissionCheck,
                xValue: chosenXValue,
              },
            });
            if (targetStep) targetSteps.push({ ...(targetStep as any) });
          }

          persistQueuedSpellCastStepContinuation(gameId, game, {
            playerId,
            cardId,
            effectId,
            pendingSpellCast: {
              ...((game.state as any).pendingSpellCasts?.[effectId] || {}),
            },
            queuedResolutionSteps: [...preTargetQueuedSteps, ...targetSteps],
          });

          debug(2, `[requestCastSpell] Added ${multiTargetClauses.length} TARGET_SELECTION steps to Resolution Queue for ${cardName} (effectId: ${effectId})`);
        } else {
          const auraTargetTypeForDescription = isAura ? getCastAuraEnchantRestriction(oracleText) : null;
          const mainPhaseExtraTargets = !isAura
            ? getOwnMainPhaseExtraTargetAugmentation(game, String(playerId), oracleText, cardName)
            : null;
          const targetDescription = isAura && auraTargetTypeForDescription
            ? `Enchant ${auraTargetTypeForDescription}`
            : mainPhaseExtraTargets?.targetDescription
              || (preferParsedTargetReqs
                ? targetReqs?.targetDescription || spellSpec?.targetDescription || 'target'
                : spellSpec?.targetDescription || targetReqs?.targetDescription || 'target');

          const buildSingleTargetStepConfig = (): any => ({
            type: ResolutionStepType.TARGET_SELECTION,
            playerId: playerId as PlayerID,
            description: `Choose ${targetDescription} for ${cardName}`,
            mandatory: true,
            sourceId: effectId,
            sourceName: cardName,
            sourceImage: cardInHand.image_uris?.small || cardInHand.image_uris?.normal,
            validTargets: validTargetList.map((t: any) => {
              const isPlayerTarget = t.kind === 'player';
              const isStackTarget = t.kind === 'stack';
              return {
                id: t.id,
                label: t.name,
                description: t.kind,
                imageUrl: t.imageUrl,
                type: isPlayerTarget ? 'player' : (isStackTarget ? 'stack' : 'permanent'),
                controller: t.controller,
                typeLine: t.typeLine,
                life: t.life,
                isOpponent: t.isOpponent,
              };
            }),
            targetTypes: [isAura ? 'aura_target' : 'spell_target'],
            minTargets: groupedMinTargets,
            maxTargets: groupedMaxTargets,
            targetDescription,
            ...(targetGrouping
              ? {
                  targetGrouping,
                  perOpponent: targetGrouping.groupPlayers === 'each_opponent',
                  targetsPerOpponent: targetGrouping.groupPlayers === 'each_opponent'
                    ? Object.fromEntries(targetGrouping.groups.map((group: any) => [group.playerId, group.targets]))
                    : undefined,
                  minTargetsPerOpponent: targetGrouping.groupPlayers === 'each_opponent'
                    ? targetGrouping.minTargetsPerGroup
                    : undefined,
                  maxTargetsPerOpponent: targetGrouping.groupPlayers === 'each_opponent'
                    ? targetGrouping.maxTargetsPerGroup
                    : undefined,
                }
              : {}),
            spellCastContext: {
              cardId,
              cardName,
              manaCost: resolvedManaCost,
              rawManaCost: manaCost,
              entwineCost,
              playerId,
              faceIndex: selectedFaceIndex,
              effectId,
              oracleText,
              imageUrl: cardForCast.image_uris?.small || cardForCast.image_uris?.normal || cardInHand.image_uris?.small || cardInHand.image_uris?.normal,
              forcedAlternateCostId: options?.forcedAlternateCostId,
              castWithoutPayingManaCost: isFreeCast,
              bypassExilePermissionCheck,
              xValue: chosenXValue,
              ...(targetGrouping ? { targetGrouping } : {}),
            },
          });
          const targetStep = addTargetStepWithChooser(gameId, game, String(playerId), {
            chosenByOpponent: opponentChoosesAllTargets(oracleText),
            restrictToChooserControlled: chooserControlsTargets(oracleText),
          }, undefined, buildSingleTargetStepConfig());

          const serializedTargetStep = {
            id: String((targetStep as any)?.id || ''),
            ...buildSingleTargetStepConfig(),
          };
          withChooserRouting(serializedTargetStep, targetStep);

          persistQueuedSpellCastStepContinuation(gameId, game, {
            playerId,
            cardId,
            effectId,
            pendingSpellCast: {
              ...((game.state as any).pendingSpellCasts?.[effectId] || {}),
            },
            ...(preTargetQueuedSteps.length > 0
              ? { queuedResolutionSteps: [...preTargetQueuedSteps, serializedTargetStep] }
              : { queuedResolutionStep: serializedTargetStep }),
          });

          debug(2, `[requestCastSpell] Added TARGET_SELECTION step to Resolution Queue for ${cardName} (effectId: ${effectId}, ${validTargetList.length} valid targets)`);
        }
}
