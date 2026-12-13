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

// Triggered abilities whose choice lives outside the battlefield, resolved through the live stack and resolution
// socket path in both Oracle IR modes:
//   - "destroy target nonbasic land an opponent controls. Its controller searches their library ..." (Magmatic
//     Hellkite): the destroyed land's controller (last known information, CR 608.2h) searches their own library
//   - "choose target face-up exiled card. Its owner shuffles it into their library" (Riftsweeper): the target prompt
//     lists face-up cards in exile and the chosen card goes to its owner's library
//   - a modal trigger whose mode targets a graveyard card (Avengers Quinjet) doesn't offer that mode while no card
//     can be chosen (CR 700.2a)

type GameKey = Parameters<typeof games.delete>[0];
const io: any = { to: () => ({ emit: () => {} }), emit: () => {}, sockets: { sockets: new Map() } };

const card = (id: string, name: string, typeLine: string, extra: Record<string, unknown> = {}) => ({
  id, name, type_line: typeLine, mana_cost: '{1}', cmc: 1, oracle_text: '', ...extra,
});
const perm = (id: string, name: string, controller: string, typeLine: string) => ({
  id, controller, owner: controller, tapped: false, counters: {}, card: card(id, name, typeLine),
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

async function setup(gameId: string, p1: Record<string, any[]>, p2: Record<string, any[]>, battlefield: any[], trigger: Record<string, unknown>) {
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
  g.state.battlefield = battlefield;
  g.state.stack = [{ id: 'trg_main', type: 'triggered_ability', controller: 'p1', triggerType: 'etb', mandatory: true, ...trigger }];
  return g;
}

const emitted: any[] = [];
function socketsFor(gameId: string) {
  emitted.length = 0;
  const all: Record<string, Record<string, Function>> = {};
  for (const pid of ['p1', 'p2']) {
    const handlers: Record<string, Function> = {};
    const socket: any = {
      data: { playerId: pid, spectator: false, gameId },
      rooms: new Set<string>([gameId]),
      on: (event: string, handler: Function) => { handlers[event] = handler; },
      emit: (event: string, payload: any) => { emitted.push({ pid, event, payload }); },
    };
    const sockIo: any = { to: () => ({ emit: () => {} }), emit: () => {}, sockets: { sockets: new Map([['s_' + pid, socket]]) } };
    registerResolutionHandlers(sockIo, socket);
    registerGameActions(sockIo, socket);
    all[pid] = handlers;
  }
  return all;
}

const queued = (gameId: string) => (ResolutionQueueManager.getQueue(gameId).steps || []) as any[];
const describeQueue = (gameId: string) => JSON.stringify(queued(gameId).map((s) => s.type + ':' + s.playerId + ':' + s.description));
const errors = () => JSON.stringify(emitted.filter((e) => e.event === 'error'));
const ids = (list: any[]) => (list || []).map((c: any) => String(c?.id)).sort();

describe.each([
  ['legacy', '0'],
  ['IR primary', '1'],
] as const)('triggered choices outside the battlefield (%s)', (_mode, primary) => {
  beforeAll(async () => {
    await initDb();
    initializePriorityResolutionHandler(io);
  });
  beforeEach(() => {
    process.env.ORACLE_IR_SPELL_PRIMARY = primary;
    process.env.ORACLE_IR_TRIGGER_PRIMARY = primary;
  });

  it("the destroyed land's controller searches their own library (Magmatic Hellkite)", async () => {
    const gameId = 'test_am19_hellkite_' + primary;
    const effect = 'destroy target nonbasic land an opponent controls. Its controller searches their library for a basic land card, puts it onto the battlefield tapped, then shuffles.';
    const g = await setup(gameId,
      { library: [card('mk_plains', 'Plains', 'Basic Land \u2014 Plains')] },
      { library: [card('mk_forest', 'Forest', 'Basic Land \u2014 Forest'), card('mk_bear', 'Bear', 'Creature \u2014 Bear')] },
      [perm('mk_src', 'Kite', 'p1', 'Creature \u2014 Dragon'), perm('mk_ruins', 'Ruins', 'p2', 'Land')],
      { id: 'trg_main', source: 'mk_src', permanentId: 'mk_src', sourceName: 'Kite', description: effect, effect, requiresTarget: true, needsTargetSelection: true });
    const handlers = socketsFor(gameId);
    persistAndResolveTopOfStack(g, gameId);
    const target = queued(gameId).find((s) => String(s.type) === 'target_selection');
    expect(target, describeQueue(gameId)).toBeTruthy();
    await handlers.p1['submitResolutionResponse']({ gameId, stepId: String(target.id), selections: ['mk_ruins'], cancelled: false });
    const search = queued(gameId).find((s) => String(s.type) === 'library_search');
    expect(search, describeQueue(gameId) + JSON.stringify(g.state.oracleAutomationGaps)).toBeTruthy();
    expect(String(search.playerId)).toBe('p2');
    await handlers.p2['submitResolutionResponse']({ gameId, stepId: String(search.id), selections: ['mk_forest'], cancelled: false });
    expect(errors()).toBe('[]');
    const forest = g.state.battlefield.find((p: any) => p.id === 'mk_forest' || p.card?.id === 'mk_forest');
    expect(forest, JSON.stringify(g.state.battlefield.map((p: any) => p.id))).toBeTruthy();
    expect(String(forest.controller)).toBe('p2');
    expect(ids(g.state.zones.p1.library)).toEqual(['mk_plains']);
    expect(g.state.battlefield.some((p: any) => p.id === 'mk_ruins')).toBe(false);
    await resetGame(gameId);
  });

  it('"choose target face-up exiled card" lists face-up exiled cards and returns the chosen one to its owner\'s library (Riftsweeper)', async () => {
    const gameId = 'test_am19_riftsweeper_' + primary;
    const effect = 'choose target face-up exiled card. Its owner shuffles it into their library.';
    const g = await setup(gameId,
      { exile: [card('rs_hidden', 'Hidden', 'Creature \u2014 Elf', { faceDown: true })] },
      { exile: [card('rs_wurm', 'Wurm', 'Creature \u2014 Wurm')], library: [card('rs_top', 'Top', 'Instant')] },
      [perm('rs_src', 'Sweeper', 'p1', 'Creature \u2014 Elf Shaman')],
      { id: 'trg_main', source: 'rs_src', permanentId: 'rs_src', sourceName: 'Sweeper', description: effect, effect, requiresTarget: true, needsTargetSelection: true });
    const handlers = socketsFor(gameId);
    persistAndResolveTopOfStack(g, gameId);
    const target = queued(gameId).find((s) => String(s.type) === 'target_selection');
    expect(target, describeQueue(gameId)).toBeTruthy();
    expect((target.validTargets || []).map((t: any) => String(t.id))).toEqual(['rs_wurm']);
    await handlers.p1['submitResolutionResponse']({ gameId, stepId: String(target.id), selections: ['rs_wurm'], cancelled: false });
    expect(errors()).toBe('[]');
    expect(ids(g.state.zones.p2.exile)).toEqual([]);
    expect(ids(g.state.zones.p2.library)).toEqual(['rs_top', 'rs_wurm']);
    expect(g.state.battlefield.some((p: any) => p.id === 'rs_src')).toBe(true);
    await resetGame(gameId);
  });

  it.each([
    ['no Hero card in the graveyard', false],
    ['a Hero card in the graveyard', true],
  ])('a modal trigger offers its graveyard-target mode only when a card can be chosen: %s', async (_label, heroInGraveyard) => {
    const gameId = 'test_am19_quinjet_' + primary + '_' + (heroInGraveyard ? 'hero' : 'none');
    const effect = 'choose one \u2014 \u2022 You may put a Hero creature card from your hand onto the battlefield. \u2022 Return target Hero creature card from your graveyard to your hand.';
    const graveyard = heroInGraveyard ? [card('qj_hero', 'Cap', 'Legendary Creature \u2014 Human Soldier Hero')] : [card('qj_bear', 'Bear', 'Creature \u2014 Bear')];
    const g = await setup(gameId, { graveyard }, {}, [perm('qj_src', 'Jet', 'p1', 'Artifact \u2014 Vehicle')],
      { id: 'trg_main', source: 'qj_src', permanentId: 'qj_src', sourceName: 'Jet', description: effect, effect, triggerType: 'self_enters_or_attacks', mandatory: false });
    socketsFor(gameId);
    persistAndResolveTopOfStack(g, gameId);
    const modal = queued(gameId).find((s) => String(s.type) === 'mode_selection');
    expect(modal, describeQueue(gameId)).toBeTruthy();
    const labels = (modal.modes || modal.options || []).map((m: any) => String(m.description || '') + ' ' + String(m.label || m.id || ''));
    expect(labels.some((l: string) => /from your hand/i.test(l)), JSON.stringify(labels)).toBe(true);
    expect(labels.some((l: string) => /from your graveyard/i.test(l)), JSON.stringify(labels)).toBe(heroInGraveyard);
    await resetGame(gameId);
  });
});
