import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createGameIfNotExists, deleteGame, initDb } from '../src/db/index.js';
import { ensureGame } from '../src/socket/util.js';
import { registerResolutionHandlers, initializePriorityResolutionHandler } from '../src/socket/resolution.js';
import { ResolutionQueueManager, ResolutionStepType } from '../src/state/resolution/index.js';
import { games } from '../src/socket/socket.js';
import '../src/state/modules/priority.js';
import { queueSelfETBTriggersForPermanent } from '../src/state/modules/triggerEtbEntryEffects.js';
import { inferTriggeredAbilityTargetMetadata } from '../src/state/modules/inferTriggeredAbilityTargetMetadata.js';

// AM-20 (All-Fates Stalker): "target non-Assassin creature until this creature leaves" excludes only Assassins.
// AM-20 item 3 helpers, through the live trigger resolution path and the resolution socket:
//  - "any opponent may have it deal 4 damage to them. If a player does, sacrifice Vexing Devil": the
//    opponent gets the pay/decline option; paying deals the damage and runs the follow-up.
//  - "Prevent all damage a red source of your choice would deal this turn" (Burrenton Forge-Tender): the
//    controller picks the source from the red sources and a shield against it is registered.
const ALL_FATES = 'When this creature enters, exile up to one target non-Assassin creature until this creature leaves the battlefield.';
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
let gameId = 'test_am20_all_fates_stalker';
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

describe.each([['IR primary', '1'], ['legacy-first', '0']] as const)('AM-20 All-Fates Stalker non-subtype target (%s)', (_label, primary) => {
  beforeAll(async () => {
    await initDb();
    initializePriorityResolutionHandler(createMockIo([]) as any);
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  beforeEach(async () => {
    process.env.ORACLE_IR_TRIGGER_PRIMARY = primary;
    gameSeq += 1;
    gameId = 'test_am20_all_fates_stalker_' + primary + '_' + gameSeq;
    await resetGame();
  });
  afterEach(async () => {
    delete process.env.ORACLE_IR_TRIGGER_PRIMARY;
    await resetGame();
  });

  it('excludes only Assassins from "target non-Assassin creature until this creature leaves"', () => {
    const meta: any = inferTriggeredAbilityTargetMetadata(ALL_FATES);
    expect(meta.targetFilterExcludeTypes).toEqual(['assassin']);
  });

  it('offers non-Assassin creatures and exiles the chosen one', async () => {
    const { game, state, handlers } = setup();
    state.battlefield = [
      permanent('stalker', 'p1', 'All-Fates Stalker', 'Creature — Drix Assassin', { oracle_text: ALL_FATES }),
      permanent('bear', 'p2', 'Grizzly Bears', 'Creature — Bear'),
      permanent('assassin', 'p2', 'Royal Assassin', 'Creature — Human Assassin'),
    ];
    // The live self-ETB queue infers the target metadata from the oracle text.
    queueSelfETBTriggersForPermanent(game, state.battlefield[0], 'p1');
    let queue = ResolutionQueueManager.getQueue(gameId);
    let pick = queue.steps.find((s: any) => s.type === ResolutionStepType.TARGET_SELECTION) as any;
    if (!pick) {
      game.resolveTopOfStack();
      queue = ResolutionQueueManager.getQueue(gameId);
      pick = queue.steps.find((s: any) => s.type === ResolutionStepType.TARGET_SELECTION) as any;
    }
    expect(pick, 'queue=' + JSON.stringify(queue.steps.map((s: any) => s.type)) + ' gaps=' + JSON.stringify((state.oracleAutomationGaps || []).map((g: any) => g.reasonCode + ':' + g.raw))).toBeDefined();
    const ids = (pick.validTargets || []).map((t: any) => String(t.id));
    expect(ids).toContain('bear');
    expect(ids).not.toContain('assassin');
    expect(ids).not.toContain('stalker');
    await handlers.p1['submitResolutionResponse']({ gameId, stepId: String(pick.id), selections: ['bear'] });
    if ((state.stack || []).length > 0) game.resolveTopOfStack();
    expect((state.battlefield || []).some((p: any) => p.id === 'bear')).toBe(false);
    expect((state.battlefield || []).some((p: any) => p.id === 'assassin')).toBe(true);
  });
});
