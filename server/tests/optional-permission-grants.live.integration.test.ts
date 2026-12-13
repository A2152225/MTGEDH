import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createGameIfNotExists, deleteGame, initDb, truncateEventsForUndo } from '../src/db/index.js';
import { registerGameActions } from '../src/socket/game-actions.js';
import { initializePriorityResolutionHandler, registerResolutionHandlers } from '../src/socket/resolution.js';
import { games } from '../src/socket/socket.js';
import { ensureGame } from '../src/socket/util.js';
import '../src/state/modules/priority.js';
import { persistAndResolveTopOfStack } from '../src/socket/util-handlers/appendGameEvent.js';
import { chooseAICastFreePromptSelection } from '../src/socket/ai-handlers/aiChoicePromptHandlers.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';
import GameManager from '../src/GameManager.js';

// "You may cast/play" permissions resolved through the live stack + resolution socket path in both Oracle IR modes:
//   - lasting permissions ("for as long as it remains exiled", Praetor's Grasp) are granted without a resolution choice
//   - cast-now permissions on a card exiled this resolution queue the shared cast-from-exile OPTION_CHOICE
//   - "cast target card from an opponent's graveyard" (Memory Plunder) casts the opponent's card when accepted,
//     and "if that spell would be put into a graveyard, exile it instead" does not exile the target up front

type GameKey = Parameters<typeof games.delete>[0];
const io: any = { to: () => ({ emit: () => {} }), emit: () => {}, sockets: { sockets: new Map() } };

const PRAETORS_GRASP = "Search target opponent's library for a card and exile it face down. Then that player shuffles. You may play that card for as long as it remains exiled.";
const CAST_NOW = 'Search your library for a creature card, exile that card, then shuffle. You may cast that card without paying its mana cost.';
const MEMORY_PLUNDER = "You may cast target instant or sorcery card from an opponent's graveyard without paying its mana cost. If that spell would be put into a graveyard, exile it instead.";

const divination = (id: string, zone: string) => ({
  id, name: 'Divination', type_line: 'Sorcery', mana_cost: '{2}{U}', cmc: 3, oracle_text: 'Draw two cards.', zone,
});
const bears = (id: string, zone: string) => ({
  id, name: 'Grizzly Bears', type_line: 'Creature \u2014 Bear', mana_cost: '{1}{G}', cmc: 2, power: '2', toughness: '2', zone,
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

const zones = (over: Record<string, any[]> = {}) => {
  const z: any = { hand: [], graveyard: [], exile: [], library: [], ...over };
  for (const key of ['hand', 'graveyard', 'exile', 'library']) z[key + 'Count'] = z[key].length;
  return z;
};

async function setup(gameId: string, p1: Record<string, any[]>, p2: Record<string, any[]>, stack: any[]) {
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
  g.state.zones = { p1: zones(p1), p2: zones(p2) };
  g.state.turnPlayer = 'p1';
  g.state.priority = 'p1';
  g.state.activePlayer = 'p1';
  g.state.phase = 'precombatMain';
  g.state.step = 'MAIN1';
  g.state.oracleAutomationGaps = [];
  g.state.battlefield = [];
  g.state.stack = stack;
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

const spell = (id: string, name: string, oracle: string, targets: string[]) => ({
  id, type: 'spell', controller: 'p1', targets,
  card: { id: id + '_card', name, type_line: 'Sorcery', mana_cost: '{3}', cmc: 3, oracle_text: oracle },
});

const queued = (gameId: string) => (ResolutionQueueManager.getQueue(gameId).steps || []) as any[];
const permissionGaps = (g: any) => (g.state.oracleAutomationGaps || [])
  .filter((gap: any) => /permission/.test(String(gap.stepKind || '')));

async function answerSearch(gameId: string, handlers: Record<string, Function>, cardId: string) {
  const search = queued(gameId).find((s) => String(s.type) === 'library_search');
  expect(search, JSON.stringify(queued(gameId).map((s) => s.type))).toBeTruthy();
  expect(String(search.playerId), 'searcher').toBe('p1');
  await handlers['submitResolutionResponse']({ gameId, stepId: String(search.id), selections: [cardId], cancelled: false });
}

describe.each([
  ['legacy', '0'],
  ['IR primary', '1'],
] as const)('optional cast/play permissions on the live stack (%s)', (_mode, primary) => {
  beforeAll(async () => {
    await initDb();
    initializePriorityResolutionHandler(io);
  });
  beforeEach(() => {
    process.env.ORACLE_IR_SPELL_PRIMARY = primary;
    process.env.ORACLE_IR_TRIGGER_PRIMARY = primary;
  });

  it("Praetor's Grasp exiles the found card and grants the lasting play permission without a choice gap", async () => {
    const gameId = 'test_am19_praetor_' + primary;
    const g = await setup(gameId, {}, { library: [divination('pg_div', 'library'), bears('pg_bear', 'library')] }, [
      spell('st_grasp', "Praetor's Grasp", PRAETORS_GRASP, ['p2']),
    ]);
    const handlers = socketFor(gameId);
    persistAndResolveTopOfStack(g, gameId);
    await answerSearch(gameId, handlers, 'pg_div');
    const exiled = (g.state.zones.p2.exile || []).find((c: any) => c.id === 'pg_div');
    expect(exiled, JSON.stringify(emitted.filter((e) => e.event === 'error')) + JSON.stringify(queued(gameId).map((s) => s.type + ':' + s.description))).toBeTruthy();
    expect(permissionGaps(g), JSON.stringify(g.state.oracleAutomationGaps)).toEqual([]);
    expect(JSON.stringify(emitted.filter((e) => e.event === 'error'))).toBe('[]');
    expect(g.state.zones.p2.library.map((c: any) => c.id)).toEqual(['pg_bear']);
    expect(JSON.stringify(g.state.playableFromExile || {}), JSON.stringify(exiled)).toContain('pg_div');
    await resetGame(gameId);
  });

  it('a cast-now permission on the exiled card queues the cast-from-exile prompt the AI accepts', async () => {
    const gameId = 'test_am19_castnow_' + primary;
    const g = await setup(gameId, { library: [bears('cn_bear', 'library'), divination('cn_div', 'library')] }, {}, [
      spell('st_now', 'Call the Bears', CAST_NOW, []),
    ]);
    const handlers = socketFor(gameId);
    persistAndResolveTopOfStack(g, gameId);
    await answerSearch(gameId, handlers, 'cn_bear');
    const prompt = queued(gameId).find((s) => s.castFromExileCardId === 'cn_bear');
    expect(prompt, JSON.stringify(queued(gameId).map((s) => s.type + ':' + s.description))).toBeTruthy();
    expect(prompt.castFromExileCastWithoutPayingManaCost).toBe(true);
    const ai = chooseAICastFreePromptSelection(g, 'p1' as any, prompt, prompt.options, (o: any) => String(o.id));
    expect(ai.selections).toEqual(['cast']);
    await handlers['submitResolutionResponse']({ gameId, stepId: String(prompt.id), selections: 'cast', cancelled: false });
    const onStack = (g.state.stack || []).some((s: any) => s?.card?.id === 'cn_bear');
    const onBattlefield = (g.state.battlefield || []).some((p: any) => p?.card?.id === 'cn_bear');
    const paying = queued(gameId).some((s) => String(s.type) === 'mana_payment_choice');
    expect(onStack || onBattlefield || paying, JSON.stringify(queued(gameId).map((s) => s.type))).toBe(true);
    expect((g.state.zones.p1.exile || []).some((c: any) => c.id === 'cn_bear')).toBe(onStack || onBattlefield ? false : true);
    expect(permissionGaps(g), JSON.stringify(g.state.oracleAutomationGaps)).toEqual([]);
    await resetGame(gameId);
  });

  it("Memory Plunder offers the opponent's graveyard card, keeps it there until cast, and casts it when accepted", async () => {
    const gameId = 'test_am19_plunder_' + primary;
    const g = await setup(gameId, {}, { graveyard: [divination('mp_div', 'graveyard')] }, [
      spell('st_plunder', 'Memory Plunder', MEMORY_PLUNDER, ['mp_div']),
    ]);
    const handlers = socketFor(gameId);
    persistAndResolveTopOfStack(g, gameId);
    expect(g.state.zones.p2.graveyard.map((c: any) => c.id)).toEqual(['mp_div']);
    const prompt = queued(gameId).find((s) => s.castFromGraveyardCardId === 'mp_div');
    expect(prompt, JSON.stringify(queued(gameId).map((s) => s.type + ':' + s.description))).toBeTruthy();
    expect(String(prompt.description)).toContain("an opponent's graveyard");
    const ai = chooseAICastFreePromptSelection(g, 'p1' as any, prompt, prompt.options, (o: any) => String(o.id));
    expect(ai.selections).toEqual(['cast']);
    await handlers['submitResolutionResponse']({ gameId, stepId: String(prompt.id), selections: 'cast', cancelled: false });
    const payment = queued(gameId).find((s) => String(s.type) === 'mana_payment_choice' && s.spellPaymentRequired === true);
    expect(payment, JSON.stringify(emitted.filter((e) => e.event === 'error'))).toBeTruthy();
    expect(String(payment.manaCost || '{0}')).toContain('0');
    await handlers['submitResolutionResponse']({ gameId, stepId: String(payment.id), selections: { payment: [] }, cancelled: false });
    expect(g.state.zones.p2.graveyard.map((c: any) => c.id), JSON.stringify(emitted.filter((e) => e.event === 'error'))).toEqual([]);
    const cast = (g.state.stack || []).find((s: any) => s?.card?.id === 'mp_div');
    expect(cast, JSON.stringify(g.state.stack.map((s: any) => s.id))).toBeTruthy();
    expect(String(cast.controller)).toBe('p1');
    expect(permissionGaps(g), JSON.stringify(g.state.oracleAutomationGaps)).toEqual([]);
    await resetGame(gameId);
  });
});
