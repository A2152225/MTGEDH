// "Put target spell or nonland permanent into its owner's library second from the top" (Commit): some
// move_zone handlers put the card on top and ignore the ordinal. After the step, cards that just entered a
// library and sit on its top are moved down to the printed depth. Handlers that already placed the card
// at depth (seventh-from-top, died-source library moves) leave it off the top, so nothing changes.
// Origin parent: oracleIRExecutorMainLoopMillPtTokenSteps.ts ('move_zone' case).
// Public entry symbol: settleNthFromTopLibraryPlacement.

import type { GameState } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR';

const ORDINALS: Record<string, number> = {
  second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9, tenth: 10,
};

function depthOf(step: OracleEffectStep): number | null {
  if (step.kind !== 'move_zone' || step.to !== 'library') return null;
  const text = (String((step as any).toRaw || '') + ' ' + String(step.raw || '')).toLowerCase();
  const match = text.match(/\b(second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth)\s+from\s+the\s+top\b/);
  return match ? ORDINALS[match[1]] ?? null : null;
}

const cardKey = (card: any): string => String(card?.id || card?.card?.id || '').trim();

export function settleNthFromTopLibraryPlacement<R extends { readonly applied: boolean }>(
  result: R,
  before: GameState,
  step: OracleEffectStep,
): R {
  const depth = depthOf(step);
  if (!result.applied || depth === null) return result;
  const after: any = (result as any).state;
  if (!after || !Array.isArray(after.players)) return result;
  let changed = false;
  const players = after.players.map((player: any) => {
    const library = Array.isArray(player?.library) ? player.library : [];
    const prior = (before.players || []).find((entry: any) => String(entry?.id || '') === String(player?.id || '')) as any;
    const priorIds = new Set((Array.isArray(prior?.library) ? prior.library : []).map(cardKey));
    let fresh = 0;
    while (fresh < library.length && !priorIds.has(cardKey(library[fresh]))) fresh += 1;
    const freshTotal = library.filter((card: any) => !priorIds.has(cardKey(card))).length;
    if (fresh === 0 || fresh !== freshTotal) return player;
    const moved = library.slice(0, fresh);
    const rest = library.slice(fresh);
    const insertAt = Math.min(depth - 1, rest.length);
    changed = true;
    return { ...player, library: [...rest.slice(0, insertAt), ...moved, ...rest.slice(insertAt)] };
  });
  return changed ? ({ ...(result as any), state: { ...after, players } } as R) : result;
}
