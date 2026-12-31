// server/src/state/modules/recordedRevealKindChoice.ts
//
// "Choose land or nonland. Reveal cards from the top of your library until you reveal a card of the
// chosen kind. Put that card into your hand and the rest on the bottom of your library in a random order."
// The cast flow records that choice before the spell goes on the stack. Resolution honors the recorded
// choice instead of asking again, and shows the revealed cards in the reveal-until prompt.
// Spells with no recorded choice keep the Oracle IR path, which asks on resolution.
// Public: readRecordedRevealKind, tryQueueRecordedRevealKindPrompt.

import type { PlayerID } from '../../../../shared/src/index.js';
import type { GameContext } from '../context.js';
import { debug } from '../../utils/debug.js';
import { ResolutionStepType } from '../resolution/index.js';
import { queueResolveTopOfStackPrompt } from './resolutionPromptEvents.js';
import { cardMatchesRevealKind, detectRevealUntilHandSpell, summarizeLibraryCard } from './oracleIrSpellLegacyKindredRevealUtils.js';

const CHOOSE_KIND_REVEAL_UNTIL_HAND = /^choose land or nonland\. reveal cards from the top of your library until you reveal a card of the chosen kind\. put that card into your hand and the rest on the bottom of your library in a random order\.?$/i;

/** The land/nonland choice recorded for this spell before resolution, or null. */
export function readRecordedRevealKind(
  oracleText: string,
  sources: { effectiveCard?: any; card?: any; item?: any },
): 'land' | 'nonland' | null {
  const text = String(oracleText || '').replace(/\s+/g, ' ').trim();
  if (!CHOOSE_KIND_REVEAL_UNTIL_HAND.test(text)) return null;
  const { effectiveCard, card, item } = sources;
  const recorded = String(
    effectiveCard?.abundantChoice || card?.abundantChoice || item?.card?.abundantChoice
    || item?.targets?.abundantChoice || item?.abundantChoice || '',
  );
  const kind = detectRevealUntilHandSpell(text, recorded)?.revealKind;
  return kind === 'land' || kind === 'nonland' ? kind : null;
}

/** Queues the reveal-until prompt for a recorded choice. Returns true when it owns the spell. */
export function tryQueueRecordedRevealKindPrompt(
  ctx: GameContext,
  params: { controller: PlayerID; spellName: string; oracleText: string; effectiveCard?: any; card?: any; sourceItem?: any },
): boolean {
  const revealKind = readRecordedRevealKind(params.oracleText, {
    effectiveCard: params.effectiveCard, card: params.card, item: params.sourceItem,
  });
  if (!revealKind) return false;
  const lib = ((ctx as any).libraries as Map<string, any[]>)?.get(params.controller) || [];
  const availableCards: any[] = [];
  const nonSelectableCards: any[] = [];
  for (const libCard of lib) {
    const summary = summarizeLibraryCard(libCard);
    if (cardMatchesRevealKind(libCard, revealKind)) {
      availableCards.push(summary);
      break;
    }
    nonSelectableCards.push(summary);
  }
  const found = availableCards.length > 0;
  const sourceName = String(params.effectiveCard?.name || params.spellName || 'Reveal Until');
  queueResolveTopOfStackPrompt(ctx, {
    type: ResolutionStepType.LIBRARY_SEARCH,
    playerId: params.controller,
    description: `${sourceName}: Reveal cards from the top of your library until you reveal a ${revealKind} card. Put that card into your hand and the rest on the bottom of your library in a random order.`,
    mandatory: found,
    sourceName,
    searchCriteria: `${revealKind} card`,
    minSelections: found ? 1 : 0,
    maxSelections: found ? 1 : 0,
    destination: 'hand',
    reveal: true,
    shuffleAfter: false,
    availableCards,
    nonSelectableCards,
    revealedCards: [...nonSelectableCards, ...availableCards],
    remainderDestination: 'bottom',
    remainderRandomOrder: true,
    persistLibrarySearchResolve: true,
    persistLibrarySearchResolveReason: 'stack_resolution',
  } as any);
  debug(2, `[oracleIR] ${sourceName}: honored recorded ${revealKind} choice; queued reveal-until prompt`);
  return true;
}
