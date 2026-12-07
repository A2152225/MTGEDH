/**
 * socket/resolution-handlers/reflexiveTapThenTargetSelectionHandlers.ts
 *
 * OPTION_CHOICE response to the "tap up to one ..." choice queued by
 * state/modules/reflexiveTapThenTargetFollowup.ts. Taps the chosen permanent
 * (tapPermanent event), and only then puts the reflexive "When you do" ability
 * on the stack (pushTriggeredAbility event) with its target bounds. Choosing
 * nothing means the reflexive ability does not trigger (CR 603.12).
 * Then asks the next opponent's tap choice, if any.
 */
import type { Server } from "socket.io";
import { appendEvent } from "../../db/index.js";
import type { ResolutionStep, ResolutionStepResponse } from "../../state/resolution/index.js";
import { inferTriggeredAbilityTargetMetadata } from "../../state/modules/inferTriggeredAbilityTargetMetadata.js";
import { queueReflexiveTapChoice } from "../../state/modules/reflexiveTapThenTargetFollowup.js";
import { readPermanentPowerForReflexive } from "../../state/modules/reflexiveTargetBounds.js";
import { debugWarn } from "../../utils/debug.js";
import { getPlayerName } from "../util.js";

export function tryHandleReflexiveTapThenTargetChoice(
  io: Server,
  game: any,
  gameId: string,
  step: ResolutionStep,
  response: ResolutionStepResponse,
): boolean {
  if ((step as any)?.reflexiveTapThenTarget !== true) return false;
  handleReflexiveTapThenTargetSelection(io, game, gameId, step, response);
  return true;
}

function handleReflexiveTapThenTargetSelection(
  io: Server,
  game: any,
  gameId: string,
  step: ResolutionStep,
  response: ResolutionStepResponse,
): void {
  const data = step as any;
  const controllerId = String(data.reflexiveTapThenTargetController || response.playerId || '');
  const sourceName = String(data.reflexiveTapThenTargetSourceName || step.sourceName || 'Ability');
  const sourceId = String(data.reflexiveTapThenTargetSourceId || step.sourceId || '').trim();
  const followup = String(data.reflexiveTapThenTargetFollowup || '').trim();
  const thatPlayerId = String(data.reflexiveTapThenTargetPlayerId || '').trim();
  const rawSelections = response.selections as unknown;
  const selections = Array.isArray(rawSelections)
    ? (rawSelections as unknown[]).map(String)
    : (rawSelections === undefined || rawSelections === null || rawSelections === '' ? [] : [String(rawSelections)]);
  const offeredIds = new Set(((data.options || []) as any[])
    .map((entry: any) => String(entry?.id ?? entry ?? ''))
    .filter((id: string) => id && id !== 'no'));
  const pickedId = response.cancelled ? '' : String(selections[0] || '').trim();
  const chosenId = selections.length <= 1 && offeredIds.has(pickedId) ? pickedId : '';
  const battlefield = (game.state?.battlefield || []) as any[];
  const chosen = chosenId
    ? battlefield.find((perm: any) => String(perm?.id || '') === chosenId
        && String(perm?.controller || '') === controllerId
        && perm?.tapped !== true)
    : undefined;

  if (chosen && followup) {
    const tappedPower = readPermanentPowerForReflexive(chosen);
    const tapPayload = { playerId: controllerId, permanentId: chosenId };
    game.applyEvent({ type: 'tapPermanent', ...tapPayload } as any);
    try {
      appendEvent(gameId, (game as any).seq ?? 0, 'tapPermanent', tapPayload);
    } catch (err) {
      debugWarn(1, '[reflexiveTapThenTarget] Failed to persist tapPermanent:', err);
    }

    const targetMetadata = inferTriggeredAbilityTargetMetadata(followup);
    const triggerId = `trigger_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const pushPayload = {
      triggerId,
      sourceId: sourceId || null,
      ...(sourceId ? { permanentId: sourceId } : {}),
      sourceName,
      controllerId,
      description: followup,
      effect: followup,
      triggerType: 'reflexive_when_you_do',
      mandatory: !/\byou may\b/i.test(followup),
      ...targetMetadata,
      ...(thatPlayerId ? { targetPlayer: thatPlayerId } : {}),
      effectData: {
        reflexiveTargetBounds: {
          ...(thatPlayerId && /\bthat player controls\b/i.test(followup) ? { controllerId: thatPlayerId } : {}),
          ...(typeof tappedPower === 'number' && /\bpower less than or equal to the tapped [a-z]+'s power\b/i.test(followup)
            ? { maxPower: tappedPower }
            : {}),
        },
        tappedPermanentId: chosenId,
        ...(thatPlayerId ? { thatPlayerId } : {}),
      },
      ...(data.reflexiveTapThenTargetCard ? { card: data.reflexiveTapThenTargetCard } : {}),
    };
    game.applyEvent({ type: 'pushTriggeredAbility', ...pushPayload } as any);
    try {
      appendEvent(gameId, (game as any).seq ?? 0, 'pushTriggeredAbility', pushPayload);
    } catch (err) {
      debugWarn(1, '[reflexiveTapThenTarget] Failed to persist pushTriggeredAbility:', err);
    }
    io.to(gameId).emit('chat', {
      id: `m_${Date.now()}`,
      gameId,
      from: 'system',
      message: `${sourceName}: ${getPlayerName(game, controllerId)} tapped ${String(chosen.card?.name || chosen.name || 'a permanent')}.`,
      ts: Date.now(),
    });
  } else {
    io.to(gameId).emit('chat', {
      id: `m_${Date.now()}`,
      gameId,
      from: 'system',
      message: `${sourceName}: ${getPlayerName(game, controllerId)} tapped nothing.`,
      ts: Date.now(),
    });
  }

  const remaining = Array.isArray(data.reflexiveTapThenTargetRemainingPlayerIds)
    ? (data.reflexiveTapThenTargetRemainingPlayerIds as unknown[]).map(String).filter(Boolean)
    : [];
  if (remaining.length > 0) {
    queueReflexiveTapChoice(game, {
      controllerId,
      sourceName,
      sourceId,
      parsed: {
        perOpponent: true,
        selectorText: String(data.reflexiveTapThenTargetSelector || 'untapped creature you control'),
        followup,
      },
      remainingPlayerIds: remaining,
      card: data.reflexiveTapThenTargetCard,
    });
  }
  if (typeof game.bumpSeq === 'function') game.bumpSeq();
}
