import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createGameIfNotExists, deleteGame, initDb } from '../src/db/index.js';
import { ensureGame } from '../src/socket/util.js';
import '../src/state/modules/priority.js';
import { initializePriorityResolutionHandler, registerResolutionHandlers } from '../src/socket/resolution.js';
import { ResolutionQueueManager, ResolutionStepType } from '../src/state/resolution/index.js';
import { games } from '../src/socket/socket.js';

// "When this creature enters, target creature gains flying until end of turn." The target is chosen
// through the generic triggered TARGET_SELECTION prompt; once answered the grant lands on the chosen
// creature only, and the player-choice gap record left before the target was known is dropped.
// The trigger item has the live shape: effect text without the trigger condition, and the entering
// creature stamped as the intervening-if subject (it must not become a second chosen object).

type Emitted = Array<{ room?: string; event: string; payload: unknown }>;
type Handler = (payload: Record<string, unknown>) => unknown;
type GameKey = Parameters<typeof games.delete>[0];

const RAW = 'target creature gains flying until end of turn';
const EFFECT = `When this creature enters, ${RAW}.`;
const LIVE_EFFECT = `${RAW}.`;

function createIo(emitted: Emitted) {
  return {
    to: (room: string) => ({ emit: (event: string, payload: unknown) => emitted.push({ room, event, payload }) }),
    emit: (event: string, payload: unknown) => emitted.push({ event, payload }),
    sockets: { sockets: new Map() },
  };
}

function createSocket(playerId: string, gameId: string, emitted: Emitted) {
  const handlers: Record<string, Handler> = {};
  const socket = {
    data: { playerId, gameId, spectator: false },
    rooms: new Set<string>([gameId]),
    on: (ev: string, fn: Handler) => {
      handlers[ev] = fn;
    },
    emit: (event: string, payload: unknown) => emitted.push({ event, payload }),
  };
  return { socket, handlers };
}

async function resetGame(gameId: string) {
  ResolutionQueueManager.removeQueue(gameId);
  games.delete(gameId as GameKey);
  await deleteGame(gameId);
}

// The permanent without its printed card, so granted state is checked, not oracle text.
function grantedState(state: any, id: string): string {
  const perm = state.battlefield.find((entry: any) => entry.id === id);
  return JSON.stringify({ ...perm, card: undefined }).toLowerCase();
}

function creature(id: string, controller: string, name: string, oracle = '') {
  return {
    id, controller, owner: controller, tapped: false, summoningSickness: false, counters: {},
    card: { id: `${id}_card`, name, type_line: 'Creature — Bird', power: '2', toughness: '2', oracle_text: oracle, zone: 'battlefield' },
  };
}

describe('ETB targeted temporary grant (live trigger target selection)', () => {
  const gameId = 'test_etb_target_grant_live';

  beforeAll(async () => {
    await initDb();
    initializePriorityResolutionHandler(createIo([]) as never);
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  beforeEach(async () => resetGame(gameId));
  afterEach(async () => resetGame(gameId));

  it('grants flying to the chosen creature only and drops the stale player-choice gap', async () => {
    createGameIfNotExists(gameId, 'commander', 40);
    const game = ensureGame(gameId);
    if (!game) throw new Error('ensureGame returned undefined');
    const state = game.state as any;
    state.players = [
      { id: 'p1', name: 'P1', spectator: false, life: 40 },
      { id: 'p2', name: 'P2', spectator: false, life: 40 },
    ];
    state.battlefield = [
      creature('swooper_1', 'p1', 'Test Swooper', `Flying\n${EFFECT}`),
      creature('bear_1', 'p1', 'Bear One'),
      creature('bear_2', 'p2', 'Bear Two'),
    ];
    state.oracleAutomationGaps = [
      { id: 'stale_grant', classification: 'player_choice', reasonCode: 'player_choice_required', stepKind: 'grant_temporary_ability', raw: RAW, sourceId: 'swooper_1', sourceName: 'Test Swooper' },
      { id: 'other_source', classification: 'player_choice', reasonCode: 'player_choice_required', stepKind: 'grant_temporary_ability', raw: RAW, sourceId: 'another_1', sourceName: 'Another Card' },
    ];
    state.stack = [{
      id: 'trigger_swooper_1', type: 'triggered_ability', controller: 'p1', source: 'swooper_1', permanentId: 'swooper_1',
      sourceName: 'Test Swooper', description: LIVE_EFFECT, effect: LIVE_EFFECT, triggerType: 'etb', mandatory: true,
      interveningIfSubjectPermanentId: 'swooper_1',
      requiresTarget: true, targetType: 'creature', needsTargetSelection: true,
    }];

    game.resolveTopOfStack();

    const emitted: Emitted = [];
    const { socket, handlers } = createSocket('p1', gameId, emitted);
    registerResolutionHandlers(createIo(emitted) as never, socket as never);
    const step = ResolutionQueueManager.getQueue(gameId).steps[0] as any;
    expect(step?.type).toBe(ResolutionStepType.TARGET_SELECTION);
    await handlers['submitResolutionResponse']({ gameId, stepId: String(step.id), selections: ['bear_1'] });

    expect(grantedState(state, 'bear_1')).toContain('flying');
    expect(grantedState(state, 'bear_2')).not.toContain('flying');
    const ids = (state.oracleAutomationGaps || []).map((gap: any) => gap.id);
    expect(ids).not.toContain('stale_grant');
    expect(ids).toContain('other_source');
    expect((state.oracleAutomationGaps || []).some((gap: any) => gap.raw === RAW && gap.sourceId === 'swooper_1')).toBe(false);
  });

  it('reminder text mentioning "it" does not make the entering creature a second target', async () => {
    createGameIfNotExists(gameId, 'commander', 40);
    const game = ensureGame(gameId);
    if (!game) throw new Error('ensureGame returned undefined');
    const state = game.state as any;
    const grant = 'target creature gains indestructible until end of turn. (Damage and effects that say "destroy" don\'t destroy it.)';
    state.players = [
      { id: 'p1', name: 'P1', spectator: false, life: 40 },
      { id: 'p2', name: 'P2', spectator: false, life: 40 },
    ];
    state.battlefield = [
      creature('cover_1', 'p1', 'Test Cover', `When this creature enters, ${grant}`),
      creature('bear_1', 'p1', 'Bear One'),
      creature('bear_2', 'p2', 'Bear Two'),
    ];
    state.stack = [{
      id: 'trigger_cover_1', type: 'triggered_ability', controller: 'p1', source: 'cover_1', permanentId: 'cover_1',
      sourceName: 'Test Cover', description: grant, effect: grant, triggerType: 'etb', mandatory: true,
      interveningIfSubjectPermanentId: 'cover_1',
      requiresTarget: true, targetType: 'creature', needsTargetSelection: true,
    }];

    game.resolveTopOfStack();

    const emitted: Emitted = [];
    const { socket, handlers } = createSocket('p1', gameId, emitted);
    registerResolutionHandlers(createIo(emitted) as never, socket as never);
    const step = ResolutionQueueManager.getQueue(gameId).steps[0] as any;
    expect(step?.type).toBe(ResolutionStepType.TARGET_SELECTION);
    await handlers['submitResolutionResponse']({ gameId, stepId: String(step.id), selections: ['bear_2'] });

    expect(grantedState(state, 'bear_2')).toContain('indestructible');
    expect(grantedState(state, 'bear_1')).not.toContain('indestructible');
    expect(grantedState(state, 'cover_1')).not.toContain('indestructible');
    expect((state.oracleAutomationGaps || []).some((gap: any) => gap.sourceId === 'cover_1')).toBe(false);
  });
});
