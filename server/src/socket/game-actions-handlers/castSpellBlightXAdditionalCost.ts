import type { Socket } from "socket.io";
import type { PlayerID } from "../../../../shared/src/index.js";
import { ResolutionQueueManager, ResolutionStepType } from "../../state/resolution/index.js";
import { debug } from "../../utils/debug.js";
import { persistQueuedSpellCastStepContinuation } from "./gameActionsSpellCopyHeroicTriggers.js";

export type QueueSpellBlightXArgs = {
  game: any;
  gameId: string;
  socket: Socket;
  playerId: string;
  cardId: string;
  effectId: string;
  cardName: string;
  cardForCast: any;
  cardInHand: any;
  oracleText: string;
  blightIsOptional: boolean;
};

function creatureEffectiveToughness(perm: any): number {
  const candidates = [
    perm?.effectiveToughness,
    perm?.toughness,
    perm?.baseToughness,
    perm?.card?.toughness,
  ];
  for (const c of candidates) {
    const n = Number(c);
    if (Number.isFinite(n)) return Math.max(0, Math.floor(n));
  }
  return 0;
}

export function queueSpellBlightXAdditionalCost(args: QueueSpellBlightXArgs): void {
  const {
    game,
    gameId,
    socket,
    playerId,
    cardId,
    effectId,
    cardName,
    cardForCast,
    cardInHand,
    oracleText,
    blightIsOptional,
  } = args;

  const battlefieldNow = Array.isArray(game.state?.battlefield) ? game.state.battlefield : [];
  const ownCreatures = battlefieldNow
    .filter((p: any) => p && String(p.controller || '') === String(playerId))
    .filter((p: any) => String(p.card?.type_line || '').toLowerCase().includes('creature'));

  if (ownCreatures.length === 0 && !blightIsOptional) {
    delete (game.state as any).pendingSpellCasts?.[effectId];
    socket.emit('error', {
      code: 'CANNOT_PAY_COST',
      message: `Cannot cast ${cardName}: You must blight X, but you control no creatures.`,
    });
    return;
  }

  let maxValue = 20;
  if (/x\s+can'?t\s+be\s+greater\s+than\s+the\s+greatest\s+toughness\s+among\s+creatures\s+you\s+control/i.test(oracleText)) {
    maxValue = ownCreatures.reduce((best: number, perm: any) => Math.max(best, creatureEffectiveToughness(perm)), 0);
  }

  const pendingCast = (game.state as any).pendingSpellCasts?.[effectId];
  if (pendingCast) {
    pendingCast.pendingPaymentAfterAdditionalCost = true;
    pendingCast.additionalCostPaid = false;
    pendingCast.additionalCostMethod = 'none';
  }

  const xStep = ResolutionQueueManager.addStep(gameId, {
    type: ResolutionStepType.X_VALUE_SELECTION,
    playerId: playerId as PlayerID,
    description: `Additional cost for ${cardName}: Choose X for Blight X (0-${maxValue})`,
    mandatory: !blightIsOptional,
    sourceId: effectId,
    sourceName: cardName,
    sourceImage: cardForCast?.image_uris?.small || cardForCast?.image_uris?.normal || cardInHand?.image_uris?.small || cardInHand?.image_uris?.normal,
    minValue: 0,
    maxValue,
    defaultValue: maxValue > 0 ? 1 : 0,
    keywordBlight: true,
    keywordBlightStage: 'cast_additional_cost_choose_x',
    keywordBlightController: playerId,
    keywordBlightEffectId: effectId,
    keywordBlightCardId: cardId,
    keywordBlightCardName: cardName,
    keywordBlightOptional: blightIsOptional,
  } as any);

  persistQueuedSpellCastStepContinuation(gameId, game, {
    playerId,
    cardId,
    effectId,
    pendingSpellCast: {
      ...((game.state as any).pendingSpellCasts?.[effectId] || {}),
    },
    queuedResolutionStep: {
      ...(xStep as any),
    },
  });

  debug(2, `[requestCastSpell] Queued Blight X additional-cost X selection for ${cardName} (maxX=${maxValue})`);
}
