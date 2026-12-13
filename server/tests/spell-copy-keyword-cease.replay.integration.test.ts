import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { initDb, createGameIfNotExists, deleteGame, getEvents } from '../src/db/index.js';
import { ensureGame } from '../src/socket/util.js';
import '../src/state/modules/priority.js';
import { games } from '../src/socket/socket.js';
import { resolveTopOfStack } from '../src/state/modules/stackResolveTopOfStackUtils.js';
import { applyPrintedCastKeywordCopies } from '../src/keywordSituation/keywordAbilityGapRules.js';

/**
 * Copies made by replicate / storm / gravestorm (CR 702.56, 702.40) are not cards: they cease to exist on resolution.
 * They used to resolve into the graveyard as a second copy of the physical card id, which a reload then collapsed
 * into one (the replay saved two moveResolvedInstantOrSorcery rows for one card).
 */
const usedGameIds = new Set<string>();

function seed(game: any) {
  const state = game.state;
  const zone = () => ({ hand: [], handCount: 0, graveyard: [], graveyardCount: 0, libraryCount: 0, exile: [], exileCount: 0 });
  state.players = [{ id: 'p1', name: 'P1', spectator: false, life: 40 }, { id: 'p2', name: 'P2', spectator: false, life: 40 }];
  state.life = { p1: 40, p2: 40 };
  state.turnPlayer = 'p1';
  state.priority = 'p1';
  state.battlefield = [];
  state.zones = { p1: zone(), p2: zone() };
  state.stack = [];
}

describe('keyword spell copies cease to exist on resolution', () => {
  beforeAll(async () => {
    await initDb();
  });

  afterEach(async () => {
    for (const id of usedGameIds) {
      games.delete(id as any);
      await deleteGame(id);
    }
    usedGameIds.clear();
  });

  it('puts the spell card in the graveyard once when a replicate copy and the original both resolve', () => {
    const gameId = 'spell_copy_keyword_cease';
    usedGameIds.add(gameId);
    createGameIfNotExists(gameId, 'commander', 40);
    const game = ensureGame(gameId)!;
    seed(game);
    const card = {
      id: 'replicate_card', name: 'Test Replicator', type_line: 'Instant', zone: 'stack',
      oracle_text: 'Replicate {1}{R}\nTest Replicator deals 1 damage to any target.',
    };
    const original: any = { id: 'stack_original', type: 'spell', controller: 'p1', card, targets: ['p2'], replicateCount: 1 };
    (game.state as any).stack.push(original);
    applyPrintedCastKeywordCopies(game.state, 'p1', original);
    expect((game.state as any).stack).toHaveLength(2);
    const copy = (game.state as any).stack[1];
    expect(copy.isCopy).toBe(true);
    expect(copy.card.ceaseOnResolution).toBe(true);
    // The original keeps its own card untouched.
    expect(original.card.ceaseOnResolution).toBeUndefined();

    const start = getEvents(gameId).length;
    resolveTopOfStack(game as any);
    resolveTopOfStack(game as any);

    const graveyard = ((game.state as any).zones.p1.graveyard as any[]).map((entry) => entry.id);
    expect(graveyard).toEqual(['replicate_card']);
    const destinations = getEvents(gameId).slice(start)
      .filter((event: any) => event.type === 'moveResolvedInstantOrSorcery')
      .map((event: any) => event.payload.destination)
      .sort();
    expect(destinations).toEqual(['ceased', 'graveyard']);
  });
});
