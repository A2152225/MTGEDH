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
import { resolveTriggerTargetBinding } from '../src/state/modules/oracleIrTriggerTargetBinding.js';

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

describe('AM-61 Wave 3: ETB self-target binding & as-enters SBA protection', () => {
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
    const gameId = 'am61_w3_' + suffix + '_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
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
        id: 'p1_bears', controller: p1, owner: p1, tapped: false, counters: {}, basePower: 2, baseToughness: 2,
        card: { id: 'c_bears', name: 'Grizzly Bears', type_line: 'Creature — Bear', power: '2', toughness: '2', colors: ['G'], zone: 'battlefield' },
      },
      {
        id: 'p2_giant', controller: p2, owner: p2, tapped: false, counters: {}, basePower: 3, baseToughness: 3,
        card: { id: 'c_giant', name: 'Hill Giant', type_line: 'Creature — Giant', power: '3', toughness: '3', colors: ['R'], zone: 'battlefield' },
      },
      {
        id: 'p1_forest', controller: p1, owner: p1, tapped: false, counters: {},
        card: { id: 'c_forest', name: 'Forest', type_line: 'Basic Land — Forest', colors: [], zone: 'battlefield' },
      },
    ];
    (game.state as any).zones = {
      [p1]: { hand: [], handCount: 0, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0, libraryCount: 5 },
      [p2]: { hand: [], handCount: 0, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0, libraryCount: 5 },
    };
    const io = createIo() as any;
    const s1 = createSocket(p1, gameId);
    registerGameActions(io, s1.socket as any);
    registerInteractionHandlers(io, s1.socket as any);
    registerResolutionHandlers(io, s1.socket as any);
    return { gameId, game, io, s1 };
  }

  function resolveAllStack(game: any, limit = 10) {
    let i = 0;
    while (((game.state as any).stack || []).length > 0 && i < limit) {
      game.resolveTopOfStack();
      i++;
    }
  }

  it('Bogardan Hellkite, Gandalf, Foreboding Steamboat, and Ugin\'s Construct do not destroy/exile/sacrifice themselves on ETB', () => {
    for (const name of ['Bogardan Hellkite', 'Gandalf, Spark Starter', 'Foreboding Steamboat', "Ugin's Construct"]) {
      const { game } = setupGame(name.replace(/\W+/g, '_'));
      const card = liveCard(name);
      (game.state as any).stack.push({
        id: 'stack_' + name.replace(/\W+/g, '_'),
        type: 'spell',
        controller: p1,
        card: { ...card, id: 'card_' + name.replace(/\W+/g, '_'), zone: 'stack' },
        targets: [],
      });
      resolveAllStack(game);
      const perm = ((game.state as any).battlefield || []).find((p: any) => p.card?.name === name);
      expect(perm, name + ' should remain on the battlefield').toBeTruthy();
    }
  });

  it('Ancestral Statue ETB trigger does not bind itself as targetPermanentId when no target was chosen', () => {
    const { game } = setupGame('ancestral_binding');
    const card = liveCard('Ancestral Statue');
    (game.state as any).battlefield.push({
      id: 'perm_statue',
      controller: p1,
      owner: p1,
      tapped: false,
      counters: {},
      basePower: 3,
      baseToughness: 4,
      card: { ...card, id: 'card_statue', zone: 'battlefield' },
    });
    const binding = resolveTriggerTargetBinding(
      game as any,
      {
        id: 'trig_statue',
        source: 'perm_statue',
        permanentId: 'perm_statue',
        interveningIfSubjectPermanentId: 'perm_statue',
        description: "return a nonland permanent you control to its owner's hand.",
        targets: [],
      },
      p1,
    );
    expect(binding.targetPermanentId).toBeUndefined();
    expect(binding.chosenObjectIds).toBeUndefined();
  });

  it('Hope-Ender Coatl cast trigger does not counter itself on the stack', () => {
    const { game } = setupGame('hope_ender');
    const card = liveCard('Hope-Ender Coatl');
    const stackSpell = {
      id: 'stack_coatl',
      type: 'spell',
      controller: p1,
      card: { ...card, id: 'card_coatl', zone: 'stack' },
      targets: [],
    };
    const castTrigger = {
      id: 'trig_coatl',
      type: 'triggered_ability',
      controller: p1,
      source: 'card_coatl',
      sourceName: 'Hope-Ender Coatl',
      description: 'When you cast this spell, counter target spell an opponent controls unless they pay {1}.',
      targets: [],
    };
    (game.state as any).stack.push(stackSpell, castTrigger);
    resolveAllStack(game);
    const perm = ((game.state as any).battlefield || []).find((p: any) => p.card?.name === 'Hope-Ender Coatl');
    expect(perm).toBeTruthy();
  });

  it('Chameleon Spirit stays on battlefield until its as-enters COLOR_CHOICE is answered (no PERMANENT_NOT_FOUND)', async () => {
    const { gameId, game, s1 } = setupGame('chameleon_spirit');
    const card = liveCard('Chameleon Spirit');
    (game.state as any).stack.push({
      id: 'stack_cham',
      type: 'spell',
      controller: p1,
      card: { ...card, id: 'card_cham', zone: 'stack' },
      targets: [],
    });
    game.resolveTopOfStack();
    const steps = pending(gameId);
    const colorStep = steps.find((s: any) => s.type === ResolutionStepType.COLOR_CHOICE);
    expect(colorStep).toBeTruthy();
    // Permanent must still be on battlefield while waiting for COLOR_CHOICE!
    const permBefore = ((game.state as any).battlefield || []).find((p: any) => p.card?.name === 'Chameleon Spirit');
    expect(permBefore).toBeTruthy();

    await s1.handlers['submitResolutionResponse']({
      gameId,
      stepId: colorStep.id,
      selections: 'red',
    });
    const errors = s1.emitted.filter((e) => e.event === 'error');
    expect(errors).toEqual([]);
  });
});
