import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createGameIfNotExists, deleteGame, getEvents, initDb } from '../src/db/index.js';
import GameManager from '../src/GameManager.js';
import { games } from '../src/socket/socket.js';
import { ensureGame, transformDbEventsForReplay } from '../src/socket/util.js';
import { performUndo } from '../src/socket/undo-handlers/undoPerformReplay.js';
import { createInitialGameState } from '../src/state/index.js';
import { clearEffectProgramRuntimes, resumeEffectProgramResolution } from '../src/state/effects/effectProgramResolutionService.js';
import { tryResolveTriggerViaOracleIR } from '../src/state/modules/oracleIrTriggerExecution.js';
import '../src/state/modules/priority.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';

const id = 'test_program_committed_results';
const reloadId = `${id}_reload`;
const players = ['p1', 'p2', 'p3'];
function seed(game: any, gameId: string, cardType?: string) {
  game.gameId = gameId;
  Object.assign(game.state, {
    players: players.map(id => ({ id, name: id, spectator: false, life: 40 })),
    life: { p1: 40, p2: 40, p3: 40 }, turnOrder: players, priority: 'p1', turnPlayer: 'p1',
    activePlayerIndex: 0, stack: [], battlefield: [],
    zones: Object.fromEntries(players.map(id => [id, {
      hand: [], handCount: 0, graveyard: [], graveyardCount: 0, library: [], libraryCount: 0, exile: [], exileCount: 0,
    }])),
  });
  if (cardType) {
    game.libraries.set('p1', [{ id: 'mill-id', name: 'Milled', type_line: cardType, owner: 'p1', zone: 'library' }]);
    game.state.zones.p1.libraryCount = 1;
  }
}
const queue = (gameId: string) => ResolutionQueueManager.getQueue(gameId).steps;
const view = (game: any, gameId = id) => ({
  life: players.map(p => game.state.life[p]),
  prompts: queue(gameId).map(s => [s.id, s.playerId]),
});
function reload(events: ReturnType<typeof getEvents>, cardType?: string) {
  ResolutionQueueManager.removeQueue(reloadId);
  clearEffectProgramRuntimes(reloadId);
  const fresh = createInitialGameState(reloadId);
  seed(fresh, reloadId, cardType);
  fresh.replay!(transformDbEventsForReplay(events));
  return fresh;
}
function answer(game: any, gameId: string, player: string, persistPrompt = true) {
  const [step] = queue(gameId);
  const completed = ResolutionQueueManager.completeStep(gameId, step.id, {
    stepId: step.id, playerId: 'p1', selections: [player], cancelled: false, timestamp: Date.now(),
  })!;
  return resumeEffectProgramResolution({ game, gameId, step: completed, response: completed.response!, persistPrompt });
}

describe('Effect Program outcomes on a popped trigger', () => {
  beforeAll(async () => { await initDb(); });
  beforeEach(() => {
    vi.stubEnv('ORACLE_IR_TRIGGER_PRIMARY', '1');
    vi.stubEnv('ORACLE_IR_SPELL_PRIMARY', '1');
    createGameIfNotExists(id, 'commander', 40, undefined, 'p1');
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    for (const key of [id, reloadId]) {
      clearEffectProgramRuntimes(key);
      ResolutionQueueManager.removeQueue(key);
      GameManager.deleteGame(key);
      games.delete(key);
      await deleteGame(key);
    }
  });

  it.each([['Creature', 46], ['Land', 40]] as const)('preserves milled %s and prior loss through a choice and reload', (type, life) => {
    const game = ensureGame(id)!;
    seed(game, id, type);
    const start = getEvents(id).length;
    const saved = () => getEvents(id).slice(start);
    expect(tryResolveTriggerViaOracleIR(game as any, {
      controller: 'p1', sourceName: 'Test',
      effectText: 'Each opponent loses 3 life. Mill two cards. Choose target opponent. If a creature card was milled this way, you gain life equal to the life lost this way.',
      triggerItem: { id: 'mill', controller: 'p1' },
    }).handled).toBe(true);
    const snapshot = (g: any, key: string) => ({
      ...view(g, key), graveyard: g.state.zones.p1.graveyard.map((c: any) => c.id),
      library: g.libraries.get('p1').map((c: any) => c.id),
    });
    const paused = saved();
    expect(paused.find(e => e.type === 'mill')?.payload).toMatchObject({ count: 1, cardIds: ['mill-id'] });
    const fresh = reload(paused, type);
    expect(snapshot(fresh, reloadId)).toEqual(snapshot(game, id));
    expect(JSON.stringify(queue(reloadId))).not.toContain('mill-id');
    expect(answer(fresh, reloadId, 'p2', false).status).toBe('completed');
    expect(answer(game, id, 'p2').status).toBe('completed');
    const done = snapshot(game, id);
    expect(done).toEqual({ life: [life, 37, 37], prompts: [], graveyard: ['mill-id'], library: [] });
    expect(snapshot(fresh, reloadId)).toEqual(done);
    expect(snapshot(reload(saved(), type), reloadId)).toEqual(done);
    expect(snapshot(reload(saved().filter(e => e.type !== 'mill'), type), reloadId).library).toEqual(['mill-id']);
  });

  it('restores choices on both sides of the producer and rejects a mismatched frame', () => {
    const game = ensureGame(id)!;
    seed(game, id);
    const start = getEvents(id).length;
    const saved = () => getEvents(id).slice(start);
    const outcome = tryResolveTriggerViaOracleIR(game as any, {
      controller: 'p1', sourceName: 'Test',
      effectText: 'Choose target opponent. That player loses 3 life. Choose target opponent. Test deals 1 damage to that player. You gain life equal to the life lost this way.',
      triggerItem: { id: 'two-choices', controller: 'p1' },
    });
    expect(outcome.handled).toBe(true);
    const first = saved();
    const fresh = reload(first);
    expect(view(fresh, reloadId)).toEqual(view(game));
    expect(answer(fresh, reloadId, 'p2', false).status).toBe('waiting_for_choice');
    expect(answer(game, id, 'p2').status).toBe('waiting_for_choice');
    expect(view(game).life).toEqual([40, 37, 40]);
    const second = saved();
    const restored = reload(second);
    expect(view(restored, reloadId)).toEqual(view(game));
    expect(answer(restored, reloadId, 'p3', false).status).toBe('completed');
    expect(answer(game, id, 'p3').status).toBe('completed');
    expect(view(game)).toEqual({ life: [43, 37, 39], prompts: [] });
    expect(view(restored, reloadId)).toEqual(view(game));
    expect(view(reload(saved()), reloadId)).toEqual(view(game));
    const invalid = first.map(e => e.type !== 'resolveTopOfStackPrompt' ? e : {
      ...e, payload: { ...e.payload, oracleIrContinuation: { ...e.payload.oracleIrContinuation, playerId: 'p3' } },
    });
    expect(answer(reload(invalid), reloadId, 'p2', false).status).toBe('runtime_not_found');
  });

  it('resumes after reload and undo, keeping earlier loss without applying the prefix twice', async () => {
    const game = ensureGame(id)!;
    seed(game, id);
    const start = getEvents(id).length;
    const saved = () => getEvents(id).slice(start);
    const outcome = tryResolveTriggerViaOracleIR(game as any, {
      controller: 'p1', sourceName: 'Test',
      effectText: 'Each opponent loses 3 life. Choose target opponent. Test deals 1 damage to that player. You gain life equal to the life lost this way.',
      triggerItem: { id: 'trigger', controller: 'p1' },
    });
    expect(outcome.handled).toBe(true);
    const pending = view(game);
    expect(pending.life).toEqual([40, 37, 37]);
    expect(pending.prompts).toHaveLength(1);
    const paused = saved();
    const restored = reload(paused);
    expect(view(restored, reloadId)).toEqual(pending);
    expect(JSON.stringify(queue(reloadId))).not.toContain('committedOutcomes');
    expect(answer(restored, reloadId, 'p2', false).status).toBe('completed');
    expect(view(restored, reloadId)).toEqual({ life: [46, 36, 37], prompts: [] });

    expect(answer(game, id, 'p2').status).toBe('completed');
    expect(view(game)).toEqual(view(restored, reloadId));
    const rows = saved();
    expect(rows.filter(e => e.type === 'oracleIrObjectChoiceResolve')).toHaveLength(1);
    expect(view(reload(rows), reloadId)).toEqual(view(game));
    expect(view(reload(rows.filter(e => e.type !== 'adjustLife')), reloadId).life).toEqual([40, 40, 40]);
    const stripped = paused.map(e => e.type !== 'resolveTopOfStackPrompt' ? e :
      { ...e, payload: { ...e.payload, oracleIrContinuation: undefined } });
    expect(answer(reload(stripped), reloadId, 'p2', false).status).toBe('runtime_not_found');

    const reset = game.reset!.bind(game);
    vi.spyOn(game, 'reset').mockImplementation((preserve?: boolean) => {
      reset(preserve);
      seed(game, id);
    });
    expect(await performUndo(id, 1)).toMatchObject({ success: true });
    expect(view(game)).toEqual(pending);
    expect(answer(game, id, 'p3').status).toBe('completed');
    expect(view(game)).toEqual({ life: [46, 37, 36], prompts: [] });
    expect(view(reload(saved()), reloadId)).toEqual(view(game));
  });
});
