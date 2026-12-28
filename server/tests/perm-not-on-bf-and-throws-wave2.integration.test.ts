import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { PlayerID } from '../../shared/src/index.js';
import { createGameIfNotExists, deleteGame, initDb } from '../src/db/index.js';
import { ensureLocalCardLookupIndexSync, lookupLocalCardByNameSync } from '../src/services/localCardLookup.js';
import { registerGameActions } from '../src/socket/game-actions.js';
import { registerInteractionHandlers } from '../src/socket/interaction.js';
import { registerResolutionHandlers } from '../src/socket/resolution.js';
import { games } from '../src/socket/socket.js';
import { ensureGame } from '../src/socket/util.js';
import '../src/state/modules/priority.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';

type Handler = (payload: Record<string, unknown>) => unknown;

function createIo() {
  return {
    to: () => ({ emit: () => undefined }),
    emit: () => undefined,
    sockets: { sockets: new Map() },
  };
}

function createSocket(playerId: string, gameId: string) {
  const handlers: Record<string, Handler> = {};
  const emitted: Array<{ event: string; payload: any }> = [];
  const socket = {
    data: { spectator: false, playerId, gameId },
    rooms: new Set<string>([gameId]),
    on: (ev: string, fn: Handler) => {
      handlers[ev] = fn;
    },
    emit: (event: string, payload: unknown) => {
      emitted.push({ event, payload });
    },
  };
  return { socket, handlers, emitted };
}

function liveCard(name: string) {
  const card = lookupLocalCardByNameSync(name) as Record<string, unknown> | null;
  if (!card || !String(card.oracle_text || '').trim()) {
    throw new Error('Missing live oracle text for ' + name);
  }
  return card;
}

describe('AM-61 Wave 2: dynamic ETB counter replacement effects', () => {
  const createdIds: string[] = [];
  const p1 = 'p1' as PlayerID;
  const p2 = 'p2' as PlayerID;

  beforeAll(async () => {
    await initDb();
    ensureLocalCardLookupIndexSync();
  });

  beforeEach(() => {
    createdIds.length = 0;
  });

  afterEach(async () => {
    for (const id of createdIds) {
      ResolutionQueueManager.removeQueue(id);
      games.delete(id);
      await deleteGame(id);
    }
  });

  function setupGame(suffix: string) {
    const gameId = 'am61_w2_' + suffix + '_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
    createdIds.push(gameId);
    createGameIfNotExists(gameId, 'commander', 40);
    const game = ensureGame(gameId)!;
    (game.state as any).players = [
      { id: p1, name: 'P1', spectator: false, life: 40 },
      { id: p2, name: 'P2', spectator: false, life: 40 },
    ];
    (game.state as any).turnPlayer = p1;
    (game.state as any).priority = p1;
    (game.state as any).phase = 'precombatMain';
    (game.state as any).step = 'MAIN1';
    (game.state as any).stack = [];
    (game.state as any).battlefield = [
      {
        id: 'p1_bears', controller: p1, owner: p1, tapped: false, counters: {}, basePower: 2, baseToughness: 3,
        card: { id: 'c_bears', name: 'Grizzly Bears', type_line: 'Creature — Bear', power: '2', toughness: '3', colors: ['G'], zone: 'battlefield' },
      },
      {
        id: 'p2_giant', controller: p2, owner: p2, tapped: false, counters: {}, basePower: 3, baseToughness: 3,
        card: { id: 'c_giant', name: 'Hill Giant', type_line: 'Creature — Giant', power: '3', toughness: '3', colors: ['R'], zone: 'battlefield' },
      },
      {
        id: 'p1_trinket', controller: p1, owner: p1, tapped: false, counters: {},
        card: { id: 'c_trinket', name: 'Sweep Trinket', type_line: 'Artifact', colors: [], zone: 'battlefield' },
      },
      {
        id: 'p1_forest', controller: p1, owner: p1, tapped: true, counters: {},
        card: { id: 'c_forest', name: 'Forest', type_line: 'Basic Land — Forest', colors: [], zone: 'battlefield' },
      },
      {
        id: 'p1_plains', controller: p1, owner: p1, tapped: false, counters: {},
        card: { id: 'c_plains', name: 'Plains', type_line: 'Basic Land — Plains', colors: [], zone: 'battlefield' },
      },
    ];
    (game.state as any).zones = {
      [p1]: {
        hand: [{ id: 'h1', name: 'Island', type_line: 'Basic Land — Island' }],
        handCount: 1,
        graveyard: [
          { id: 'gy_bolt', name: 'Lightning Bolt', type_line: 'Instant', cmc: 1, mana_cost: '{R}' },
          { id: 'gy_bear', name: 'Grizzly Bears', type_line: 'Creature — Bear', power: '4', toughness: '4', cmc: 2 },
        ],
        graveyardCount: 2,
        exile: [],
        exileCount: 0,
        libraryCount: 2,
      },
      [p2]: {
        hand: [{ id: 'h2', name: 'Mountain', type_line: 'Basic Land — Mountain' }],
        handCount: 1,
        graveyard: [
          { id: 'gy2_bolt', name: 'Shock', type_line: 'Instant', cmc: 1, mana_cost: '{R}' },
          { id: 'gy2_bear', name: 'Runeclaw Bear', type_line: 'Creature — Bear', power: '2', toughness: '2', cmc: 2 },
        ],
        graveyardCount: 2,
        exile: [],
        exileCount: 0,
        libraryCount: 2,
      },
    };
    const io = createIo() as any;
    const s1 = createSocket(p1, gameId);
    registerGameActions(io, s1.socket as any);
    registerInteractionHandlers(io, s1.socket as any);
    registerResolutionHandlers(io, s1.socket as any);
    return { gameId, game, io, s1 };
  }

  function pushAndResolve(game: any, cardName: string, extraStack: Record<string, unknown> = {}) {
    const card = liveCard(cardName);
    const id = 'stack_' + cardName.replace(/\W+/g, '_');
    (game.state as any).stack.push({
      id,
      type: 'spell',
      controller: p1,
      card: { ...card, id: 'card_' + id, zone: 'stack' },
      targets: [],
      ...extraStack,
    });
    game.resolveTopOfStack();
    return ((game.state as any).battlefield || []).find((p: any) => p.card?.name === cardName);
  }

  it('Academy Elite enters with +1/+1 counters equal to instant/sorcery cards in all graveyards (2)', () => {
    const { game } = setupGame('academy_elite');
    const perm = pushAndResolve(game, 'Academy Elite');
    expect(perm).toBeTruthy();
    expect(perm.counters?.['+1/+1']).toBe(2);
  });

  it('Dakkon, Shadow Slayer enters with loyalty counters equal to lands you control (2)', () => {
    const { game } = setupGame('dakkon');
    const perm = pushAndResolve(game, 'Dakkon, Shadow Slayer');
    expect(perm).toBeTruthy();
    expect(perm.counters?.loyalty).toBe(2);
  });

  it('Nissa, Steward of Elements enters with X loyalty counters', () => {
    const { game } = setupGame('nissa');
    const perm = pushAndResolve(game, 'Nissa, Steward of Elements', { xValue: 3 });
    expect(perm).toBeTruthy();
    expect(perm.counters?.loyalty).toBe(3);
  });

  it('Marath, Will of the Wild enters with +1/+1 counters equal to mana spent to cast it', () => {
    const { game } = setupGame('marath');
    const perm = pushAndResolve(game, 'Marath, Will of the Wild', { manaSpentTotal: 5 });
    expect(perm).toBeTruthy();
    expect(perm.counters?.['+1/+1']).toBe(5);
  });

  it('Banquet Guests enters with twice X +1/+1 counters', () => {
    const { game } = setupGame('banquet');
    const perm = pushAndResolve(game, 'Banquet Guests', { xValue: 2 });
    expect(perm).toBeTruthy();
    expect(perm.counters?.['+1/+1']).toBe(4);
  });

  it('Custodi Soulbinders, Ignition Team, Inferno Project, Ambitious Dragonborn, Towering Titan, Realm Seekers, Undergrowth Scavenger, Neverwinter Hydra, and Phylactery Lich survive entry with proper counters', () => {
    const { game } = setupGame('dynamic_suite');
    const cs = pushAndResolve(game, 'Custodi Soulbinders');
    expect(cs?.counters?.['+1/+1']).toBe(2); // 2 other creatures on battlefield

    const itm = pushAndResolve(game, 'Ignition Team');
    expect(itm?.counters?.['+1/+1']).toBe(1); // 1 tapped land

    const ip = pushAndResolve(game, 'Inferno Project');
    expect(ip?.counters?.['+1/+1']).toBe(1); // Lightning Bolt MV 1 in p1 graveyard

    const ad = pushAndResolve(game, 'Ambitious Dragonborn');
    expect(ad?.counters?.['+1/+1']).toBe(4); // 4/4 in p1 graveyard > 2/3 on battlefield

    const tt = pushAndResolve(game, 'Towering Titan');
    expect(tt?.counters?.['+1/+1']).toBeGreaterThanOrEqual(3); // p1 creatures' total toughness

    const rs = pushAndResolve(game, 'Realm Seekers');
    expect(rs?.counters?.['+1/+1']).toBe(2); // 1 card in p1 hand + 1 in p2 hand

    const us = pushAndResolve(game, 'Undergrowth Scavenger');
    expect(us?.counters?.['+1/+1']).toBe(2); // 2 creature cards across both graveyards

    const nh = pushAndResolve(game, 'Neverwinter Hydra', { xValue: 2 });
    expect(nh?.counters?.['+1/+1']).toBeGreaterThanOrEqual(2);
    expect(nh?.counters?.['+1/+1']).toBeLessThanOrEqual(12);

    const pl = pushAndResolve(game, 'Phylactery Lich');
    expect(pl).toBeTruthy();
    const trinket = (game.state as any).battlefield.find((p: any) => p.id === 'p1_trinket');
    expect(trinket?.counters?.phylactery).toBe(1);
  });
});
