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
type Card = { id: string; name: string; type_line: string; zone: string; owner?: string };
type QueuePlayer = Parameters<typeof ResolutionQueueManager.getStepsForPlayer>[1];

const LOST_LEGACY_TEXT =
  "Choose a nonartifact, nonland card name. Search target player's graveyard, hand, and library for any number of cards with that name and exile them. That player shuffles, then draws a card for each card exiled from their hand this way.";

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
  const p1 = ResolutionQueueManager.getStepsForPlayer(gameId, 'p1' as QueuePlayer) as any[];
  const p2 = ResolutionQueueManager.getStepsForPlayer(gameId, 'p2' as QueuePlayer) as any[];
  return [...p1, ...p2];
}

function card(id: string, name: string, zone: string, typeLine = 'Instant'): Card {
  return { id, name, type_line: name === 'Island' ? 'Basic Land — Island' : typeLine, zone, owner: 'p2' };
}

async function boot(gameId: string, errors: Array<{ event: string; payload: unknown }>) {
  await resetGame(gameId);
  createGameIfNotExists(gameId, 'commander', 40, undefined, 'p1');
  const game = ensureGame(gameId) as any;
  if (!game) throw new Error('ensureGame returned undefined');
  game.gameId = gameId;
  games.set(gameId as GameKey, game);
  const state = game.state;
  const p1Library: Card[] = ['a', 'b', 'c', 'd'].map((s) => ({
    id: `p1_lib_${s}`, name: `Lib ${s}`, type_line: 'Instant', zone: 'library',
  }));
  const p2Hand = [
    card('p2_h_bolt1', 'Lightning Bolt', 'hand'),
    card('p2_h_bolt2', 'Lightning Bolt', 'hand'),
    card('p2_h_island', 'Island', 'hand'),
  ];
  const p2Library = [
    card('p2_l_bolt', 'Lightning Bolt', 'library'),
    card('p2_l_a', 'Lib A', 'library'),
    card('p2_l_b', 'Lib B', 'library'),
    card('p2_l_c', 'Lib C', 'library'),
  ];
  const p2Graveyard = [card('p2_g_bolt', 'Lightning Bolt', 'graveyard')];
  state.players = ['p1', 'p2'].map((id, seat) => ({
    id, name: id, spectator: false, life: 40, library: [], hand: [], seat,
  }));
  state.life = { p1: 40, p2: 40 };
  state.zones = {
    p1: { hand: [], handCount: 0, library: p1Library.map((c) => ({ ...c })), libraryCount: 4, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
    p2: {
      hand: p2Hand, handCount: 3,
      library: p2Library.map((c) => ({ ...c })), libraryCount: 4,
      graveyard: p2Graveyard, graveyardCount: 1,
      exile: [], exileCount: 0,
    },
  };
  state.players[0].library = state.zones.p1.library;
  state.players[0].hand = state.zones.p1.hand;
  state.players[1].library = state.zones.p2.library;
  state.players[1].hand = state.zones.p2.hand;
  game.libraries = new Map([['p1', state.zones.p1.library], ['p2', state.zones.p2.library]]);
  state.battlefield = [];
  state.stack = [{
    id: 'spell_lost_legacy',
    type: 'spell',
    controller: 'p1',
    owner: 'p1',
    targets: ['p2'],
    card: {
      id: 'lost_legacy_card',
      name: 'Lost Legacy',
      type_line: 'Sorcery',
      oracle_text: LOST_LEGACY_TEXT,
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
  return { game, state, handlers };
}

describe.each([
  ['legacy', '0'],
  ['IR primary', '1'],
] as const)('Lost Legacy named search exile and hand-this-way draw (live, %s)', (_mode, primary) => {
  beforeAll(async () => {
    await initDb();
    initializePriorityResolutionHandler(createIo() as never);
  });
  beforeEach(() => {
    process.env.ORACLE_IR_SPELL_PRIMARY = primary;
    process.env.ORACLE_IR_TRIGGER_PRIMARY = primary;
  });

  it('parses choose-name, multi-zone named exile, shuffle, and hand-this-way draw', () => {
    const ir = parseOracleTextToIR(LOST_LEGACY_TEXT, 'Lost Legacy');
    const steps = ir.abilities.flatMap((ability: any) => ability.steps || []);
    expect(steps.map((step: any) => step.kind)).toEqual([
      'choose_card_name',
      'exile_named_cards_from_zones',
      'shuffle_library',
      'draw',
    ]);
    const exile = steps.find((step: any) => step.kind === 'exile_named_cards_from_zones');
    expect(exile?.who).toEqual(expect.objectContaining({ kind: 'target_player' }));
    expect(exile?.zones).toEqual(['graveyard', 'hand', 'library']);
    expect(exile?.nameSource).toBe('chosen_card_name');
    expect(exile?.maxResults).toBe('any_number');
    const draw = steps.find((step: any) => step.kind === 'draw');
    expect(draw?.who).toEqual(expect.objectContaining({ kind: 'target_player' }));
    expect(draw?.amount).toEqual(expect.objectContaining({
      kind: 'reference_amount',
      raw: expect.stringMatching(/exiled from their hand this way/i),
    }));
  });

  it('answered name and search exiles those cards and draws for the hand ones', async () => {
    const gameId = `test_lost_legacy_named_search_${primary}`;
    const errors: Array<{ event: string; payload: unknown }> = [];
    const { game, handlers } = await boot(gameId, errors);
    const fn = handlers.submitResolutionResponse;
    if (!fn) throw new Error('missing submitResolutionResponse');
    game.resolveTopOfStack();

    for (let i = 0; i < 8; i++) {
      const pending = pendingSteps(gameId);
      const namePrompt = pending.find((step) => {
        if (step.type === ResolutionStepType.CARD_NAME_CHOICE) return true;
        const text = `${step.description || ''} ${step.effectText || ''}`;
        return /card name/i.test(text);
      });
      if (namePrompt) {
        await fn({
          gameId,
          stepId: String(namePrompt.id),
          playerId: String(namePrompt.playerId || 'p1'),
          selections: 'Lightning Bolt',
          cancelled: false,
        });
        continue;
      }
      const searchPrompt = pending.find((step) => step.type === ResolutionStepType.LIBRARY_SEARCH);
      if (searchPrompt) {
        const pool = (searchPrompt.availableCards || searchPrompt.cards || searchPrompt.options || []) as any[];
        const ids = pool
          .filter((entry: any) => /lightning bolt/i.test(String(entry?.name || entry?.label || entry?.card?.name || '')))
          .map((entry: any) => String(entry?.id || entry?.cardId || ''))
          .filter(Boolean);
        const fallback = ['p2_h_bolt1', 'p2_h_bolt2', 'p2_g_bolt', 'p2_l_bolt'];
        await fn({
          gameId,
          stepId: String(searchPrompt.id),
          playerId: String(searchPrompt.playerId || 'p1'),
          selections: ids.length > 0 ? ids : fallback,
          cancelled: false,
        });
        continue;
      }
      if (game.state.stack?.length && pending.length === 0) {
        game.resolveTopOfStack();
        continue;
      }
      break;
    }

    expect(errors, `socket errors: ${JSON.stringify(errors)}`).toEqual([]);
    expect(
      gaps(game.state).filter((gap) => /^(player_choice|choose_card_name|exile_named_cards_from_zones|search_library|shuffle_library|draw)\|/.test(gap)),
      `pending=${JSON.stringify(pendingSteps(gameId))}; gaps=${gaps(game.state).join(';')}`,
    ).toEqual([]);
    const p2 = game.state.zones.p2;
    const exileNames = (p2.exile || []).map((c: any) => String(c.name || c.card?.name));
    expect(exileNames.filter((name: string) => name === 'Lightning Bolt')).toHaveLength(4);
    expect((p2.hand || []).map((c: any) => c.id)).toContain('p2_h_island');
    expect((p2.hand || []).some((c: any) => /lightning bolt/i.test(String(c.name || '')))).toBe(false);
    expect((p2.hand || []).filter((c: any) => String(c.id || '').startsWith('p2_l_'))).toHaveLength(2);
    expect((p2.hand || [])).toHaveLength(3);
    expect((p2.graveyard || []).some((c: any) => /lightning bolt/i.test(String(c.name || '')))).toBe(false);
    expect((p2.library || []).some((c: any) => /lightning bolt/i.test(String(c.name || '')))).toBe(false);
    await resetGame(gameId);
  });
});
