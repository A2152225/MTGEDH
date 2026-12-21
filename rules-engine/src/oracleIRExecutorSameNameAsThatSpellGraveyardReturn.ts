/**
 * rules-engine/src/oracleIRExecutorSameNameAsThatSpellGraveyardReturn.ts
 *
 * Cluster: "each player returns all cards with the same name as that spell from their graveyard to the
 * battlefield" (Bloodbond March). "That spell" is the spell that caused the trigger: the bound target spell
 * on the stack, the triggering spell recorded on the context, or the referenced object name.
 * Each matching graveyard card goes to the battlefield under its owner's control.
 * Public: tryApplySameNameAsThatSpellGraveyardReturn
 */
import type { GameState, PlayerID } from '../../shared/src';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import { moveTargetedCardFromGraveyard } from './oracleIRExecutorZoneOpsTargetedMovers';

type MoveResultLike = { applied: boolean; state?: GameState; log?: string[]; message?: string; reason?: string; lastMovedCards?: any[]; lastMovedBattlefieldPermanentIds?: string[] };

function cardName(card: any): string {
  return String(card?.name || card?.card?.name || '').trim().toLowerCase();
}

function resolveThatSpellName(state: GameState, ctx: OracleIRExecutionContext): string {
  const c: any = ctx as any;
  const spellId = String(c.targetSpellId || c.selectorContext?.targetSpellId || c.triggeringSpellId || '').trim();
  const stack: any[] = Array.isArray((state as any).stack) ? (state as any).stack : [];
  if (spellId) {
    const item = stack.find((entry) => String(entry?.id || '').trim() === spellId || String(entry?.card?.id || '').trim() === spellId);
    const name = cardName(item?.card || item);
    if (name) return name;
  }
  const triggering = c.triggeringSpell || c.selectorContext?.triggeringSpell;
  const trigName = cardName(triggering?.card || triggering);
  if (trigName) return trigName;
  return String(c.selectorContext?.referencedObjectName || c.referencedObjectName || '').trim().toLowerCase();
}

export function tryApplySameNameAsThatSpellGraveyardReturn(
  result: MoveResultLike,
  step: any,
  ctx: OracleIRExecutionContext,
  stateBefore: GameState,
): MoveResultLike {
  if (!result || result.applied !== false) return result;
  if (String(step?.kind || '') !== 'move_zone' || String(step?.to || '') !== 'battlefield') return result;
  const what = String(step?.what?.text || step?.what?.raw || '').replace(/\u2019/g, "'").trim().toLowerCase();
  const match = what.match(/^all (?:other )?cards with the same name as (?:that|the) spell from (?:each player's|their|all) graveyards?$/);
  if (!match) return result;
  const name = resolveThatSpellName(stateBefore, ctx);
  if (!name) {
    return { applied: true, state: stateBefore, log: ['No triggering spell to match by name: ' + step.raw], lastMovedCards: [] };
  }
  let state = stateBefore;
  const moved: any[] = [];
  const movedIds: string[] = [];
  const log: string[] = [];
  for (const player of (stateBefore.players || []) as any[]) {
    const playerId = String(player?.id || '').trim() as PlayerID;
    if (!playerId) continue;
    const graveyard: any[] = Array.isArray(player?.graveyard) ? player.graveyard : [];
    const ids = graveyard
      .filter((card) => cardName(card) === name)
      .map((card) => String(card?.id || '').trim())
      .filter(Boolean);
    for (const id of ids) {
      const owner = ((state.players || []) as any[]).find((p) => String(p?.id || '').trim() === playerId);
      const card = (Array.isArray(owner?.graveyard) ? owner.graveyard : []).find((c: any) => String(c?.id || '').trim() === id);
      const outcome: any = moveTargetedCardFromGraveyard(state, playerId, id, { cardType: 'any' } as any, 'battlefield', playerId);
      if (outcome.kind !== 'applied') continue;
      state = outcome.state;
      if (card) moved.push(card);
      movedIds.push(...((outcome.movedPermanentIds || []) as string[]));
    }
    if (ids.length > 0) log.push(playerId + ' returns ' + ids.length + ' card(s) named ' + name + ' from their graveyard to the battlefield');
  }
  if (log.length === 0) log.push('No cards named ' + name + ' in any graveyard');
  return { applied: true, state, log, lastMovedCards: moved, lastMovedBattlefieldPermanentIds: movedIds };
}
