import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { initDb, createGameIfNotExists, deleteGame, getEvents } from '../src/db/index.js';
import { createInitialGameState } from '../src/state/index.js';
import { ensureGame, payManaCostWithAvailableSources, refundGenericManaPayment } from '../src/socket/util.js';
import { games } from '../src/socket/socket.js';

/**
 * Paying a cost from available sources ("unless pays {2}", cumulative upkeep, attack costs, ...) taps lands directly on
 * the battlefield. A reload replays saved events only, so the taps (and a refund's untaps) must be an event:
 * manaSourcePaymentTap, written by payManaCostWithAvailableSources / refundGenericManaPayment.
 */
const usedGameIds = new Set<string>();

function seed(game: any) {
  const state = game.state;
  const zone = () => ({ hand: [], handCount: 0, graveyard: [], graveyardCount: 0, libraryCount: 0, exile: [], exileCount: 0 });
  state.players = [{ id: 'p1', name: 'P1', spectator: false, life: 40 }, { id: 'p2', name: 'P2', spectator: false, life: 40 }];
  state.life = { p1: 40, p2: 40 };
  state.turnPlayer = 'p1';
  state.priority = 'p1';
  state.stack = [];
  state.zones = { p1: zone(), p2: zone() };
  state.manaPool = {};
  state.battlefield = ['land_a', 'land_b', 'land_c'].map((id) => ({
    id, controller: 'p2', owner: 'p2', tapped: false, counters: {},
    card: { id, name: 'Plains', type_line: 'Basic Land — Plains', oracle_text: '({T}: Add {W}.)' },
  }));
}

const tapped = (game: any) => (game.state.battlefield as any[]).map((perm) => perm.tapped === true);

function replayInto(gameId: string, events: any[]) {
  const replayGame = createInitialGameState(`${gameId}_replay`);
  seed(replayGame);
  replayGame.replay!(events.map((event: any) => ({ type: event.type, ...(event.payload || {}) })) as any);
  return replayGame;
}

describe('mana paid from available sources survives reload', () => {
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

  it('saves the lands tapped by a payment and taps them again on replay', () => {
    const gameId = 'mana_source_payment_tap';
    usedGameIds.add(gameId);
    createGameIfNotExists(gameId, 'commander', 40);
    const game = ensureGame(gameId)!;
    seed(game);
    const start = getEvents(gameId).length;

    const payment = payManaCostWithAvailableSources(game.state, 'p2', '{2}');
    expect(payment.ok).toBe(true);
    expect(payment.tappedPermanents).toHaveLength(2);

    const saved = getEvents(gameId).slice(start);
    expect(saved.map((event: any) => event.type)).toContain('manaSourcePaymentTap');
    expect(tapped(replayInto(gameId, saved))).toEqual(tapped(game));
  });

  it('saves the untaps of a refund so a cancelled payment does not leave lands tapped on replay', () => {
    const gameId = 'mana_source_payment_refund';
    usedGameIds.add(gameId);
    createGameIfNotExists(gameId, 'commander', 40);
    const game = ensureGame(gameId)!;
    seed(game);
    const start = getEvents(gameId).length;

    const payment = payManaCostWithAvailableSources(game.state, 'p2', '{2}');
    refundGenericManaPayment(game.state, 'p2', payment);
    expect(tapped(game)).toEqual([false, false, false]);

    const saved = getEvents(gameId).slice(start);
    expect(saved.filter((event: any) => event.type === 'manaSourcePaymentTap')).toHaveLength(2);
    expect(tapped(replayInto(gameId, saved))).toEqual([false, false, false]);
  });
});
