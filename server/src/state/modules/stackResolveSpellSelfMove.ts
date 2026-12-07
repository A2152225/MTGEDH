// CR 608.2n: an instant or sorcery whose own instructions move it (Exile ~, Shuffle ~ into its
// owner's library, Return ~ to its owner's hand, Put ~ on the bottom of its owner's library) goes
// there instead of the graveyard. The rules engine records the move while the spell's
// instructions run (rules-engine/src/oracleIRExecutorResolvingSpellSelfMove.ts). This puts
// the card there as the spell finishes resolving.
// Public entries: takeResolvingSpellSelfMove, moveResolvedSpellBySelfMove.

import type { GameContext } from '../context.js';
import { debug } from '../../utils/debug.js';

export type ResolvingSpellSelfMoveRecord = {
  readonly sourceId: string;
  readonly destination: 'exile' | 'library_shuffle' | 'library_top' | 'library_bottom' | 'hand';
  readonly timeCounters?: number;
};

/** Reads and clears the pending self-move. Returns it only when it belongs to this spell. */
export function takeResolvingSpellSelfMove(
  state: any,
  ids: ReadonlyArray<unknown>,
): ResolvingSpellSelfMoveRecord | null {
  const record = state?.resolvingSpellSelfMove;
  if (!record || typeof record !== 'object') return null;
  delete state.resolvingSpellSelfMove;
  const sourceId = String(record.sourceId || '').trim();
  const wanted = ids.map((id) => String(id || '').trim()).filter(Boolean);
  return sourceId && wanted.includes(sourceId) ? (record as ResolvingSpellSelfMoveRecord) : null;
}

function hasSuspendKeyword(card: any): boolean {
  const text = String(card?.oracle_text || '');
  const keywords = Array.isArray(card?.keywords) ? card.keywords : [];
  return /^\s*suspend\b/im.test(text) || keywords.some((k: any) => /^suspend$/i.test(String(k || '')));
}

/**
 * Moves the resolved spell card to the recorded zone of its owner. Returns the zone used,
 * for the persisted moveResolvedInstantOrSorcery event.
 */
export function moveResolvedSpellBySelfMove(
  ctx: GameContext,
  controller: string,
  card: any,
  record: ResolvingSpellSelfMoveRecord,
): { destination: 'exile' | 'library' | 'hand'; card: any; libraryPosition?: 'top' | 'bottom' | 'shuffle' } {
  const state = (ctx as any).state;
  const owner = String(card?.owner || controller || '').trim();
  const zones = (state.zones = state.zones || {});
  const z = (zones[owner] = zones[owner] || { hand: [], handCount: 0, graveyard: [], graveyardCount: 0, libraryCount: 0 });

  if (record.destination === 'exile') {
    const counters = Number(record.timeCounters || 0);
    const exiled: any = { ...card, zone: 'exile' };
    if (counters > 0) {
      exiled.timeCounters = counters;
      exiled.counters = { ...(card?.counters || {}), time: counters };
      // CR 702.62b: a card with suspend that is in exile with time counters is suspended.
      if (hasSuspendKeyword(card)) {
        exiled.isSuspended = true;
        exiled.suspendedBy = owner;
      }
    }
    z.exile = Array.isArray(z.exile) ? z.exile : [];
    z.exile.push(exiled);
    z.exileCount = z.exile.length;
    debug(2, `[resolvingSpellSelfMove] ${card?.name || 'spell'} exiled by its own instruction${counters > 0 ? ` with ${counters} time counters` : ''}`);
    return { destination: 'exile', card: exiled };
  }

  if (record.destination === 'hand') {
    const inHand = { ...card, zone: 'hand' };
    z.hand = Array.isArray(z.hand) ? z.hand : [];
    z.hand.push(inHand);
    z.handCount = z.hand.length;
    debug(2, `[resolvingSpellSelfMove] ${card?.name || 'spell'} returned to ${owner}'s hand by its own instruction`);
    return { destination: 'hand', card: inHand };
  }

  const libraries = (ctx as any).libraries as Map<string, any[]> | undefined;
  const lib: any[] = libraries?.get(owner) || (Array.isArray(z.library) ? z.library : []);
  const inLibrary = { ...card, zone: 'library' };
  let libraryPosition: 'top' | 'bottom' | 'shuffle' = 'bottom';
  if (record.destination === 'library_top') {
    lib.unshift(inLibrary);
    libraryPosition = 'top';
  } else {
    lib.push(inLibrary);
    if (record.destination === 'library_shuffle') {
      libraryPosition = 'shuffle';
      const rng = typeof (ctx as any).rng === 'function' ? (ctx as any).rng : Math.random;
      for (let i = lib.length - 1; i > 0; i--) {
        const j = Math.floor(rng() * (i + 1));
        [lib[i], lib[j]] = [lib[j], lib[i]];
      }
    }
  }
  libraries?.set(owner, lib);
  z.library = lib;
  z.libraryCount = lib.length;
  debug(2, `[resolvingSpellSelfMove] ${card?.name || 'spell'} put into ${owner}'s library (${libraryPosition}) by its own instruction`);
  return { destination: 'library', card: inLibrary, libraryPosition };
}
