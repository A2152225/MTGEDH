import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { parseOracleTextToIR } from '../../rules-engine/src/oracleIRParser.js';
import { createGameIfNotExists, deleteGame, initDb, truncateEventsForUndo } from '../src/db/index.js';
import { registerGameActions } from '../src/socket/game-actions.js';
import { registerInteractionHandlers } from '../src/socket/interaction.js';
import { registerResolutionHandlers } from '../src/socket/resolution.js';
import { games } from '../src/socket/socket.js';
import { ensureGame } from '../src/socket/util.js';
import { ResolutionQueueManager, ResolutionStepType } from '../src/state/resolution/index.js';
import GameManager from '../src/GameManager.js';

// Truth or Consequences: the card name is also the vote ballot. Self-name
// rewriting must not turn "votes for truth or consequences" into a permanent
// ballot, and "draw cards equal to the number of truth votes" must scale
// from the tally.

type Handler = (payload: Record<string, unknown>) => unknown;
type GameKey = Parameters<typeof games.delete>[0];
type Card = { id: string; name: string; type_line: string; zone: string };

const TOC_TEXT =
  'Secret council — Each player secretly votes for truth or consequences, then those votes are revealed. You draw cards equal to the number of truth votes. Then choose an opponent at random. Truth or Consequences deals 3 damage to that player for each consequences vote.';

function createIo() {
  return {
    to: () => ({ emit: () => undefined }),
    emit: () => undefined,
    sockets: { sockets: new Map() },
  };
}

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

function handIds(game: any): string[] {
  return (game.state.zones.p1.hand || []).map((card: any) => card.id);
}

function p2Life(game: any): number {
  return game.state.players.find((p: any) => p.id === 'p2')?.life ?? game.state.life.p2;
}

async function boot(gameId: string) {
  await resetGame(gameId);
  createGameIfNotExists(gameId, 'commander', 40, undefined, 'p1');
  const game = ensureGame(gameId) as any;
  if (!game) throw new Error('ensureGame returned undefined');
  game.gameId = gameId;
  games.set(gameId as GameKey, game);
  const state = game.state;
  state.players = ['p1', 'p2'].map((id) => ({ id, name: id, spectator: false, life: 40, library: [], hand: [] }));
  state.life = { p1: 40, p2: 40 };
  const hand: Card[] = ['x', 'y'].map((s) => ({ id: `p1_hand_${s}`, name: `Hand ${s}`, type_line: 'Sorcery', zone: 'hand' }));
  const library: Card[] = ['a', 'b', 'c', 'd'].map((s) => ({ id: `p1_lib_${s}`, name: `Lib ${s}`, type_line: 'Instant', zone: 'library' }));
  const p2hand: Card[] = [{ id: 'p2_hand_z', name: 'Hand Z', type_line: 'Sorcery', zone: 'hand' }];
  const p2library: Card[] = [{ id: 'p2_lib_a', name: 'Lib A', type_line: 'Instant', zone: 'library' }];
  state.zones = {
    p1: { hand, handCount: 2, library: library.map((c) => ({ ...c })), libraryCount: 4, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
    p2: { hand: p2hand, handCount: 1, library: p2library.map((c) => ({ ...c })), libraryCount: 1, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
  };
  state.players[0].seat = 0;
  state.players[1].seat = 1;
  state.players[0].library = library.map((c) => ({ ...c }));
  state.players[0].hand = hand.map((c) => ({ ...c }));
  state.players[1].library = p2library.map((c) => ({ ...c }));
  state.players[1].hand = p2hand.map((c) => ({ ...c }));
  game.libraries = new Map([['p1', library.map((c) => ({ ...c }))], ['p2', p2library.map((c) => ({ ...c }))]]);
  state.battlefield = [];
  state.stack = [];
  state.turnPlayer = 'p1';
  state.priority = 'p1';
  state.activePlayer = 'p1';
  state.phase = 'precombatMain';
  state.step = 'MAIN1';
  const io = createIo();
  const p1s = createSocket('p1', gameId);
  const p2s = createSocket('p2', gameId);
  for (const { socket } of [p1s, p2s]) {
    registerGameActions(io as never, socket as never);
    registerResolutionHandlers(io as never, socket as never);
    registerInteractionHandlers(io as never, socket as never);
  }
  return { game, state, p1s, p2s };
}

async function submitVote(handlers: Record<string, Handler>, gameId: string, stepId: string, choice: string) {
  const fn = handlers.submitResolutionResponse;
  if (!fn) throw new Error('missing submitResolutionResponse');
  await fn({ gameId, stepId, selections: { choice, voteCount: 1 }, cancelled: false });
}

async function resolveVotes(game: any, gameId: string, p1s: ReturnType<typeof createSocket>, p2s: ReturnType<typeof createSocket>, p1Choice: string, p2Choice: string) {
  game.resolveTopOfStack();
  const first = ResolutionQueueManager.getQueue(gameId).steps.find((step) => step.type === ResolutionStepType.VOTE);
  expect(first).toBeTruthy();
  const firstPlayer = String(first!.playerId);
  const firstChoice = firstPlayer === 'p1' ? p1Choice : p2Choice;
  const firstHandlers = firstPlayer === 'p1' ? p1s.handlers : p2s.handlers;
  await submitVote(firstHandlers, gameId, String(first!.id), firstChoice);
  const second = ResolutionQueueManager.getQueue(gameId).steps.find(
    (step) => step.type === ResolutionStepType.VOTE && step.playerId !== firstPlayer,
  );
  expect(second).toBeTruthy();
  const secondChoice = String(second!.playerId) === 'p1' ? p1Choice : p2Choice;
  const secondHandlers = String(second!.playerId) === 'p1' ? p1s.handlers : p2s.handlers;
  await submitVote(secondHandlers, gameId, String(second!.id), secondChoice);
}

describe.each([
  ['legacy', '0'],
  ['IR primary', '1'],
] as const)('secret council label vote scales draw and damage (live, %s)', (_mode, primary) => {
  beforeAll(async () => {
    await initDb();
  });
  beforeEach(() => {
    process.env.ORACLE_IR_SPELL_PRIMARY = primary;
  });

  it('parses vote labels even when they match the card name', () => {
    const ir = parseOracleTextToIR(TOC_TEXT, 'Truth or Consequences');
    const steps = ir.abilities[0]?.steps ?? [];
    const vote = steps.find((step: any) => step.kind === 'vote');
    const draw = steps.find((step: any) => step.kind === 'draw');
    const damage = steps.find((step: any) => step.kind === 'deal_damage');
    expect(vote?.ballot).toBe('labels');
    expect(vote?.choices).toEqual(expect.arrayContaining(['truth', 'consequences']));
    expect(draw?.amount).toEqual(expect.objectContaining({ kind: 'votes_for_choice', choice: 'truth' }));
    expect(damage?.amount).toEqual(expect.objectContaining({ kind: 'votes_for_choice', choice: 'consequences', multiplier: 3 }));
    expect((damage as any)?.target).toEqual(expect.objectContaining({ text: 'that player' }));
  });

  it('both truth votes: you draw that many, no damage', async () => {
    const gameId = `test_toc_label_vote_all_truth_${primary}`;
    const { game, p1s, p2s } = await boot(gameId);
    game.state.stack = [{
      id: 'spell_1', type: 'spell', controller: 'p1', owner: 'p1', targets: [],
      card: { id: 'spell_card', name: 'Truth or Consequences', type_line: 'Sorcery', oracle_text: TOC_TEXT },
    }];
    await resolveVotes(game, gameId, p1s, p2s, 'truth', 'truth');
    expect(gaps(game.state)).toEqual([]);
    expect(handIds(game)).toEqual(['p1_hand_x', 'p1_hand_y', 'p1_lib_a', 'p1_lib_b']);
    expect(p2Life(game)).toBe(40);
    await resetGame(gameId);
  });

  it('split votes: you draw the truth count and deal 3 per consequences vote', async () => {
    const gameId = `test_toc_label_vote_split_${primary}`;
    const { game, p1s, p2s } = await boot(gameId);
    game.state.stack = [{
      id: 'spell_1', type: 'spell', controller: 'p1', owner: 'p1', targets: [],
      card: { id: 'spell_card', name: 'Truth or Consequences', type_line: 'Sorcery', oracle_text: TOC_TEXT },
    }];
    await resolveVotes(game, gameId, p1s, p2s, 'truth', 'consequences');
    expect(gaps(game.state)).toEqual([]);
    expect(handIds(game)).toEqual(['p1_hand_x', 'p1_hand_y', 'p1_lib_a']);
    expect(p2Life(game)).toBe(37);
    await resetGame(gameId);
  });
});
