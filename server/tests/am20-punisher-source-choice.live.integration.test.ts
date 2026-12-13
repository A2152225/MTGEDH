import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createGameIfNotExists, deleteGame, initDb } from '../src/db/index.js';
import { ensureGame } from '../src/socket/util.js';
import { registerResolutionHandlers, initializePriorityResolutionHandler } from '../src/socket/resolution.js';
import { ResolutionQueueManager, ResolutionStepType } from '../src/state/resolution/index.js';
import { games } from '../src/socket/socket.js';
import '../src/state/modules/priority.js';

// AM-20 item 3, through the live trigger resolution path and the resolution socket:
//  - "any opponent may have it deal 4 damage to them. If a player does, sacrifice Vexing Devil": the
//    opponent gets the pay/decline option; paying deals the damage and runs the follow-up.
//  - "Prevent all damage a red source of your choice would deal this turn" (Burrenton Forge-Tender): the
//    controller picks the source from the red sources and a shield against it is registered.
const VEXING_DEVIL = 'When Vexing Devil enters, any opponent may have it deal 4 damage to them. If a player does, sacrifice Vexing Devil.';
const FORGE_TENDER = 'Prevent all damage a red source of your choice would deal this turn.';

function createMockIo(emitted: any[], sockets: any[] = []) {
  return {
    to: (room: string) => ({ emit: (event: string, payload: any) => emitted.push({ room, event, payload }) }),
    emit: (event: string, payload: any) => emitted.push({ event, payload }),
    sockets: { sockets: new Map(sockets.map((socket, index) => [socket.id || 's_' + index, socket])) },
  } as any;
}

function createMockSocket(playerId: string, emitted: any[], gameId: string) {
  const handlers: Record<string, Function> = {};
  const socket = {
    id: playerId + '_socket',
    data: { playerId, spectator: false, gameId },
    rooms: new Set<string>([gameId]),
    on: (event: string, handler: Function) => { handlers[event] = handler; },
    emit: (event: string, payload: any) => { emitted.push({ event, payload }); },
  } as any;
  return { socket, handlers };
}

function permanent(id: string, controller: string, name: string, typeLine: string, extra: Record<string, unknown> = {}) {
  return { id, controller, owner: controller, power: '4', toughness: '3', damageMarked: 0, counters: {}, ...extra,
    card: { id: id + '_card', name, type_line: typeLine, power: '4', toughness: '3', ...extra } };
}

function lifeOf(state: any, playerId: string): number {
  const fromMap = state.life?.[playerId];
  if (typeof fromMap === 'number') return fromMap;
  return Number((state.players || []).find((p: any) => p.id === playerId)?.life);
}

// One game id per IR mode and test, so no per-game bookkeeping (issued prompt keys) carries over.
let gameId = 'test_am20_punisher_source_choice';
let gameSeq = 0;

async function resetGame() {
  ResolutionQueueManager.removeQueue(gameId);
  games.delete(gameId as any);
  await deleteGame(gameId);
}

function setup() {
  createGameIfNotExists(gameId, 'commander', 40);
  const game = ensureGame(gameId) as any;
  if (!game) throw new Error('ensureGame returned undefined');
  games.set(gameId as any, game);
  const state = game.state as any;
  state.players = [{ id: 'p1', name: 'P1', spectator: false, life: 20 }, { id: 'p2', name: 'P2', spectator: false, life: 20 }];
  state.life = { p1: 20, p2: 20 };
  state.zones = { p1: { hand: [], graveyard: [], exile: [], library: [] }, p2: { hand: [], graveyard: [], exile: [], library: [] } };
  state.stack = [];
  state.damagePreventionEffects = [];
  const emitted: any[] = [];
  const sockets = ['p1', 'p2'].map((pid) => createMockSocket(pid, emitted, gameId));
  const io = createMockIo(emitted, sockets.map((s) => s.socket));
  for (const { socket } of sockets) registerResolutionHandlers(io as any, socket as any);
  return { game, state, handlers: { p1: sockets[0].handlers, p2: sockets[1].handlers } };
}

function pushTrigger(game: any, sourceId: string, sourceName: string, description: string, effect: string) {
  game.applyEvent({
    type: 'pushTriggeredAbility',
    triggerId: 'trigger_' + sourceId,
    sourceId,
    permanentId: sourceId,
    sourceName,
    controllerId: 'p1',
    description,
    triggerType: 'etb',
    effect,
    mandatory: true,
    requiresChoice: false,
    requiresTarget: false,
  });
}

describe.each([['IR primary', '1'], ['legacy-first', '0']] as const)('AM-20 punisher and source-choice prevention (%s)', (_label, primary) => {
  beforeAll(async () => {
    await initDb();
    initializePriorityResolutionHandler(createMockIo([]) as any);
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  beforeEach(async () => {
    process.env.ORACLE_IR_TRIGGER_PRIMARY = primary;
    gameSeq += 1;
    gameId = 'test_am20_punisher_source_choice_' + primary + '_' + gameSeq;
    await resetGame();
  });
  afterEach(async () => {
    delete process.env.ORACLE_IR_TRIGGER_PRIMARY;
    await resetGame();
  });

  for (const answer of ['pay', 'decline'] as const) {
    it('Vexing Devil: the opponent chooses to ' + answer, async () => {
      const { game, state, handlers } = setup();
      state.battlefield = [permanent('devil', 'p1', 'Vexing Devil', 'Creature — Devil', { oracle_text: VEXING_DEVIL })];
      pushTrigger(game, 'devil', 'Vexing Devil', VEXING_DEVIL, 'any opponent may have it deal 4 damage to them. If a player does, sacrifice Vexing Devil.');
      expect((state.stack || []).length).toBe(1);
      game.resolveTopOfStack();
      const queue = ResolutionQueueManager.getQueue(gameId);
      const option = queue.steps.find((s: any) => s.type === ResolutionStepType.OPTION_CHOICE && s.oracleIrAnyPlayerMayChoice === true) as any;
      expect(option, 'queue=' + JSON.stringify(queue.steps.map((s: any) => [s.type, s.playerId, s.description])) + ' gaps=' + JSON.stringify((state.oracleAutomationGaps || []).map((g: any) => g.reasonCode + ':' + g.raw))).toBeDefined();
      expect(option.playerId).toBe('p2');
      expect(JSON.parse(option.oracleIrAnyPlayerMayPaymentJson)).toMatchObject({ kind: 'damage', amount: 4 });
      await handlers.p2['submitResolutionResponse']({ gameId, stepId: String(option.id), selections: [answer] });
      const devilOnField = (state.battlefield || []).some((p: any) => p.id === 'devil');
      if (answer === 'pay') {
        expect(lifeOf(state, 'p2')).toBe(16);
        expect(devilOnField).toBe(false);
      } else {
        expect(lifeOf(state, 'p2')).toBe(20);
        expect(devilOnField).toBe(true);
      }
      expect((state.oracleAutomationGaps || []).filter((g: any) => /any_player_may|deal_damage/.test(String(g.stepKind)))).toEqual([]);
    });
  }

  it('Burrenton Forge-Tender: the controller picks a red source and it is shielded', async () => {
    const { game, state, handlers } = setup();
    state.battlefield = [
      permanent('tender', 'p1', 'Burrenton Forge-Tender', 'Creature — Kithkin Wizard', { colors: ['W'] }),
      permanent('dragon', 'p2', 'Shivan Dragon', 'Creature — Dragon', { colors: ['R'], mana_cost: '{4}{R}{R}' }),
      permanent('angel', 'p2', 'Serra Angel', 'Creature — Angel', { colors: ['W'], mana_cost: '{3}{W}{W}' }),
    ];
    pushTrigger(game, 'tender', 'Burrenton Forge-Tender', FORGE_TENDER, FORGE_TENDER);
    game.resolveTopOfStack();
    const queue = ResolutionQueueManager.getQueue(gameId);
    const pick = queue.steps.find((s: any) => s.type === ResolutionStepType.TARGET_SELECTION) as any;
    expect(pick, 'queue=' + JSON.stringify(queue.steps.map((s: any) => s.type)) + ' shields=' + JSON.stringify(state.damagePreventionEffects) + ' gaps=' + JSON.stringify((state.oracleAutomationGaps || []).map((g: any) => g.reasonCode + ':' + g.raw))).toBeDefined();
    expect(pick.playerId).toBe('p1');
    expect(pick.validTargets.map((t: any) => t.id)).toEqual(['dragon']);
    await handlers.p1['submitResolutionResponse']({ gameId, stepId: String(pick.id), selections: ['dragon'] });
    const shields = (state.damagePreventionEffects || []).filter((e: any) => e.targetSourceId === 'dragon');
    expect(shields.length, JSON.stringify(state.damagePreventionEffects)).toBe(1);
    expect(shields[0].consumeOnUse).toBe(false);
  });
});
