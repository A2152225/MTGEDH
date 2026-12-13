// rules-engine/src/oracleIRExecutorExilePermissionAnaphora.ts
// Origin parent: oracleIRExecutorExileStepHandlers.ts (applyGrantExilePermissionStep).
//
// "Search target opponent's library for a card and exile it face down ... You may play that card for as long as it
// remains exiled" (Praetor's Grasp): "that card" / "the exiled card" / "those cards" names the card(s) the previous
// step just moved, not a card-type filter. Resolve the anaphor to those card ids so only they get the permission.
//
// Public entry symbols: resolveAnaphoricExilePermissionIds

import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';

const ANAPHORIC_SELECTOR = /^(?:that card|those cards|the exiled card|the exiled cards|that exiled card|those exiled cards|them)$/;

// "Choose an exiled card ... You may play it this turn" (Dauthi Voidwalker): "it" / "that card" names the exiled card
// the player chose, so a bound chosen object that is in exile wins over the self reading.
const CHOSEN_ANAPHOR = /^(?:it|that card|the chosen card)(?: this turn| until end of turn| until the end of your next turn)?$/;

function chosenExiledIds(selectorText: string, ctx: OracleIRExecutionContext, state: any): Set<string> | null {
  if (!state || !CHOSEN_ANAPHOR.test(selectorText)) return null;
  const chosen = ((ctx.selectorContext as any)?.chosenObjectIds || []) as readonly unknown[];
  if (!Array.isArray(chosen) || chosen.length === 0) return null;
  const exiled = new Set<string>();
  for (const player of (state.players || []) as any[]) {
    for (const card of (Array.isArray(player?.exile) ? player.exile : []) as any[]) exiled.add(String(card?.id ?? card?.cardId ?? '').trim());
  }
  const ids = new Set(chosen.map((id) => String(id || '').trim()).filter((id) => id && exiled.has(id)));
  return ids.size > 0 ? ids : null;
}

/** Ids the anaphoric selector refers to, or null when the selector is not anaphoric or nothing was just moved. */
export function resolveAnaphoricExilePermissionIds(
  selectorText: string,
  ctx: OracleIRExecutionContext,
  state?: unknown,
): Set<string> | null {
  const chosenIds = chosenExiledIds(String(selectorText || '').trim().toLowerCase(), ctx, state);
  if (chosenIds) return chosenIds;
  if (!ANAPHORIC_SELECTOR.test(String(selectorText || '').trim().toLowerCase())) return null;
  const candidates = [(ctx as any).lastExiledCards, ctx.lastMovedCards].find(
    (list) => Array.isArray(list) && list.length > 0,
  ) as readonly any[] | undefined;
  if (!candidates) return null;
  const ids = new Set(
    candidates
      .map((card) => String(card?.id ?? card?.cardId ?? card ?? '').trim())
      .filter(Boolean),
  );
  return ids.size > 0 ? ids : null;
}
