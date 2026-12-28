// server/src/socket/interaction-handlers/cyclingSacrificeCost.ts
// Edge of Autumn-style "Cycling—Sacrifice a land" (and any generic
// "Cycling—Sacrifice a <permanent type>"): queue the existing sacrifice
// ADDITIONAL_COST_PAYMENT prompt, sacrifice the chosen permanent, then
// discard and put cycling on the stack.
// Public: parseCyclingSacrificeCost, queueCyclingSacrificePrompt,
//   tryHandleCyclingSacrificeAdditionalCostPayment.

import type { Server } from "socket.io";
import { appendEvent } from "../../db/index.js";
import { pushCardToPlayerGraveyardWithReplacements } from "../../state/modules/graveyardEntryUtils.js";
import { ResolutionQueueManager, ResolutionStepType } from "../../state/resolution/index.js";
import { broadcastGame, emitToPlayer, getPlayerName } from "../util.js";
import { completeCyclingAfterCostPaid, CYCLING_PAY_LIFE_FLAG } from "./cyclingPayLifeCost.js";
import { getCyclingDefinitionForActivation } from "./interactionCyclingActivationDefinitions.js";

export type CyclingSacrificeCost = {
  filter: string;
  label: string;
};

export function parseCyclingSacrificeCost(cost: unknown): CyclingSacrificeCost | null {
  const raw = String(cost || '').trim().replace(/[\u2014\u2013]/g, '-');
  const match = raw.match(/^(?:cycling\s*-+\s*)?sacrifice\s+(?:a|an|one)\s+([a-z][a-z\s-]{1,30})\.?$/i);
  if (!match) return null;
  const filter = String(match[1] || '').trim().toLowerCase();
  if (!filter) return null;
  const article = /^[aeiou]/i.test(filter) ? 'an' : 'a';
  return {
    filter,
    label: `Sacrifice ${article} ${filter}`,
  };
}

function permanentMatchesCyclingSacrificeFilter(perm: any, filter: string): boolean {
  const f = String(filter || '').trim().toLowerCase();
  const typeLine = String(perm?.card?.type_line || perm?.type_line || '').toLowerCase();
  if (!f || f === 'permanent') return true;
  if (f === 'nonland permanent') return !typeLine.includes('land');
  return typeLine.includes(f);
}

export function getEligibleCyclingSacrificeTargets(game: any, playerId: string, filter: string): any[] {
  const battlefield: any[] = Array.isArray((game?.state as any)?.battlefield)
    ? (game.state as any).battlefield
    : [];
  return battlefield.filter(
    (p: any) => p && String(p.controller || '') === String(playerId) && permanentMatchesCyclingSacrificeFilter(p, filter),
  );
}

export function queueCyclingSacrificePrompt(args: {
  game: any;
  gameId: string;
  playerId: string;
  card: any;
  cardId: string;
  abilityId: string;
  sacrificeCost: CyclingSacrificeCost;
  xValue?: number;
}): boolean {
  const eligible = getEligibleCyclingSacrificeTargets(args.game, args.playerId, args.sacrificeCost.filter);
  if (eligible.length === 0) return false;

  const existing = ResolutionQueueManager
    .getStepsForPlayer(args.gameId, args.playerId as any)
    .find((step: any) =>
      step?.type === ResolutionStepType.ADDITIONAL_COST_PAYMENT
      && String(step?.costType || '') === 'sacrifice'
      && step?.[CYCLING_PAY_LIFE_FLAG] === true
      && String(step?.sourceId || step?.cardId || '') === String(args.cardId));
  if (existing) return true;

  const name = String(args.card?.name || 'Card');
  const imageUrl = args.card?.image_uris?.small || args.card?.image_uris?.normal;
  const availableTargets = eligible.map((p: any) => ({
    id: String(p.id),
    name: String(p?.card?.name || 'Permanent'),
    typeLine: String(p?.card?.type_line || ''),
    imageUrl: p?.card?.image_uris?.small || p?.card?.image_uris?.normal,
  }));

  ResolutionQueueManager.addStep(args.gameId, {
    type: ResolutionStepType.ADDITIONAL_COST_PAYMENT,
    playerId: args.playerId as any,
    sourceId: args.cardId,
    sourceName: name,
    sourceImage: imageUrl,
    description: `${args.sacrificeCost.label} to cycle ${name}.`,
    mandatory: true,
    cardId: args.cardId,
    cardName: name,
    costType: 'sacrifice',
    amount: 1,
    filter: args.sacrificeCost.filter,
    title: `${args.sacrificeCost.label} to cycle ${name}`,
    imageUrl,
    availableCards: [],
    availableTargets,
    canCancel: true,
    allowCancel: true,
    [CYCLING_PAY_LIFE_FLAG]: true,
    cyclingActivationArgs: {
      cardId: args.cardId,
      abilityId: args.abilityId,
      xValue: args.xValue,
      costPaidLabel: args.sacrificeCost.label,
    },
  } as any);
  return true;
}

export async function tryHandleCyclingSacrificeAdditionalCostPayment(
  io: Server,
  game: any,
  gameId: string,
  step: any,
  response: any,
): Promise<boolean> {
  if (step?.[CYCLING_PAY_LIFE_FLAG] !== true || String(step?.costType || '') !== 'sacrifice') {
    return false;
  }
  const pid = String(response?.playerId || step?.playerId || '');
  if (response?.cancelled) {
    broadcastGame(io, game, gameId);
    return true;
  }

  const rawSelections = response?.selections;
  const selectedIds: string[] = Array.isArray(rawSelections)
    ? rawSelections.map((id: any) => String(id || '')).filter(Boolean)
    : (typeof rawSelections === 'string' && rawSelections ? [rawSelections] : []);
  const filter = String(step?.filter || 'permanent');
  const battlefield: any[] = Array.isArray((game?.state as any)?.battlefield)
    ? (game.state as any).battlefield
    : [];
  const chosenId = selectedIds[0];
  const permIndex = chosenId
    ? battlefield.findIndex(
        (p: any) =>
          p
          && String(p.id || '') === chosenId
          && String(p.controller || '') === pid
          && permanentMatchesCyclingSacrificeFilter(p, filter),
      )
    : -1;
  if (permIndex === -1) {
    emitToPlayer(io, pid as any, 'error', {
      code: 'INVALID_SELECTION',
      message: `Select a valid ${filter} you control to sacrifice.`,
    });
    return true;
  }

  const [sacrificed] = battlefield.splice(permIndex, 1);
  const ownerId = String(sacrificed?.owner || sacrificed?.controller || pid);
  const ownerZones = (game.state as any)?.zones?.[ownerId];
  if (ownerZones && !sacrificed?.isToken) {
    ownerZones.graveyard = ownerZones.graveyard || [];
    const ctx = {
      state: game.state,
      libraries: (game as any).libraries,
      bumpSeq: typeof game.bumpSeq === 'function' ? game.bumpSeq.bind(game) : (() => {}),
      rng: (game as any).rng,
      gameId,
    } as any;
    pushCardToPlayerGraveyardWithReplacements(ctx, ownerId, sacrificed.card || sacrificed, ownerZones.graveyard);
    ownerZones.graveyardCount = ownerZones.graveyard.length;
  }

  appendEvent(gameId, (game.state as any).seq ?? 0, 'sacrificePermanent', {
    playerId: pid,
    permanentId: String(sacrificed?.id || chosenId),
    cardName: String(sacrificed?.card?.name || 'Permanent'),
    reason: 'cycling_cost',
  });

  io.to(gameId).emit('chat', {
    id: `m_${Date.now()}`,
    gameId,
    from: 'system',
    message: `${getPlayerName(game, pid)} sacrificed ${String(sacrificed?.card?.name || 'a permanent')} to cycle ${String(step?.cardName || 'card')}.`,
    ts: Date.now(),
  });

  const args = step?.cyclingActivationArgs && typeof step.cyclingActivationArgs === 'object'
    ? step.cyclingActivationArgs
    : {};
  const cardId = String(args.cardId || step?.cardId || step?.sourceId || '');
  const abilityId = String(args.abilityId || 'cycling');
  const hand = Array.isArray((game.state as any)?.zones?.[pid]?.hand) ? (game.state as any).zones[pid].hand : [];
  const card = hand.find((c: any) => String(c?.id || '') === cardId);
  const oracleText = String(card?.oracle_text || '');
  const definition = getCyclingDefinitionForActivation(oracleText, abilityId, cardId) || {
    kind: 'cycling' as const,
    keywordLabel: 'Cycling',
    cost: String(args.costPaidLabel || 'Sacrifice a permanent'),
    stackDescription: 'Draw a card',
  };

  const completed = completeCyclingAfterCostPaid({
    io,
    game,
    gameId,
    playerId: pid,
    cardId,
    abilityId,
    cyclingDefinition: definition,
    xValue: typeof args.xValue === 'number' ? args.xValue : undefined,
    costPaidLabel: String(args.costPaidLabel || definition.cost),
  });
  if (completed) {
    broadcastGame(io, game, gameId);
  }
  return true;
}
