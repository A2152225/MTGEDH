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
import { buildAiHandAndDraftStepResponse } from '../src/socket/resolution-handlers/aiHandAndDraftStepResponses.js';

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

function creaturePerm(id: string, controller: string, name: string, typeLine: string, power = 3, toughness = 3) {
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
      name,
      type_line: typeLine,
      oracle_text: '',
      mana_cost: '{2}{G}',
      cmc: 3,
      power: String(power),
      toughness: String(toughness),
      colors: ['G'],
      zone: 'battlefield',
    },
  };
}

function landPerm(id: string, controller: string, name = 'Forest') {
  return {
    id,
    controller,
    owner: controller,
    tapped: false,
    counters: {},
    summoningSickness: false,
    card: {
      id: 'card_' + id,
      name,
      type_line: 'Basic Land — ' + name,
      oracle_text: '',
      mana_cost: '',
      cmc: 0,
      colors: [],
      zone: 'battlefield',
    },
  };
}

describe('AM-61 Wave 1: remaining throw clusters', () => {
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
    const gameId = 'am61_w1_' + suffix + '_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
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
    (game.state as any).battlefield = [];
    (game.state as any).manaPool = {
      [p1]: { white: 6, blue: 6, black: 6, red: 6, green: 6, colorless: 6 },
      [p2]: { white: 6, blue: 6, black: 6, red: 6, green: 6, colorless: 6 },
    };
    (game.state as any).zones = {
      [p1]: { hand: [], handCount: 0, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0, libraryCount: 2 },
      [p2]: { hand: [], handCount: 0, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0, libraryCount: 2 },
    };
    const io = createIo() as any;
    const s1 = createSocket(p1, gameId);
    registerGameActions(io, s1.socket as any);
    registerInteractionHandlers(io, s1.socket as any);
    registerResolutionHandlers(io, s1.socket as any);
    return { gameId, game, io, s1 };
  }

  it('Mind Drill Assailant: surveil ability is NOT gated by Threshold from the preceding static ability line', async () => {
    const { gameId, game, s1 } = setupGame('mind_drill');
    const card = liveCard('Mind Drill Assailant');
    (game.state as any).battlefield.push({
      id: 'perm_mda',
      controller: p1,
      owner: p1,
      tapped: false,
      counters: {},
      summoningSickness: false,
      basePower: 2,
      baseToughness: 5,
      card: { ...card, id: 'card_mda', zone: 'battlefield' },
    });
    // Fewer than 7 cards in graveyard -> Threshold is NOT active.
    await s1.handlers['activateBattlefieldAbility']({
      gameId,
      permanentId: 'perm_mda',
      abilityId: 'perm_mda-ability-0',
    });
    const errors = s1.emitted.filter((e) => e.event === 'error');
    expect(errors).toEqual([]);
    expect((game.state as any).stack.length).toBeGreaterThan(0);
  });

  it('Dreadship Reef: AI distribution response uses availableColors (U/B) and does not throw INVALID_COLOR', async () => {
    const { gameId, game, s1 } = setupGame('dreadship_reef');
    const card = liveCard('Dreadship Reef');
    (game.state as any).battlefield.push({
      id: 'perm_reef',
      controller: p1,
      owner: p1,
      tapped: false,
      counters: { storage: 2 },
      summoningSickness: false,
      card: { ...card, id: 'card_reef', zone: 'battlefield' },
    });
    await s1.handlers['activateBattlefieldAbility']({
      gameId,
      permanentId: 'perm_reef',
      abilityId: 'perm_reef-ability-2',
    });
    const steps = pending(gameId);
    expect(steps.length).toBe(1);
    expect(steps[0].type).toBe(ResolutionStepType.MANA_COLOR_SELECTION);
    const aiResp = buildAiHandAndDraftStepResponse(game as any, steps[0]);
    expect(aiResp).toBeTruthy();
    const chosenKeys = Object.keys((aiResp as any).selections || {});
    expect(chosenKeys.length).toBeGreaterThan(0);
    for (const k of chosenKeys) {
      expect(['U', 'B']).toContain(k);
    }
    await s1.handlers['submitResolutionResponse']({
      gameId,
      stepId: steps[0].id,
      selections: (aiResp as any).selections,
    });
    const errors = s1.emitted.filter((e) => e.event === 'error');
    expect(errors).toEqual([]);
  });

  it('Contested Cliffs & Triangle of War: two-target fight on non-creature permanent does not throw INVALID_SOURCE', async () => {
    const { gameId, game, s1 } = setupGame('contested_cliffs');
    const cliffs = liveCard('Contested Cliffs');
    (game.state as any).battlefield.push(
      {
        id: 'perm_cliffs',
        controller: p1,
        owner: p1,
        tapped: false,
        counters: {},
        summoningSickness: false,
        card: { ...cliffs, id: 'card_cliffs', zone: 'battlefield' },
      },
      creaturePerm('perm_beast', p1, 'Ravenous Baloth', 'Creature — Beast', 4, 4),
      creaturePerm('perm_opp', p2, 'Hill Giant', 'Creature — Giant', 3, 3),
    );
    await s1.handlers['activateBattlefieldAbility']({
      gameId,
      permanentId: 'perm_cliffs',
      abilityId: 'perm_cliffs-ability-1',
    });
    const steps = pending(gameId);
    expect(steps.length).toBeGreaterThan(0);
    // Should NOT be a single-target self-fight FIGHT_TARGET step where Contested Cliffs must be a creature
    expect(steps[0].type).not.toBe(ResolutionStepType.FIGHT_TARGET);
    const errors = s1.emitted.filter((e) => e.event === 'error');
    expect(errors).toEqual([]);
  });

  it('Edge of Autumn: Cycling—Sacrifice a land is recognized and completes cycling after sacrificing a land', async () => {
    const { gameId, game, s1 } = setupGame('edge_of_autumn');
    const edge = liveCard('Edge of Autumn');
    (game.state as any).battlefield.push(landPerm('perm_forest', p1, 'Forest'));
    (game.state as any).zones[p1].hand.push({ ...edge, id: 'card_edge', zone: 'hand' });
    (game.state as any).zones[p1].handCount = 1;

    await s1.handlers['activateCycling']({
      gameId,
      cardId: 'card_edge',
      abilityId: 'card_edge-cycling-0',
    });
    const errs1 = s1.emitted.filter((e) => e.event === 'error');
    expect(errs1).toEqual([]);
    const steps = pending(gameId);
    expect(steps.length).toBe(1);
    expect(steps[0].type).toBe(ResolutionStepType.ADDITIONAL_COST_PAYMENT);
    expect(steps[0].costType).toBe('sacrifice');

    await s1.handlers['submitResolutionResponse']({
      gameId,
      stepId: steps[0].id,
      selections: ['perm_forest'],
    });
    const errs2 = s1.emitted.filter((e) => e.event === 'error');
    expect(errs2).toEqual([]);
    // Forest sacrificed, Edge of Autumn discarded to graveyard, cycling ability on stack
    expect((game.state as any).battlefield.some((p: any) => p.id === 'perm_forest')).toBe(false);
    expect((game.state as any).zones[p1].graveyard.some((c: any) => c.id === 'card_edge')).toBe(true);
    expect((game.state as any).stack.some((s: any) => s.abilityType === 'cycling')).toBe(true);
  });
});
