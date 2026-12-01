import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { initDb, createGameIfNotExists, deleteGame } from '../src/db/index.js';
import { ensureGame } from '../src/socket/util.js';
import '../src/state/modules/priority.js';
import { registerInteractionHandlers } from '../src/socket/interaction.js';
import { initializePriorityResolutionHandler, registerResolutionHandlers } from '../src/socket/resolution.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';
import { games } from '../src/socket/socket.js';

const CODSWORTH_ORACLE =
  '{T}: Attach target Aura or Equipment you control to target creature you control. Activate only as a sorcery.';

function createMockIo(emitted: Array<{ room?: string; event: string; payload: any }>, sockets: any[] = []) {
  return {
    to: (room: string) => ({
      emit: (event: string, payload: any) => emitted.push({ room, event, payload }),
    }),
    emit: (event: string, payload: any) => emitted.push({ event, payload }),
    sockets: {
      sockets: new Map(sockets.map((socket, index) => [`s_${index}`, socket])),
    },
  } as any;
}

function createMockSocket(playerId: string, emitted: Array<{ room?: string; event: string; payload: any }>) {
  const handlers: Record<string, Function> = {};
  const socket = {
    data: { playerId, spectator: false },
    rooms: new Set<string>(),
    on: (event: string, handler: Function) => {
      handlers[event] = handler;
    },
    emit: (event: string, payload: any) => {
      emitted.push({ event, payload });
    },
  } as any;

  return { socket, handlers };
}

async function resetGame(gameId: string) {
  ResolutionQueueManager.removeQueue(gameId);
  games.delete(gameId as any);
  await deleteGame(gameId);
}

describe('attach target A to target B activation (Codsworth, Handy Helper)', () => {
  const gameId = 'test_activation_attach_target_clauses';

  beforeAll(async () => {
    await initDb();
    initializePriorityResolutionHandler({ to: () => ({ emit: () => {} }), emit: () => {}, sockets: { sockets: new Map() } } as any);
    await new Promise(resolve => setTimeout(resolve, 0));
  });
  beforeEach(async () => { await resetGame(gameId); });
  afterEach(async () => { await resetGame(gameId); });

  it('asks for the Aura or Equipment, then the creature, and attaches it (CR 115.1, 602.2b)', async () => {
    createGameIfNotExists(gameId, 'commander', 40);
    const game = ensureGame(gameId);
    if (!game) throw new Error('ensureGame returned undefined');
    const p1 = 'p1';
    const state = game.state as any;
    state.players = [{ id: p1, name: 'P1', spectator: false, life: 40 }, { id: 'p2', name: 'P2', spectator: false, life: 40 }];
    state.startingLife = 40;
    state.life = { [p1]: 40, p2: 40 };
    state.turnPlayer = p1;
    state.priority = p1;
    state.phase = 'precombatMain';
    state.step = 'MAIN1';
    state.stack = [];
    state.manaPool = { [p1]: { white: 0, blue: 0, black: 0, red: 0, green: 0, colorless: 0 } };
    state.zones = { [p1]: { hand: [], handCount: 0, graveyard: [], graveyardCount: 0, library: [], libraryCount: 0 } };
    const creature = (id: string, name: string, controller = p1) => ({
      id, controller, owner: controller, tapped: false, summoningSickness: false, basePower: 2, baseToughness: 2,
      card: { id: `${id}_card`, name, type_line: 'Creature — Bear', power: '2', toughness: '2', oracle_text: '' },
    });
    state.battlefield = [
      { ...creature('codsworth_1', 'Codsworth, Handy Helper'), card: { id: 'codsworth_card', name: 'Codsworth, Handy Helper', type_line: 'Legendary Artifact Creature — Robot', power: '2', toughness: '2', oracle_text: CODSWORTH_ORACLE } },
      creature('bear_1', 'Grizzly Bears'),
      creature('opp_bear', 'Opposing Bears', 'p2'),
      { id: 'sword_1', controller: p1, owner: p1, tapped: false, card: { id: 'sword_card', name: 'Short Sword', type_line: 'Artifact — Equipment', oracle_text: 'Equipped creature gets +1/+1.\nEquip {1}' } },
      { id: 'rock_1', controller: p1, owner: p1, tapped: false, card: { id: 'rock_card', name: 'Mind Stone', type_line: 'Artifact', oracle_text: '{T}: Add {C}.' } },
    ];

    const emitted: Array<{ room?: string; event: string; payload: any }> = [];
    const { socket, handlers } = createMockSocket(p1, emitted);
    socket.rooms.add(gameId);
    const io = createMockIo(emitted, [socket]);
    registerInteractionHandlers(io, socket);
    registerResolutionHandlers(io as any, socket as any);

    await handlers['activateBattlefieldAbility']({ gameId, permanentId: 'codsworth_1', abilityId: 'codsworth_1-ability-0' });
    const pending = () => ResolutionQueueManager.getQueue(gameId).steps.filter((s: any) => s.battlefieldAbilityTargetSelection === true);
    const first: any = pending()[0];
    expect(first).toBeDefined();
    expect(first.validTargets.map((t: any) => t.id)).toEqual(['sword_1']);
    const codsworth = () => state.battlefield.find((p: any) => p.id === 'codsworth_1');
    expect(Boolean(codsworth()?.tapped)).toBe(false);

    await handlers['submitResolutionResponse']({ gameId, stepId: String(first.id), selections: ['sword_1'] });
    const second: any = pending()[0];
    expect(second).toBeDefined();
    expect(second.id).not.toBe(first.id);
    expect(second.playerId).toBe(p1);
    expect(second.validTargets.map((t: any) => t.id).sort()).toEqual(['bear_1', 'codsworth_1']);
    expect(Boolean(codsworth()?.tapped)).toBe(false);

    await handlers['submitResolutionResponse']({ gameId, stepId: String(second.id), selections: ['bear_1'] });
    expect(Boolean(codsworth()?.tapped)).toBe(true);
    expect(state.stack.length).toBe(1);
    const targets = (state.stack[0].targets || []).map((t: any) => String(t?.id ?? t));
    expect(targets).toEqual(['sword_1', 'bear_1']);

    game.resolveTopOfStack();
    expect(state.battlefield.find((p: any) => p.id === 'sword_1')?.attachedTo).toBe('bear_1');
  });
});
