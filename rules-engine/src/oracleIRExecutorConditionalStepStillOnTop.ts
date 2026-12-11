// Origin parent: oracleIRExecutorConditionalStepSupport.ts
// Cluster: "if that card is still on top of your library" after a reveal.
// Public entry: tryEvaluateConditionalStillOnTopOfLibrary.

import type { GameState, PlayerID } from '../../shared/src';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import { readPlayerZoneCards } from './oracleIRExecutorPlayerZoneAccess';

function cardId(card: any): string {
  return String(card?.id || card?.card?.id || '').trim();
}

/**
 * True when the card revealed earlier is still the top card of your library.
 * Casting it or putting it onto the battlefield makes this false, so the
 * following draw does not happen.
 * Returns undefined for any other clause, and null when no revealed card was recorded.
 */
export function tryEvaluateConditionalStillOnTopOfLibrary(params: {
  normalizedRaw: string;
  nextState: GameState;
  controllerId: PlayerID;
  ctx: OracleIRExecutionContext;
}): boolean | null | undefined {
  if (!/^(?:that card|it) is still on top of your library$/.test(params.normalizedRaw)) return undefined;

  const revealed = Array.isArray(params.ctx.lastRevealedCards) ? params.ctx.lastRevealedCards : [];
  const revealedId = cardId(revealed[revealed.length - 1]);
  if (!revealedId) return null;

  const player = (params.nextState.players || []).find(
    (entry) => String(entry?.id || '').trim() === String(params.controllerId || '').trim(),
  );
  const library = readPlayerZoneCards(params.nextState, params.controllerId, player, 'library');
  return cardId(library[0]) === revealedId;
}
