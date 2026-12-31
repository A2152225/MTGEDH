/**
 * state/modules/dedicatedHauntChoiceBeforeOracleIr.ts
 *
 * Haunt exiles the source card from its graveyard and records the haunted creature.
 * Generic Oracle IR exile does not record that relationship, so primary IR routes
 * "Exile this card haunting target creature" to the dedicated HAUNT_TARGET prompt.
 * Public entry symbol: tryQueueDedicatedHauntChoice.
 */
import type { PlayerID } from '../../../../shared/src/index.js';
import type { GameContext } from '../context.js';
import { listLegalHauntCreatureTargets } from './hauntKeywordUtils.js';
import { enqueueSupportedKeywordChoiceStep } from './triggerKeywordChoiceUtils.js';

const HAUNT_EFFECT = /^exile (?:it|this (?:card|creature|spell)) haunting target creature\.?$/i;

export function tryQueueDedicatedHauntChoice(
  ctx: GameContext,
  params: { controller: PlayerID; sourceName: string; effectText: string; triggerItem?: any },
): boolean {
  if (!HAUNT_EFFECT.test(String(params.effectText || '').trim())) return false;
  const state = (ctx as any).state;
  const triggerItem = params.triggerItem || {};
  if (!state) return false;

  const sourceId = String(triggerItem.source || triggerItem.permanentId || '').trim();
  const permanent = (state.battlefield || []).find((p: any) => String(p?.id || '') === sourceId)
    || triggerItem.sourcePermanentSnapshot
    || triggerItem.dyingCreature
    || (triggerItem.card ? { id: sourceId, card: triggerItem.card, owner: triggerItem.card.owner } : null);
  if (!permanent) return false;

  const permanentId = String(permanent.id || sourceId).trim();
  const hauntCardId = String(
    permanent.card?.id || triggerItem.dyingCreature?.card?.id || triggerItem.card?.id || permanentId,
  ).trim();
  if (!hauntCardId) return false;
  const targets = listLegalHauntCreatureTargets(state, { excludePermanentId: permanentId });
  if (targets.length === 0) return true;

  const cardName = permanent.card?.name || params.sourceName || 'Creature';
  return enqueueSupportedKeywordChoiceStep(ctx, permanent, params.sourceName, sourceId || permanentId, {
    keyword: 'haunt',
    processed: true,
    requiresPlayerChoice: {
      type: 'target_creature',
      options: targets,
      playerId: String(params.controller),
      permanentId,
      hauntCardId,
      ownerId: String(permanent.owner || triggerItem.dyingCreature?.owner || params.controller || ''),
    },
    chatMessage: `${cardName}'s Haunt triggers - exile it haunting target creature`,
  });
}
