/**
 * A move_zone step whose own text shuffles the card into a library ("Its owner shuffles it into their library")
 * lands the card in that library via the bottom placement, then shuffles that library. Generic over the moved card ids.
 * Public entry: shuffleLibrariesAfterShuffleIntoMove.
 */
import type { GameState, PlayerID } from '../../shared/src';
import { readPlayerZoneCards, writePlayerZoneCards } from './oracleIRExecutorPlayerZoneAccess';
import { moveStepShufflesIntoLibrary } from './oracleIRExecutorMoveZoneContextualCardResolvers';

const trimId = (value: unknown): string => String(value ?? '').trim();

function shuffled<T>(items: readonly T[]): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

function cloneStateForPlayer(state: GameState, playerId: PlayerID): { state: GameState; player: any } {
  const original: any = state;
  const player = { ...(original.players || []).find((p: any) => p?.id === playerId) };
  const next: any = { ...original, players: (original.players || []).map((p: any) => (p?.id === playerId ? player : p)) };
  if (original.zones && typeof original.zones === 'object') {
    next.zones = { ...original.zones, [playerId]: { ...(original.zones[playerId] || {}) } };
  }
  const libs = Object.getOwnPropertyDescriptor(original, '__serverLibraries');
  if (libs && !libs.enumerable) Object.defineProperty(next, '__serverLibraries', libs);
  return { state: next as GameState, player };
}

export function shuffleLibrariesAfterShuffleIntoMove<R>(
  result: R,
  step: { readonly to?: string; readonly raw?: string },
  cardIds: readonly unknown[],
): R {
  const applied: any = result;
  if (!applied || applied.kind !== 'applied' || !applied.state || !moveStepShufflesIntoLibrary(step)) return result;
  const wanted = new Set(cardIds.map(trimId).filter(Boolean));
  if (wanted.size === 0) return result;
  let state: GameState = applied.state;
  const shuffledPlayers: string[] = [];
  for (const entry of (state as any).players || []) {
    const playerId = trimId(entry?.id) as PlayerID;
    if (!playerId) continue;
    const library = readPlayerZoneCards(state, playerId, entry, 'library');
    if (!library.some((card: any) => wanted.has(trimId(card?.id)))) continue;
    const cloned = cloneStateForPlayer(state, playerId);
    writePlayerZoneCards(cloned.state, playerId, cloned.player, 'library', shuffled(library));
    state = cloned.state;
    shuffledPlayers.push(playerId);
  }
  if (shuffledPlayers.length === 0) return result;
  const log = (Array.isArray(applied.log) ? applied.log : []).map((line: unknown) =>
    String(line).replace(/ on the bottom of their library$/, ' into their library'),
  );
  return { ...applied, state, log: [...log, ...shuffledPlayers.map((id) => `${id} shuffles their library`)] } as R;
}
