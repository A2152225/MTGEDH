import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { parseOracleTextToIR } from '../../rules-engine/src/oracleIRParser.js';
import { createGameIfNotExists, deleteGame, initDb, truncateEventsForUndo } from '../src/db/index.js';
import { registerGameActions } from '../src/socket/game-actions.js';
import { registerInteractionHandlers } from '../src/socket/interaction.js';
import { initializePriorityResolutionHandler, registerResolutionHandlers } from '../src/socket/resolution.js';
import { games } from '../src/socket/socket.js';
import { ensureGame } from '../src/socket/util.js';
import '../src/state/modules/priority.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';
import GameManager from '../src/GameManager.js';

// "{T}: Draw a card for each permanent you control but don't own" counts unowned
// permanents you control, not permanents you own.

type Handler = (payload: Record<string, unknown>) => unknown;
type GameKey = Parameters<typeof games.delete>[0];
type Card = { id: string; name: string; type_line: string; zone: string };

const STAFF_TEXT =
  "When Staff of Eden enters, put target legendary permanent card not named Staff of Eden, Vault's Key from a graveyard onto the battlefield under your control.\n{T}: Draw a card for each permanent you control but don't own.";

function createIo() {
  return {
    to: () => ({ emit: () => undefined }),
    emit: () => undefined,
    sockets: { sockets: new Map() },
  };
}

function createSocket(playerId: string, gameId: string, errors: Array<{ event: string; payload: unknown }>) {
  const handlers: Record<string, Handler> = {};
  const socket = {
    data: { spectator: false, playerId, gameId },
    rooms: new Set<string>([gameId]),
    on: (ev: string, fn: Handler) => {
      handlers[ev] = fn;
    },
    emit: (event: string, payload: unknown) => {
      if (event === 'error') errors.push({ event, payload });
    },
  };
  return { socket, handlers };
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

function gaps(state: any): string[] {
  return (state.oracleAutomationGaps || []).map((gap: any) => `${gap.stepKind}|${gap.reasonCode}|${gap.raw}`);
}

function zoneHandIds(game: any): string[] {
  return (game.state.zones.p1.hand || []).map((card: any) => card.id);
}

async function boot(gameId: string, errors: Array<{ event: string; payload: unknown }>) {
  await resetGame(gameId);
  createGameIfNotExists(gameId, 'commander', 40, undefined, 'p1');
  const game = ensureGame(gameId) as any;
  if (!game) throw new Error('ensureGame returned undefined');
  game.gameId = gameId;
  games.set(gameId as GameKey, game);
  const state = game.state;
  const library: Card[] = ['a', 'b', 'c', 'd'].map((suffix) => ({
    id: `p1_lib_${suffix}`,
    name: `Lib ${suffix}`,
    type_line: 'Instant',
    zone: 'library',
  }));
  state.players = ['p1', 'p2'].map((id, seat) => ({
    id, name: id, spectator: false, life: 40, library: [], hand: [], seat,
  }));
  state.life = { p1: 40, p2: 40 };
  state.zones = {
    p1: { hand: [], handCount: 0, library: library.map((card) => ({ ...card })), libraryCount: 4, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
    p2: { hand: [], handCount: 0, library: [], libraryCount: 0, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
  };
  state.players[0].hand = state.zones.p1.hand;
  state.players[0].library = state.zones.p1.library;
  game.libraries = new Map([['p1', state.zones.p1.library], ['p2', []]]);
  const staff = {
    id: 'staff',
    controller: 'p1',
    owner: 'p1',
    tapped: false,
    summoningSickness: false,
    counters: {},
    card: {
      id: 'staff_card',
      name: "Staff of Eden, Vault's Key",
      type_line: 'Legendary Artifact',
      oracle_text: STAFF_TEXT,
    },
  };
  const stolen = {
    id: 'stolen',
    controller: 'p1',
    owner: 'p2',
    tapped: false,
    counters: {},
    card: {
      id: 'stolen_card',
      name: 'Stolen Bear',
      type_line: 'Creature — Bear',
      power: '2',
      toughness: '2',
      oracle_text: '',
    },
  };
  const owned = {
    id: 'owned',
    controller: 'p1',
    owner: 'p1',
    tapped: false,
    counters: {},
    card: {
      id: 'owned_card',
      name: 'Own Bear',
      type_line: 'Creature — Bear',
      power: '2',
      toughness: '2',
      oracle_text: '',
    },
  };
  state.battlefield = [staff, stolen, owned];
  state.stack = [];
  state.turnPlayer = 'p1';
  state.priority = 'p1';
  state.activePlayer = 'p1';
  state.phase = 'precombatMain';
  state.step = 'MAIN1';
  const io = createIo();
  const { socket, handlers } = createSocket('p1', gameId, errors);
  registerGameActions(io as never, socket as never);
  registerResolutionHandlers(io as never, socket as never);
  registerInteractionHandlers(io as never, socket as never);
  return { game, state, handlers };
}

describe.each([
  ['legacy', '0'],
  ['IR primary', '1'],
] as const)('draw a card for each permanent you control but don\'t own (live, %s)', (_mode, primary) => {
  beforeAll(async () => {
    await initDb();
    initializePriorityResolutionHandler(createIo() as never);
  });
  beforeEach(() => {
    process.env.ORACLE_IR_SPELL_PRIMARY = primary;
    process.env.ORACLE_IR_TRIGGER_PRIMARY = primary;
  });

  it('parses the activation as a card for each permanent you control but do not own', () => {
    const ir = parseOracleTextToIR(STAFF_TEXT, "Staff of Eden, Vault's Key");
    const draw = ir.abilities
      .filter((ability: any) => ability.type === 'activated')
      .flatMap((ability: any) => ability.steps || [])
      .find((step: any) => step.kind === 'draw');
    expect(draw?.amount).toEqual(expect.objectContaining({
      kind: 'reference_amount',
      raw: expect.stringMatching(/for each permanent you control but (?:don't|do not) own/i),
    }));
  });

  it('draws one card when you control a single unowned permanent, and ignores ones you own', async () => {
    const gameId = `test_staff_eden_dont_own_draw_${primary}`;
    const errors: Array<{ event: string; payload: unknown }> = [];
    const { game, handlers } = await boot(gameId, errors);
    const activate = handlers.activateBattlefieldAbility;
    if (!activate) throw new Error('missing activateBattlefieldAbility');
    await activate({
      gameId,
      permanentId: 'staff',
      abilityId: 'staff-ability-0',
    });
    const staff = game.state.battlefield.find((perm: any) => perm.id === 'staff');
    expect(Boolean(staff?.tapped), `errors: ${JSON.stringify(errors)}`).toBe(true);
    expect(game.state.stack.length, `stack: ${JSON.stringify(game.state.stack)}`).toBeGreaterThan(0);
    game.resolveTopOfStack();
    for (let i = 0; i < 4; i++) {
      if (game.state.stack?.length) game.resolveTopOfStack();
      await Promise.resolve();
    }
    expect(errors, `socket errors: ${JSON.stringify(errors)}`).toEqual([]);
    expect(gaps(game.state).filter((gap) => gap.startsWith('draw|')), `gaps: ${gaps(game.state).join(';')}`).toEqual([]);
    expect(zoneHandIds(game), `hand: ${zoneHandIds(game).join(',')}`).toHaveLength(1);
    await resetGame(gameId);
  });
});
