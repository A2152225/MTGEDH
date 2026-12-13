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

// Chosen card type / keyword choices resolved through the live stack and resolution socket path in both Oracle IR modes:
// "Choose a permanent type" / "Choose creature or land" / "Choose flying or trample" open an OPTION_CHOICE, the answer
// rewrites "of the chosen type" / "that ability" for the rest of the spell, and no player_choice gap is left behind
// (Creeping Renaissance, Winding Way, Linvala, Shield of Sea Gate).

type GameKey = Parameters<typeof games.delete>[0];
const io: any = { to: () => ({ emit: () => {} }), emit: () => {}, sockets: { sockets: new Map() } };

const RENAISSANCE = 'Choose a permanent type. Return all cards of the chosen type from your graveyard to your hand.';
const WINDING = 'Choose creature or land. Reveal the top four cards of your library. Put all cards of the chosen type revealed this way into your hand and the rest into your graveyard.';
const KEYWORD = 'Choose flying or trample. Creatures you control gain that ability until end of turn.';
const card = (id: string, name: string, typeLine: string) => ({ id, name, type_line: typeLine, mana_cost: '{1}', cmc: 1, oracle_text: '' });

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

// The resolved spell itself also lands in the graveyard; only the moved cards are compared.
const names = (cards: any[]) => (cards || []).map((c: any) => String(c.name)).filter((n) => n !== 'Choice Spell').sort();

describe.each([
  ['legacy', '0'],
  ['IR primary', '1'],
] as const)('chosen card type / keyword on the live stack (%s)', (_mode, primary) => {
  beforeAll(async () => {
    await initDb();
    initializePriorityResolutionHandler(io);
  });
  beforeEach(() => {
    process.env.ORACLE_IR_SPELL_PRIMARY = primary;
    process.env.ORACLE_IR_TRIGGER_PRIMARY = primary;
  });

  it('"choose a permanent type" opens a type option prompt and returns only cards of the chosen type', async () => {
    const gameId = 'test_am19_permtype_' + primary;
    const g = await setup(gameId, [], RENAISSANCE);
    g.state.zones.p1.graveyard = [card('gy_bear', 'Bear', 'Creature \u2014 Bear'), card('gy_forest', 'Forest', 'Basic Land \u2014 Forest'), card('gy_bolt', 'Bolt', 'Instant')];
    g.state.zones.p1.graveyardCount = 3;
    const handlers = socketFor(gameId);
    persistAndResolveTopOfStack(g, gameId);
    const prompt = queued(gameId).find((s) => String(s.type) === 'option_choice');
    expect(prompt, describeQueue(gameId) + JSON.stringify(g.state.oracleAutomationGaps)).toBeTruthy();
    expect((prompt.options || []).map((o: any) => String(o.id))).toEqual(['artifact', 'battle', 'creature', 'enchantment', 'land', 'planeswalker']);
    await handlers['submitResolutionResponse']({ gameId, stepId: String(prompt.id), selections: ['creature'], cancelled: false });
    expect(errors()).toBe('[]');
    expect(names(g.state.zones.p1.hand), describeQueue(gameId)).toEqual(['Bear']);
    expect(names(g.state.zones.p1.graveyard)).toEqual(['Bolt', 'Forest']);
    expect(choiceGaps(g), JSON.stringify(g.state.oracleAutomationGaps)).toEqual([]);
    await resetGame(gameId);
  });

  it('"choose creature or land" offers the two types and the reveal keeps the chosen type in one ability', async () => {
    const gameId = 'test_am19_typeor_' + primary;
    const g = await setup(gameId, [], WINDING);
    g.state.zones.p1.library = [card('lb_forest', 'Forest', 'Basic Land \u2014 Forest'), card('lb_bear', 'Bear', 'Creature \u2014 Bear'), card('lb_bolt', 'Bolt', 'Instant'), card('lb_swamp', 'Swamp', 'Basic Land \u2014 Swamp'), card('lb_elk', 'Elk', 'Creature \u2014 Elk')];
    g.state.zones.p1.libraryCount = 5;
    const handlers = socketFor(gameId);
    persistAndResolveTopOfStack(g, gameId);
    const prompt = queued(gameId).find((s) => String(s.type) === 'option_choice');
    expect(prompt, describeQueue(gameId) + JSON.stringify(g.state.oracleAutomationGaps)).toBeTruthy();
    expect((prompt.options || []).map((o: any) => String(o.id))).toEqual(['creature', 'land']);
    await handlers['submitResolutionResponse']({ gameId, stepId: String(prompt.id), selections: ['land'], cancelled: false });
    expect(errors()).toBe('[]');
    expect(names(g.state.zones.p1.hand), describeQueue(gameId)).toEqual(['Forest', 'Swamp']);
    expect(names(g.state.zones.p1.graveyard)).toEqual(['Bear', 'Bolt']);
    expect(names(g.state.zones.p1.library)).toEqual(['Elk']);
    expect(choiceGaps(g), JSON.stringify(g.state.oracleAutomationGaps)).toEqual([]);
    await resetGame(gameId);
  });

  it('"choose flying or trample" grants the chosen keyword to your creatures', async () => {
    const gameId = 'test_am19_keyword_' + primary;
    const g = await setup(gameId, [creature('kw_bear', 'Bear', 'p1', 2), creature('kw_giant', 'Giant', 'p2', 3)], KEYWORD);
    const handlers = socketFor(gameId);
    persistAndResolveTopOfStack(g, gameId);
    const prompt = queued(gameId).find((s) => String(s.type) === 'option_choice');
    expect(prompt, describeQueue(gameId) + JSON.stringify(g.state.oracleAutomationGaps)).toBeTruthy();
    expect((prompt.options || []).map((o: any) => String(o.id))).toEqual(['flying', 'trample']);
    await handlers['submitResolutionResponse']({ gameId, stepId: String(prompt.id), selections: ['trample'], cancelled: false });
    expect(errors()).toBe('[]');
    const bear = JSON.stringify((g.state.battlefield || []).find((p: any) => p.id === 'kw_bear')).toLowerCase();
    const giant = JSON.stringify((g.state.battlefield || []).find((p: any) => p.id === 'kw_giant')).toLowerCase();
    expect(bear, describeQueue(gameId)).toContain('trample');
    const bearPerm: any = (g.state.battlefield || []).find((p: any) => p.id === 'kw_bear');
    expect((bearPerm.grantedAbilities || []).map((a: any) => String(a).toLowerCase())).toContain('trample');
    expect(bear).not.toContain('flying');
    expect(giant).not.toContain('trample');
    expect(choiceGaps(g), JSON.stringify(g.state.oracleAutomationGaps)).toEqual([]);
    await resetGame(gameId);
  });
});
