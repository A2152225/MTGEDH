import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createGameIfNotExists, deleteGame, initDb, truncateEventsForUndo } from '../src/db/index.js';
import { registerGameActions } from '../src/socket/game-actions.js';
import { initializePriorityResolutionHandler, registerResolutionHandlers } from '../src/socket/resolution.js';
import { games } from '../src/socket/socket.js';
import { ensureGame } from '../src/socket/util.js';
import '../src/state/modules/priority.js';
import { persistAndResolveTopOfStack } from '../src/socket/util-handlers/appendGameEvent.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';
import GameManager from '../src/GameManager.js';

// Riftsweeper's enters trigger ("choose target face-up exiled card. Its owner shuffles it into their library.")
// resolved on the live stack in both Oracle IR modes moves the exiled card into its owner's library and shuffles
// that library, instead of leaving the card on the bottom.

type GameKey = Parameters<typeof games.delete>[0];
const io: any = { to: () => ({ emit: () => {} }), emit: () => {}, sockets: { sockets: new Map() } };


const creature = (id: string, name: string, controller: string, power: number) => ({
  id, controller, owner: controller, tapped: false, counters: {},
  card: { id, name, type_line: 'Creature \u2014 Beast', mana_cost: '{2}', cmc: 2, power: String(power), toughness: String(power), oracle_text: '' },
});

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

const zones = () => ({ hand: [], graveyard: [], exile: [], library: [], handCount: 0, graveyardCount: 0, exileCount: 0, libraryCount: 0 });

async function setup(gameId: string, battlefield: any[], oracle: string) {
  await resetGame(gameId);
  createGameIfNotExists(gameId, 'commander', 40, undefined, 'p1');
  const g: any = ensureGame(gameId);
  g.gameId = gameId;
  games.set(gameId as GameKey, g);
  g.state.players = [
    { id: 'p1', name: 'P1', spectator: false, life: 40 },
    { id: 'p2', name: 'P2', spectator: false, life: 40 },
  ];
  g.state.life = { p1: 40, p2: 40 };
  g.state.zones = { p1: zones(), p2: zones() };
  g.state.turnPlayer = 'p1';
  g.state.priority = 'p1';
  g.state.activePlayer = 'p1';
  g.state.phase = 'precombatMain';
  g.state.step = 'MAIN1';
  g.state.oracleAutomationGaps = [];
  g.state.battlefield = battlefield;
  g.state.stack = [{
    id: 'st_choice', type: 'spell', controller: 'p1', targets: [],
    card: { id: 'st_choice_card', name: 'Choice Spell', type_line: 'Sorcery', mana_cost: '{3}', cmc: 3, oracle_text: oracle },
  }];
  return g;
}

const emitted: any[] = [];
function socketFor(gameId: string) {
  emitted.length = 0;
  const handlers: Record<string, Function> = {};
  const socket: any = {
    data: { playerId: 'p1', spectator: false, gameId },
    rooms: new Set<string>([gameId]),
    on: (event: string, handler: Function) => { handlers[event] = handler; },
    emit: (event: string, payload: any) => { emitted.push({ event, payload }); },
  };
  const sockIo: any = { to: () => ({ emit: () => {} }), emit: () => {}, sockets: { sockets: new Map([['s0', socket]]) } };
  registerResolutionHandlers(sockIo, socket);
  registerGameActions(sockIo, socket);
  return handlers;
}

const queued = (gameId: string) => (ResolutionQueueManager.getQueue(gameId).steps || []) as any[];
const describeQueue = (gameId: string) => JSON.stringify(queued(gameId).map((s) => s.type + ':' + s.description));
const choiceGaps = (g: any) => (g.state.oracleAutomationGaps || []).filter((gap: any) => String(gap.stepKind || '') === 'player_choice');
const onBattlefield = (g: any) => (g.state.battlefield || []).map((p: any) => p.id).sort();
const errors = () => JSON.stringify(emitted.filter((e) => e.event === 'error'));

const RIFT = 'choose target face-up exiled card. Its owner shuffles it into their library.';
const libCard = (n: number) => ({ id: 'lib_' + n, name: 'Library Card ' + n, type_line: 'Creature \u2014 Bear', oracle_text: '' });

describe.each([
  ['legacy', '0'],
  ['IR primary', '1'],
] as const)('shuffle an exiled card into its owner library on the live stack (%s)', (_mode, primary) => {
  beforeAll(async () => {
    await initDb();
    initializePriorityResolutionHandler(io);
  });
  beforeEach(() => {
    process.env.ORACLE_IR_SPELL_PRIMARY = primary;
    process.env.ORACLE_IR_TRIGGER_PRIMARY = primary;
  });

  it('puts the chosen exiled card into its owner library and shuffles it', async () => {
    const gameId = 'test_am19_riftsweeper_' + primary;
    const sweeper = creature('perm_rift', 'Rift Sweeper', 'p1', 2);
    sweeper.card.oracle_text = 'When this creature enters, choose target face-up exiled card. Its owner shuffles it into their library.';
    const g = await setup(gameId, [sweeper], '');
    const original = Array.from({ length: 20 }, (_, i) => libCard(i + 1));
    g.state.zones.p2.library = original.map((c) => ({ ...c }));
    g.state.zones.p2.libraryCount = original.length;
    g.state.zones.p2.exile = [{ id: 'ex_rift', name: 'Exiled Bear', type_line: 'Creature \u2014 Bear', oracle_text: '', owner: 'p2', zone: 'exile' }];
    g.state.zones.p2.exileCount = 1;
    g.state.stack = [{
      id: 'trg_rift', type: 'triggered_ability', controller: 'p1', source: 'perm_rift', permanentId: 'perm_rift', sourceName: 'Rift Sweeper',
      description: RIFT, effect: RIFT, triggerType: 'etb', mandatory: true, targets: ['ex_rift'],
    }];
    const handlers = socketFor(gameId);
    persistAndResolveTopOfStack(g, gameId);
    const prompt = queued(gameId).find((s) => /target|choice/i.test(String(s.type)));
    if (prompt) {
      await handlers['submitResolutionResponse']({ gameId, stepId: String(prompt.id), selections: ['ex_rift'], cancelled: false });
    }
    expect(errors()).toBe('[]');
    const exile = (g.state.zones.p2.exile || []).map((c: any) => c.id);
    expect(exile, describeQueue(gameId)).toEqual([]);
    const libraryIds = (g.state.zones.p2.library || []).map((c: any) => c.id);
    expect(libraryIds.length, describeQueue(gameId)).toBe(21);
    expect(libraryIds).toContain('ex_rift');
    const unshuffledBottom = [...original.map((c) => c.id), 'ex_rift'];
    expect(libraryIds, 'library was not shuffled').not.toEqual(unshuffledBottom);
    await resetGame(gameId);
  });
});
