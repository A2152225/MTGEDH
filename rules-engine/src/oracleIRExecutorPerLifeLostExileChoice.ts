/**
 * Lich's Mastery: "Whenever you lose life, for each 1 life you lost, exile a permanent you control or a
 * card from your hand or graveyard."
 *
 * The number of repetitions is the life lost for the triggering event, which the server binds as
 * ctx.referenceAmount (effectData.lifeLost). Each repetition exiles one object: a chosen object when the
 * player supplied one, otherwise a permanent you control, then a card from your hand, then one from your
 * graveyard. Returns undefined when the step is not this shape.
 */
import type { GameState, BattlefieldPermanent } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import type { BattlefieldStepHandlerResult } from './oracleIRExecutorBattlefieldStepTypes';
import { finalizeBattlefieldRemoval } from './oracleIRExecutorBattlefieldOps';

const PATTERN = /^for each 1 life you lost,? exile a permanent you control or a card from your hand or graveyard\.?$/i;

function cardId(card: any): string {
  return String(card?.id || card?.card?.id || '').trim();
}

function lifeLostCount(ctx: OracleIRExecutionContext): number {
  const candidates = [
    (ctx as any)?.referenceAmount,
    (ctx as any)?.lifeLostThisWay,
    (ctx as any)?.triggeringLifeLost,
  ];
  for (const candidate of candidates) {
    const value = Number(candidate);
    if (Number.isFinite(value) && value > 0) return Math.floor(value);
  }
  return 0;
}

function moveCardFromZoneToExile(
  state: GameState,
  playerId: string,
  zone: 'hand' | 'graveyard',
  id: string,
): { state: GameState; card: any } | null {
  let moved: any = null;
  const players = ((state as any).players || []).map((player: any) => {
    if (String(player?.id || '').trim() !== playerId) return player;
    const cards = Array.isArray(player?.[zone]) ? player[zone] : [];
    const index = cards.findIndex((card: any) => cardId(card) === id);
    if (index < 0) return player;
    moved = cards[index];
    const rest = [...cards.slice(0, index), ...cards.slice(index + 1)];
    return { ...player, [zone]: rest, exile: [...(Array.isArray(player.exile) ? player.exile : []), moved] };
  });
  if (!moved) return null;
  let next: any = { ...(state as any), players };
  if (next.zones && next.zones[playerId]) {
    const zoneState = next.zones[playerId];
    const cards = Array.isArray(zoneState?.[zone]) ? zoneState[zone] : null;
    if (cards) {
      const index = cards.findIndex((card: any) => cardId(card) === id);
      if (index >= 0) {
        next = {
          ...next,
          zones: {
            ...next.zones,
            [playerId]: {
              ...zoneState,
              [zone]: [...cards.slice(0, index), ...cards.slice(index + 1)],
              exile: [...(Array.isArray(zoneState.exile) ? zoneState.exile : []), cards[index]],
            },
          },
        };
      }
    }
  }
  return { state: next as GameState, card: moved };
}

export function tryApplyPerLifeLostExileChoice(
  state: GameState,
  step: Extract<OracleEffectStep, { kind: 'exile' }>,
  ctx: OracleIRExecutionContext,
): BattlefieldStepHandlerResult | undefined {
  const raw = String(step.raw || '').replace(/\u2019/g, "'").trim();
  if (!PATTERN.test(raw)) return undefined;
  const controllerId = String(ctx.controllerId || '').trim();
  if (!controllerId) return undefined;
  const count = lifeLostCount(ctx);
  if (count <= 0) {
    return { applied: true, state, log: ['No life lost; nothing to exile'] } as BattlefieldStepHandlerResult;
  }
  const chosen = (Array.isArray(ctx.selectorContext?.chosenObjectIds) ? ctx.selectorContext!.chosenObjectIds : [])
    .map((id) => String(id || '').trim())
    .filter(Boolean);
  let working: any = state;
  const log: string[] = [];
  const exiled: any[] = [];
  for (let i = 0; i < count; i += 1) {
    const battlefield: BattlefieldPermanent[] = Array.isArray(working.battlefield) ? working.battlefield : [];
    const player = (working.players || []).find((entry: any) => String(entry?.id || '').trim() === controllerId) || {};
    const hand: any[] = Array.isArray(player.hand) ? player.hand : [];
    const graveyard: any[] = Array.isArray(player.graveyard) ? player.graveyard : [];
    const chosenId = chosen.find((id) =>
      battlefield.some((perm: any) => String(perm?.id || '').trim() === id && String(perm?.controller || '').trim() === controllerId)
      || hand.some((card) => cardId(card) === id)
      || graveyard.some((card) => cardId(card) === id));
    const permanent = (chosenId
      ? battlefield.find((perm: any) => String(perm?.id || '').trim() === chosenId && String(perm?.controller || '').trim() === controllerId)
      : undefined)
      || (chosenId ? undefined : battlefield.find((perm: any) => String(perm?.controller || '').trim() === controllerId));
    if (permanent) {
      const permanentId = String((permanent as any).id || '').trim();
      const kept = battlefield.filter((perm: any) => String(perm?.id || '').trim() !== permanentId);
      const result = finalizeBattlefieldRemoval(working, [permanent], new Set([permanentId]), kept, 'exile', 'exiled');
      working = result.state;
      exiled.push(permanent);
      log.push('Exiled ' + String((permanent as any)?.card?.name || (permanent as any)?.name || 'a permanent') + ' you control');
      continue;
    }
    const handCard = chosenId ? hand.find((card) => cardId(card) === chosenId) : hand[0];
    if (handCard) {
      const moved = moveCardFromZoneToExile(working, controllerId, 'hand', cardId(handCard));
      if (moved) {
        working = moved.state;
        exiled.push(moved.card);
        log.push('Exiled ' + String(moved.card?.name || 'a card') + ' from hand');
        continue;
      }
    }
    const graveyardCard = chosenId ? graveyard.find((card) => cardId(card) === chosenId) : graveyard[0];
    if (graveyardCard) {
      const moved = moveCardFromZoneToExile(working, controllerId, 'graveyard', cardId(graveyardCard));
      if (moved) {
        working = moved.state;
        exiled.push(moved.card);
        log.push('Exiled ' + String(moved.card?.name || 'a card') + ' from graveyard');
        continue;
      }
    }
    log.push('No permanent or card left to exile');
    break;
  }
  return {
    applied: true,
    state: working,
    log,
    ...(exiled.length > 0 ? { lastMovedCards: exiled, lastExiledCards: exiled, lastExiledCardCount: exiled.length } : {}),
  } as BattlefieldStepHandlerResult;
}
