/**
 * Look/reveal-from-top choices that put the chosen card onto the battlefield
 * ("Reveal cards ... until you reveal a creature card. Put that card onto the battlefield").
 *
 * Player-zone commits only know library/hand/graveyard/exile, so a battlefield
 * destination silently fell back to the library. Mirror search_library: remove the
 * chosen cards from the library and create permanents, honoring entry replacements.
 */
import type { GameState, PlayerID } from '../../shared/src';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import { resolveBattlefieldEntryFromOracleIrContext } from './oracleIRExecutorBattlefieldEntryCommit';
import { readPlayerZoneCards, writePlayerZoneCards } from './oracleIRExecutorPlayerUtils';
import {
  addBattlefieldPermanentsToState,
  appendCreatedBattlefieldPermanents,
  createBattlefieldPermanentsFromCards,
  emptyCreatedBattlefieldPermanents,
  stampCardsUsingZoneIndex,
} from './oracleIRExecutorZoneOps';

export function putLookChosenCardsOntoBattlefield(args: {
  readonly state: GameState;
  readonly playerId: PlayerID;
  /** Controller of the entering permanents when it differs from the library owner (Jhoira). */
  readonly controllerId?: PlayerID;
  readonly player: any;
  readonly cards: readonly any[];
  readonly entersTapped?: boolean;
  readonly entersFaceDown?: boolean;
  readonly faceDownWardCost?: string;
  readonly entersTransformed?: boolean;
  readonly ctx?: OracleIRExecutionContext;
  readonly stepKind: string;
}): { state: GameState; halted: boolean; movedCards: any[] } {
  const cards = args.cards.filter(Boolean);
  const chosenIds = new Set(cards.map((card) => String(card?.id || '').trim()).filter(Boolean));
  if (chosenIds.size === 0) return { state: args.state, halted: false, movedCards: [] };

  const library = readPlayerZoneCards(args.state, args.playerId, args.player, 'library');
  const stampedCards = stampCardsUsingZoneIndex(cards, library, 'library');
  writePlayerZoneCards(
    args.state,
    args.playerId,
    args.player,
    'library',
    library.filter((card: any) => !chosenIds.has(String(card?.id || '').trim())),
  );

  const entered = emptyCreatedBattlefieldPermanents();
  for (const card of stampedCards) {
    const resolved = resolveBattlefieldEntryFromOracleIrContext(
      args.state,
      card,
      args.controllerId ?? args.playerId,
      {
        entersTapped: Boolean(args.entersTapped),
        entersFaceDown: Boolean(args.entersFaceDown),
        entersTransformed: Boolean(args.entersTransformed),
      },
      args.ctx ? { ctx: args.ctx, stepKind: args.stepKind, cause: 'oracle_ir:look_choose_from_top' } : undefined,
    );
    if ('halted' in resolved) return { state: args.state, halted: true, movedCards: [] };
    appendCreatedBattlefieldPermanents(
      entered,
      createBattlefieldPermanentsFromCards(
        [{ ...card, ownerId: args.playerId, owner: args.playerId }],
        args.playerId,
        args.controllerId ?? args.playerId,
        resolved.entersTapped, resolved.entersFaceDown || Boolean(args.entersFaceDown), resolved.withCounters, resolved.entersTransformed,
        'library',
        undefined,
        undefined,
        args.faceDownWardCost,
      ),
    );
  }

  const rejectedIds = new Set(((entered as any).rejected || []).map((entry: any) => String(entry?.card?.id || '').trim()).filter(Boolean));
  return {
    state: addBattlefieldPermanentsToState(args.state, entered),
    halted: false,
    movedCards: cards.filter((card) => !rejectedIds.has(String(card?.id || '').trim())).map((card) => ({ ...card, zone: 'battlefield' })),
  };
}