// server/src/state/modules/oracleIrServerZoneSync-handlers/oracleIrServerOpponentMayCastFromHandPrompts.ts
// Origin: oracleIrServerChoiceFamilyPrompts.ts
// Cluster: hand free-cast prompt for opponent_may_cast_from_hand_copy_or_draw
//   (Cmdr. Troi: opponent may cast from hand; if they do you copy; if not you draw).
// Public: queueOpponentMayCastFromHandCopyOrDrawPrompts
// Leaf must not import oracleIrServerZoneSync.ts or the handlers index.

import type { PlayerID } from '../../../../../shared/src/index.js';
import type { OracleEffectStep } from '../../../../../rules-engine/src/oracleIR.js';
import type {
  OracleIRExecutionContext,
  OracleIRExecutionResult,
} from '../../../../../rules-engine/src/oracleIRExecutor.js';
import { resolvePlayers } from '../../../../../rules-engine/src/oracleIRExecutorPlayerResolvePlayers.js';
import type { GameContext } from '../../context.js';
import { debug, debugWarn } from '../../../utils/debug.js';
import { ResolutionQueueManager, ResolutionStepType } from '../../resolution/index.js';
import { appendQueuedResolutionPromptEvent } from '../resolutionPromptEvents.js';
import { attachOracleIrResumeMetadata } from '../oracleIrServerPromptResumeUtils.js';

type TroiStep = Extract<OracleEffectStep, { kind: 'opponent_may_cast_from_hand_copy_or_draw' }>;

function readPlayerHand(state: any, playerId: string): any[] {
  const zoneHand = state?.zones?.[playerId]?.hand;
  if (Array.isArray(zoneHand) && zoneHand.length > 0) return zoneHand;
  const player = (Array.isArray(state?.players) ? state.players : [])
    .find((entry: any) => String(entry?.id || '') === playerId);
  return Array.isArray(player?.hand) ? player.hand : [];
}

function isCastableSpellCard(card: any): boolean {
  const typeLine = String(card?.type_line || card?.card?.type_line || '').toLowerCase();
  if (!typeLine) return true;
  if (/\bland\b/.test(typeLine) && !/\b(creature|artifact|enchantment|planeswalker|battle|instant|sorcery|kindred)\b/.test(typeLine)) {
    return false;
  }
  return true;
}

function activePlayerId(state: any): string {
  return String(
    state?.turnPlayer
    || state?.activePlayerId
    || state?.activePlayer
    || (Array.isArray(state?.players) ? state.players[state?.activePlayerIndex || 0]?.id : '')
    || '',
  ).trim();
}

function resolveOpponentId(
  state: any,
  step: TroiStep,
  irCtx: OracleIRExecutionContext | undefined,
  controller: string,
): string {
  const fromCtx = String(
    irCtx?.targetPlayerId
    || (irCtx?.selectorContext as any)?.targetPlayerId
    || (irCtx?.selectorContext as any)?.targetOpponentId
    || '',
  ).trim();
  if (fromCtx) return fromCtx;

  const opponents = resolvePlayers(state, step.who || { kind: 'target_opponent' }, {
    ...(irCtx || {}),
    controllerId: String(irCtx?.controllerId || controller),
  } as OracleIRExecutionContext)
    .map((id) => String(id || '').trim())
    .filter(Boolean);

  if (step.whoseTurnItIs) {
    const active = activePlayerId(state);
    const match = opponents.find((id) => id === active);
    if (match) return match;
    if (active && active !== controller) return active;
  }
  return opponents[0] || '';
}

export function queueOpponentMayCastFromHandCopyOrDrawPrompts(
  ctx: GameContext,
  options: {
    controller: PlayerID;
    card: any;
    effectiveCard: any;
    item: any;
    gameId: string;
    step: TroiStep;
    result: OracleIRExecutionResult;
    irCtx?: OracleIRExecutionContext;
  },
): void {
  const state = (ctx as any).state;
  const gameId = options.gameId;
  if (!gameId || gameId === 'unknown' || (ctx as any).isReplaying) return;

  const controller = String(options.controller || '').trim();
  const sourceId = String(options.irCtx?.sourceId || options.item?.id || options.card?.id || options.effectiveCard?.id || '').trim() || undefined;
  const sourceName = String(options.effectiveCard?.name || options.card?.name || 'Ability').trim() || 'Ability';
  const opponentId = resolveOpponentId(state, options.step, options.irCtx, controller);
  if (!opponentId) {
    debug(2, `[queueOpponentMayCastFromHand] ${sourceName}: no opponent to prompt`);
    return;
  }

  const hand = readPlayerHand(state, opponentId);
  const eligible = hand.filter(isCastableSpellCard);
  const drawCount = options.step.drawIfDeclined?.kind === 'number'
    ? Math.max(1, Math.floor(Number(options.step.drawIfDeclined.value) || 1))
    : 1;
  const allowNewTargets = options.step.allowNewTargets !== false;
  const withoutPaying = options.step.withoutPayingManaCost !== false;

  const resumeCarrier = attachOracleIrResumeMetadata(
    {
      opponentMayCastFromHandCopyOrDraw: true,
      opponentMayCastControllerId: controller,
      opponentMayCastOpponentId: opponentId,
      opponentMayCastDrawIfDeclined: drawCount,
      opponentMayCastAllowNewTargets: allowNewTargets,
      opponentMayCastWithoutPaying: withoutPaying,
      opponentMayCastSourceId: sourceId,
      opponentMayCastSourceName: sourceName,
    },
    options.result,
    {
      controller: controller as PlayerID,
      sourceId,
      sourceName,
      irCtx: options.irCtx,
    },
  );

  try {
    const step = ResolutionQueueManager.addStep(gameId, {
      type: ResolutionStepType.GRAVEYARD_SELECTION,
      playerId: opponentId as PlayerID,
      description: eligible.length === 0
        ? `${sourceName}: You have no spell to cast from your hand. Decline to let ${sourceName}'s controller draw.`
        : `${sourceName}: You may cast a spell from your hand without paying its mana cost. If you do, they copy that spell. If you don't, they draw a card.`,
      mandatory: false,
      sourceId,
      sourceName,
      sourceImage: options.effectiveCard?.image_uris?.small || options.effectiveCard?.image_uris?.normal,
      targetPlayerId: opponentId,
      destination: 'cast',
      minTargets: 0,
      maxTargets: 1,
      title: `May cast a spell for free (${sourceName})`,
      zoneLabel: 'hand',
      emptyMessage: 'No eligible spells in hand.',
      validTargets: eligible.map((card: any) => ({
        id: String(card.id || card?.card?.id || ''),
        label: String(card.name || card?.card?.name || 'Card'),
        description: String(card.type_line || card?.card?.type_line || 'Spell'),
        imageUrl: card.image_uris?.small || card.image_uris?.normal || card?.card?.image_uris?.small || card?.card?.image_uris?.normal,
        zoneOwnerId: opponentId,
      })),
      ...resumeCarrier,
      opponentMayCastFromHandCopyOrDraw: true,
      opponentMayCastControllerId: controller,
      opponentMayCastOpponentId: opponentId,
      opponentMayCastDrawIfDeclined: drawCount,
      opponentMayCastAllowNewTargets: allowNewTargets,
      opponentMayCastWithoutPaying: withoutPaying,
      oracleIrChoiceStepJson: JSON.stringify([options.step]),
    } as any);

    appendQueuedResolutionPromptEvent(ctx, {
      playerId: opponentId,
      sourceId: sourceId || String((step as any)?.sourceId || '').trim(),
      queuedResolutionStep: step,
    });
    debug(2, `[queueOpponentMayCastFromHand] ${sourceName}: queued hand free-cast for ${opponentId} (${eligible.length} eligible)`);
  } catch (err) {
    debugWarn(1, `[queueOpponentMayCastFromHand] ${sourceName} failed to queue:`, err);
  }
}
