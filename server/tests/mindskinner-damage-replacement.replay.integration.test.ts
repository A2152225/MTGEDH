import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { initDb, createGameIfNotExists, deleteGame, getEvents } from '../src/db/index.js';
import { createInitialGameState } from '../src/state/index.js';
import { ensureGame } from '../src/socket/util.js';
import { games } from '../src/socket/socket.js';
import { executeTriggerEffect } from '../src/state/modules/stackExecuteTriggerEffectUtils.js';

/**
 * The Mindskinner prevents damage to an opponent and mills that many cards instead.
 * The mill is a replacement effect result, so it must be saved as its own event or a
 * reload brings the prevented-damage cards back into the library.
 */

const MINDSKINNER =
  'If a source you control would deal damage to an opponent, prevent that damage and each opponent mills cards equal to the amount of damage prevented this way.';
const gameId = 'replay_mindskinner_mill';

function library(prefix: string) {
  return Array.from({ length: 6 }, (_, i) => ({ id: `${prefix}_${i}`, name: `${prefix} ${i}`, type_line: 'Instant', zone: 'library' }));
}

function seat(state: any) {
  state.players = [
    { id: 'p1', name: 'P1', spectator: false, life: 40 },
    { id: 'p2', name: 'P2', spectator: false, life: 40 },
  ];
  state.life = { p1: 40, p2: 40 };
  state.startingLife = 40;
  state.turnPlayer = 'p1';
  state.priority = 'p1';
  state.stack = [];
  state.zones = {
    p1: { hand: [], handCount: 0, graveyard: [], graveyardCount: 0, libraryCount: 0, exile: [], exileCount: 0 },
    p2: { hand: [], handCount: 0, graveyard: [], graveyardCount: 0, libraryCount: 0, exile: [], exileCount: 0 },
  };
}

function board() {
  return [
    { id: 'mind_perm', controller: 'p1', owner: 'p1', card: { id: 'mind_card', name: 'The Mindskinner', type_line: 'Creature — Horror', oracle_text: MINDSKINNER } },
    {
      id: 'pinger_perm', controller: 'p1', owner: 'p1', card: { id: 'pinger_card', name: 'Curious Pinger', type_line: 'Creature', power: '1', toughness: '1', oracle_text: 'When this creature enters, it deals 2 damage to each opponent.' },
    },
  ];
}

describe('Mindskinner prevent-and-mill survives reload', () => {
  beforeAll(async () => {
    await initDb();
  });

  afterEach(async () => {
    games.delete(gameId as any);
    await deleteGame(gameId);
  });

  it('replays the mill from prevented noncombat damage', async () => {
    await deleteGame(gameId);
    createGameIfNotExists(gameId, 'commander', 40);
    const game = ensureGame(gameId)!;
    const state = game.state as any;
    seat(state);
    state.battlefield = board();
    (game as any).libraries.set('p2', library('p2'));

    const start = getEvents(gameId).length;
    executeTriggerEffect(game as any, 'p1' as any, 'Curious Pinger', 'it deals 2 damage to each opponent', {
      type: 'triggered_ability',
      controller: 'p1',
      source: 'pinger_perm',
      permanentId: 'pinger_perm',
      triggerType: 'ability',
    });

    expect(state.life.p2).toBe(40);
    const liveGraveyard = (state.zones.p2.graveyard || []).map((c: any) => c.id);
    expect(liveGraveyard).toHaveLength(2);

    const saved = getEvents(gameId).slice(start);
    const replayGame = createInitialGameState(`${gameId}_replay`);
    const rs = replayGame.state as any;
    seat(rs);
    rs.battlefield = JSON.parse(JSON.stringify(board()));
    (replayGame as any).libraries.set('p2', library('p2'));
    replayGame.replay!(saved.map((event: any) => ({ type: event.type, ...(event.payload || {}) })) as any);

    expect(rs.life.p2).toBe(40);
    expect((rs.zones.p2.graveyard || []).map((c: any) => c.id)).toEqual(liveGraveyard);
    expect((replayGame as any).libraries.get('p2')).toHaveLength(4);
  });
});
