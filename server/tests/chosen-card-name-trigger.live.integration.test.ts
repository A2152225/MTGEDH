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

// A triggered "choose a land card name" (Petrified Hamlet's enters trigger) resolved through the live stack and
// resolution socket path in both Oracle IR modes opens the CARD_NAME_CHOICE prompt for the source permanent; the
// answer is stored as its chosenCardName and the deferred choose_card_name gap is dropped.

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

const HAMLET = 'choose a land card name.';

describe.each([
  ['legacy', '0'],
  ['IR primary', '1'],
] as const)('triggered card name choice on the live stack (%s)', (_mode, primary) => {
  beforeAll(async () => {
    await initDb();
    initializePriorityResolutionHandler(io);
  });
  beforeEach(() => {
    process.env.ORACLE_IR_SPELL_PRIMARY = primary;
    process.env.ORACLE_IR_TRIGGER_PRIMARY = primary;
  });

  it('queues a land card name choice for the source and stores the answer on it', async () => {
    const gameId = 'test_am19_cardname_' + primary;
    const hamlet = {
      id: 'perm_hamlet', controller: 'p1', owner: 'p1', tapped: false, counters: {},
      card: { id: 'perm_hamlet', name: 'Name Land', type_line: 'Land', oracle_text: 'When this land enters, choose a land card name.\n{T}: Add {C}.' },
    };
    const g = await setup(gameId, [hamlet], '');
    g.state.stack = [{
      id: 'trg_hamlet', type: 'triggered_ability', controller: 'p1', source: 'perm_hamlet', permanentId: 'perm_hamlet', sourceName: 'Name Land',
      description: HAMLET, effect: HAMLET, triggerType: 'etb', mandatory: true,
    }];
    const handlers = socketFor(gameId);
    persistAndResolveTopOfStack(g, gameId);
    const prompt = queued(gameId).find((s) => String(s.type) === 'card_name_choice');
    expect(prompt, describeQueue(gameId) + JSON.stringify(g.state.oracleAutomationGaps)).toBeTruthy();
    expect(String(prompt.permanentId)).toBe('perm_hamlet');
    expect(String(prompt.restrictionText)).toBe('land card');
    await handlers['submitResolutionResponse']({ gameId, stepId: String(prompt.id), selections: ['Forest'], cancelled: false });
    expect(errors()).toBe('[]');
    const perm: any = (g.state.battlefield || []).find((p: any) => p.id === 'perm_hamlet');
    expect(perm?.chosenCardName, describeQueue(gameId)).toBe('Forest');
    const nameGaps = (g.state.oracleAutomationGaps || []).filter((gap: any) => String(gap.stepKind || '') === 'choose_card_name');
    expect(nameGaps, JSON.stringify(g.state.oracleAutomationGaps)).toEqual([]);
    await resetGame(gameId);
  });
});
