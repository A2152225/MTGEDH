// Origin: oracleIrServerChoiceFamilyPrompts.ts
// Cluster: venture into the dungeon / Undercity, the Ring tempts you, and learn.
// Those steps halt as player_choice. Venture uses the existing dungeon prompt.
// Ring and learn resume the same step once a creature or a discarded card is chosen.
// Public: queueVentureRingLearnPromptsFromOracleIRResult.

import type { PlayerID } from '../../../../../shared/src/index.js';
import type { OracleEffectStep } from '../../../../../rules-engine/src/oracleIR.js';
import type {
  OracleIRExecutionContext,
  OracleIRExecutionResult,
} from '../../../../../rules-engine/src/oracleIRExecutor.js';
import type { GameContext } from '../../context.js';
import { ResolutionQueueManager, ResolutionStepType } from '../../resolution/index.js';
import { resolveVentureProgress } from '../triggerVentureUtils.js';
import { isOracleIrPlayerChoiceGap } from '../oracleIrServerPromptResumeUtils.js';
import { LEARN_DECLINE_CHOICE_ID } from '../../../../../rules-engine/src/oracleIRExecutorPlayerLearnAttractionPlaneswalkSteps.js';

function handCards(state: any, playerId: string): any[] {
  const zoneHand = state?.zones?.[playerId]?.hand;
  const player = (Array.isArray(state?.players) ? state.players : []).find(
    (entry: any) => String(entry?.id || '').trim() === playerId,
  );
  const lists = [zoneHand, player?.hand].filter(Array.isArray);
  const seen = new Set<string>();
  const cards: any[] = [];
  for (const list of lists) {
    for (const card of list) {
      const id = String(card?.id || '').trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      cards.push(card);
    }
  }
  return cards;
}

function lessonCardsOutsideGame(state: any, playerId: string): any[] {
  const player = (Array.isArray(state?.players) ? state.players : []).find(
    (entry: any) => String(entry?.id || '').trim() === playerId,
  );
  const sideboard = Array.isArray(player?.sideboard) ? player.sideboard : [];
  return sideboard.filter((card: any) => /\blesson\b/i.test(String(card?.type_line || '')));
}

function controlledCreatures(state: any, playerId: string): any[] {
  return (Array.isArray(state?.battlefield) ? state.battlefield : []).filter((perm: any) => {
    if (String(perm?.controller || '').trim() !== playerId) return false;
    if (perm?.phasedOut) return false;
    const typeLine = String(perm?.type_line || perm?.card?.type_line || '').toLowerCase();
    return /\bcreature\b/.test(typeLine);
  });
}

function choiceSteps(result: OracleIRExecutionResult, step: OracleEffectStep): OracleEffectStep[] {
  const raw = String((step as { raw?: string }).raw || '').trim();
  const tail = Array.isArray(result.pendingContinuationSteps) ? result.pendingContinuationSteps : [];
  const head = tail[0] as { kind?: string; raw?: string } | undefined;
  if (head && head.kind === step.kind && String(head.raw || '').trim() === raw) return [...tail];
  return [step, ...tail];
}

function dropVentureGaps(holders: any[], result: OracleIRExecutionResult): void {
  const matches = (gap: any) =>
    String(gap?.stepKind || '') === 'venture_into_dungeon' && isOracleIrPlayerChoiceGap(gap);
  const mutable = result as unknown as { automationGaps?: any[] };
  if (Array.isArray(mutable.automationGaps)) {
    const next = mutable.automationGaps.filter((gap) => !matches(gap));
    mutable.automationGaps.splice(0, mutable.automationGaps.length, ...next);
  }
  const seen = new Set<any>();
  for (const holder of holders) {
    const list = holder?.oracleAutomationGaps;
    if (!Array.isArray(list) || seen.has(list)) continue;
    seen.add(list);
    const next = list.filter((gap: any) => !matches(gap));
    list.splice(0, list.length, ...next);
  }
}

function queueObjectChoice(
  gameId: string,
  params: {
    controller: string;
    sourceId: string;
    sourceName: string;
    description: string;
    options: Array<{ id: string; label: string }>;
    steps: OracleEffectStep[];
    raw: string;
  },
): void {
  ResolutionQueueManager.addStep(gameId, {
    type: ResolutionStepType.OPTION_CHOICE,
    playerId: params.controller as PlayerID,
    description: params.description,
    mandatory: true,
    sourceId: params.sourceId || undefined,
    sourceName: params.sourceName,
    oracleIrSourceId: params.sourceId || undefined,
    oracleIrSourceName: params.sourceName,
    oracleIrControllerId: params.controller,
    options: params.options,
    minSelections: 1,
    maxSelections: 1,
    oracleIrChoiceStepJson: JSON.stringify(params.steps),
    oracleIrAnsweredGapRaws: [params.raw],
  } as any);
}

export function queueVentureRingLearnPromptsFromOracleIRResult(
  ctx: GameContext,
  state: any,
  result: OracleIRExecutionResult,
  params: {
    controller: PlayerID;
    sourceName?: string;
    sourceId?: string;
    irCtx?: OracleIRExecutionContext;
  },
): void {
  const gameId = String((ctx as any).gameId || '').trim();
  if (!gameId || gameId === 'unknown' || (ctx as any).isReplaying) return;
  const controller = String(params.controller || '').trim();
  const sourceId = String(params.sourceId || params.irCtx?.sourceId || '').trim();
  const sourceName = String(params.sourceName || params.irCtx?.sourceName || 'Ability').trim() || 'Ability';
  if (!controller) return;

  let ventured = false;
  const queued = new Set<string>();
  const gaps = [...(result.automationGaps || [])];
  for (const gap of gaps) {
    if (!isOracleIrPlayerChoiceGap(gap)) continue;
    const stepKind = String(gap.stepKind || '');
    const raw = String(gap.raw || '').trim();
    if (!raw || queued.has(`${stepKind}|${raw}`)) continue;

    if (stepKind === 'venture_into_dungeon') {
      if (ventured) continue;
      ventured = true;
      // The trigger bridge already ventured for this text; venturing again would advance the dungeon twice.
      if ((result as unknown as { venturedByTriggerBridge?: boolean }).venturedByTriggerBridge) continue;
      const mode = /undercity/i.test(raw) ? 'undercity' : 'dungeon';
      resolveVentureProgress(ctx, controller as PlayerID, sourceName, sourceId, mode);
      continue;
    }

    if (stepKind !== 'ring_tempts_you' && stepKind !== 'learn') continue;
    const step = (result.skippedSteps || []).find(
      (candidate) => candidate.kind === stepKind && String((candidate as { raw?: string }).raw || '').trim() === raw,
    ) as OracleEffectStep | undefined;
    if (!step) continue;

    if (stepKind === 'ring_tempts_you') {
      const creatures = controlledCreatures(state, controller);
      if (creatures.length < 2) continue;
      queued.add(`${stepKind}|${raw}`);
      queueObjectChoice(gameId, {
        controller,
        sourceId,
        sourceName,
        description: `${sourceName}: Choose a Ring-bearer.`,
        options: creatures.map((perm) => ({
          id: String(perm.id),
          label: String(perm.name || perm.card?.name || 'Creature'),
        })),
        steps: choiceSteps(result, step),
        raw,
      });
      continue;
    }

    // Learn (CR 701.48a): reveal a Lesson from outside the game, discard a card to draw a card, or do nothing.
    const cards = handCards(state, controller);
    const lessons = lessonCardsOutsideGame(state, controller);
    if (cards.length + lessons.length < 1) continue;
    queued.add(`${stepKind}|${raw}`);
    queueObjectChoice(gameId, {
      controller,
      sourceId,
      sourceName,
      description: `${sourceName}: Learn - discard a card to draw a card, put a Lesson into your hand, or do nothing.`,
      options: [
        ...cards.map((card) => ({ id: String(card.id), label: 'Discard ' + String(card.name || 'a card') + ', then draw' })),
        ...lessons.map((card) => ({ id: String(card.id), label: 'Put ' + String(card.name || 'a Lesson') + ' into your hand' })),
        { id: LEARN_DECLINE_CHOICE_ID, label: 'Do nothing' },
      ],
      steps: choiceSteps(result, step),
      raw,
    });
  }
  if (ventured) dropVentureGaps([state, (ctx as any).state, (result as any).state], result);
}
