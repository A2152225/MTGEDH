import { describe, it, expect, beforeAll, beforeEach, afterEach } from 'vitest';
import { initDb, createGameIfNotExists, deleteGame } from '../src/db/index.js';
import { ensureGame } from '../src/socket/util.js';
import '../src/state/modules/priority.js';
import { registerResolutionHandlers, initializePriorityResolutionHandler } from '../src/socket/resolution.js';
import { registerInteractionHandlers } from '../src/socket/interaction.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';
import { games } from '../src/socket/socket.js';

// A card discarded to pay an activated ability's cost is discarded (rule 701.9): "whenever you discard a card"
// permanents trigger and go on the stack above the activated ability, and the turn's discard flag is set.
// Runs the live activateBattlefieldAbility -> DISCARD_SELECTION -> submitResolutionResponse path in both IR modes.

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
  registerResolutionHandlers(io, socket);
  registerInteractionHandlers(io, socket);
  return handlers;
}

async function resetGame(gameId: string) {
  ResolutionQueueManager.removeQueue(gameId);
  games.delete(gameId as any);
  await deleteGame(gameId);
}

const watcher = {
  id: 'watch1', controller: 'p1', owner: 'p1', tapped: false,
  card: { id: 'watch1', name: 'Discard Watcher', type_line: 'Enchantment', oracle_text: 'Whenever you discard a card, you gain 1 life.' },
};

function seed(gameId: string, engineText: string) {
  createGameIfNotExists(gameId, 'commander', 40);
  const game: any = ensureGame(gameId);
  if (!game) throw new Error('ensureGame returned undefined');
  game.state.players = [{ id: 'p1', name: 'P1', spectator: false, life: 40 }];
  game.state.startingLife = 40;
  game.state.life = { p1: 40 };
  game.state.turnPlayer = 'p1';
  game.state.priority = 'p1';
  game.state.stack = [];
  game.state.manaPool = { p1: { white: 0, blue: 0, black: 0, red: 0, green: 0, colorless: 1 } };
  game.state.battlefield = [
    { id: 'src_1', controller: 'p1', owner: 'p1', tapped: false, card: { id: 'src_1', name: 'Test Engine', type_line: 'Artifact', oracle_text: engineText } },
    watcher,
  ];
  game.state.zones = {
    p1: {
      hand: [{ id: 'h1', name: 'Hand A', type_line: 'Instant', mana_cost: '{G}', zone: 'hand' }],
      graveyard: [], exile: [], library: [{ id: 'lib1', name: 'Top', type_line: 'Sorcery', zone: 'library' }],
      handCount: 1, graveyardCount: 0, exileCount: 0, libraryCount: 1,
    },
  };
  return game;
}

describe.each([
  ['legacy', '0'],
  ['IR primary', '1'],
] as const)('activation discard costs fire discard triggers (%s)', (_mode, primary) => {
  const gameId = 'am28_activation_discard_cost_' + primary;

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

  afterEach(async () => {
    await resetGame(gameId);
  });

  for (const engineText of ['Discard a card: Draw a card.', '{1}, Discard a card: Draw a card.']) {
    it('"' + engineText + '" puts the discard trigger above the activated ability', async () => {
      const game = seed(gameId, engineText);
      const handlers = mockSocket(gameId);
      await handlers['activateBattlefieldAbility']({ gameId, permanentId: 'src_1', abilityId: 'src_1-ability-0' });
      const step = ResolutionQueueManager.getQueue(gameId).steps[0] as any;
      expect(step?.type).toBe('discard_selection');
      await handlers['submitResolutionResponse']({ gameId, stepId: step.id, selections: ['h1'] });
      const zones = game.state.zones.p1;
      expect((zones.graveyard as any[]).map((c: any) => c.id)).toEqual(['h1']);
      const stack = (game.state.stack || []) as any[];
      expect(stack.map((s: any) => String(s.type))).toEqual(['ability', 'triggered_ability']);
      expect(String(stack[0].source)).toBe('src_1');
      expect(String(stack[1].sourceName)).toBe('Discard Watcher');
      expect(game.state.discardedCardThisTurn?.p1).toBe(true);
    });
  }
});
