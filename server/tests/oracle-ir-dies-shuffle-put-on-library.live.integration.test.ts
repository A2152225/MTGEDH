import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createGameIfNotExists, deleteGame, initDb, truncateEventsForUndo } from '../src/db/index.js';
import { registerGameActions } from '../src/socket/game-actions.js';
import { registerInteractionHandlers } from '../src/socket/interaction.js';
import { initializePriorityResolutionHandler, registerResolutionHandlers } from '../src/socket/resolution.js';
import { games } from '../src/socket/socket.js';
import { ensureGame } from '../src/socket/util.js';
import '../src/state/modules/priority.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';
import GameManager from '../src/GameManager.js';

type Handler = (payload: Record<string, unknown>) => unknown;
type GameKey = Parameters<typeof games.delete>[0];

const io: any = { to: () => ({ emit: () => undefined }), emit: () => undefined, sockets: { sockets: new Map() } };

function createSocket(playerId: string, gameId: string) {
  const handlers: Record<string, Handler> = {};
  const socket = {
    data: { spectator: false, playerId, gameId },
    rooms: new Set<string>([gameId]),
    on: (ev: string, fn: Handler) => {
      handlers[ev] = fn;
    },
    emit: () => undefined,
  };
  return { socket, handlers };
}

function pendingSteps(gameId: string): any[] {
  return (ResolutionQueueManager.getQueue(gameId)?.steps || []).filter((step: any) => {
    const status = String(step?.status || '').toLowerCase();
    return status !== 'completed' && status !== 'cancelled' && status !== 'timed_out';
  });
}

function gaps(state: any): string[] {
  return (state.oracleAutomationGaps || []).map((gap: any) => `${gap.stepKind}|${gap.reasonCode}|${gap.raw}`);
}

function moveZoneGaps(state: any): string[] {
  return gaps(state).filter((gap) => /^move_zone\|/.test(gap));
}

function libraryCards(state: any, playerId: string): any[] {
  return (state.zones?.[playerId]?.library
    || state.players?.find((player: any) => player.id === playerId)?.library
    || []) as any[];
}

function graveyardCards(state: any, playerId: string): any[] {
  return (state.zones?.[playerId]?.graveyard
    || state.players?.find((player: any) => player.id === playerId)?.graveyard
    || []) as any[];
}

function cardMatches(entry: any, id: string, name?: string): boolean {
  const ids = [entry?.id, entry?.card?.id].map((value) => String(value || ''));
  if (ids.includes(id)) return true;
  if (name && String(entry?.name || entry?.card?.name || '') === name) return true;
  return false;
}

function describeZones(state: any, id: string, name: string): string {
  const bf = (state.battlefield || []).map((perm: any) => ({
    id: perm?.id,
    name: perm?.name || perm?.card?.name,
    controller: perm?.controller,
    owner: perm?.owner,
  }));
  const zoneIds = (playerId: string) => ({
    lib: libraryCards(state, playerId).map((card: any) => card?.id || card?.name),
    gy: graveyardCards(state, playerId).map((card: any) => card?.id || card?.name),
  });
  return `bf=${JSON.stringify(bf)}; p1=${JSON.stringify(zoneIds('p1'))}; p2=${JSON.stringify(zoneIds('p2'))}; lookingFor=${id}/${name}; gaps=${gaps(state).join(';')}`;
}

async function answerOption(gameId: string, handlers: Record<string, Handler>, playerId: string, choice: 'yes' | 'no'): Promise<boolean> {
  const step = pendingSteps(gameId).find((entry) => {
    const type = String(entry?.type || '').toLowerCase();
    if (type !== 'option_choice' && type !== 'may_ability') return false;
    return !playerId || !entry.playerId || String(entry.playerId) === playerId;
  });
  if (!step) return false;
  const fn = handlers.submitResolutionResponse;
  if (!fn) throw new Error('missing submitResolutionResponse');
  // Answer with the option id the prompt offers (Oracle IR "you may" prompts use accept/decline).
  const wanted = choice === 'yes' ? /^(?:yes|accept)$/i : /^(?:no|decline)$/i;
  const option = (Array.isArray(step.options) ? step.options : []).find((entry: any) =>
    wanted.test(String(entry?.id || '')) || wanted.test(String(entry?.label || '')));
  if (Array.isArray(step.options) && step.options.length > 0 && !option) return false;
  await fn({
    gameId,
    stepId: String(step.id),
    playerId,
    selections: [option ? String(option.id) : choice],
    cancelled: false,
  });
  return true;
}

async function resetGame(gameId: string) {
  ResolutionQueueManager.removeQueue(gameId);
  GameManager.deleteGame(gameId);
  games.delete(gameId as GameKey);
  try {
    truncateEventsForUndo(gameId, 0);
  } catch {
    // fresh game
  }
  await deleteGame(gameId);
}

function creature(opts: {
  id: string;
  name: string;
  text: string;
  controller?: string;
  owner?: string;
}) {
  const controller = opts.controller || 'p1';
  const owner = opts.owner || controller;
  return {
    id: opts.id,
    name: opts.name,
    type_line: 'Creature',
    power: '2',
    toughness: '2',
    zone: 'battlefield',
    controller,
    owner,
    tapped: false,
    card: {
      id: `${opts.id}_card`,
      name: opts.name,
      type_line: 'Creature',
      power: '2',
      toughness: '2',
      oracle_text: opts.text,
    },
  };
}

function fillerCard(playerId: string, index: number) {
  return {
    id: `${playerId}_lib_${index}`,
    name: `Filler ${index}`,
    type_line: 'Instant',
    zone: 'library',
    owner: playerId,
  };
}

async function boot(gameId: string, battlefield: any[], librarySize = 6) {
  await resetGame(gameId);
  createGameIfNotExists(gameId, 'commander', 40, undefined, 'p1');
  const game = ensureGame(gameId) as any;
  if (!game) throw new Error('ensureGame returned undefined');
  game.gameId = gameId;
  games.set(gameId as GameKey, game);
  const state = game.state;
  const p1Library = Array.from({ length: librarySize }, (_, index) => fillerCard('p1', index));
  const p2Library = Array.from({ length: librarySize }, (_, index) => fillerCard('p2', index));
  state.players = [
    { id: 'p1', name: 'P1', spectator: false, life: 40, library: p1Library, hand: [], graveyard: [], seat: 0 },
    { id: 'p2', name: 'P2', spectator: false, life: 40, library: p2Library, hand: [], graveyard: [], seat: 1 },
  ];
  state.life = { p1: 40, p2: 40 };
  state.zones = {
    p1: { hand: [], handCount: 0, library: p1Library, libraryCount: p1Library.length, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
    p2: { hand: [], handCount: 0, library: p2Library, libraryCount: p2Library.length, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
  };
  game.libraries = new Map([['p1', state.zones.p1.library], ['p2', state.zones.p2.library]]);
  state.battlefield = battlefield;
  state.stack = [{
    id: 'spell_murder',
    type: 'spell',
    controller: 'p1',
    owner: 'p1',
    targets: [battlefield[0].id],
    card: {
      id: 'murder_card',
      name: 'Murder',
      type_line: 'Instant',
      oracle_text: 'Destroy target creature.',
    },
  }];
  state.turnPlayer = 'p1';
  state.priority = 'p1';
  state.activePlayer = 'p1';
  state.turnOrder = ['p1', 'p2'];
  state.phase = 'precombatMain';
  state.step = 'MAIN1';
  state.oracleAutomationGaps = [];
  const p1 = createSocket('p1', gameId);
  registerGameActions(io as never, p1.socket as never);
  registerResolutionHandlers(io as never, p1.socket as never);
  registerInteractionHandlers(io as never, p1.socket as never);
  return { game, p1Handlers: p1.handlers };
}

async function tickResolve(game: any, gameId: string) {
  for (let i = 0; i < 10; i++) {
    if (game.state.stack?.length && pendingSteps(gameId).length === 0) {
      game.resolveTopOfStack();
    }
    await Promise.resolve();
  }
}

async function resolveMurderAndDeathTrigger(game: any, gameId: string) {
  game.resolveTopOfStack();
  await tickResolve(game, gameId);
  if (game.state.stack?.length && pendingSteps(gameId).length === 0) {
    game.resolveTopOfStack();
    await tickResolve(game, gameId);
  }
}

function expectInOwnersLibrary(state: any, id: string, name: string, ownerId: string): any[] {
  expect(
    (state.battlefield || []).some((perm: any) => cardMatches(perm, id, name)),
    `still on the battlefield; ${describeZones(state, id, name)}`,
  ).toBe(false);
  expect(
    graveyardCards(state, ownerId).some((card: any) => cardMatches(card, id, name)),
    `still in ${ownerId}'s graveyard; ${describeZones(state, id, name)}`,
  ).toBe(false);
  const library = libraryCards(state, ownerId);
  const found = library.filter((card: any) => cardMatches(card, id, name));
  expect(found.length, `not in ${ownerId}'s library; ${describeZones(state, id, name)}`).toBeGreaterThan(0);
  expect(moveZoneGaps(state), `move_zone gaps; ${describeZones(state, id, name)}`).toEqual([]);
  return library;
}

describe.each([
  ['legacy', '0'],
  ['IR primary', '1'],
] as const)('dies shuffle / put-on-library (live, %s)', (_mode, primary) => {
  beforeAll(async () => {
    await initDb();
    initializePriorityResolutionHandler(io);
  });
  beforeEach(() => {
    process.env.ORACLE_IR_SPELL_PRIMARY = primary;
    process.env.ORACLE_IR_TRIGGER_PRIMARY = primary;
  });

  it('shuffles the creature into its owner\'s library when it dies', async () => {
    const gameId = `test_dies_shuffle_library_${primary}`;
    const text = "When this creature dies, shuffle it into its owner's library.";
    const body = creature({ id: 'warden', name: 'Library Warden', text });
    const { game } = await boot(gameId, [body]);
    const ownerLibBefore = libraryCards(game.state, 'p1').map((card: any) => card.id);
    await resolveMurderAndDeathTrigger(game, gameId);
    const library = expectInOwnersLibrary(game.state, 'warden', 'Library Warden', 'p1');
    expect(library.some((card: any) => ownerLibBefore.includes(String(card?.id || ''))), 'pre-existing library cards should remain').toBe(true);
    await resetGame(gameId);
  });

  it('shuffles into the owner\'s library even when another player controlled the creature', async () => {
    const gameId = `test_dies_shuffle_other_owner_${primary}`;
    const text = "When this creature dies, shuffle it into its owner's library.";
    const body = creature({ id: 'warden', name: 'Library Warden', text, controller: 'p1', owner: 'p2' });
    const { game } = await boot(gameId, [body]);
    await resolveMurderAndDeathTrigger(game, gameId);
    expectInOwnersLibrary(game.state, 'warden', 'Library Warden', 'p2');
    expect(
      libraryCards(game.state, 'p1').some((card: any) => cardMatches(card, 'warden', 'Library Warden')),
      `must not go to the controller's library; ${describeZones(game.state, 'warden', 'Library Warden')}`,
    ).toBe(false);
    await resetGame(gameId);
  });

  it('shuffles then offers scry 2 to the controller', async () => {
    const gameId = `test_dies_shuffle_then_scry_${primary}`;
    const text = "When this creature dies, shuffle it into its owner's library, then scry 2.";
    const body = creature({ id: 'cavalier', name: 'Cavalier of Gales', text });
    const { game } = await boot(gameId, [body]);
    await resolveMurderAndDeathTrigger(game, gameId);
    expectInOwnersLibrary(game.state, 'cavalier', 'Cavalier of Gales', 'p1');
    const scry = pendingSteps(gameId).find((step) => String(step?.type || '').toLowerCase() === 'scry');
    expect(scry, `expected a scry 2 prompt; ${describeZones(game.state, 'cavalier', 'Cavalier of Gales')} steps=${JSON.stringify(pendingSteps(gameId).map((step) => ({ type: step.type, count: step.scryCount || step.count })))}`).toBeTruthy();
    const count = Number(scry.scryCount ?? scry.count ?? scry.amount ?? scry.payload?.scryCount);
    expect(count, `scry step=${JSON.stringify({ type: scry.type, scryCount: scry.scryCount, count: scry.count, amount: scry.amount })}`).toBe(2);
    expect(String(scry.playerId || 'p1')).toBe('p1');
    await resetGame(gameId);
  });

  it('leaves the creature in the graveyard when an optional shuffle is declined', async () => {
    const gameId = `test_dies_may_shuffle_no_${primary}`;
    const text = "When this creature dies, you may shuffle it into its owner's library.";
    const body = creature({ id: 'angel', name: 'Angel of Fury', text });
    const { game, p1Handlers } = await boot(gameId, [body]);
    game.resolveTopOfStack();
    await tickResolve(game, gameId);
    expect(await answerOption(gameId, p1Handlers, 'p1', 'no'), `expected to decline the may-shuffle prompt; steps=${JSON.stringify(pendingSteps(gameId).map((step) => ({ type: step.type, playerId: step.playerId })))} gaps=${gaps(game.state).join(';')}`).toBe(true);
    await tickResolve(game, gameId);
    if (game.state.stack?.length && pendingSteps(gameId).length === 0) {
      game.resolveTopOfStack();
      await tickResolve(game, gameId);
    }
    expect(
      graveyardCards(game.state, 'p1').some((card: any) => cardMatches(card, 'angel', 'Angel of Fury')),
      `declining should leave it in the graveyard; ${describeZones(game.state, 'angel', 'Angel of Fury')}`,
    ).toBe(true);
    expect(
      libraryCards(game.state, 'p1').some((card: any) => cardMatches(card, 'angel', 'Angel of Fury')),
      `declining must not shuffle it away; ${describeZones(game.state, 'angel', 'Angel of Fury')}`,
    ).toBe(false);
    await resetGame(gameId);
  });

  it('shuffles the creature into its owner\'s library when an optional shuffle is accepted', async () => {
    const gameId = `test_dies_may_shuffle_yes_${primary}`;
    const text = "When this creature dies, you may shuffle it into its owner's library.";
    const body = creature({ id: 'angel', name: 'Angel of Fury', text });
    const { game, p1Handlers } = await boot(gameId, [body]);
    game.resolveTopOfStack();
    await tickResolve(game, gameId);
    expect(await answerOption(gameId, p1Handlers, 'p1', 'yes'), `expected the may-shuffle prompt; ${describeZones(game.state, 'angel', 'Angel of Fury')} steps=${JSON.stringify(pendingSteps(gameId).map((step) => ({ type: step.type, playerId: step.playerId })))}`).toBe(true);
    await tickResolve(game, gameId);
    if (game.state.stack?.length && pendingSteps(gameId).length === 0) {
      game.resolveTopOfStack();
      await tickResolve(game, gameId);
    }
    expectInOwnersLibrary(game.state, 'angel', 'Angel of Fury', 'p1');
    await resetGame(gameId);
  });

  it('puts the creature on top of its owner\'s library', async () => {
    const gameId = `test_dies_put_on_top_${primary}`;
    const text = "When this creature dies, put it on top of its owner's library.";
    const body = creature({ id: 'revenant', name: 'Dark Revenant', text });
    const { game } = await boot(gameId, [body]);
    await resolveMurderAndDeathTrigger(game, gameId);
    const library = expectInOwnersLibrary(game.state, 'revenant', 'Dark Revenant', 'p1');
    expect(cardMatches(library[0], 'revenant', 'Dark Revenant'), `top should be the revenant; top=${JSON.stringify(library[0])}; ${describeZones(game.state, 'revenant', 'Dark Revenant')}`).toBe(true);
    await resetGame(gameId);
  });

  it('puts the creature on the bottom of its owner\'s library', async () => {
    const gameId = `test_dies_put_on_bottom_${primary}`;
    const text = "When this creature dies, put it on the bottom of its owner's library.";
    const body = creature({ id: 'horseman', name: 'Fell Horseman', text });
    const { game } = await boot(gameId, [body]);
    await resolveMurderAndDeathTrigger(game, gameId);
    const library = expectInOwnersLibrary(game.state, 'horseman', 'Fell Horseman', 'p1');
    expect(cardMatches(library[library.length - 1], 'horseman', 'Fell Horseman'), `bottom should be the horseman; bottom=${JSON.stringify(library[library.length - 1])}; ${describeZones(game.state, 'horseman', 'Fell Horseman')}`).toBe(true);
    await resetGame(gameId);
  });

  it('puts the creature into its owner\'s library fifth from the top', async () => {
    const gameId = `test_dies_fifth_from_top_${primary}`;
    const text = "When this creature dies, put it into its owner's library fifth from the top.";
    const body = creature({ id: 'gandalf', name: 'Grey Pilgrim', text });
    const { game } = await boot(gameId, [body], 6);
    await resolveMurderAndDeathTrigger(game, gameId);
    const library = expectInOwnersLibrary(game.state, 'gandalf', 'Grey Pilgrim', 'p1');
    expect(library.length, `library too small for fifth-from-the-top; ${describeZones(game.state, 'gandalf', 'Grey Pilgrim')}`).toBeGreaterThanOrEqual(5);
    expect(
      cardMatches(library[4], 'gandalf', 'Grey Pilgrim'),
      `index 4 should be the pilgrim; around=${JSON.stringify(library.slice(0, 6).map((card: any) => card?.id || card?.name))}; ${describeZones(game.state, 'gandalf', 'Grey Pilgrim')}`,
    ).toBe(true);
    await resetGame(gameId);
  });
});
