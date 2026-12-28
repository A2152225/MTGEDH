/**
 * Origin parent: oracleIrServerChoiceFamilyPrompts.ts
 * Cluster: queue prompts for targeted_player_action residuals
 *   (opponent/player choose, may-sacrifice, guess, GY/hand choices).
 * Public: queueTargetedPlayerActionPromptsFromOracleIRResult
 * Leaf must not import oracleIrServerZoneSync.ts or the handlers index.
 */

import type { PlayerID } from '../../../../../shared/src/index.js';
import type { OracleEffectStep } from '../../../../../rules-engine/src/oracleIR.js';
import type {
  OracleIRExecutionContext,
  OracleIRExecutionResult,
} from '../../../../../rules-engine/src/oracleIRExecutor.js';
import { resolvePlayers } from '../../../../../rules-engine/src/oracleIRExecutorPlayerResolvePlayers.js';
import type { GameContext } from '../../context.js';
import { ResolutionQueueManager, ResolutionStepType } from '../../resolution/index.js';
import {
  attachOracleIrResumeMetadata,
  findSkippedOracleStep,
  isOracleIrPlayerChoiceGap,
} from '../oracleIrServerPromptResumeUtils.js';

type ActionStep = Extract<OracleEffectStep, { kind: 'targeted_player_action' }>;

function zoneCards(state: any, playerId: string, zone: 'hand' | 'graveyard' | 'exile' | 'library'): any[] {
  const fromZones = state?.zones?.[playerId]?.[zone];
  if (Array.isArray(fromZones) && fromZones.length > 0) return fromZones;
  const player = (Array.isArray(state?.players) ? state.players : []).find((entry: any) => String(entry?.id || '') === playerId);
  return Array.isArray(player?.[zone]) ? player[zone] : [];
}

function resolveActor(
  state: any,
  step: ActionStep,
  irCtx: OracleIRExecutionContext | undefined,
  controller: string,
): string {
  const raw = String(step.raw || '').toLowerCase();
  const targetPermanentId = String(irCtx?.targetPermanentId || irCtx?.targetCreatureId || '').trim();
  if (targetPermanentId && /\bits (?:owner|controller)\b/.test(raw)) {
    const perm = ((state?.battlefield || []) as any[]).find((entry) => String(entry?.id || '') === targetPermanentId);
    if (perm) return String((/\bowner\b/.test(raw) ? perm.owner : perm.controller) || perm.controller || perm.owner || '').trim();
  }
  if (/\bwhose turn it is\b/.test(raw)) {
    const active = String(state?.turnPlayer || state?.activePlayer || '').trim();
    if (active && active !== controller) return active;
  }
  const players = resolvePlayers(state, step.who || { kind: 'target_opponent' }, {
    ...(irCtx || {}),
    controllerId: String(irCtx?.controllerId || controller),
  } as OracleIRExecutionContext).map((id) => String(id || '').trim()).filter(Boolean);
  return players[0] || String(irCtx?.targetPlayerId || irCtx?.targetOpponentId || '').trim();
}

function itemsFrom(cards: readonly any[]): Array<{ id: string; label: string; description?: string; imageUrl?: string }> {
  return cards.map((card) => ({
    id: String(card?.id || ''),
    label: String(card?.name || card?.card?.name || card?.id || 'Card'),
    description: String(card?.type_line || card?.card?.type_line || ''),
    imageUrl: card?.image_uris?.normal || card?.image_uris?.small || card?.card?.image_uris?.normal,
  })).filter((item) => item.id);
}

// GRAVEYARD_SELECTION is the shared card-grid picker; these labels tell the client which zone is shown.
function targetedPlayerActionZoneLabels(action: string, sourceName: string): Record<string, string> {
  if (action === 'choose_cards' || action === 'choose_and_discard_rest' || action === 'put_creature_from_hand') {
    return { title: `${sourceName} — Select from hand`, zoneLabel: 'hand', emptyMessage: 'No valid cards in hand.' };
  }
  if (action === 'choose_revealed') {
    return { title: `${sourceName} — Select from revealed cards`, zoneLabel: 'revealed cards', emptyMessage: 'No valid cards available.' };
  }
  if (action === 'choose_exiled_put_battlefield') {
    return { title: `${sourceName} — Select from exile`, zoneLabel: 'exile', emptyMessage: 'No valid cards in exile.' };
  }
  if (action === 'choose_from_graveyard' || action === 'put_graveyard_creature_onto_battlefield') {
    return { title: `${sourceName} — Select from graveyard`, zoneLabel: 'graveyard', emptyMessage: 'No valid cards in graveyard.' };
  }
  return {};
}

export function queueTargetedPlayerActionPromptsFromOracleIRResult(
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

  const sourceName = String(params.sourceName || 'Ability').trim() || 'Ability';
  const sourceId = String(params.sourceId || '').trim() || undefined;
  const queued = new Set<string>();

  for (const gap of result.automationGaps || []) {
    if (!isOracleIrPlayerChoiceGap(gap)) continue;
    if (String(gap.stepKind || '') !== 'targeted_player_action') continue;
    const step = findSkippedOracleStep(result, gap) as ActionStep | undefined;
    if (!step || step.kind !== 'targeted_player_action') continue;
    const actor = resolveActor(state, step, params.irCtx, String(params.controller));
    if (!actor) continue;
    const key = `targeted_player_action:${step.action}:${step.raw}:${actor}`;
    if (queued.has(key)) continue;
    queued.add(key);

    const base = attachOracleIrResumeMetadata({
      playerId: actor,
      description: `${sourceName}: ${String(step.raw || '').trim()}`,
      mandatory: step.optional !== true,
      sourceId,
      sourceName,
      oracleIrChoiceStepJson: JSON.stringify([step]),
      oracleIrControllerId: params.controller,
      oracleIrSourceId: sourceId,
      oracleIrSourceName: sourceName,
      oracleIrTargetedPlayerAction: step.action,
      oracleIrTargetPermanentId: String(params.irCtx?.targetPermanentId || params.irCtx?.targetCreatureId || '').trim() || undefined,
      oracleIrTargetPlayerId: actor,
      oracleIrLastMovedCardsJson: JSON.stringify(result.lastMovedCards || params.irCtx?.lastMovedCards || []),
      oracleIrLastRevealedCardsJson: JSON.stringify((result as any).lastRevealedCards || params.irCtx?.lastRevealedCards || []),
    } as Record<string, unknown>, result, params);

    if (step.action === 'add_or_remove_each_counter_kind') {
      const targetId = String(params.irCtx?.targetPermanentId || params.irCtx?.targetCreatureId || '').trim();
      const permanent = ((state?.battlefield || []) as any[]).find((entry) => String(entry?.id || '') === targetId);
      const kinds = Object.entries((permanent?.counters || {}) as Record<string, number>)
        .filter(([, count]) => Number(count) > 0)
        .map(([kind]) => kind);
      if (kinds.length === 0) continue;
      ResolutionQueueManager.addStep(gameId, {
        ...base,
        type: ResolutionStepType.OPTION_CHOICE,
        options: kinds.flatMap((kind) => [
          { id: `add:${kind}`, label: `Put another ${kind} counter on it` },
          { id: `remove:${kind}`, label: `Remove a ${kind} counter from it` },
        ]),
        minSelections: kinds.length,
        maxSelections: kinds.length,
      } as any);
      continue;
    }

    if (
      step.action === 'may_pay_life'
      || step.action === 'may_put_on_library'
      || step.action === 'may_put_revealed_in_hand'
      || step.action === 'guess_in_hand'
      || (step.action === 'may_sacrifice' && /\bsacrifice it\b/i.test(step.raw))
    ) {
      ResolutionQueueManager.addStep(gameId, {
        ...base,
        type: ResolutionStepType.OPTION_CHOICE,
        options: step.action === 'guess_in_hand'
          ? [{ id: 'yes', label: 'Yes, that card is in your hand' }, { id: 'no', label: 'No, that card is not in your hand' }]
          : [{ id: 'yes', label: 'Yes' }, { id: 'no', label: 'No' }],
        minSelections: 1,
        maxSelections: 1,
      } as any);
      continue;
    }

    if (
      step.action === 'choose_permanents'
      || step.action === 'choose_creature_put_counters'
      || step.action === 'may_sacrifice'
      || step.action === 'exile_creature_and_graveyard'
    ) {
      const permanents = ((state?.battlefield || []) as any[]).filter((perm) => {
        if (String(perm?.controller || '') !== actor) return false;
        if (step.action === 'choose_permanents' && /creature/i.test(String(step.filterRaw || step.raw || ''))) {
          return /\bcreature\b/i.test(String(perm?.card?.type_line || perm?.type_line || ''));
        }
        return true;
      });
      const countedChoice = step.action === 'choose_permanents' && (step.amount as any)?.kind === 'number';
      const choiceCount = countedChoice ? Math.max(1, Number((step.amount as any)?.value || 1)) : permanents.length;
      ResolutionQueueManager.addStep(gameId, {
        ...base,
        type: ResolutionStepType.TARGET_SELECTION,
        validTargets: permanents.map((perm) => String(perm.id)),
        minTargets: step.optional ? 0 : (countedChoice ? choiceCount : (step.action === 'choose_permanents' ? 0 : Math.max(1, Number((step.amount as any)?.value || 1)))),
        maxTargets: countedChoice ? choiceCount : (step.action === 'choose_permanents' ? permanents.length : Math.max(1, Number((step.amount as any)?.value || 1))),
      } as any);
      continue;
    }

    const controllerId = String(params.controller);
    let pool: any[] = [];
    if (step.action === 'choose_cards' || step.action === 'choose_and_discard_rest' || step.action === 'put_creature_from_hand') {
      pool = zoneCards(state, actor, 'hand');
    } else if (step.action === 'choose_revealed') {
      pool = (params.irCtx?.lastRevealedCards || result.lastMovedCards || []) as any[];
    } else if (step.action === 'choose_from_graveyard') {
      pool = zoneCards(state, /your graveyard/i.test(step.raw) ? controllerId : actor, 'graveyard');
      if (/top two cards of your graveyard/i.test(step.raw)) pool = pool.slice(-2);
    } else if (step.action === 'put_graveyard_creature_onto_battlefield') {
      pool = zoneCards(state, controllerId, 'graveyard');
    } else if (step.action === 'choose_exiled_put_battlefield') {
      pool = [
        ...zoneCards(state, controllerId, 'exile'),
        ...zoneCards(state, actor, 'exile'),
      ];
    }

    ResolutionQueueManager.addStep(gameId, {
      ...base,
      type: ResolutionStepType.GRAVEYARD_SELECTION,
      // Shared GRAVEYARD_SELECTION picker: label it for the zone the pool actually came from.
      ...targetedPlayerActionZoneLabels(String(step.action || ''), sourceName),
      playerId: step.action === 'put_graveyard_creature_onto_battlefield' ? controllerId : actor,
      graveyardCards: itemsFrom(pool),
      minSelections: step.optional ? 0 : 1,
      maxSelections: Math.max(1, Number((step.amount as any)?.kind === 'x' ? (params.irCtx?.xValue || 1) : ((step.amount as any)?.value || 1))),
      destination: 'hand',
    } as any);
  }
}
