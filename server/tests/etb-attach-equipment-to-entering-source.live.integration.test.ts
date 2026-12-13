import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { PlayerID } from '../../shared/src/index.js';
import GameManager from '../src/GameManager.js';
import { createGameIfNotExists, deleteGame, initDb } from '../src/db/index.js';
import { executeTriggerEffect } from '../src/state/modules/stackExecuteTriggerEffectUtils.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';
import { initializePriorityResolutionHandler, registerResolutionHandlers } from '../src/socket/resolution.js';
import { games } from '../src/socket/socket.js';
import { ensureGame } from '../src/socket/util.js';

// CR 701.3a: "When Cloud enters, attach up to one target Equipment you control to it." "It" is the entering source,
// where the Equipment goes. A guard for intervening-if subjects (Mirko) stopped binding the source here, so the
// accepted attach had no recipient.
const io: any = { to: () => ({ emit: () => {} }), emit: () => {}, sockets: { sockets: new Map() } };

function mockSocket(playerId: string, gameId: string) {
  const handlers: Record<string, Function> = {};
  const socket = { data: { playerId, spectator: false, gameId }, rooms: new Set<string>([gameId]),
    on: (ev: string, fn: Function) => { handlers[ev] = fn; }, emit: () => {} } as any;
  return { socket, handlers };
}

async function resetGame(gameId: string) {
  ResolutionQueueManager.removeQueue(gameId);
  GameManager.deleteGame(gameId);
  games.delete(gameId as any);
  await deleteGame(gameId);
}

function seed(gameId: string, battlefield: any[] = []) {
  createGameIfNotExists(gameId, 'commander', 40);
  const game: any = ensureGame(gameId);
  if (!game) throw new Error('ensureGame returned undefined');
  game.gameId = gameId;
  game.state.players = [
    { id: 'p1', name: 'P1', spectator: false, life: 40, isAI: false },
    { id: 'p2', name: 'P2', spectator: false, life: 40, isAI: false },
  ];
  game.state.startingLife = 40;
  game.state.life = { p1: 40, p2: 40 };
  game.state.phase = 'main1'; game.state.step = 'MAIN1';
  game.state.turnPlayer = 'p1'; game.state.priority = 'p1';
  game.state.stack = [];
  game.state.battlefield = battlefield;
  const lib = [{ id: 'p1_lib_0', name: 'Island', type_line: 'Basic Land \u2014 Island', oracle_text: '', owner: 'p1', zone: 'library' }];
  game.state.zones = {
    p1: { hand: [], handCount: 0, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0, library: lib.map((c) => ({ ...c })), libraryCount: 1 },
    p2: { hand: [], handCount: 0, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0, library: [], libraryCount: 0 },
  };
  game.libraries = new Map<PlayerID, any[]>([['p1' as PlayerID, lib.map((c) => ({ ...c }))], ['p2' as PlayerID, []]]);
  return game;
}

function source(id: string, name: string, typeLine: string, oracle: string) {
  return { id, controller: 'p1', owner: 'p1', counters: {}, tapped: false, card: { id: id + '_card', name, type_line: typeLine, oracle_text: oracle } };
}

function run(game: any, perm: any, effect: string) {
  executeTriggerEffect(game, 'p1' as PlayerID, perm.card.name, effect, {
    source: perm.id, permanentId: perm.id, triggerType: 'etb', card: perm.card,
  } as any);
}

function handCount(game: any): number {
  return (game.state.zones.p1.hand || []).length;
}


describe.each([['legacy', '0'], ['IR primary', '1']] as const)('ETB attach of a target Equipment to the entering source (live, %s)', (_m, primary) => {
  const gameId = `test_etb_attach_equipment_to_it_${primary}`;
  beforeAll(async () => { await initDb(); initializePriorityResolutionHandler(io); await new Promise((r) => setTimeout(r, 0)); });
  beforeEach(async () => { process.env.ORACLE_IR_SPELL_PRIMARY = primary; process.env.ORACLE_IR_TRIGGER_PRIMARY = primary; await resetGame(gameId); });
  afterEach(async () => { await resetGame(gameId); });

  async function enterAndAccept(name: string, typeLine: string, text: string, effect: string) {
    const perm = source('src', name, typeLine, text);
    const eq = source('eq', 'Short Sword', 'Artifact \u2014 Equipment', 'Equipped creature gets +1/+1.\nEquip {1}');
    const game = seed(gameId, [perm, eq]);
    executeTriggerEffect(game, 'p1' as PlayerID, name, effect, {
      source: perm.id, permanentId: perm.id, interveningIfSubjectPermanentId: perm.id, triggerType: 'etb', card: perm.card, effect,
    } as any);
    const step = ((ResolutionQueueManager.getQueue(gameId)?.steps || []) as any[]).find((s: any) => !(s.completed || s.resolved) && s.type === 'option_choice');
    expect(step, 'optional attach prompt').toBeTruthy();
    const { socket, handlers } = mockSocket('p1', gameId);
    registerResolutionHandlers(io, socket);
    await handlers['submitResolutionResponse']({ gameId, stepId: String(step.id), playerId: 'p1', selections: ['yes'], cancelled: false });
    return game.state.battlefield.find((p: any) => p.id === 'eq');
  }

  it('Cloud, Ex-SOLDIER: the Equipment ends up attached to Cloud', async () => {
    const eq = await enterAndAccept('Cloud, Ex-SOLDIER', 'Legendary Creature \u2014 Human Soldier Mercenary',
      'When Cloud enters, attach up to one target Equipment you control to it.', 'Attach up to one target Equipment you control to it.');
    expect(eq?.attachedTo).toBe('src');
  });

  it('Kemba, Kha Enduring: the Equipment ends up attached to the entering Cat', async () => {
    const eq = await enterAndAccept('Kemba, Kha Enduring', 'Legendary Creature \u2014 Cat Cleric',
      'Whenever Kemba or another Cat you control enters, attach up to one target Equipment you control to that creature.',
      'Attach up to one target Equipment you control to that creature.');
    expect(eq?.attachedTo).toBe('src');
  });
});
