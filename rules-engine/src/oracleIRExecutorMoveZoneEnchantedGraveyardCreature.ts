// Origin parent: oracleIRExecutorMoveZoneStepHandlers.ts
// Cluster: "Return/Put enchanted creature card onto the battlefield ... and
// attach this Aura to it" (Animate Dead, Dance of the Dead).
// Public entry symbol: tryReturnEnchantedGraveyardCreature.

import type { GameState, PlayerID } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import { getControllerId, readPlayerOrZoneCards } from './oracleIRExecutorMoveZoneReferenceResolvers';
import { buildAppliedResult } from './oracleIRExecutorMoveZoneStepResultBuilders';
import type { MoveZoneStepHandlerResult } from './oracleIRExecutorMoveZoneStepTypes';

function clauseText(step: Extract<OracleEffectStep, { kind: 'move_zone' }>): string {
  return `${String(step.raw || '')} ${String((step.what as { text?: string } | undefined)?.text || '')}`
    .replace(/\u2019/g, "'")
    .trim()
    .toLowerCase();
}

function isEnchantedCreatureCardReturn(step: Extract<OracleEffectStep, { kind: 'move_zone' }>): boolean {
  if (step.to !== 'battlefield') return false;
  const text = clauseText(step);
  return text.includes('enchanted creature card') && text.includes('attach this aura');
}

function graveyardCard(
  state: GameState,
  cardId: string,
): { playerId: PlayerID; card: any } | undefined {
  if (!cardId) return undefined;
  for (const player of state.players || []) {
    const playerId = String((player as any)?.id || '').trim() as PlayerID;
    const graveyard = readPlayerOrZoneCards(state, player, playerId, 'graveyard');
    const card = graveyard.find((entry: any) => String(entry?.id || '').trim() === cardId);
    if (card) return { playerId, card };
  }
  return undefined;
}

function withoutCard(cards: readonly any[] | undefined, cardId: string): any[] {
  return (Array.isArray(cards) ? cards : []).filter((card: any) => String(card?.id || '').trim() !== cardId);
}

function enchantedCardId(state: GameState, ctx: OracleIRExecutionContext): string {
  const sourceId = String(ctx.sourceId || '').trim();
  const source = (state.battlefield || []).find((perm: any) => String(perm?.id || '').trim() === sourceId) as any;
  const stamped = String(source?.enchantedGraveyardCardId || source?.card?.enchantedGraveyardCardId || '').trim();
  if (stamped && graveyardCard(state, stamped)) return stamped;
  const chosen = [
    (ctx as any).targetObjectId,
    ...(Array.isArray(ctx.selectorContext?.chosenObjectIds) ? ctx.selectorContext.chosenObjectIds : []),
  ];
  for (const candidate of chosen) {
    const id = String(candidate || '').trim();
    if (id && graveyardCard(state, id)) return id;
  }
  return stamped;
}

export function tryReturnEnchantedGraveyardCreature(
  state: GameState,
  step: Extract<OracleEffectStep, { kind: 'move_zone' }>,
  ctx: OracleIRExecutionContext,
): MoveZoneStepHandlerResult | undefined {
  if (!isEnchantedCreatureCardReturn(step)) return undefined;
  const cardId = enchantedCardId(state, ctx);
  const found = graveyardCard(state, cardId);
  if (!found) return undefined;

  const controllerId = getControllerId(ctx);
  const ownerId = String(found.card?.owner || found.playerId || controllerId).trim() as PlayerID;
  const sourceId = String(ctx.sourceId || '').trim();
  const wantsTapped = /\btapped\b/.test(clauseText(step));
  const typeLine = String(found.card?.type_line || '');
  const permanent = {
    id: cardId,
    controller: controllerId,
    owner: ownerId,
    tapped: wantsTapped,
    enteredFromGraveyard: true,
    summoningSickness: /\bcreature\b/i.test(typeLine),
    attachments: sourceId ? [sourceId] : [],
    card: { ...found.card, id: cardId, owner: ownerId, zone: 'battlefield' },
  };

  const players = (state.players || []).map((player: any) => {
    if (String(player?.id || '').trim() !== found.playerId) return player;
    return { ...player, graveyard: withoutCard(player.graveyard, cardId) };
  });
  const zones = (state as any).zones && typeof (state as any).zones === 'object'
    ? {
        ...(state as any).zones,
        [found.playerId]: {
          ...((state as any).zones[found.playerId] || {}),
          graveyard: withoutCard((state as any).zones[found.playerId]?.graveyard, cardId),
        },
      }
    : (state as any).zones;
  const battlefield = (state.battlefield || []).map((perm: any) => {
    if (!sourceId || String(perm?.id || '').trim() !== sourceId) return perm;
    return { ...perm, attachedTo: cardId };
  });
  battlefield.push(permanent);

  const name = String(found.card?.name || 'creature');
  return buildAppliedResult({
    state: { ...(state as any), players, battlefield, ...(zones ? { zones } : {}) } as GameState,
    log: [`Returned ${name} to the battlefield and attached the Aura`],
    movedCards: [permanent.card],
    movedPermanentIds: [cardId],
    fromZone: 'graveyard',
    toZone: 'battlefield',
  }, ctx);
}
