import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { parseOracleTextToIR } from '../../rules-engine/src/oracleIRParser.js';
import { createGameIfNotExists, deleteGame, initDb, truncateEventsForUndo } from '../src/db/index.js';
import { registerGameActions } from '../src/socket/game-actions.js';
import { registerInteractionHandlers } from '../src/socket/interaction.js';
import { initializePriorityResolutionHandler, registerResolutionHandlers } from '../src/socket/resolution.js';
import { games } from '../src/socket/socket.js';
import { ensureGame } from '../src/socket/util.js';
import '../src/state/modules/priority.js';
import { ResolutionQueueManager, ResolutionStepType } from '../src/state/resolution/index.js';
import GameManager from '../src/GameManager.js';

type Handler = (payload: Record<string, unknown>) => unknown;
type GameKey = Parameters<typeof games.delete>[0];
type Card = { id: string; name: string; type_line: string; zone: string };
type QueuePlayer = Parameters<typeof ResolutionQueueManager.getStepsForPlayer>[1];

const GUIDED_TEXT =
  'Reveal the cards in your library. An opponent chooses from among them a creature card, a land card, and a noncreature, nonland card. You put the chosen cards into your hand. Then shuffle.';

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

function pendingStepsFor(gameId: string, playerId: string): any[] {
  return ResolutionQueueManager.getStepsForPlayer(gameId, playerId as QueuePlayer) as any[];
}

function libCard(id: string, name: string, typeLine: string): Card {
  return { id, name, type_line: typeLine, zone: 'library' };
}

async function boot(gameId: string, errors: Array<{ event: string; payload: unknown }>) {
  await resetGame(gameId);
  createGameIfNotExists(gameId, 'commander', 40, undefined, 'p1');
  const game = ensureGame(gameId) as any;
  if (!game) throw new Error('ensureGame returned undefined');
  game.gameId = gameId;
  games.set(gameId as GameKey, game);
  const state = game.state;
  const library: Card[] = [
    libCard('bear', 'Grizzly Bears', 'Creature — Beast'),
    libCard('island', 'Island', 'Basic Land — Island'),
    libCard('bolt', 'Lightning Bolt', 'Instant'),
    libCard('elf', 'Llanowar Elves', 'Creature — Elf Druid'),
    libCard('mountain', 'Mountain', 'Basic Land — Mountain'),
    libCard('cancel', 'Cancel', 'Instant'),
  ];
  state.players = ['p1', 'p2'].map((id, seat) => ({
    id, name: id, spectator: false, life: 40, library: [], hand: [], seat,
  }));
  state.life = { p1: 40, p2: 40 };
  state.zones = {
    p1: { hand: [], handCount: 0, library: library.map((c) => ({ ...c })), libraryCount: 6, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
    p2: { hand: [], handCount: 0, library: [], libraryCount: 0, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
  };
  state.players[0].library = state.zones.p1.library;
  state.players[0].hand = state.zones.p1.hand;
  game.libraries = new Map([['p1', state.zones.p1.library], ['p2', []]]);
  state.battlefield = [];
  state.stack = [{
    id: 'spell_guided',
    type: 'spell',
    controller: 'p1',
    owner: 'p1',
    targets: [],
    card: {
      id: 'guided_card',
      name: 'Guided Passage',
      type_line: 'Sorcery',
      oracle_text: GUIDED_TEXT,
    },
  }];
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
  const p2 = createSocket('p2', gameId, errors);
  registerGameActions(io as never, p2.socket as never);
  registerResolutionHandlers(io as never, p2.socket as never);
  registerInteractionHandlers(io as never, p2.socket as never);
  return { game, state, handlers, p2Handlers: p2.handlers };
}

describe.each([
  ['legacy', '0'],
  ['IR primary', '1'],
] as const)('Guided Passage reveal and opponent choose-from-among (live, %s)', (_mode, primary) => {
  beforeAll(async () => {
    await initDb();
    initializePriorityResolutionHandler(createIo() as never);
  });
  beforeEach(() => {
    process.env.ORACLE_IR_SPELL_PRIMARY = primary;
    process.env.ORACLE_IR_TRIGGER_PRIMARY = primary;
  });

  it('parses reveal-library, opponent typed among-them choice, put-into-hand, and shuffle', () => {
    const ir = parseOracleTextToIR(GUIDED_TEXT, 'Guided Passage');
    const steps = ir.abilities.flatMap((ability: any) => ability.steps || []);
    const reveal = steps.find((step: any) => step.kind === 'reveal_top' && (step.amount as any)?.kind === 'all');
    const choice = steps.find((step: any) => step.kind === 'player_choice' && /from among them/i.test(String(step.raw || '')));
    const put = steps.find((step: any) => step.kind === 'move_zone' && /chosen cards/i.test(String(step.raw || '')));
    const shuffle = steps.find((step: any) => step.kind === 'shuffle_library');
    expect(reveal, `steps=${JSON.stringify(steps.map((s: any) => s.kind))}`).toBeTruthy();
    expect(choice?.who?.kind).toBe('target_opponent');
    expect(put?.to).toBe('hand');
    expect(shuffle).toBeTruthy();
    expect(steps.filter((step: any) => step.kind === 'grant_static_ability' && /reveal the cards in your library|chooses from among them/i.test(String(step.raw || '')))).toEqual([]);
  });

  it('answered opponent choose puts one of each type into the caster hand and shuffles', async () => {
    const gameId = `test_guided_passage_${primary}`;
    const errors: Array<{ event: string; payload: unknown }> = [];
    const { game, handlers, p2Handlers } = await boot(gameId, errors);
    const fn = p2Handlers.submitResolutionResponse || handlers.submitResolutionResponse;
    if (!fn) throw new Error('missing submitResolutionResponse');
    game.resolveTopOfStack();

    const allPending = [...pendingStepsFor(gameId, 'p1'), ...pendingStepsFor(gameId, 'p2')];
    const prompt = allPending.find((step) =>
      step.type === ResolutionStepType.LIBRARY_SEARCH
      || /chooses from among them/i.test(String(step.description || step.searchCriteria || step.effectText || '')),
    );
    expect(prompt, `missing among-them prompt; pending=${JSON.stringify(allPending)}; gaps=${gaps(game.state).join(';')}`).toBeTruthy();
    expect(String((prompt as any).playerId)).toBe('p2');
    const optionIds = ((prompt as any).availableCards || (prompt as any).options || [])
      .map((entry: any) => String(entry?.id || entry?.cardId || entry))
      .filter(Boolean);
    expect(optionIds.sort()).toEqual(['bear', 'bolt', 'cancel', 'elf', 'island', 'mountain']);
    const submit = String((prompt as any).playerId) === 'p2' && p2Handlers.submitResolutionResponse
      ? p2Handlers.submitResolutionResponse
      : fn;
    await submit({
      gameId,
      stepId: String(prompt.id),
      playerId: 'p2',
      selections: ['bear', 'island', 'bolt'],
      cancelled: false,
    });
    for (let i = 0; i < 4; i++) {
      if (game.state.stack?.length && pendingStepsFor(gameId, 'p1').length === 0 && pendingStepsFor(gameId, 'p2').length === 0) {
        game.resolveTopOfStack();
      }
      await Promise.resolve();
    }

    expect(errors, `socket errors: ${JSON.stringify(errors)}`).toEqual([]);
    expect(
      gaps(game.state).filter((gap) => /^(grant_static_ability|player_choice|reveal_top|move_zone|shuffle_library)\|/.test(gap)),
      `gaps: ${gaps(game.state).join(';')}`,
    ).toEqual([]);
    const hand = (game.state.zones.p1.hand || []).map((card: any) => card.id).sort();
    expect(hand).toEqual(['bear', 'bolt', 'island']);
    const library = (game.state.zones.p1.library || []).map((card: any) => card.id).sort();
    expect(library).toEqual(['cancel', 'elf', 'mountain']);
    expect((game.state.zones.p2.hand || [])).toHaveLength(0);
    await resetGame(gameId);
  });
});
