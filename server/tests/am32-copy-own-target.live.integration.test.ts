import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { initDb, createGameIfNotExists, deleteGame } from '../src/db/index.js';
import { ensureGame } from '../src/socket/util.js';
import '../src/state/modules/priority.js';
import { registerInteractionHandlers } from '../src/socket/interaction.js';
import { initializePriorityResolutionHandler, registerResolutionHandlers } from '../src/socket/resolution.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';
import { games } from '../src/socket/socket.js';

// "<this permanent> becomes a copy of target <object>" where the copied object is the ability's own target
// (Likeness Looter / Lazav: a creature card in your graveyard; The Mycosynth Gardens: an artifact you control;
// Mimeoplasm: a creature card exiled with it), activated and resolved through the live socket path in both
// Oracle IR modes: the chosen target is the copy source and the activating permanent takes its characteristics.

const noopIo: any = { to: () => ({ emit: () => {} }), emit: () => {}, sockets: { sockets: new Map() } };

function mockSocket(gameId: string) {
  const handlers: Record<string, Function> = {};
  const socket: any = {
    data: { playerId: 'p1', spectator: false, gameId },
    rooms: new Set<string>([gameId]),
    on: (ev: string, fn: Function) => { handlers[ev] = fn; },
    emit: () => {},
  };
  const io: any = { to: () => ({ emit: () => {} }), emit: () => {}, sockets: { sockets: new Map([['s0', socket]]) } };
  registerInteractionHandlers(io, socket);
  registerResolutionHandlers(io, socket);
  return handlers;
}

async function resetGame(gameId: string) {
  ResolutionQueueManager.removeQueue(gameId);
  games.delete(gameId as any);
  await deleteGame(gameId);
}

const dragonCard = (id: string) => ({ id, name: 'Shivan Dragon', type_line: 'Creature \u2014 Dragon', mana_cost: '{4}{R}{R}', power: '5', toughness: '5', oracle_text: 'Flying\n{R}: Shivan Dragon gets +1/+0 until end of turn.' });

function seed(gameId: string, source: { typeLine: string; oracle: string }, extra: { battlefield?: any[]; graveyard?: any[]; exile?: any[] } = {}) {
  createGameIfNotExists(gameId, 'commander', 40);
  const game: any = ensureGame(gameId);
  if (!game) throw new Error('ensureGame returned undefined');
  const state = game.state;
  state.players = [{ id: 'p1', name: 'P1', spectator: false, life: 40 }, { id: 'p2', name: 'P2', spectator: false, life: 40 }];
  state.startingLife = 40;
  state.life = { p1: 40, p2: 40 };
  state.turnPlayer = 'p1';
  state.priority = 'p1';
  state.phase = 'precombatMain';
  state.step = 'MAIN1';
  state.stack = [];
  state.manaPool = { p1: { white: 0, blue: 0, black: 0, red: 0, green: 0, colorless: 0 } };
  state.zones = {
    p1: { hand: [], handCount: 0, graveyard: extra.graveyard || [], graveyardCount: (extra.graveyard || []).length, exile: extra.exile || [], exileCount: (extra.exile || []).length, library: [], libraryCount: 0 },
    p2: { hand: [], handCount: 0, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0, library: [], libraryCount: 0 },
  };
  state.battlefield = [
    { id: 'src_1', controller: 'p1', owner: 'p1', tapped: false, summoningSickness: false, basePower: 1, baseToughness: 1,
      card: { id: 'src_card', name: 'Copy Engine', type_line: source.typeLine, power: '1', toughness: '1', oracle_text: source.oracle } },
    ...(extra.battlefield || []),
  ];
  return game;
}

async function activateWithTarget(game: any, gameId: string, handlers: Record<string, Function>, targetId: string) {
  await handlers['activateBattlefieldAbility']({ gameId, permanentId: 'src_1', abilityId: 'src_1-ability-0' });
  const step: any = ResolutionQueueManager.getQueue(gameId).steps.find((s: any) => s.type === 'target_selection');
  expect(step, 'target prompt; queue=' + JSON.stringify(ResolutionQueueManager.getQueue(gameId).steps.map((s: any) => s.type))).toBeDefined();
  expect((step.validTargets || []).map((t: any) => String(t.id))).toContain(targetId);
  await handlers['submitResolutionResponse']({ gameId, stepId: String(step.id), selections: [targetId] });
  expect(game.state.stack.length).toBe(1);
  game.resolveTopOfStack();
}

const source = (game: any) => game.state.battlefield.find((p: any) => p.id === 'src_1');

describe.each([
  ['legacy', '0'],
  ['IR primary', '1'],
] as const)('becomes a copy of its own target (%s)', (_mode, primary) => {
  const gameId = 'am32_copy_own_target_' + primary;

  beforeAll(async () => {
    await initDb();
    initializePriorityResolutionHandler(noopIo);
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  beforeEach(async () => {
    process.env.ORACLE_IR_SPELL_PRIMARY = primary;
    process.env.ORACLE_IR_TRIGGER_PRIMARY = primary;
    await resetGame(gameId);
  });
  afterEach(async () => { await resetGame(gameId); });

  it('copies target creature card in your graveyard and keeps "this ability"', async () => {
    const oracle = '{T}: This creature becomes a copy of target creature card in your graveyard, except it has flying and this ability.';
    const game = seed(gameId, { typeLine: 'Creature \u2014 Shapeshifter', oracle }, { graveyard: [{ ...dragonCard('gy_dragon'), zone: 'graveyard' }] });
    const handlers = mockSocket(gameId);
    await activateWithTarget(game, gameId, handlers, 'gy_dragon');
    const perm = source(game);
    expect(perm.card.name).toBe('Shivan Dragon');
    expect(String(perm.card.type_line)).toContain('Dragon');
    expect(Number(perm.basePower)).toBe(5);
    expect(String(perm.card.oracle_text)).toContain('becomes a copy of target creature card in your graveyard');
    expect(game.state.zones.p1.graveyard.map((c: any) => c.id)).toEqual(['gy_dragon']);
  });

  it('copies target nontoken artifact you control', async () => {
    const oracle = '{T}: This land becomes a copy of target nontoken artifact you control.';
    const game = seed(gameId, { typeLine: 'Land \u2014 Sphere', oracle }, {
      battlefield: [{ id: 'art_1', controller: 'p1', owner: 'p1', tapped: false, card: { id: 'art_card', name: 'Mind Stone', type_line: 'Artifact', mana_cost: '{2}', oracle_text: '{T}: Add {C}.' } }],
    });
    const handlers = mockSocket(gameId);
    await activateWithTarget(game, gameId, handlers, 'art_1');
    expect(source(game).card.name).toBe('Mind Stone');
    expect(String(source(game).card.type_line)).toBe('Artifact');
  });

  it('copies target creature card exiled with it', async () => {
    const oracle = "{T}: This creature becomes a copy of target creature card exiled with it, except it's 0/0 and has this ability.";
    const exiled = { ...dragonCard('ex_dragon'), zone: 'exile', exiledBy: 'src_1', exiledWithSourceId: 'src_1' };
    const game = seed(gameId, { typeLine: 'Legendary Creature \u2014 Ooze', oracle }, { exile: [exiled] });
    const handlers = mockSocket(gameId);
    await activateWithTarget(game, gameId, handlers, 'ex_dragon');
    expect(source(game).card.name).toBe('Shivan Dragon');
  });
});
