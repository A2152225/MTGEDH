import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { stampPermanentEntryTimestamp } from '../../rules-engine/src/permanentTimestamps.js';
import { appendEvent, createGameIfNotExists, deleteGame, getEvents, initDb } from '../src/db/index.js';
import { createInitialGameState } from '../src/state/index.js';
import { resolveTopOfStack } from '../src/state/modules/stackResolveTopOfStackUtils.js';
import { copyStackItem } from '../src/state/modules/stack-mechanics.js';
import { stackInputContext } from '../src/state/modules/oracleIrStackAnnouncement.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';
import { transformDbEventsForReplay } from '../src/socket/util.js';
import '../src/state/modules/priority.js';

const id = 'test_ir_announcement';
const reload = `${id}_reload`;
const spell = {
  id: 'spell', name: 'Test Bolt', type_line: 'Instant', mana_cost: '{X}{R}',
  oracle_text: 'Test Bolt deals X damage divided as you choose among any number of target creatures.',
};
const cast = {
  playerId: 'p1', stackItemId: 'announced', cardId: spell.id, card: spell,
  xValue: 5, manaSpentTotal: 6, manaSpentBreakdown: { red: 6 },
  targets: ['a', 'b'], damageDivisionByTargetId: { a: 4, b: 1 },
};

function seed(gameId: string, card = spell) {
  const game = createInitialGameState(gameId) as any;
  game.gameId = gameId;
  for (const playerId of ['p1', 'p2', 'p3']) game.applyEvent({ type: 'join', playerId, name: playerId });
  game.state.life = { p1: 40, p2: 40, p3: 40 };
  game.state.zones = Object.fromEntries(['p1', 'p2', 'p3'].map(pid => [pid, {
    hand: pid === 'p1' ? [{ ...card }] : [], handCount: pid === 'p1' ? 1 : 0,
    graveyard: [], graveyardCount: 0, exile: [], exileCount: 0, library: [], libraryCount: 0,
  }]));
  game.state.battlefield = ['a', 'b', 'c'].map((key, i) => ({
    id: key, owner: i === 0 ? 'p2' : 'p3', controller: i === 0 ? 'p2' : 'p3',
    timestamp: 1050 + i, damageMarked: 0, counters: {},
    card: { id: `card-${key}`, name: key, type_line: 'Creature', power: '2', toughness: '8', oracle_text: '' },
  }));
  return game;
}

function project(game: any) {
  return {
    damage: game.state.battlefield.map((p: any) => p.damageMarked || p.damage || 0),
    tapped: game.state.battlefield.map((p: any) => !!p.tapped),
    spells: game.state.stack.map((s: any) => s.id),
    graveyard: game.state.zones.p1.graveyard.map((c: any) => c.id),
    life: game.state.life.p1,
    prompts: ResolutionQueueManager.getQueue(game.gameId).steps.map(s => s.id),
  };
}

describe('announced target groups on a live stack spell', () => {
  beforeAll(async () => { await initDb(); });
  beforeEach(() => {
    vi.stubEnv('ORACLE_IR_SPELL_PRIMARY', '1');
    vi.stubEnv('ORACLE_IR_SPELL_LEGACY', undefined);
    createGameIfNotExists(id, 'commander', 40, undefined, 'p1');
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    for (const gameId of [id, reload]) {
      ResolutionQueueManager.removeQueue(gameId);
      await deleteGame(gameId);
    }
  });

  it.each(['shroud', 'returned', 'type change'])('drops only the illegal share after %s and saves the remaining damage', reason => {
    const game = seed(id);
    const start = getEvents(id).length;
    game.applyEvent({ type: 'castSpell', ...cast });
    const item = game.state.stack[0];
    appendEvent(id, 0, 'castSpell', { ...cast, oracleIrAnnouncement: item.oracleIrAnnouncement });
    const change = (g: any) => {
      const a = g.state.battlefield[0];
      if (reason === 'shroud') a.card.oracle_text = 'Shroud';
      if (reason === 'returned') {
        // Blink the physical card and deliberately reuse the permanent ID.
        const departed = g.state.battlefield.shift();
        g.state.zones.p2.exile.push(departed.card);
        const returned = { ...departed, card: g.state.zones.p2.exile.pop(), timestamp: undefined };
        stampPermanentEntryTimestamp(g.state, returned);
        expect(returned.timestamp).not.toBe(departed.timestamp);
        g.state.battlefield.unshift(returned);
      }
      if (reason === 'type change') a.card.type_line = 'Artifact';
    };
    change(game);
    if (reason === 'returned') {
      const pending = seed(reload);
      pending.replay(transformDbEventsForReplay(getEvents(id).slice(start)));
      change(pending);
      expect(pending.state.stack[0].oracleIrAnnouncement.targets[0].timestamp).toBe(1050);
      expect(pending.state.battlefield[0].timestamp).toBeGreaterThan(1050);
    }
    resolveTopOfStack(game);
    const done = project(game);
    expect(done).toMatchObject({ damage: [0, 1, 0], spells: [], graveyard: ['spell'], prompts: [] });
    const events = getEvents(id).slice(start);
    const fresh = seed(reload);
    // Seed the intervening board change; the cast must restore the original object identity.
    change(fresh);
    fresh.replay(transformDbEventsForReplay(events));
    expect(project(fresh)).toEqual(done);
    const missing = seed(reload);
    change(missing);
    missing.replay(transformDbEventsForReplay(events.filter(e => e.type !== 'battlefieldPermanentPatch')));
    expect(project(missing).damage).toEqual([0, 0, 0]);
  });

  it.each([true, false])('keeps controller groups distinct (all illegal: %s)', allIllegal => {
    const card = { ...spell, oracle_text: 'Tap up to two target creatures. You gain 3 life.' };
    const game = seed(id, card);
    const targetGrouping = { groupBy: 'controller', groupPlayers: 'each_opponent', groups: [
      { playerId: 'p2', targets: [{ id: 'a' }] }, { playerId: 'p3', targets: [{ id: 'b' }, { id: 'c' }] },
    ] };
    const event = { playerId: 'p1', cardId: card.id, card, targets: ['a', 'b'], targetGrouping };
    game.applyEvent({ type: 'castSpell', ...event });
    const item = game.state.stack[0];
    expect(item.oracleIrAnnouncement.slots).toMatchObject([
      { kind: 'target', group: 'controller:p2', ids: ['a'] }, { kind: 'target', group: 'controller:p3', ids: ['b'] },
    ]);
    appendEvent(id, 0, 'castSpell', { ...event, stackItemId: item.id, oracleIrAnnouncement: item.oracleIrAnnouncement });
    game.state.battlefield[0].controller = 'p3';
    if (allIllegal) game.state.battlefield[1].timestamp += 100;
    resolveTopOfStack(game);
    expect(project(game)).toMatchObject({
      tapped: [false, !allIllegal, false], life: allIllegal ? 40 : 43, graveyard: ['spell'], spells: [], prompts: [],
    });
    const fresh = seed(reload, card);
    fresh.state.battlefield[0].controller = 'p3';
    if (allIllegal) fresh.state.battlefield[1].timestamp += 100;
    fresh.replay(transformDbEventsForReplay(getEvents(id)));
    expect(project(fresh)).toEqual(project(game));
  });

  it('reconstructs cost slots without charging a second time or binding a paid object as a choice', () => {
    const game = seed(id);
    const removed = [{ permanentId: 'b', counterType: 'charge', count: 2 }];
    const card = { ...spell, discardedCostCards: [{ id: 'discarded', type_line: 'Creature', cmc: 7 }] };
    const event = {
      ...cast, card, xValue: 0, targets: ['b'], damageDivisionByTargetId: undefined,
      sacrificedPermanents: ['a'], removedCountersForCost: removed,
    };
    game.applyEvent({ type: 'castSpell', ...event });
    const item = game.state.stack[0];
    appendEvent(id, 0, 'castSpell', { ...event, oracleIrAnnouncement: item.oracleIrAnnouncement });
    const read = (g: any) => stackInputContext(g.state, g.state.stack[0]);
    const inputs = read(game);
    expect(inputs.resolutionInputs.paid).toMatchObject({ x: 0, mana: 6, removed });
    expect(inputs.resolutionInputs.slots).toMatchObject([
      { kind: 'target', ids: ['b'] }, { kind: 'cost', group: 'sacrifice', ids: ['a'] },
      { kind: 'cost', group: 'discard', ids: ['discarded'] }, { kind: 'cost', group: 'remove_counters', ids: ['b'] },
    ]);
    expect(inputs.lastSacrificedPermanents?.[0].power).toBe(2);
    expect(inputs.lastDiscardedCards?.[0].cmc).toBe(7);
    expect(inputs.countersRemovedThisWay).toBe(2);
    expect(item.card).not.toHaveProperty('oracleIrAnnouncement');
    const fresh = seed(reload);
    fresh.replay(transformDbEventsForReplay(getEvents(id)));
    expect(read(fresh)).toEqual(inputs);
    expect(project(fresh)).toEqual(project(game));
    item.lastSacrificedPermanents[0].power = 9;
    expect(inputs.lastSacrificedPermanents?.[0].power).toBe(2);
  });

  it('uses activation payment evidence, not the mana spent casting the permanent', () => {
    const ability = {
      id: 'ability', xValue: 3, card: { manaSpentTotal: 10 }, discardedCardsForCost: [{ id: 'd', cmc: 4 }],
      removedCountersForCost: [{ permanentId: 'source', counterType: 'loyalty', count: 3 }],
    };
    const context = stackInputContext({}, ability, { ability: true });
    expect(context.resolutionInputs.paid).toMatchObject({ x: 3 });
    expect(context.resolutionInputs.paid?.mana).toBeUndefined();
    expect(context.countersRemovedThisWay).toBe(3);
    expect(context.lastDiscardedCards).toEqual(ability.discardedCardsForCost);
  });

  it('moves the announced shares by position when a copy gets new targets, leaving its parent intact', () => {
    const game = seed(id);
    game.applyEvent({ type: 'castSpell', ...cast });
    const parent = game.state.stack[0];
    const { copy } = copyStackItem(game, parent.id, 'p1', ['c', 'b'] as any) as any;
    expect(copy.damageDivisionByTargetId).toEqual({ c: 4, b: 1 });
    expect(parent.damageDivisionByTargetId).toEqual(cast.damageDivisionByTargetId);
    expect(parent.card.damageDivisionByTargetId).toEqual(cast.damageDivisionByTargetId);
    expect(copy.oracleIrAnnouncement.frameId).toBe(copy.id);
    expect(parent.oracleIrAnnouncement.frameId).toBe(parent.id);
    const pending = structuredClone(game.state.stack);
    resolveTopOfStack(game);
    expect(project(game).damage).toEqual([0, 1, 4]);
    const fresh = seed(reload);
    fresh.state.zones.p1.hand = [];
    fresh.state.stack = pending;
    fresh.replay(transformDbEventsForReplay(getEvents(id)));
    expect(project(fresh)).toEqual(project(game));
    expect(project(fresh).spells).toEqual([parent.id]);
    resolveTopOfStack(game);
    expect(project(game).damage).toEqual([4, 2, 4]);
  });
});
