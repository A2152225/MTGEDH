// Origin parent: oracleIRExecutorMainLoop.ts
// Cluster moved: applyOracleIRStepsToGameStateImpl switch cases player_choice through
// put_on_bottom (player choice, keywords, look/scry/explore/connive).
// Public entry symbol: tryApplyMainLoopChoiceKeywordLookSteps.

import type { OracleEffectStep } from './oracleIR';
import { tryApplyClearTheLandRevealStep, tryApplyPyxisLinkedExileFaceUpStep } from './oracleIRExecutorEachPlayerLibraryResidualSteps';
import { tryApplyLaterFollowNextResidualStep } from './oracleIRExecutorLaterFollowNextResidualSteps';
import { tryApplyAfterLaterNextResidualStep } from './oracleIRExecutorAfterLaterNextResidualSteps';
import { resolveSingleCreatureTargetId } from './oracleIRExecutorCreatureStepUtils';
import { isExecutorCreature } from './oracleIRExecutorPermanentUtils';
import { getChosenObjectIds } from './oracleIRExecutorMoveZoneReferenceResolvers';
import { getStackItems } from './stackOperations';
import { tryApplyDeterministicPlayerChoiceStep } from './oracleIRExecutorDeterministicChoiceStep';
import {
  applyGainClassLevelStep,
  applyMonstrosityStep,
  applyBecomeRenownedStep,
  applyCopyPermanentStep,
  applySuspectStep,
  applyTurnFaceDownStep,
  applyTurnFaceUpStep,
} from './oracleIRExecutorBattlefieldStepHandlers';
import {
  applyBlightStep,
  applyInvestigateStep,
  applyPopulateStep,
  applyProliferateStep,
  applyRingTemptsYouStep,
  applyTimeTravelStep,
} from './oracleIRExecutorKeywordStepHandlers';
import {
  applyCreateEmblemStep,
  applyExploreStep,
  applyFatesealStep,
  applyManifestDreadStep,
  applyRedistributeLifeTotalsStep,
  applyLookChooseFromTopStep,
  applyLookTopStep,
  applyPutOnBottomStep,
  applyRevealTopStep,
  applyLookSelectTopStep,
  applyScryStep,
  applySurveilStep,
  applyVoteStep,
} from './oracleIRExecutorPlayerStepHandlers';
import { applyConniveStep } from './oracleIRExecutorConniveConvokedCreatures';
import { resolveAntecedentContextualCards } from './oracleIRLedgerCardAccess';
import { pickBoundGraveyardCardTargetIds } from './oracleIRExecutorChooseTargetGraveyardCard';
import { parseChosenTypeOrKeywordChoice } from './oracleIRExecutorChosenCardTypeText';
import type {
  MainLoopApplyHandledFn,
  MainLoopApplyModifyPtFn,
  MainLoopRecordSkippedFn,
  MainLoopSetLastStepOutcomeFn,
  MainLoopStepFamilyCtx,
} from './oracleIRExecutorMainLoopStepTypes';
import {
  flushMainLoopFamilyMutableState,
  pickMainLoopFamilyCore,
} from './oracleIRExecutorMainLoopStepTypes';

export function tryApplyMainLoopChoiceKeywordLookSteps(
  ctx: MainLoopStepFamilyCtx,
  step: OracleEffectStep,
): true | undefined {
  const startNextState = ctx.nextState;
  let nextState = ctx.nextState;
  let currentCtx = ctx.currentCtx;
  let lastRevealedCardCount = ctx.lastRevealedCardCount;
  let lastDiscardedCardCount = ctx.lastDiscardedCardCount;
  let lastGreatestDiscardedCardCount = ctx.lastGreatestDiscardedCardCount;
  let lastDiscardedCards = ctx.lastDiscardedCards;
  let lastExiledCardCount = ctx.lastExiledCardCount;
  let lastExiledCards = ctx.lastExiledCards;
  let lastGrantedGraveyardCards = ctx.lastGrantedGraveyardCards;
  let lastGrantedGraveyardPermissionIds = ctx.lastGrantedGraveyardPermissionIds;
  let lastMovedCards = ctx.lastMovedCards;
  let lastMilledCards = ctx.lastMilledCards;
  let lastMovedBattlefieldPermanentIds = ctx.lastMovedBattlefieldPermanentIds;
  let lastCreatedTokenIds = ctx.lastCreatedTokenIds;
  let lastGoadedCreatures = ctx.lastGoadedCreatures;
  let lastSacrificedCreaturesPowerTotal = ctx.lastSacrificedCreaturesPowerTotal;
  let lastSacrificedPermanents = ctx.lastSacrificedPermanents;
  let lastExcessDamageDealtThisWay = ctx.lastExcessDamageDealtThisWay;
  let lastScryLookedAtCount = ctx.lastScryLookedAtCount;
  let lastTappedMatchingPermanentCount = ctx.lastTappedMatchingPermanentCount;
  let lastReferenceAmount = ctx.lastReferenceAmount;
  let lastMovedCountByPlayer = ctx.lastMovedCountByPlayer;
  let lastClashWon = ctx.lastClashWon;
  let lastCollectedEvidence = ctx.lastCollectedEvidence;
  let lastSetInMotionScheme = ctx.lastSetInMotionScheme;
  let lastStepOutcome = ctx.lastStepOutcome;
  let lastActionOutcome = ctx.lastActionOutcome;
  let lastConditionalEvaluation = ctx.lastConditionalEvaluation;
  let replayMutations = ctx.replayMutations;
  let anyConditionalProducedSteps = ctx.anyConditionalProducedSteps;
  let haltedForPlayerChoice = ctx.haltedForPlayerChoice;
  let pendingContinuationSteps = ctx.pendingContinuationSteps;
  let automationGapSequence = ctx.automationGapSequence;
  const controllerId = ctx.controllerId;
  const log = ctx.log;
  const appliedSteps = ctx.appliedSteps;
  const skippedSteps = ctx.skippedSteps;
  const localAutomationGaps = ctx.localAutomationGaps;
  const automationGaps = ctx.automationGaps;
  const pendingOptionalSteps = ctx.pendingOptionalSteps;
  const falseConditionalMarkers = ctx.falseConditionalMarkers;
  const recurse = ctx.recurse;
  const options = ctx.options;
  const absorbExecutionReplayMutations = ctx.absorbExecutionReplayMutations;
  const mergeNestedExecutionOutcome = ctx.mergeNestedExecutionOutcome;

  const flushLets = (): void => {
    flushMainLoopFamilyMutableState(ctx, {
      nextState,
      currentCtx,
      lastRevealedCardCount,
      lastDiscardedCardCount,
      lastGreatestDiscardedCardCount,
      lastDiscardedCards,
      lastExiledCardCount,
      lastExiledCards,
      lastGrantedGraveyardCards,
      lastGrantedGraveyardPermissionIds,
      lastMovedCards,
      lastMilledCards,
      lastMovedBattlefieldPermanentIds,
      lastCreatedTokenIds,
      lastGoadedCreatures,
      lastSacrificedCreaturesPowerTotal,
      lastSacrificedPermanents,
      lastExcessDamageDealtThisWay,
      lastScryLookedAtCount,
      lastTappedMatchingPermanentCount,
      lastReferenceAmount,
      lastMovedCountByPlayer,
      lastClashWon,
      lastCollectedEvidence,
      lastSetInMotionScheme,
      lastStepOutcome,
      lastActionOutcome,
      lastConditionalEvaluation,
      replayMutations,
      anyConditionalProducedSteps,
      haltedForPlayerChoice,
      pendingContinuationSteps,
      automationGapSequence,
    }, startNextState);
  };

  const applyHandledStepResult: MainLoopApplyHandledFn = (handledStep, result, onApplied) => {
    const ok = ctx.applyHandledStepResult(handledStep, result, (appliedResult) => {
      ({
        nextState,
        currentCtx,
        lastMovedCards,
        lastScryLookedAtCount,
        lastReferenceAmount,
        lastMovedCountByPlayer,
        lastStepOutcome,
        lastActionOutcome,
        replayMutations,
        haltedForPlayerChoice,
        automationGapSequence,
      } = pickMainLoopFamilyCore(ctx));
      onApplied?.(appliedResult);
      flushLets();
    });
    ({
      nextState,
      currentCtx,
      lastMovedCards,
      lastScryLookedAtCount,
      lastReferenceAmount,
      lastMovedCountByPlayer,
      lastStepOutcome,
      lastActionOutcome,
      replayMutations,
      haltedForPlayerChoice,
      automationGapSequence,
    } = pickMainLoopFamilyCore(ctx));
    return ok;
  };

  const recordSkippedStep: MainLoopRecordSkippedFn = (handledStep, message, reasonCode, skipOptions) => {
    flushLets();
    ctx.recordSkippedStep(handledStep, message, reasonCode, skipOptions);
    ({
      nextState,
      currentCtx,
      lastMovedCards,
      lastScryLookedAtCount,
      lastReferenceAmount,
      lastMovedCountByPlayer,
      lastStepOutcome,
      lastActionOutcome,
      replayMutations,
      haltedForPlayerChoice,
      automationGapSequence,
    } = pickMainLoopFamilyCore(ctx));
  };

  const setLastStepOutcome: MainLoopSetLastStepOutcomeFn = (handledStep, kind, metadata) => {
    flushLets();
    ctx.setLastStepOutcome(handledStep, kind, metadata);
    ({
      nextState,
      currentCtx,
      lastMovedCards,
      lastScryLookedAtCount,
      lastReferenceAmount,
      lastMovedCountByPlayer,
      lastStepOutcome,
      lastActionOutcome,
      replayMutations,
      haltedForPlayerChoice,
      automationGapSequence,
    } = pickMainLoopFamilyCore(ctx));
  };

  const applyModifyPtStepResult: MainLoopApplyModifyPtFn = (handledStep, result) => {
    flushLets();
    const ok = ctx.applyModifyPtStepResult(handledStep, result);
    ({
      nextState,
      currentCtx,
      lastMovedCards,
      lastScryLookedAtCount,
      lastReferenceAmount,
      lastMovedCountByPlayer,
      lastStepOutcome,
      lastActionOutcome,
      replayMutations,
      haltedForPlayerChoice,
      automationGapSequence,
    } = pickMainLoopFamilyCore(ctx));
    return ok;
  };

  switch (step.kind) {
      case 'player_choice': {
        const det = tryApplyDeterministicPlayerChoiceStep(nextState, step, currentCtx, lastMovedCards);
        if (det) { nextState = det.state; currentCtx = det.ctx; if (det.lastMovedCards) lastMovedCards = det.lastMovedCards; log.push(...det.log); setLastStepOutcome(step, 'applied'); appliedSteps.push(step); break; }
        if (step.choice === 'letter') {
          const chosenLetter = String(currentCtx.selectorContext?.chosenLetter || '').trim();
          if (!chosenLetter) {
            recordSkippedStep(
              step,
              `Skipped player choice (${step.choice}): ${step.raw}`,
              'player_choice_required',
              {
                classification: 'player_choice',
                metadata: {
                  choice: step.choice,
                  options: Array.isArray(step.options) ? [...step.options] : undefined,
                },
              }
            );
            break;
          }

          currentCtx = {
            ...currentCtx,
            selectorContext: {
              ...(currentCtx.selectorContext || {}),
              chosenLetter: chosenLetter.slice(0, 1),
            },
          };
          setLastStepOutcome(step, 'applied');
          log.push(`Chose letter ${chosenLetter.slice(0, 1).toUpperCase()}`);
          appliedSteps.push(step);
          break;
        }

        if (step.choice === 'odd_even') {
          const chosenOddEven = String(currentCtx.selectorContext?.chosenOddEven || '').trim().toLowerCase();
          if (chosenOddEven !== 'odd' && chosenOddEven !== 'even') {
            recordSkippedStep(
              step,
              `Skipped player choice (${step.choice}): ${step.raw}`,
              'player_choice_required',
              {
                classification: 'player_choice',
                metadata: {
                  choice: step.choice,
                  options: Array.isArray(step.options) ? [...step.options] : undefined,
                },
              }
            );
            break;
          }

          currentCtx = {
            ...currentCtx,
            selectorContext: {
              ...(currentCtx.selectorContext || {}),
              chosenOddEven: chosenOddEven as 'odd' | 'even',
            },
          };
          setLastStepOutcome(step, 'applied');
          log.push(`Chose ${chosenOddEven}`);
          appliedSteps.push(step);
          break;
        }

        {
          const isKeywordCounterFromAmongChoice =
            step.choice === 'generic'
            && /counter from among/i.test(String(step.raw || ''))
            && Array.isArray(step.options)
            && step.options.length > 0;
          if (isKeywordCounterFromAmongChoice) {
            recordSkippedStep(
              step,
              `Skipped player choice (${step.choice}): ${step.raw}`,
              'player_choice_required',
              {
                classification: 'player_choice',
                metadata: {
                  choice: step.choice,
                  options: Array.isArray(step.options) ? [...step.options] : undefined,
                },
              },
            );
            break;
          }

          // "Choose a permanent type" / "Choose hexproof or indestructible" answered by the server: later steps
          // were rewritten with the answer (oracleIRExecutorChosenCardTypeText).
          const typeOrKeywordChoice = parseChosenTypeOrKeywordChoice(step.raw);
          const chosenTypeOrKeyword = typeOrKeywordChoice?.kind === 'card_type'
            ? String((currentCtx.selectorContext as any)?.chosenCardType || '').trim()
            : typeOrKeywordChoice?.kind === 'keyword'
              ? String((currentCtx.selectorContext as any)?.chosenKeyword || '').trim()
              : '';
          if (chosenTypeOrKeyword) {
            setLastStepOutcome(step, 'applied');
            log.push(`Chose ${chosenTypeOrKeyword}`);
            appliedSteps.push(step);
            break;
          }
          // "Choose a player" answered by the server: "that player" reads targetPlayerId (Spectral Searchlight).
          const chosenPlayerId = String((currentCtx.selectorContext as any)?.chosenPlayerId || '').trim();
          if (chosenPlayerId && /^choose (?:a|an|another|one) (?:player|opponent)\.?$/i.test(String(step.raw || '').trim())) {
            currentCtx = { ...currentCtx, targetPlayerId: chosenPlayerId as any };
            setLastStepOutcome(step, 'applied');
            log.push(`Chose player ${chosenPlayerId}`);
            appliedSteps.push(step);
            break;
          }
          const chosenObjectIds = Array.isArray(currentCtx.selectorContext?.chosenObjectIds)
            ? currentCtx.selectorContext.chosenObjectIds.map((id) => String(id || '').trim()).filter(Boolean)
            : [];
          const normalizedChoiceRaw = String(step.raw || '')
            .replace(/\u2019/g, "'")
            .trim()
            .toLowerCase();
          if (/^choose a counter on target permanent or suspended card\.?$/.test(normalizedChoiceRaw)) {
            const targetId = String(
              currentCtx.targetPermanentId
              || currentCtx.selectorContext?.targetPermanentId
              || currentCtx.targetCreatureId
              || '',
            ).trim();
            const targetPermanent = ((nextState.battlefield || []) as any[])
              .find((perm) => String(perm?.id || '').trim() === targetId);
            const counterTypes = Object.entries((targetPermanent?.counters || {}) as Record<string, unknown>)
              .filter(([, amount]) => Number(amount) > 0)
              .map(([kind]) => kind);
            const chosenCounter = chosenObjectIds.find((id) =>
              id && id !== 'remove' && id !== 'add' && (counterTypes.length === 0 || counterTypes.includes(id)),
            );
            if (!chosenCounter) {
              recordSkippedStep(
                step,
                `Skipped player choice (${step.choice}): ${step.raw}`,
                'player_choice_required',
                { classification: 'player_choice' },
              );
              break;
            }
            (nextState as any).oracleIrChosenCounterType = chosenCounter;
            setLastStepOutcome(step, 'applied');
            log.push(`Chose ${chosenCounter} counter`);
            appliedSteps.push(step);
            break;
          }
          if (/^remove that counter or put another of those counters on it\.?$/.test(normalizedChoiceRaw)) {
            const action = chosenObjectIds.find((id) => id === 'remove' || id === 'add');
            if (!action) {
              recordSkippedStep(
                step,
                `Skipped player choice (${step.choice}): ${step.raw}`,
                'player_choice_required',
                { classification: 'player_choice' },
              );
              break;
            }
            (nextState as any).oracleIrChosenCounterAction = action;
            currentCtx = {
              ...currentCtx,
              selectorContext: {
                ...(currentCtx.selectorContext || {}),
                chosenObjectIds: [action],
              },
            };
            setLastStepOutcome(step, 'applied');
            log.push(action === 'add' ? 'Chose to put another counter' : 'Chose to remove that counter');
            appliedSteps.push(step);
            break;
          }
          const amongThemChoice = /\bfrom among them\b/.test(normalizedChoiceRaw);
          const contextualCardIds = amongThemChoice
            ? new Set(
                (resolveAntecedentContextualCards(currentCtx) as any[])
                  .map((card) => String(card?.id || '').trim())
                  .filter(Boolean),
              )
            : null;
          const validAmongThemChoice =
            !amongThemChoice
            || (
              chosenObjectIds.length > 0
              && chosenObjectIds.every((id) => contextualCardIds?.has(id))
            );
          const exactCountMatch = normalizedChoiceRaw.match(
            /^choose exactly (two|three|four|five|\d+) (?:target )?(?:creatures|creature cards|cards|permanents)(?: you control)?$/
          );
          const requiredCount = exactCountMatch
            ? ({ two: 2, three: 3, four: 4, five: 5 } as Record<string, number>)[String(exactCountMatch[1] || '').toLowerCase()] ??
              Number(exactCountMatch[1])
            : null;
          const creaturesYouControl = /^choose exactly (?:two|three|four|five|\d+) creatures you control$/i.test(
            normalizedChoiceRaw,
          );
          const controlledCreatureIds = creaturesYouControl
            ? ((nextState.battlefield || []) as any[])
                .filter((perm) => String(perm?.controller || '').trim() === String(currentCtx.controllerId || '').trim())
                .filter((perm) => isExecutorCreature(perm))
                .map((perm) => String(perm?.id || '').trim())
                .filter(Boolean)
            : [];
          const usableChosenIds = creaturesYouControl
            ? chosenObjectIds.filter((id) => controlledCreatureIds.includes(id))
            : chosenObjectIds;
          const autoChosenIds =
            creaturesYouControl && requiredCount !== null && usableChosenIds.length < requiredCount
              && currentCtx.interactivePlayerChoices !== true
              ? controlledCreatureIds.slice(0, requiredCount)
              : usableChosenIds;
          if (
            validAmongThemChoice &&
            autoChosenIds.length > 0 &&
            (requiredCount === null || autoChosenIds.length >= requiredCount)
          ) {
            const boundIds =
              requiredCount === null ? autoChosenIds : autoChosenIds.slice(0, Math.max(0, requiredCount));
            currentCtx = {
              ...currentCtx,
              selectorContext: {
                ...(currentCtx.selectorContext || {}),
                chosenObjectIds: boundIds,
              },
            };
            setLastStepOutcome(step, 'applied');
            log.push(`Chose ${boundIds.length} object(s) for player choice: ${step.raw}`);
            appliedSteps.push(step);
            break;
          }
        }

        recordSkippedStep(
          step,
          `Skipped player choice (${step.choice}): ${step.raw}`,
          'player_choice_required',
          {
            classification: 'player_choice',
            metadata: {
              choice: step.choice,
              options: Array.isArray(step.options) ? [...step.options] : undefined,
            },
          }
        );
        break;
      }
      case 'choose_target_creature': {
        const boundIds: string[] = [];
        const seen = new Set<string>();
        const collect = (value: unknown) => {
          const id = typeof value === 'string' || typeof value === 'number'
            ? String(value).trim()
            : String((value as any)?.id || (value as any)?.permanentId || (value as any)?.cardId || '').trim();
          if (!id || seen.has(id)) return;
          seen.add(id);
          boundIds.push(id);
        };
        for (const id of getChosenObjectIds(currentCtx)) collect(id);
        for (const value of (Array.isArray((currentCtx as any).targetIds) ? (currentCtx as any).targetIds : [])) collect(value);
        for (const value of (Array.isArray((currentCtx as any).targets) ? (currentCtx as any).targets : [])) collect(value);
        const choiceText = String((step.target as any)?.text || step.raw || '');
        const anyTargetChoice = /^(?:choose\s+)?any target\.?$/i.test(choiceText.trim());
        if (anyTargetChoice && boundIds.length > 0) {
          const playerIds = new Set(((nextState.players || []) as any[]).map((player) => String(player?.id || '').trim()));
          const permanentIds = new Set(((nextState.battlefield || []) as any[]).map((perm) => String(perm?.id || '').trim()));
          const legal = boundIds.filter((id) => playerIds.has(id) || permanentIds.has(id));
          const chosen = legal.length > 0 ? legal : boundIds;
          const first = chosen[0];
          currentCtx = {
            ...currentCtx,
            ...(playerIds.has(first) ? { targetPlayerId: first } : { targetPermanentId: first }),
            selectorContext: {
              ...(currentCtx.selectorContext || {}),
              chosenObjectIds: chosen,
              ...(playerIds.has(first) ? { targetPlayerId: first } : { targetPermanentId: first }),
            },
          };
          setLastStepOutcome(step, 'applied');
          log.push(`Chose any target ${chosen.join(', ')}`);
          appliedSteps.push(step);
          break;
        }
        const choosesStackObject = /\btarget\s+(?:[a-z-]+\s+)*(?:spell or ability|spells?|abilit(?:y|ies))\b/i.test(choiceText);
        if (choosesStackObject) {
          const stackIds = new Set(
            getStackItems((nextState as any)?.stack)
              .map((item: any) => String(item?.id || '').trim())
              .filter(Boolean),
          );
          const sourceId = String(currentCtx.sourceId || '').trim();
          if (sourceId) stackIds.delete(sourceId);
          const boundSpellId = String(
            currentCtx.targetSpellId || currentCtx.selectorContext?.targetSpellId || '',
          ).trim();
          const chosenSpellId = (boundSpellId && stackIds.has(boundSpellId) ? boundSpellId : '')
            || boundIds.find((id) => stackIds.has(id))
            || (stackIds.size === 1 ? [...stackIds][0] : '');
          if (!chosenSpellId) {
            recordSkippedStep(
              step,
              `Skipped choose target spell (requires player choice): ${step.raw}`,
              'player_choice_required',
              { classification: 'player_choice' },
            );
            break;
          }
          currentCtx = {
            ...currentCtx,
            targetSpellId: chosenSpellId,
            selectorContext: {
              ...(currentCtx.selectorContext || {}),
              targetSpellId: chosenSpellId,
              chosenObjectIds: [chosenSpellId],
            },
          };
          setLastStepOutcome(step, 'applied');
          log.push(`Chose target spell ${chosenSpellId}`);
          appliedSteps.push(step);
          break;
        }
        // "choose target creature card in your graveyard" (Bortuk Bonerattle): bind the chosen graveyard card.
        const graveyardCardIds = pickBoundGraveyardCardTargetIds(
          nextState, String((step.target as any)?.text || step.raw || ''), String(currentCtx.controllerId || '').trim(), boundIds,
        );
        if (graveyardCardIds && graveyardCardIds.length > 0) {
          currentCtx = {
            ...currentCtx,
            selectorContext: { ...(currentCtx.selectorContext || {}), chosenObjectIds: graveyardCardIds },
          };
          setLastStepOutcome(step, 'applied');
          log.push(`Chose target card ${graveyardCardIds.join(', ')}`);
          appliedSteps.push(step);
          break;
        }
        // Only pre-bound ids that are legal for this choice count: creatures on the battlefield that match
        // the controller restriction ("an opponent controls" / "you control"). Anything else (e.g. graveyard
        // or hand ids bound by an earlier step) falls through to the normal single-target resolver.
        {
          const targetText = String((step.target as any)?.text || step.raw || '').toLowerCase();
          const controllerId = String(currentCtx.controllerId || '').trim();
          const wantsYoursAndOpponent = /target creature you control and target creature an opponent controls/.test(targetText);
          const wantOpponent = !wantsYoursAndOpponent
            && /\b(?:an opponent controls|you don't control|you do not control)\b/.test(targetText);
          const wantYours = !wantOpponent && !wantsYoursAndOpponent && /\byou control\b/.test(targetText);
          const byId = new Map<string, any>();
          for (const permanent of ((nextState as any).battlefield || []) as any[]) {
            const id = String(permanent?.id || '').trim();
            if (id) byId.set(id, permanent);
          }
          const legal = boundIds.filter((id) => {
            const permanent = byId.get(id);
            const typeLine = String(permanent?.card?.type_line || permanent?.type_line || '').toLowerCase();
            const wantsWalker = /\bplaneswalkers?\b/.test(targetText);
            if (!permanent || (!isExecutorCreature(permanent) && !(wantsWalker && typeLine.includes('planeswalker')))) return false;
            const owner = String(permanent.controller || permanent.controllerId || permanent.owner || '').trim();
            if (wantOpponent && controllerId && owner === controllerId) return false;
            if (wantYours && controllerId && owner !== controllerId) return false;
            return true;
          });
          // A single "target creature" with several candidates still bound is ambiguous; let the
          // resolver (which applies the controller pool) pick instead of binding all of them.
          const singular = !wantsYoursAndOpponent
            && !/\btargets\b|\bcreatures\b|\bpermanents\b|\bany number\b|\bup to\b|\b(?:two|three|four|five)\b/.test(targetText);
          if (wantsYoursAndOpponent) {
            const yours = ((nextState as any).battlefield || []).filter((perm: any) =>
              isExecutorCreature(perm) && String(perm?.controller || '').trim() === controllerId,
            );
            const theirs = ((nextState as any).battlefield || []).filter((perm: any) =>
              isExecutorCreature(perm) && String(perm?.controller || '').trim() && String(perm?.controller || '').trim() !== controllerId,
            );
            const boundYours = legal.find((id) => yours.some((perm: any) => String(perm?.id || '') === id))
              || String(yours[0]?.id || '');
            const boundTheirs = legal.find((id) => theirs.some((perm: any) => String(perm?.id || '') === id))
              || String((currentCtx as any).combatOpponentCreatureId || theirs[0]?.id || '');
            boundIds.splice(0, boundIds.length, ...[boundYours, boundTheirs].filter(Boolean));
          } else {
            boundIds.splice(0, boundIds.length, ...(singular && legal.length > 1 ? [] : legal));
          }
        }
        if (boundIds.length > 0) {
          currentCtx = {
            ...currentCtx,
            targetCreatureId: boundIds[0],
            targetPermanentId: boundIds[0],
            selectorContext: {
              ...(currentCtx.selectorContext || {}),
              chosenObjectIds: boundIds,
            },
          };
          setLastStepOutcome(step, 'applied');
          log.push(`Chose target${boundIds.length > 1 ? 's' : ''} ${boundIds.join(', ')}`);
          appliedSteps.push(step);
          break;
        }
        const chosenTargetId = String(resolveSingleCreatureTargetId(nextState, step.target, currentCtx) || '').trim();
        if (!chosenTargetId) {
          if ((step as any).optional === true) {
            setLastStepOutcome(step, 'applied');
            log.push(`Chose no targets: ${step.raw}`);
            appliedSteps.push(step);
            break;
          }
          recordSkippedStep(
            step,
            `Skipped choose target creature (requires player choice): ${step.raw}`,
            'player_choice_required',
            {
              classification: 'player_choice',
              metadata: { haltForPlayerChoice: true },
            }
          );
          break;
        }

        currentCtx = {
          ...currentCtx,
          targetCreatureId: chosenTargetId,
          targetPermanentId: chosenTargetId,
          selectorContext: {
            ...(currentCtx.selectorContext || {}),
            chosenObjectIds: [chosenTargetId],
            targetCreatureId: chosenTargetId,
            targetPermanentId: chosenTargetId,
          },
        };
        setLastStepOutcome(step, 'applied');
        log.push(`Chose target creature ${chosenTargetId}`);
        appliedSteps.push(step);
        break;
      }
      case 'create_emblem': {
        const result = applyCreateEmblemStep(nextState, step, currentCtx);
        applyHandledStepResult(step, result);
        break;
      }
      case 'proliferate': {
        const result = tryApplyAfterLaterNextResidualStep(nextState, step, currentCtx) ?? applyProliferateStep(nextState, step, currentCtx);
        applyHandledStepResult(step, result);
        break;
      }
      case 'redistribute_life_totals': {
        const result = applyRedistributeLifeTotalsStep(nextState, step, currentCtx);
        applyHandledStepResult(step, result);
        break;
      }
      case 'investigate': {
        const result = tryApplyLaterFollowNextResidualStep(nextState, step, currentCtx) ?? applyInvestigateStep(nextState, step, currentCtx);
        applyHandledStepResult(step, result);
        break;
      }
      case 'blight': {
        const result = applyBlightStep(nextState, step, currentCtx);
        applyHandledStepResult(step, result);
        break;
      }
      case 'populate': {
        const result = applyPopulateStep(nextState, step, currentCtx);
        applyHandledStepResult(step, result);
        break;
      }
      case 'paradigm': {
        setLastStepOutcome(step, 'applied');
        log.push(`Registered paradigm: ${step.raw}`);
        appliedSteps.push(step);
        break;
      }
      case 'ring_tempts_you': {
        const result = applyRingTemptsYouStep(nextState, step, currentCtx);
        applyHandledStepResult(step, result);
        break;
      }
      case 'time_travel': {
        const result = applyTimeTravelStep(nextState, step, currentCtx);
        applyHandledStepResult(step, result);
        break;
      }
      case 'suspect': {
        const result = applySuspectStep(nextState, step, currentCtx, {
          lastMovedBattlefieldPermanentIds,
          lastMovedCards,
        });
        applyHandledStepResult(step, result);
        break;
      }
      case 'become_renowned': {
        const result = applyBecomeRenownedStep(nextState, step, currentCtx, {
          lastMovedBattlefieldPermanentIds,
          lastMovedCards,
        });
        applyHandledStepResult(step, result);
        break;
      }
      case 'gain_class_level': {
        const result = applyGainClassLevelStep(nextState, step, currentCtx);
        applyHandledStepResult(step, result);
        break;
      }
      case 'monstrosity': {
        const result = applyMonstrosityStep(nextState, step, currentCtx, {
          lastMovedBattlefieldPermanentIds,
          lastMovedCards,
        });
        applyHandledStepResult(step, result);
        break;
      }
      case 'turn_face_up': {
        const result = tryApplyPyxisLinkedExileFaceUpStep(nextState, step, currentCtx) ?? applyTurnFaceUpStep(nextState, step, currentCtx, {
          lastMovedBattlefieldPermanentIds,
          lastMovedCards,
        });
        applyHandledStepResult(step, result);
        break;
      }
      case 'turn_face_down': {
        const result = applyTurnFaceDownStep(nextState, step, currentCtx, {
          lastMovedBattlefieldPermanentIds,
          lastMovedCards,
          lastDiscardedCards,
        });
        applyHandledStepResult(step, result);
        break;
      }
      case 'copy_permanent': {
        const result = applyCopyPermanentStep(nextState, step, currentCtx, {
          lastMovedBattlefieldPermanentIds,
          lastMovedCards,
        });
        applyHandledStepResult(step, result);
        break;
      }
      case 'scry': {
        const result = tryApplyAfterLaterNextResidualStep(nextState, step, currentCtx) ?? applyScryStep(nextState, step, currentCtx);
        applyHandledStepResult(step, result, (appliedResult) => {
          lastScryLookedAtCount = Math.max(0, Number(appliedResult.lastScryLookedAtCount) || 0);
          if (Array.isArray(appliedResult.lastMovedCards) && appliedResult.lastMovedCards.length > 0) {
            lastMovedCards = [...appliedResult.lastMovedCards];
            currentCtx = { ...currentCtx, lastMovedCards };
          }
        });
        break;
      }
      case 'surveil': {
        const result = applySurveilStep(nextState, step, currentCtx);
        applyHandledStepResult(step, result, (appliedResult) => {
          if (Array.isArray(appliedResult.lastMovedCards) && appliedResult.lastMovedCards.length > 0) {
            lastMovedCards = [...appliedResult.lastMovedCards];
            currentCtx = { ...currentCtx, lastMovedCards };
          }
        });
        break;
      }
      case 'fateseal': {
        const result = applyFatesealStep(nextState, step, currentCtx);
        applyHandledStepResult(step, result);
        break;
      }
      case 'vote': {
        const result = applyVoteStep(nextState, step, currentCtx);
        applyHandledStepResult(step, result);
        break;
      }
      case 'look_top': {
        const result = applyLookTopStep(nextState, step, currentCtx);
        applyHandledStepResult(step, result, (appliedResult) => {
          if (appliedResult.lastTopLibraryOwnerId) {
            currentCtx = { ...currentCtx, lastTopLibraryOwnerId: appliedResult.lastTopLibraryOwnerId };
          }
          if (Array.isArray(appliedResult.lastMovedCards) && appliedResult.lastMovedCards.length > 0) {
            lastMovedCards = [...appliedResult.lastMovedCards];
            currentCtx = { ...currentCtx, lastMovedCards };
          }
          if (Array.isArray((appliedResult as any).lastLookedCards) && (appliedResult as any).lastLookedCards.length > 0) {
            currentCtx = { ...currentCtx, lastLookedCards: [...(appliedResult as any).lastLookedCards] };
          }
        });
        break;
      }
      case 'reveal_top': {
        if (lastMovedCountByPlayer) {
          currentCtx = { ...currentCtx, lastMovedCountByPlayer };
        }
        if (Array.isArray(lastMovedCards) && lastMovedCards.length > 0) {
          currentCtx = { ...currentCtx, lastMovedCards };
        }
        const result = tryApplyLaterFollowNextResidualStep(nextState, step, currentCtx) ?? tryApplyClearTheLandRevealStep(nextState, step, currentCtx) ?? applyRevealTopStep(nextState, step, currentCtx, lastMovedCountByPlayer);
        applyHandledStepResult(step, result, (appliedResult) => {
          if (typeof appliedResult.lastRevealedCardCount === 'number') {
            lastRevealedCardCount = Math.max(0, Number(appliedResult.lastRevealedCardCount) || 0);
          }
          if (appliedResult.lastTopLibraryOwnerId) {
            currentCtx = { ...currentCtx, lastTopLibraryOwnerId: appliedResult.lastTopLibraryOwnerId };
          }
          if (Array.isArray(appliedResult.lastMovedCards) && appliedResult.lastMovedCards.length > 0) {
            lastMovedCards = [...appliedResult.lastMovedCards];
            currentCtx = { ...currentCtx, lastMovedCards };
          }
          if (Array.isArray((appliedResult as any).lastExiledCards) && (appliedResult as any).lastExiledCards.length > 0) {
            lastExiledCards = [...(appliedResult as any).lastExiledCards];
            currentCtx = { ...currentCtx, lastExiledCards };
          }
          if (Array.isArray((appliedResult as any).lastRevealedCards) && (appliedResult as any).lastRevealedCards.length > 0) {
            currentCtx = {
              ...currentCtx,
              lastRevealedCards: [...(appliedResult as any).lastRevealedCards],
            };
          } else if (lastRevealedCardCount > 0 && Array.isArray(appliedResult.lastMovedCards) && appliedResult.lastMovedCards.length > 0) {
            currentCtx = {
              ...currentCtx,
              lastRevealedCards: [...appliedResult.lastMovedCards],
            };
          }
        });
        break;
      }
      case 'look_select_top': {
        const result = applyLookSelectTopStep(nextState, step, currentCtx);
        applyHandledStepResult(step, result, (appliedResult) => {
          if (Array.isArray(appliedResult.lastMovedCards)) {
            lastMovedCards = [...appliedResult.lastMovedCards];
            currentCtx = { ...currentCtx, lastMovedCards };
          }
        });
        break;
      }
      case 'look_choose_from_top': {
        const result = applyLookChooseFromTopStep(nextState, step, currentCtx, {
          lastRevealedCardCount,
          lastDiscardedCardCount,
          lastDiscardedCards,
          lastExiledCardCount,
          lastExiledCards,
          lastMovedCards,
          lastGoadedCreatures,
          lastSacrificedCreaturesPowerTotal,
          lastSacrificedPermanents,
          lastExcessDamageDealtThisWay,
          lastScryLookedAtCount,
          lastTappedMatchingPermanentCount,
          lastReferenceAmount,
        });
        applyHandledStepResult(step, result, (appliedResult) => {
          lastMovedCards = Array.isArray(appliedResult.lastMovedCards)
            ? [...appliedResult.lastMovedCards]
            : lastMovedCards;
          currentCtx = { ...currentCtx, lastMovedCards };
        });
        break;
      }
      case 'explore': {
        const result = tryApplyLaterFollowNextResidualStep(nextState, step, currentCtx) ?? applyExploreStep(nextState, step, currentCtx);
        applyHandledStepResult(step, result);
        break;
      }
      case 'manifest_dread': {
        const result = applyManifestDreadStep(nextState, step, currentCtx);
        applyHandledStepResult(step, result, (appliedResult) => {
          lastMovedCards = Array.isArray(appliedResult.lastMovedCards) ? [...appliedResult.lastMovedCards] : lastMovedCards;
          currentCtx = { ...currentCtx, lastMovedCards };
        });
        break;
      }
      case 'connive': {
        const result = applyConniveStep(nextState, step, currentCtx, {
          lastRevealedCardCount,
          lastDiscardedCardCount,
          lastDiscardedCards,
          lastExiledCardCount,
          lastExiledCards,
          lastMovedCards,
          lastGoadedCreatures,
          lastSacrificedCreaturesPowerTotal,
          lastSacrificedPermanents,
          lastExcessDamageDealtThisWay,
          lastScryLookedAtCount,
          lastTappedMatchingPermanentCount,
          lastReferenceAmount,
        });
        applyHandledStepResult(step, result, (appliedResult) => {
          lastDiscardedCardCount = Math.max(0, Number(appliedResult.lastDiscardedCardCount) || 0);
          lastDiscardedCards = Array.isArray(appliedResult.lastDiscardedCards)
            ? [...appliedResult.lastDiscardedCards]
            : [];
          lastMovedCards = Array.isArray(appliedResult.lastMovedCards)
            ? [...appliedResult.lastMovedCards]
            : lastMovedCards;
          lastReferenceAmount = lastDiscardedCardCount;
          currentCtx = {
            ...currentCtx,
            lastDiscardedCards,
            lastMovedCards,
            referenceAmount: lastReferenceAmount,
          };
        });
        break;
      }
      case 'put_on_bottom': {
        const result = applyPutOnBottomStep(nextState, step, currentCtx);
        applyHandledStepResult(step, result);
        break;
      }
    default:
      return undefined;
  }
  flushLets();
  return true;
}
