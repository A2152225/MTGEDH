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
import { ResolutionQueueManager, ResolutionStepType } from '../src/state/resolution/index.js';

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

function pending(gameId: string) {
  return (ResolutionQueueManager.getQueue(gameId).steps as any[]).filter((step) => step.status !== 'completed');
}

function bearPerm(id: string, controller: string, power = 2, toughness = 2) {
  return {
    id,
    controller,
    owner: controller,
    tapped: false,
    counters: {},
    summoningSickness: false,
    basePower: power,
    baseToughness: toughness,
    card: {
      id: 'card_' + id,
      name: 'Grizzly Bears',
      type_line: 'Creature — Bear',
      oracle_text: '',
      mana_cost: '{1}{G}',
      cmc: 2,
      power: String(power),
      toughness: String(toughness),
      colors: ['G'],
      zone: 'battlefield',
    },
  };
}

describe('throw-clusters wave 1: Blight X additional cost, remove one-or-more counters, and multi-equip selection', () => {
  const gameId = 'test_am59_throw_clusters_wave1';
  const p1 = 'p1' as PlayerID;
  const p2 = 'p2' as PlayerID;

  beforeAll(async () => {
    await initDb();
    ensureLocalCardLookupIndexSync();
  });

  beforeEach(() => {
    games.delete(gameId);
    ResolutionQueueManager.removeQueue(gameId);
    createGameIfNotExists(gameId, 'commander', 40);
    const game = ensureGame(gameId);
    if (!game) throw new Error('Failed to create game');
    (game.state as any).players = [
      { id: p1, name: 'P1', spectator: false, life: 40 },
      { id: p2, name: 'P2', spectator: false, life: 40 },
    ];
    (game.state as any).startingLife = 40;
    (game.state as any).life = { [p1]: 40, [p2]: 40 };
    (game.state as any).phase = 'precombatMain';
    (game.state as any).step = 'MAIN1';
    (game.state as any).turnPlayer = p1;
    (game.state as any).activePlayer = p1;
    (game.state as any).priority = p1;
    (game.state as any).turnNumber = 3;
    (game.state as any).stack = [];
    (game.state as any).manaPool = {
      [p1]: { white: 10, blue: 10, black: 10, red: 10, green: 10, colorless: 10 },
      [p2]: { white: 0, blue: 0, black: 0, red: 0, green: 0, colorless: 0 },
    };
    (game.state as any).battlefield = [
      bearPerm('p1_bear', p1, 2, 3),
      bearPerm('p2_bear', p2, 2, 2),
    ];
    (game.state as any).zones = {
      [p1]: { hand: [], handCount: 0, library: [], libraryCount: 0, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
      [p2]: { hand: [], handCount: 0, library: [], libraryCount: 0, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
    };
  });

  afterEach(() => {
    games.delete(gameId);
    ResolutionQueueManager.removeQueue(gameId);
    deleteGame(gameId);
  });

  it('Soul Immolation: supports Blight X additional cost via X_VALUE_SELECTION capped at max creature toughness', async () => {
    const game = ensureGame(gameId)!;
    const io = createIo();
    const s1 = createSocket(p1, gameId);
    registerGameActions(io as any, s1.socket as any);
    registerResolutionHandlers(io as any, s1.socket as any);

    const card = { ...liveCard('Soul Immolation'), id: 'soul_immolation_1', zone: 'hand' };
    (game.state as any).zones[p1].hand.push(card);
    (game.state as any).zones[p1].handCount = 1;

    await s1.handlers['requestCastSpell']({ gameId, cardId: card.id });

    const errors = s1.emitted.filter((e) => e.event === 'error');
    expect(errors).toEqual([]);

    const xStep = pending(gameId).find((s) => s.type === ResolutionStepType.X_VALUE_SELECTION);
    expect(xStep).toBeDefined();
    expect(xStep.maxValue).toBe(3);

    await s1.handlers['submitResolutionResponse']({ gameId, stepId: xStep.id, selections: 2 });

    const targetStep = pending(gameId).find((s) => s.type === ResolutionStepType.TARGET_SELECTION);
    expect(targetStep).toBeDefined();
    expect(targetStep.keywordBlightN).toBe(2);

    await s1.handlers['submitResolutionResponse']({ gameId, stepId: targetStep.id, selections: ['p1_bear'] });
    const p1Bear = (game.state as any).battlefield.find((p: any) => p.id === 'p1_bear');
    expect(p1Bear?.counters?.['-1/-1']).toBe(2);
  });

  it('Rasputin, the Oneiromancer: removes dream counter for "Remove one or more dream counters from Rasputin"', async () => {
    const game = ensureGame(gameId)!;
    const io = createIo();
    const s1 = createSocket(p1, gameId);
    registerInteractionHandlers(io as any, s1.socket as any);

    const rasputinCard = { ...liveCard('Rasputin, the Oneiromancer'), id: 'rasputin_card', zone: 'battlefield' };
    (game.state as any).battlefield.push({
      id: 'perm_rasputin',
      controller: p1,
      owner: p1,
      tapped: false,
      summoningSickness: false,
      counters: { dream: 2 },
      basePower: 4,
      baseToughness: 1,
      card: rasputinCard,
    });

    await s1.handlers['activateBattlefieldAbility']({
      gameId,
      permanentId: 'perm_rasputin',
      abilityId: 'perm_rasputin-ability-0',
    });

    const errors = s1.emitted.filter((e) => e.event === 'error');
    expect(errors).toEqual([]);
    const rasputinPerm = (game.state as any).battlefield.find((p: any) => p.id === 'perm_rasputin');
    expect(rasputinPerm?.counters?.dream).toBe(1);
  });

  it('Brotherhood Regalia: generic Equip {3} uses scopedAbilityFullText instead of restricted Equip legendary creature {1}', async () => {
    const game = ensureGame(gameId)!;
    const io = createIo();
    const s1 = createSocket(p1, gameId);
    registerInteractionHandlers(io as any, s1.socket as any);

    const regaliaCard = { ...liveCard('Brotherhood Regalia'), id: 'regalia_card', zone: 'battlefield' };
    (game.state as any).battlefield.push({
      id: 'perm_regalia',
      controller: p1,
      owner: p1,
      tapped: false,
      summoningSickness: false,
      counters: {},
      card: regaliaCard,
    });

    // Simulate activating the parsed generic "Equip {3}" ability (non -equip-N abilityId)
    await s1.handlers['activateBattlefieldAbility']({
      gameId,
      permanentId: 'perm_regalia',
      abilityId: 'perm_regalia-ability-0',
    });

    const errors = s1.emitted.filter((e) => e.event === 'error');
    expect(errors).toEqual([]);
    const targetStep = pending(gameId).find((s) => s.type === ResolutionStepType.TARGET_SELECTION);
    expect(targetStep).toBeDefined();
    expect((targetStep.validTargets || []).map((t: any) => t.id)).toContain('p1_bear');
  });
});

