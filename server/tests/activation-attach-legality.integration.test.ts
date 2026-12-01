import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { initDb, createGameIfNotExists, deleteGame } from '../src/db/index.js';
import { ensureGame } from '../src/socket/util.js';
import '../src/state/modules/priority.js';
import { registerInteractionHandlers } from '../src/socket/interaction.js';
import { initializePriorityResolutionHandler, registerResolutionHandlers } from '../src/socket/resolution.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';
import { games } from '../src/socket/socket.js';

// Live path for "attach target A to target B" (Codsworth, Handy Helper): the two targets are legal on
// their own, but on resolution an Aura that can't enchant the chosen creature stays where it is (CR 701.3b).
const CODSWORTH_ORACLE =
  '{T}: Attach target Aura or Equipment you control to target creature you control. Activate only as a sorcery.';

function createMockIo(emitted: Array<{ room?: string; event: string; payload: any }>, sockets: any[] = []) {
  return {
    to: (room: string) => ({ emit: (event: string, payload: any) => emitted.push({ room, event, payload }) }),
    emit: (event: string, payload: any) => emitted.push({ event, payload }),
    sockets: { sockets: new Map(sockets.map((socket, index) => [`s_${index}`, socket])) },
  } as any;
}

function createMockSocket(playerId: string, emitted: Array<{ room?: string; event: string; payload: any }>) {
  const handlers: Record<string, Function> = {};
  const socket = {
    data: { playerId, spectator: false },
    rooms: new Set<string>(),
    on: (event: string, handler: Function) => { handlers[event] = handler; },
    emit: (event: string, payload: any) => { emitted.push({ event, payload }); },
  } as any;
  return { socket, handlers };
}

async function resetGame(gameId: string) {
  ResolutionQueueManager.removeQueue(gameId);
  games.delete(gameId as any);
  await deleteGame(gameId);
}

const gameId = 'test_activation_attach_legality';

function creature(id: string, name: string, controller = 'p1', oracle = '', colors: string[] = ['G']) {
  return {
    id, controller, owner: controller, tapped: false, summoningSickness: false, basePower: 2, baseToughness: 2,
    card: { id: `${id}_card`, name, type_line: 'Creature \u2014 Bear', power: '2', toughness: '2', oracle_text: oracle, colors },
  };
}

function aura(id: string, name: string, oracle: string, attachedTo: string, colors: string[] = ['G']) {
  return {
    id, controller: 'p1', owner: 'p1', tapped: false, attachedTo,
    card: { id: `${id}_card`, name, type_line: 'Enchantment \u2014 Aura', oracle_text: oracle, colors },
  };
}

async function activateCodsworthOnto(extra: any[], auraId: string, creatureId: string) {
  createGameIfNotExists(gameId, 'commander', 40);
  const game = ensureGame(gameId);
  if (!game) throw new Error('ensureGame returned undefined');
  const state = game.state as any;
  state.players = [{ id: 'p1', name: 'P1', spectator: false, life: 40 }, { id: 'p2', name: 'P2', spectator: false, life: 40 }];
  state.startingLife = 40;
  state.life = { p1: 40, p2: 40 };
  state.turnPlayer = 'p1';
  state.priority = 'p1';
  state.phase = 'precombatMain';
  state.step = 'MAIN1';
  state.stack = [];
  state.manaPool = { p1: { white: 0, blue: 0, black: 0, red: 0, green: 0, colorless: 0 } };
  state.zones = { p1: { hand: [], handCount: 0, graveyard: [], graveyardCount: 0, library: [], libraryCount: 0 } };
  state.battlefield = [
    { ...creature('codsworth_1', 'Codsworth, Handy Helper'), card: { id: 'codsworth_card', name: 'Codsworth, Handy Helper', type_line: 'Legendary Artifact Creature \u2014 Robot', power: '2', toughness: '2', oracle_text: CODSWORTH_ORACLE, colors: [] } },
    { id: 'forest_1', controller: 'p1', owner: 'p1', tapped: false, attachments: [], card: { id: 'forest_card', name: 'Forest', type_line: 'Basic Land \u2014 Forest', oracle_text: '({T}: Add {G}.)', colors: [] } },
    ...extra,
  ];
  for (const perm of state.battlefield) {
    const host = state.battlefield.find((p: any) => p.id === perm.attachedTo);
    if (host) host.attachments = [...(host.attachments || []), perm.id];
  }

  const emitted: Array<{ room?: string; event: string; payload: any }> = [];
  const { socket, handlers } = createMockSocket('p1', emitted);
  socket.rooms.add(gameId);
  const io = createMockIo(emitted, [socket]);
  registerInteractionHandlers(io, socket);
  registerResolutionHandlers(io as any, socket as any);

  await handlers['activateBattlefieldAbility']({ gameId, permanentId: 'codsworth_1', abilityId: 'codsworth_1-ability-0' });
  const pending = () => ResolutionQueueManager.getQueue(gameId).steps.filter((s: any) => s.battlefieldAbilityTargetSelection === true);
  const first: any = pending()[0];
  expect(first?.validTargets.map((t: any) => t.id)).toContain(auraId);
  await handlers['submitResolutionResponse']({ gameId, stepId: String(first.id), selections: [auraId] });
  const second: any = pending()[0];
  expect(second?.validTargets.map((t: any) => t.id)).toContain(creatureId);
  await handlers['submitResolutionResponse']({ gameId, stepId: String(second.id), selections: [creatureId] });
  expect(state.stack.length).toBe(1);
  game.resolveTopOfStack();
  return state;
}

describe('attach target A to target B checks attach legality on resolution (CR 701.3b)', () => {
  beforeAll(async () => {
    await initDb();
    initializePriorityResolutionHandler({ to: () => ({ emit: () => {} }), emit: () => {}, sockets: { sockets: new Map() } } as any);
    await new Promise(resolve => setTimeout(resolve, 0));
  });
  beforeEach(async () => { await resetGame(gameId); });
  afterEach(async () => { await resetGame(gameId); });

  it('moves an "Enchant creature" Aura onto the chosen creature', async () => {
    const state = await activateCodsworthOnto([
      creature('bear_1', 'Grizzly Bears'),
      creature('elk_1', 'Sweep Elk'),
      aura('rancor_1', 'Sweep Rancor', 'Enchant creature\nEnchanted creature gets +2/+0.', 'elk_1'),
    ], 'rancor_1', 'bear_1');
    expect(state.battlefield.find((p: any) => p.id === 'rancor_1')?.attachedTo).toBe('bear_1');
  });

  it('leaves an "Enchant land" Aura on its land instead of putting it on a creature', async () => {
    const state = await activateCodsworthOnto([
      creature('bear_1', 'Grizzly Bears'),
      aura('blessing_1', 'Sweep Blessing', 'Enchant land\nEnchanted land has "{T}: Add {G}{G}."', 'forest_1'),
    ], 'blessing_1', 'bear_1');
    expect(state.battlefield.find((p: any) => p.id === 'blessing_1')?.attachedTo).toBe('forest_1');
    expect(state.battlefield.find((p: any) => p.id === 'bear_1')?.attachments || []).not.toContain('blessing_1');
  });

  it('does not attach a white Aura to a creature with protection from white', async () => {
    const state = await activateCodsworthOnto([
      creature('knight_1', 'Sweep Black Knight', 'p1', 'Protection from white', ['B']),
      creature('elk_1', 'Sweep Elk'),
      aura('pacifism_1', 'Sweep Halo', 'Enchant creature\nEnchanted creature gets +1/+1.', 'elk_1', ['W']),
    ], 'pacifism_1', 'knight_1');
    expect(state.battlefield.find((p: any) => p.id === 'pacifism_1')?.attachedTo).toBe('elk_1');
    expect(state.battlefield.find((p: any) => p.id === 'knight_1')?.attachments || []).not.toContain('pacifism_1');
  });
});
