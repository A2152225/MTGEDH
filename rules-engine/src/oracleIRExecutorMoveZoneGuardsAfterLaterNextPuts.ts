/**
 * Origin parent: rules-engine/src/oracleIRExecutorMoveZoneStepHandlers.ts
 * Cluster: leftover after-later-next graveyard/library puts —
 *   Travel Through Caradhras vote returns and Animate Dead enchanted-card return.
 * Public: tryApplyMoveZoneGuardsFromAfterLaterNextPuts
 */

import type { PlayerID } from '../../shared/src';
import type { MoveZoneGuardArgs } from './oracleIRExecutorMoveZoneGuardArgs';
import type { MoveZoneStepHandlerResult } from './oracleIRExecutorMoveZoneStepTypes';
import { getChosenObjectIds } from './oracleIRExecutorMoveZoneReferenceResolvers';
import { moveTargetedCardFromGraveyard } from './oracleIRExecutorZoneOps';
import { readPlayerZoneCards } from './oracleIRExecutorPlayerZoneAccess';
import { buildAppliedResult } from './oracleIRExecutorMoveZoneStepResultBuilders';
import { tryApplyGreatestPowerGraveyardReturn } from './oracleIRExecutorMoveZoneGuardsGreatestPowerGraveyard';

function voteCount(state: any, ctx: any, choice: string): number {
  const results = state?.lastVoteResults || ctx?.lastVoteResults || ctx?.voteChoiceCounts || {};
  const key = Object.keys(results).find((entry) => entry.toLowerCase().includes(choice));
  return Math.max(0, Number(key ? results[key] : 0) || 0);
}

export function tryApplyMoveZoneGuardsFromAfterLaterNextPuts(
  args: MoveZoneGuardArgs,
): MoveZoneStepHandlerResult | undefined {
  const { step, ctx, nextState, whatText } = args;
  const what = String(whatText || '').trim();
  const raw = String(step.raw || '').replace(/\u2019/g, "'").trim();
  const playerId = String(ctx.controllerId || 'p1') as PlayerID;
  const player = (nextState.players || []).find((entry) => String(entry?.id || '') === playerId) as any;

  const greatestPowerReturn = tryApplyGreatestPowerGraveyardReturn(args);
  if (greatestPowerReturn) return greatestPowerReturn;

  if (step.to === 'hand' && /mines of moria vote/i.test(what + ' ' + raw)) {
    const count = voteCount(nextState, ctx, 'moria') || voteCount(nextState, ctx, 'mines');
    const gy = readPlayerZoneCards(nextState, playerId, player, 'graveyard');
    const chosen = getChosenObjectIds(ctx);
    const picked = (chosen.length > 0 ? gy.filter((card) => chosen.includes(String(card?.id || ''))) : gy).slice(0, count);
    const moved: any[] = [];
    let working = nextState;
    for (const card of picked) {
      const result = moveTargetedCardFromGraveyard(working, playerId, String(card?.id || ''), { cardType: 'any' }, 'hand');
      if (result.kind !== 'applied') continue;
      working = result.state;
      moved.push(card);
    }
    return buildAppliedResult({
      state: working,
      log: [`Returned ${moved.length} graveyard card(s) for Mines of Moria votes`],
      lastMovedCards: moved,
    });
  }

  if (step.to === 'battlefield' && /^enchanted creature card$/i.test(what)) {
    const sourceId = String(ctx.sourceId || '');
    const source = ((nextState.battlefield || []) as any[]).find((perm) => String(perm?.id || '') === sourceId);
    const enchantedId = String(source?.attachedTo || source?.enchantedCardId || ctx.targetPermanentId || '');
    for (const owner of nextState.players || []) {
      const ownerId = String((owner as any)?.id || '') as PlayerID;
      const gy = readPlayerZoneCards(nextState, ownerId, owner as any, 'graveyard');
      const card = gy.find((entry) => String(entry?.id || '') === enchantedId) || gy.find((entry) => /creature/i.test(String(entry?.type_line || '')));
      if (!card) continue;
      const result = moveTargetedCardFromGraveyard(nextState, ownerId, String(card.id || ''), { cardType: 'creature' }, 'battlefield', playerId);
      if (result.kind !== 'applied') continue;
      return buildAppliedResult({
        state: result.state,
        log: [`Returned ${String(card.name || card.id)} from graveyard`],
        lastMovedCards: [card],
      });
    }
  }

  return undefined;
}
