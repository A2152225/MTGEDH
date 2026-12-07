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

// Connive X, where X is creatures that died this turn: resolve the where-X
// count, and do not keep the reminder text as extra draw/discard steps.

type Handler = (payload: Record<string, unknown>) => unknown;
type GameKey = Parameters<typeof games.delete>[0];
type Card = { id: string; name: string; type_line: string; zone: string };
type QueuePlayer = Parameters<typeof ResolutionQueueManager.getStepsForPlayer>[1];

const VAULT_TEXT =
  'This land enters tapped unless you control a Swamp.\n{T}: Add {B}.\n{B}, {T}: Target creature you control connives X, where X is the number of creatures that died this turn. (Draw X cards, then discard X cards. Put a +1/+1 counter on that creature for each nonland card discarded this way.)';

const CONNIVE_ACTIVATE =
  '{T}: Target creature you control connives X, where X is the number of creatures that died this turn.';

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

function pendingSteps(gameId: string): any[] {
  return ResolutionQueueManager.getStepsForPlayer(gameId, 'p1' as QueuePlayer) as any[];
}

async function boot(gameId: string, errors: Array<{ event: string; payload: unknown }>) {
  await resetGame(gameId);
  createGameIfNotExists(gameId, 'commander', 40, undefined, 'p1');
  const game = ensureGame(gameId) as any;
  if (!game) throw new Error('ensureGame returned undefined');
  game.gameId = gameId;
  games.set(gameId as GameKey, game);
  const state = game.state;
  const library: Card[] = ['a', 'b', 'c', 'd', 'e', 'f'].map((s) => ({
    id: `p1_lib_${s}`,
    name: `Lib ${s}`,
    type_line: 'Instant',
    zone: 'library',
  }));
  state.players = ['p1', 'p2'].map((id, seat) => ({
    id, name: id, spectator: false, life: 40, library: [], hand: [], seat,
  }));
  state.life = { p1: 40, p2: 40 };
  state.zones = {
    p1: { hand: [], handCount: 0, library: library.map((c) => ({ ...c })), libraryCount: 6, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
    p2: { hand: [], handCount: 0, library: [], libraryCount: 0, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
  };
  state.players[0].hand = state.zones.p1.hand;
  state.players[0].library = state.zones.p1.library;
  game.libraries = new Map([['p1', state.zones.p1.library], ['p2', []]]);
  const creature = {
    id: 'c1',
    controller: 'p1',
    owner: 'p1',
    tapped: false,
    counters: {},
    card: { id: 'c1_card', name: 'Test Bear', type_line: 'Creature — Bear', power: '2', toughness: '2', oracle_text: '' },
  };
  const source = {
    id: 'src_1',
    controller: 'p1',
    owner: 'p1',
    tapped: false,
    summoningSickness: false,
    counters: {},
    card: {
      id: 'src_card',
      name: "Spymaster's Vault",
      type_line: 'Land',
      oracle_text: CONNIVE_ACTIVATE,
    },
  };
  state.battlefield = [source, creature];
  state.stack = [];
  state.turnPlayer = 'p1';
  state.priority = 'p1';
  state.activePlayer = 'p1';
  state.phase = 'precombatMain';
  state.step = 'MAIN1';
  (state as any).creaturesDiedThisTurnByController = { p1: 2, p2: 1 };
  (state as any).creatureDiedThisTurn = true;
  const io = createIo();
  const { socket, handlers } = createSocket('p1', gameId, errors);
  registerGameActions(io as never, socket as never);
  registerResolutionHandlers(io as never, socket as never);
  registerInteractionHandlers(io as never, socket as never);
  return { game, state, handlers };
}

async function answerPrompts(game: any, handlers: Record<string, Handler>, gameId: string) {
  const seen: string[] = [];
  const fn = handlers.submitResolutionResponse;
  if (!fn) throw new Error('missing submitResolutionResponse');
  for (let guard = 0; guard < 12; guard++) {
    if (Array.isArray(game.state.stack) && game.state.stack.length > 0 && pendingSteps(gameId).length === 0) {
      game.resolveTopOfStack();
    }
    await Promise.resolve();
    const step = pendingSteps(gameId)[0];
    if (!step) break;
    const typ = String(step.type);
    seen.push(typ);
    let selections: string[] = ['c1'];
    if (/discard/i.test(typ)) {
      const hand = (game.state.zones.p1.hand || []).map((card: any) => String(card.id));
      const count = Number(step.discardCount);
      selections = Number.isFinite(count) && count >= 0 ? hand.slice(0, count) : hand.slice();
    }
    await fn({ gameId, stepId: String(step.id), playerId: 'p1', selections, cancelled: false });
  }
  return seen;
}

describe.each([
  ['legacy', '0'],
  ['IR primary', '1'],
] as const)('connive X where X is creatures that died this turn (live, %s)', (_mode, primary) => {
  beforeAll(async () => {
    await initDb();
    initializePriorityResolutionHandler(createIo() as never);
  });
  beforeEach(() => {
    process.env.ORACLE_IR_SPELL_PRIMARY = primary;
    process.env.ORACLE_IR_TRIGGER_PRIMARY = primary;
  });

  it('parses official Vault connive without leftover reminder draw or discard steps', () => {
    const ir = parseOracleTextToIR(VAULT_TEXT, "Spymaster's Vault");
    const conniveAbility = ir.abilities.find((ability: any) =>
      (ability.steps || []).some((step: any) => step.kind === 'connive'),
    );
    expect(conniveAbility).toBeTruthy();
    const kinds = (conniveAbility?.steps || []).map((step: any) => step.kind);
    expect(kinds).toContain('connive');
    expect(kinds.filter((kind: string) => kind === 'draw' || kind === 'discard' || kind === 'add_counter')).toEqual([]);
    const connive = (conniveAbility?.steps || []).find((step: any) => step.kind === 'connive');
    expect(connive?.amount).toEqual(expect.objectContaining({
      kind: 'reference_amount',
      raw: expect.stringMatching(/where X is the number of creatures that died this turn/i),
    }));
  });

  it('connives the number of creatures that died this turn', async () => {
    const gameId = `test_connive_creatures_died_this_turn_${primary}`;
    const errors: Array<{ event: string; payload: unknown }> = [];
    const { game, handlers } = await boot(gameId, errors);
    const fn = handlers.activateBattlefieldAbility;
    if (!fn) throw new Error('missing activateBattlefieldAbility');
    await fn({ gameId, permanentId: 'src_1', abilityId: 'src_card-ability-0' });
    const seen = await answerPrompts(game, handlers, gameId);
    if (game.state.stack?.length) game.resolveTopOfStack();
    await answerPrompts(game, handlers, gameId);
    expect(errors, `socket errors: ${JSON.stringify(errors)}`).toEqual([]);
    expect(gaps(game.state).filter((gap) => /unknown_amount|connive|draw\|/i.test(gap))).toEqual([]);
    expect(pendingSteps(gameId).map((step) => String(step.type))).toEqual([]);
    expect(game.state.zones.p1.graveyard.map((card: any) => card.id).sort()).toEqual([
      'p1_lib_a', 'p1_lib_b', 'p1_lib_c',
    ]);
    expect(game.state.zones.p1.hand).toHaveLength(0);
    const bear = game.state.battlefield.find((perm: any) => perm.id === 'c1');
    expect(Number(bear?.counters?.['+1/+1'] || 0), `prompts: ${seen.join(',')}`).toBe(3);
    await resetGame(gameId);
  });
});
