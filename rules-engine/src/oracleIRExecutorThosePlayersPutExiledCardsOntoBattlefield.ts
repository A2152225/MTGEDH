/**
 * rules-engine/src/oracleIRExecutorThosePlayersPutExiledCardsOntoBattlefield.ts
 *
 * "Those players put the exiled cards onto the battlefield" (Indomitable Creativity): after
 * "For each permanent destroyed this way, its controller reveals ... and exiles that card", each of those
 * players puts the card they exiled onto the battlefield under their control. The sentence was parsed as a
 * static-ability grant residual, so the exiled cards stayed in exile.
 *
 * Public entry: tryApplyThosePlayersPutExiledCardsOntoBattlefield (null = fall through).
 */
import type { GameState, PlayerID } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import { moveTargetedCardFromExile } from './oracleIRExecutorZoneOpsHandExileTargetedMovers';

export function tryApplyThosePlayersPutExiledCardsOntoBattlefield(
  state: GameState,
  step: OracleEffectStep,
  ctx: OracleIRExecutionContext,
): { applied: true; state: GameState; log: string[] } | null {
  if (String((step as any)?.kind || '') !== 'grant_static_ability') return null;
  const raw = String((step as any)?.raw || '').replace(/\u2019/g, "'").replace(/\s+/g, ' ').trim();
  if (!/^those players put the exiled cards? onto the battlefield\.?$/i.test(raw)) return null;
  const exiled: any[] = Array.isArray((ctx as any)?.lastExiledCards) ? [...(ctx as any).lastExiledCards] : [];
  let nextState = state;
  const log: string[] = [];
  for (const card of exiled) {
    const cardId = String(card?.id || '').trim();
    if (!cardId) continue;
    const ownerHint = String(card?.ownerId || card?.owner || '').trim();
    const holders = (nextState.players || []).map((p: any) => String(p?.id || '').trim()).filter(Boolean);
    const order = ownerHint ? [ownerHint, ...holders.filter((id) => id !== ownerHint)] : holders;
    for (const holder of order) {
      const player: any = (nextState.players || []).find((p: any) => String(p?.id || '').trim() === holder);
      const zoneExile = (nextState as any)?.zones?.[holder]?.exile;
      const exile: any[] = Array.isArray(zoneExile) && zoneExile.length >= (Array.isArray(player?.exile) ? player.exile.length : 0)
        ? zoneExile
        : (Array.isArray(player?.exile) ? player.exile : []);
      if (!exile.some((c: any) => String(c?.id || '').trim() === cardId)) continue;
      const result: any = moveTargetedCardFromExile(nextState, holder as PlayerID, cardId, 'any' as any, 'battlefield', holder as PlayerID);
      if (result?.kind === 'applied') {
        nextState = result.state;
        log.push(holder + ' puts ' + String(card?.name || 'the exiled card') + ' onto the battlefield');
      }
      break;
    }
  }
  if (log.length === 0) log.push('No cards were exiled this way to put onto the battlefield');
  return { applied: true, state: nextState, log };
}
