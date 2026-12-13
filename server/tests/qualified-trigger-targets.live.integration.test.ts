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

// Triggered abilities whose single target is an adjective-qualified phrase, resolved through the live stack and
// resolution socket path in both Oracle IR modes. The trigger opens a target prompt (after "yes" on an optional
// "you may <action> target X") that lists only the permanents the phrase allows, and the chosen one is affected:
//   "destroy target nonbasic land an opponent controls" (Magmatic Hellkite)
//   "you may return another target historic permanent you control to its owner's hand" (Guardians of Koilos)
//   "you may destroy target Aura" (Setessan Starbreaker)
//   "you may destroy target Vampire, Werewolf, or Zombie" (Slayer of the Wicked)

type GameKey = Parameters<typeof games.delete>[0];
const io: any = { to: () => ({ emit: () => {} }), emit: () => {}, sockets: { sockets: new Map() } };

const perm = (id: string, name: string, controller: string, typeLine: string) => ({
  id, controller, owner: controller, tapped: false, counters: {},
  card: { id, name, type_line: typeLine, mana_cost: '{2}', cmc: 2, oracle_text: '', ...(/Creature/.test(typeLine) ? { power: '2', toughness: '2' } : {}) },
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

async function setup(gameId: string, battlefield: any[], sourceId: string, sourceName: string, effect: string, mandatory: boolean, extra: Record<string, unknown> = {}) {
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
    id: 'trg_' + sourceId, type: 'triggered_ability', controller: 'p1', source: sourceId, permanentId: sourceId, sourceName,
    description: effect, effect, triggerType: 'etb', mandatory, requiresTarget: true, needsTargetSelection: true, ...extra,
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
const onBattlefield = (g: any) => (g.state.battlefield || []).map((p: any) => p.id).sort();
const errors = () => JSON.stringify(emitted.filter((e) => e.event === 'error'));
const choiceGaps = (g: any) => (g.state.oracleAutomationGaps || []).filter((gap: any) => /player_choice/.test(String(gap.reason || gap.kind || '')));

async function acceptOptional(gameId: string, handlers: Record<string, Function>) {
  const option = queued(gameId).find((s) => String(s.type) === 'option_choice');
  if (!option) return false;
  const yes = (option.options || []).find((o: any) => /^(?:yes|accept|resolve|use)/i.test(String(o.id || o.label || '')));
  expect(yes, JSON.stringify(option.options)).toBeTruthy();
  await handlers['submitResolutionResponse']({ gameId, stepId: String(option.id), selections: [String(yes.id)], cancelled: false });
  return true;
}

/** The optional "you may" yes/no and the target prompt can queue in either order (target on the stack, choice on resolution). */
async function acceptAndTarget(g: any, gameId: string, handlers: Record<string, Function>, expectedIds: string[], pick: string) {
  const acceptedFirst = await acceptOptional(gameId, handlers);
  await chooseTarget(g, gameId, handlers, expectedIds, pick);
  const acceptedAfter = acceptedFirst ? false : await acceptOptional(gameId, handlers);
  expect(acceptedFirst || acceptedAfter, 'optional yes/no prompt').toBe(true);
}

async function chooseTarget(g: any, gameId: string, handlers: Record<string, Function>, expectedIds: string[], pick: string) {
  const prompt = queued(gameId).find((s) => String(s.type) === 'target_selection');
  expect(prompt, describeQueue(gameId) + JSON.stringify(g.state.oracleAutomationGaps)).toBeTruthy();
  expect(String(prompt.playerId)).toBe('p1');
  expect((prompt.validTargets || []).map((t: any) => String(t.id)).sort()).toEqual([...expectedIds].sort());
  await handlers['submitResolutionResponse']({ gameId, stepId: String(prompt.id), selections: [pick], cancelled: false });
  expect(errors()).toBe('[]');
}

describe.each([
  ['legacy', '0'],
  ['IR primary', '1'],
] as const)('qualified trigger targets on the live stack (%s)', (_mode, primary) => {
  beforeAll(async () => {
    await initDb();
    initializePriorityResolutionHandler(io);
  });
  beforeEach(() => {
    process.env.ORACLE_IR_SPELL_PRIMARY = primary;
    process.env.ORACLE_IR_TRIGGER_PRIMARY = primary;
  });

  it('"destroy target nonbasic land an opponent controls" lists only opponents\' nonbasic lands', async () => {
    const gameId = 'test_am19_qt_nonbasic_' + primary;
    const g = await setup(gameId, [
      perm('mh_src', 'Kite', 'p1', 'Creature \u2014 Dragon'),
      perm('mh_ruins', 'Ruins', 'p2', 'Land'),
      perm('mh_forest', 'Forest', 'p2', 'Basic Land \u2014 Forest'),
      perm('mh_mine', 'My Ruins', 'p1', 'Land'),
    ], 'mh_src', 'Kite', 'destroy target nonbasic land an opponent controls.', true);
    const handlers = socketFor(gameId);
    persistAndResolveTopOfStack(g, gameId);
    await chooseTarget(g, gameId, handlers, ['mh_ruins'], 'mh_ruins');
    expect(onBattlefield(g), describeQueue(gameId)).toEqual(['mh_forest', 'mh_mine', 'mh_src']);
    expect(choiceGaps(g), JSON.stringify(g.state.oracleAutomationGaps)).toEqual([]);
    await resetGame(gameId);
  });

  it('"you may return another target historic permanent you control" lists your other artifacts and legendaries', async () => {
    const gameId = 'test_am19_qt_historic_' + primary;
    const g = await setup(gameId, [
      perm('gk_src', 'Guardians', 'p1', 'Artifact Creature \u2014 Golem'),
      perm('gk_rock', 'Rock', 'p1', 'Artifact'),
      perm('gk_hero', 'Hero', 'p1', 'Legendary Creature \u2014 Human'),
      perm('gk_bear', 'Bear', 'p1', 'Creature \u2014 Bear'),
      perm('gk_their', 'Their Rock', 'p2', 'Artifact'),
    ], 'gk_src', 'Guardians', "you may return another target historic permanent you control to its owner's hand.", false);
    const handlers = socketFor(gameId);
    persistAndResolveTopOfStack(g, gameId);
    await acceptAndTarget(g, gameId, handlers, ['gk_rock', 'gk_hero'], 'gk_rock');
    expect(onBattlefield(g), describeQueue(gameId)).toEqual(['gk_bear', 'gk_hero', 'gk_src', 'gk_their']);
    expect(g.state.zones.p1.hand.map((c: any) => c.id)).toContain('gk_rock');
    expect(choiceGaps(g), JSON.stringify(g.state.oracleAutomationGaps)).toEqual([]);
    await resetGame(gameId);
  });

  it('"you may destroy target Aura" lists only Auras', async () => {
    const gameId = 'test_am19_qt_aura_' + primary;
    const g = await setup(gameId, [
      perm('ss_src', 'Starbreaker', 'p1', 'Creature \u2014 Human Warrior'),
      perm('ss_aura', 'Curse', 'p2', 'Enchantment \u2014 Aura'),
      perm('ss_ench', 'Anthem', 'p2', 'Enchantment'),
    ], 'ss_src', 'Starbreaker', 'you may destroy target Aura.', false);
    const handlers = socketFor(gameId);
    persistAndResolveTopOfStack(g, gameId);
    await acceptAndTarget(g, gameId, handlers, ['ss_aura'], 'ss_aura');
    expect(onBattlefield(g), describeQueue(gameId)).toEqual(['ss_ench', 'ss_src']);
    expect(choiceGaps(g), JSON.stringify(g.state.oracleAutomationGaps)).toEqual([]);
    await resetGame(gameId);
  });

  it('"you may destroy target Vampire, Werewolf, or Zombie" lists any of the three subtypes', async () => {
    const gameId = 'test_am19_qt_subtypes_' + primary;
    const g = await setup(gameId, [
      perm('sw_src', 'Slayer', 'p1', 'Creature \u2014 Human Soldier'),
      perm('sw_vamp', 'Vamp', 'p2', 'Creature \u2014 Vampire'),
      perm('sw_zom', 'Zom', 'p1', 'Creature \u2014 Zombie'),
      perm('sw_bear', 'Bear', 'p2', 'Creature \u2014 Bear'),
    ], 'sw_src', 'Slayer', 'you may destroy target Vampire, Werewolf, or Zombie.', false);
    const handlers = socketFor(gameId);
    persistAndResolveTopOfStack(g, gameId);
    await acceptAndTarget(g, gameId, handlers, ['sw_vamp', 'sw_zom'], 'sw_vamp');
    expect(onBattlefield(g), describeQueue(gameId)).toEqual(['sw_bear', 'sw_src', 'sw_zom']);
    expect(choiceGaps(g), JSON.stringify(g.state.oracleAutomationGaps)).toEqual([]);
    await resetGame(gameId);
  });

  it('"choose target Human or artifact an opponent controls" lists opponents\' Humans and artifacts (either one)', async () => {
    const gameId = 'test_am19_qt_union_' + primary;
    const g = await setup(gameId, [
      perm('od_src', 'Dragon', 'p1', 'Creature \u2014 Dragon'),
      perm('od_human', 'Villager', 'p2', 'Creature \u2014 Human Peasant'),
      perm('od_rock', 'Rock', 'p2', 'Artifact'),
      perm('od_elf', 'Elf', 'p2', 'Creature \u2014 Elf'),
      perm('od_mine', 'My Rock', 'p1', 'Artifact'),
    ], 'od_src', 'Dragon', "choose target Human or artifact an opponent controls. For as long as this creature remains on the battlefield, gain control of that permanent, it loses all abilities, and it can't attack or block.", true, { targetConstraint: 'opponent' });
    const handlers = socketFor(gameId);
    persistAndResolveTopOfStack(g, gameId);
    await chooseTarget(g, gameId, handlers, ['od_human', 'od_rock'], 'od_human');
    const human = g.state.battlefield.find((p: any) => p.id === 'od_human');
    expect(String(human?.controller), JSON.stringify(g.state.oracleAutomationGaps)).toBe('p1');
    await resetGame(gameId);
  });

  it('a trigger already typed as "creature" keeps every creature for "target creature blocks this turn if able"', async () => {
    const gameId = 'test_am19_qt_typed_' + primary;
    const g = await setup(gameId, [
      perm('ca_src', 'Ambusher', 'p1', 'Creature \u2014 Elf'),
      perm('ca_mine', 'Bear', 'p1', 'Creature \u2014 Bear'),
      perm('ca_theirs', 'Wolf', 'p2', 'Creature \u2014 Wolf'),
      perm('ca_rock', 'Rock', 'p2', 'Artifact'),
    ], 'ca_src', 'Ambusher', 'target creature blocks this turn if able.', true, { targetType: 'creature' });
    const handlers = socketFor(gameId);
    persistAndResolveTopOfStack(g, gameId);
    await chooseTarget(g, gameId, handlers, ['ca_src', 'ca_mine', 'ca_theirs'], 'ca_theirs');
    expect(onBattlefield(g)).toEqual(['ca_mine', 'ca_rock', 'ca_src', 'ca_theirs']);
    await resetGame(gameId);
  });
});
