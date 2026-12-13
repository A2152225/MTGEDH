import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createGameIfNotExists, deleteGame, getEvents, initDb } from '../src/db/index.js';
import GameManager from '../src/GameManager.js';
import { lookupLocalCardByNameSync } from '../src/services/localCardLookup.js';
import { initializePriorityResolutionHandler, registerResolutionHandlers, sanitizeStepForClient } from '../src/socket/resolution.js';
import { games } from '../src/socket/socket.js';
import { ensureGame, transformDbEventsForReplay } from '../src/socket/util.js';
import { persistAndResolveTopOfStack } from '../src/socket/util-handlers/appendGameEvent.js';
import { performUndo } from '../src/socket/undo-handlers/undoPerformReplay.js';
import { createInitialGameState } from '../src/state/index.js';
import { resolveTopOfStack } from '../src/state/modules/stackResolveTopOfStackUtils.js';
import { readTriggerEffectCastXValue } from '../src/state/modules/triggerSourceUtils.js';
import '../src/state/modules/priority.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';

const gameId = 'test_sacrifice_frame';
const replayId = `${gameId}_reload`;
const io = { to: () => ({ emit() {} }), emit() {}, sockets: { sockets: new Map() } } as any;
const ids = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
const players = ['p1', 'p2', 'p3', 'p4'];
const text = 'Each player sacrifices two creatures of their choice. You gain 3 life.';

function seed(game: any, id: string, oracle = text, exile = false) {
  game.gameId = id;
  const battlefield: any[] = ids.map((key, i) => {
    const controller = i < 3 ? 'p1' : i < 6 ? 'p2' : 'p3';
    return {
      id: key, controller, owner: key === 'a' ? 'p4' : controller, counters: {},
      card: { id: `card-${key}`, name: key, type_line: 'Creature', power: '2', toughness: '2',
        oracle_text: key === 'a' ? 'Shroud' : '' },
    };
  });
  if (exile) battlefield.push({
    id: 'replacement', controller: 'p4', owner: 'p4', card: lookupLocalCardByNameSync('Rest in Peace'),
  });
  Object.assign(game.state, {
    players: players.map(id => ({ id, name: id, spectator: false, life: 40 })),
    life: Object.fromEntries(players.map(id => [id, 40])),
    turnOrder: players, activePlayerIndex: 1, turnPlayer: 'p2', priority: 'p2', battlefield,
    zones: Object.fromEntries(players.map(id => [id, {
      hand: [], handCount: 0, graveyard: [], graveyardCount: 0, library: [], libraryCount: 0, exile: [], exileCount: 0,
    }])),
    stack: [{ id: 'stack', type: 'spell', controller: 'p1', targets: [], card: {
      id: 'spell', name: 'Test Edict', oracle_text: oracle, type_line: 'Sorcery', mana_cost: '{2}{B}{B}',
    } }],
  });
}

const prompts = (id = gameId) => ResolutionQueueManager.getQueue(id).steps as any[];
const view = (game: any, id = gameId) => ({
  battlefield: game.state.battlefield.map((p: any) => p.id).sort(),
  stack: game.state.stack.map((s: any) => s.id),
  life: game.state.life.p1,
  zones: players.map(pid => ['graveyard', 'exile'].map(zone =>
    game.state.zones[pid][zone].map((c: any) => c.id).sort())),
  prompts: prompts(id).map(p => [p.id, p.playerId, p.oracleIrSacrificeFrame.inputs]),
});

type Prepare = (game: any, id: string) => void;

function restoreGame(events: ReturnType<typeof getEvents>, prepare: Prepare) {
  ResolutionQueueManager.removeQueue(replayId);
  const fresh = createInitialGameState(replayId);
  prepare(fresh, replayId);
  fresh.replay!(transformDbEventsForReplay(events));
  return fresh;
}

function replay(events: ReturnType<typeof getEvents>, oracle = text, exile = false) {
  return view(restoreGame(events, (g, id) => seed(g, id, oracle, exile)), replayId);
}

async function undoWithSeed(game: NonNullable<ReturnType<typeof ensureGame>>, prepare: Prepare) {
  const reset = game.reset!.bind(game);
  vi.spyOn(game, 'reset').mockImplementation((preserve?: boolean) => {
    reset(preserve);
    prepare(game, gameId);
  });
  expect(await performUndo(gameId, 1)).toMatchObject({ success: true });
}

async function answer(playerId: string, stepId: string, selections: string[]) {
  const handlers: Record<string, Function> = {};
  const errors: any[] = [];
  const socket = {
    data: { playerId, spectator: false, gameId }, rooms: new Set([gameId]),
    on(event: string, fn: Function) { handlers[event] = fn; },
    emit(event: string, data: any) { if (event === 'error') errors.push(data); },
  };
  registerResolutionHandlers(io, socket as any);
  await handlers.submitResolutionResponse({ gameId, stepId, selections });
  return errors;
}

describe('counted sacrifice frame on the live resolution queue', () => {
  beforeAll(async () => {
    await initDb();
    initializePriorityResolutionHandler(io);
  });
  beforeEach(() => {
    vi.stubEnv('ORACLE_IR_SPELL_PRIMARY', '1');
    vi.stubEnv('ORACLE_IR_TRIGGER_PRIMARY', '1');
    vi.stubEnv('ORACLE_IR_SPELL_LEGACY', undefined);
    createGameIfNotExists(gameId, 'commander', 40, undefined, 'p1');
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    for (const id of [gameId, replayId]) {
      ResolutionQueueManager.removeQueue(id);
      GameManager.deleteGame(id);
      games.delete(id);
      await deleteGame(id);
    }
  });

  it('keeps choices private, commits together, resumes once and undoes one answer at a time', async () => {
    const game = ensureGame(gameId)!;
    seed(game, gameId);
    const start = getEvents(gameId).length;
    const saved = () => getEvents(gameId).slice(start);
    resolveTopOfStack(game as any);
    expect(prompts()).toHaveLength(1);
    const first = prompts()[0];
    expect(first).toMatchObject({ playerId: 'p2', minTargets: 2, maxTargets: 2 });
    expect(first.validTargets.map((v: any) => v.id)).toEqual(['d', 'e', 'f']);
    const before = view(game);
    expect(replay(saved())).toEqual(before);
    for (const invalid of [['d'], ['d', 'd'], ['a', 'd']]) {
      expect(await answer('p2', first.id, invalid)).not.toHaveLength(0);
      expect(view(game)).toEqual(before);
    }
    expect(await answer('p2', first.id, ['f', 'd'])).toEqual([]);
    expect(prompts()).toHaveLength(1);
    const second = prompts()[0];
    const client = sanitizeStepForClient(gameId, second);
    expect(client.playerId).toBe('p1');
    expect(client.validTargets.map((v: any) => v.id)).toEqual(['a', 'b', 'c']);
    expect(client).not.toHaveProperty('oracleIrSacrificeFrame');
    const mid = view(game);
    expect(mid).toMatchObject({ battlefield: ids, life: 40 });
    expect(replay(saved())).toEqual(mid);
    expect(await answer('p2', first.id, ['f', 'd'])).not.toHaveLength(0);
    const old = game.state.battlefield.find(p => p.id === 'f') as any;
    old.id = 'returned';
    expect(await answer('p1', second.id, ['a', 'c'])).not.toHaveLength(0);
    old.id = 'f';
    expect(view(game)).toEqual(mid);
    expect(await answer('p1', second.id, ['a', 'c'])).toEqual([]);
    const done = view(game);
    expect(done).toEqual({
      battlefield: ['b', 'e'], life: 43, stack: [], prompts: [],
      zones: [[['card-c', 'spell'], []], [['card-d', 'card-f'], []], [['card-g'], []], [['card-a'], []]],
    });
    expect(saved().filter(e => e.type === 'oracleIrObjectChoiceResolve')).toHaveLength(2);
    expect(saved().filter(e => e.type === 'effectProgramZoneMove')).toHaveLength(5);
    expect(replay(saved())).toEqual(done);
    expect(replay(saved().filter(e => e.type !== 'effectProgramZoneMove')).battlefield).toEqual(ids);

    // The seed predates the event log. Reinstall it on reset just as for fresh replay.
    const reset = game.reset!.bind(game);
    vi.spyOn(game, 'reset').mockImplementation((preserve?: boolean) => {
      reset(preserve);
      seed(game, gameId);
    });
    const eventTypes = saved().map(e => e.type).join(' → ');
    expect(await performUndo(gameId, 1)).toMatchObject({ success: true });
    expect(view(game), eventTypes).toEqual(mid);
    expect(await performUndo(gameId, 1)).toMatchObject({ success: true });
    expect(view(game)).toEqual(before);
    expect(await answer('p2', first.id, ['f', 'd'])).toEqual([]);
    expect(await answer('p1', prompts()[0].id, ['a', 'c'])).toEqual([]);
    expect(view(game)).toEqual(done);
    expect(replay(saved())).toEqual(done);
  });

  it('uses the committed batch for life gain after an unrelated amount and saves the total once', async () => {
    const oracle = `${text} You gain 2 life for each creature sacrificed this way.`;
    const game = ensureGame(gameId)!;
    seed(game, gameId, oracle);
    const start = getEvents(gameId).length;
    resolveTopOfStack(game as any);
    expect(await answer('p2', prompts()[0].id, ['f', 'd'])).toEqual([]);
    expect(view(game).life).toBe(40);
    expect(await answer('p1', prompts()[0].id, ['a', 'c'])).toEqual([]);
    const events = getEvents(gameId).slice(start);
    const done = view(game);
    expect(done).toMatchObject({ life: 53, battlefield: ['b', 'e'], stack: [], prompts: [] });
    expect(replay(events, oracle)).toEqual(done);
    expect(replay(events.filter(e => e.type !== 'adjustLife'), oracle).life).toBe(40);
  });

  it('persists the earlier life loss across two prompts, undo and a new final answer', async () => {
    const oracle = `Each opponent loses 2 life. ${text} You gain life equal to the life lost this way.`;
    const game = ensureGame(gameId)!;
    seed(game, gameId, oracle);
    const start = getEvents(gameId).length;
    const saved = () => getEvents(gameId).slice(start);
    resolveTopOfStack(game as any);
    expect(prompts()[0]?.oracleIrSacrificeFrame.context.scalarOutcomes?.[0]).toMatchObject({
      kind: 'lose_life', total: 6, byPlayer: { p2: 2, p3: 2, p4: 2 },
    });
    expect(await answer('p2', prompts()[0].id, ['e', 'f'])).toEqual([]);
    const pending = view(game);
    expect(replay(saved(), oracle)).toEqual(pending);
    expect(await answer('p1', prompts()[0].id, ['a', 'c'])).toEqual([]);
    const done = view(game);
    expect(done).toMatchObject({ life: 49, battlefield: ['b', 'd'], prompts: [], stack: [] });
    expect(replay(saved(), oracle)).toEqual(done);
    expect(replay(saved().filter(e => e.type !== 'adjustLife'), oracle).life).toBe(40);
    await undoWithSeed(game, (g, id) => seed(g, id, oracle));
    expect(view(game)).toEqual(pending);
    expect(await answer('p1', prompts()[0].id, ['a', 'b'])).toEqual([]);
    expect(view(game)).toMatchObject({ life: 49, battlefield: ['c', 'd'], prompts: [] });
    expect(replay(saved(), oracle)).toEqual(view(game));
  });

  it('replays post-prevention damage, the consumed shield and the later gain once each', async () => {
    const oracle = 'Test Edict deals 4 damage to each opponent. You lose 1 life. You gain life equal to the damage dealt this way.';
    const prepare = (g: any, id: string) => {
      seed(g, id, oracle);
      g.state.turnNumber = 1;
      g.state.damagePreventionEffects = [
        { id: 'prevent', targetSourceId: '*', targetPlayerId: 'p2', remainingAmount: 2, expiresAtTurn: 1 },
      ];
    };
    const snapshot = (g: any, id: string) => ({
      ...view(g, id), totals: g.state.life, shields: g.state.damagePreventionEffects ?? [],
    });
    const game = ensureGame(gameId)!;
    prepare(game, gameId);
    const start = getEvents(gameId).length;
    resolveTopOfStack(game as any);
    const events = getEvents(gameId).slice(start);
    const done = snapshot(game, gameId);
    expect(done).toMatchObject({ totals: { p1: 49, p2: 38, p3: 36, p4: 36 }, prompts: [], shields: [] });
    const restore = (rows: typeof events) => snapshot(restoreGame(rows, prepare), replayId);
    expect(restore(events)).toEqual(done);
    expect(restore(events.filter(e => e.type !== 'setDamagePreventionEffects')).shields).toHaveLength(1);
    expect(restore(events.filter(e => e.type !== 'adjustLife')).totals.p1).toBe(40);
    await undoWithSeed(game, prepare);
    expect(snapshot(game, gameId)).toMatchObject({
      totals: { p1: 40, p2: 40, p3: 40, p4: 40 }, stack: ['stack'], prompts: [], shields: [{ remainingAmount: 2 }],
    });
  });

  it.each([false, true])('replays the entire destruction including tokens and redirected moves (exile=%s)', async exile => {
    const oracle = 'Destroy all creatures. You gain 2 life for each creature destroyed this way.';
    const prepare = (g: any, id: string) => {
      seed(g, id, oracle, exile);
      g.state.battlefield[1].isToken = true;
      g.state.battlefield[2].card.oracle_text = 'Indestructible';
    };
    const game = ensureGame(gameId)!;
    prepare(game, gameId);
    const start = getEvents(gameId).length;
    resolveTopOfStack(game as any);
    const events = getEvents(gameId).slice(start);
    const done = view(game);
    expect(done).toMatchObject({ life: 52, battlefield: exile ? ['c', 'replacement'] : ['c'], prompts: [] });
    expect(done.zones[3][exile ? 1 : 0]).toContain('card-a');
    expect(done.zones.flat(2)).not.toContain('card-b');
    const restore = (rows: typeof events) => view(restoreGame(rows, prepare), replayId);
    expect(restore(events)).toEqual(done);
    expect(restore(events.filter(e => e.type !== 'effectProgramZoneMove')).battlefield).toContain('b');
    await undoWithSeed(game, prepare);
    expect(view(game)).toMatchObject({ life: 40, battlefield: exile ? [...ids, 'replacement'] : ids, stack: ['stack'] });
  });

  it.each([false, true])('saves only actual mill identities and separates graveyard entry from mill (exile=%s)', async exile => {
    const oracle = 'Mill four cards. You gain 2 life for each creature card milled this way. You gain 1 life for each creature card put into a graveyard this way.';
    const prepare = (g: any, id: string) => {
      seed(g, id, oracle, exile);
      g.libraries.set('p1', ['Creature', 'Land'].map(type_line => ({
        id: type_line, name: type_line, type_line, owner: 'p1', zone: 'library',
      })));
      g.state.zones.p1.libraryCount = 2;
    };
    const game = ensureGame(gameId)!;
    prepare(game, gameId);
    const start = getEvents(gameId).length;
    resolveTopOfStack(game as any);
    const events = getEvents(gameId).slice(start);
    const done = view(game);
    expect(done.zones[0][exile ? 1 : 0]).toEqual(expect.arrayContaining(['Creature', 'Land']));
    expect(done).toMatchObject({ life: exile ? 42 : 43, prompts: [], stack: [] });
    expect(events.find(e => e.type === 'mill')?.payload).toMatchObject({ count: 2, cardIds: ['Creature', 'Land'] });
    const restored = restoreGame(events, prepare);
    expect(view(restored, replayId)).toEqual(done);
    expect(restored.libraries.get('p1')).toHaveLength(0);
    expect(restoreGame(events.filter(e => e.type !== 'mill'), prepare).libraries.get('p1')).toHaveLength(2);
    await undoWithSeed(game, prepare);
    expect(game.libraries.get('p1')).toHaveLength(2);
    expect(view(game)).toMatchObject({ life: 40, stack: ['stack'], prompts: [] });
  });

  it('binds X to the announced spell, including zero after that spell leaves the stack', () => {
    const trigger = {
      description: 'When you cast this spell, each player sacrifices X creatures.',
      triggeringStackItemId: 'cast-1',
    };
    const state = { stack: [{ id: 'cast-10', xValue: 8 }, { id: 'cast-1', xValue: 2 }] };
    expect(readTriggerEffectCastXValue(state, trigger)).toBe(2);
    expect(readTriggerEffectCastXValue({ stack: [] }, {
      ...trigger, effectData: { triggeringSpellStackItem: { id: 'cast-1', xValue: 0 } },
    })).toBe(0);
    expect(readTriggerEffectCastXValue(state, { ...trigger, effect: 'where X is its power' })).toBeUndefined();
  });

  it('keeps the originating cast separate from the trigger and its pending choices after reload', () => {
    const game = ensureGame(gameId)!;
    const prepare = (g: any, id: string) => {
      seed(g, id);
      const effect = 'Each player sacrifices X creatures of their choice.';
      g.state.stack = [{
        id: 'trigger-1', type: 'triggered_ability', controller: 'p1', source: 'card-1', sourceName: 'Test Cast',
        description: `When you cast this spell, ${effect}`, effect, triggeringStackItemId: 'cast-1',
        effectData: { triggeringSpellStackItem: {
          id: 'cast-1', xValue: 2, manaSpentTotal: 5, targets: ['a'], discardedCostCards: [{ id: 'discard' }],
        } },
      }];
    };
    prepare(game, gameId);
    const start = getEvents(gameId).length;
    resolveTopOfStack(game as any);
    const frame = prompts()[0]?.oracleIrSacrificeFrame;
    expect(frame?.inputs).toMatchObject({
      frameId: 'trigger-1', castStackItemId: 'cast-1', paid: { x: 2, mana: 5 }, targets: [],
    });
    expect(frame.inputs.slots).toContainEqual(expect.objectContaining({ kind: 'cost', group: 'discard', ids: ['discard'] }));
    const fresh = createInitialGameState(replayId);
    prepare(fresh, replayId);
    fresh.replay!(transformDbEventsForReplay(getEvents(gameId).slice(start)));
    expect(prompts(replayId)[0]?.oracleIrSacrificeFrame.inputs).toEqual(frame.inputs);
  });

  it.each(['chosen', 'stack-id', 'forced', 'zero', 'removed'])('binds committed sacrifices to the exact cast through entry: %s', async mode => {
    const game = ensureGame(gameId)!;
    const xValue = mode === 'zero' ? 0 : mode === 'forced' ? 5 : 1;
    const shouldEnterWithCounters = xValue > 0 && mode !== 'removed';
    const card = lookupLocalCardByNameSync('Gluttonous Hellkite')!;
    const clause = card.oracle_text!.split('\n')[0];
    const prepare = (g: any, id: string) => {
      seed(g, id, text, true);
      if (mode === 'forced') g.state.battlefield.push({
        id: 'doubler', controller: 'p1', owner: 'p1', card: lookupLocalCardByNameSync('Doubling Season'),
      });
      const spell = { id: 'cast-1', type: 'spell', controller: 'p1', xValue,
        targets: [], card: { ...card, id: 'dragon' } };
      g.state.stack = [
        { ...spell, id: 'cast-10', card: { ...card, id: 'other' } },
        ...(mode === 'removed' ? [] : [spell]),
        { id: 'trigger-1', type: 'triggered_ability', controller: 'p1',
          source: mode === 'stack-id' ? spell.id : 'dragon', sourceName: card.name,
          description: clause, effect: clause.replace(/^When you cast this spell, /i, ''),
          triggeringStackItemId: spell.id, effectData: { triggeringSpellStackItem: spell } },
      ];
    };
    const inspect = (g: any, id: string) => ({
      ...view(g, id),
      counters: g.state.stack.map((item: any) => item.entersBattlefieldWithCounters?.['+1/+1'] ?? 0),
      deferred: g.state.stack.filter((item: any) => item.oracleIrDeferredFinalize).map((item: any) => item.id),
      entered: g.state.battlefield.find((p: any) => p.card.id === 'dragon')?.counters?.['+1/+1'] ?? 0,
    });
    prepare(game, gameId);
    const start = getEvents(gameId).length;
    const saved = () => getEvents(gameId).slice(start);
    const reload = (events = saved()) => {
      ResolutionQueueManager.removeQueue(replayId);
      const fresh = createInitialGameState(replayId);
      prepare(fresh, replayId);
      fresh.replay!(transformDbEventsForReplay(events));
      return inspect(fresh, replayId);
    };
    expect(persistAndResolveTopOfStack(game, gameId)).toBe(true);
    const eventTypes = () => saved().map(e => e.type).join(' → ');
    expect((game.state as any).oracleIrPendingResumeStepsJson).toBeFalsy();
    if (mode === 'forced') {
      // All seven creatures left. The multiplier on entry has not applied yet.
      expect(inspect(game, gameId).counters).toEqual([0, 14]);
      expect(view(game).battlefield).toEqual(['doubler', 'replacement']);
    } else if (xValue > 0) {
      expect(await answer('p2', prompts()[0].id, ['e'])).toEqual([]);
      const mid = inspect(game, gameId);
      expect(reload(), eventTypes()).toEqual(mid);
      const last = prompts()[0].id;
      expect(await answer('p1', last, ['a'])).toEqual([]);
      expect(view(game).zones.map(z => z[1])).toEqual([[], ['card-e'], ['card-g'], ['card-a']]);
      if (mode === 'chosen') {
        expect(inspect(game, gameId).counters, eventTypes()).toEqual([0, 6]);
        expect(reload()).toEqual(inspect(game, gameId));
        expect(reload(saved().filter(e => e.type !== 'setStackEntryCounters')).counters).toEqual([0, 0]);
        const reset = game.reset!.bind(game);
        vi.spyOn(game, 'reset').mockImplementation((preserve?: boolean) => {
          reset(preserve);
          prepare(game, gameId);
        });
        expect(await performUndo(gameId, 1)).toMatchObject({ success: true });
        expect(inspect(game, gameId)).toEqual(mid);
        expect(await answer('p1', last, ['a'])).toEqual([]);
      }
    }
    expect(prompts()).toEqual([]);
    expect((game.state.oracleAutomationGaps ?? []).map(gap => gap.stepKind)).not.toContain('add_counter');
    expect(saved().filter(e => e.type === 'setStackEntryCounters')).toHaveLength(shouldEnterWithCounters ? 1 : 0);
    expect(reload(), eventTypes()).toEqual(inspect(game, gameId));
    if (mode === 'removed') {
      expect(inspect(game, gameId).counters).toEqual([0]);
      return;
    }
    expect(persistAndResolveTopOfStack(game, gameId)).toBe(true);
    expect(game.state.battlefield.some(p => p.card.id === 'dragon')).toBe(true);
    expect(inspect(game, gameId).entered).toBe(mode === 'forced' ? 28 : mode === 'zero' ? 0 : 6);
    expect(reload()).toEqual(inspect(game, gameId));
  });

  it('sacrifices as many as possible without a prompt and saves replacement destinations', async () => {
    const oracle = 'Each player sacrifices thirteen creatures of their choice.';
    const game = ensureGame(gameId)!;
    seed(game, gameId, oracle, true);
    const before = view(game);
    const start = getEvents(gameId).length;
    resolveTopOfStack(game as any);
    const done = view(game);
    expect(done).toMatchObject({ battlefield: ['replacement'], prompts: [], stack: [] });
    expect(done.zones[1]).toEqual([[], ['card-d', 'card-e', 'card-f']]);
    expect(replay(getEvents(gameId).slice(start), oracle, true)).toEqual(done);
    const reset = game.reset!.bind(game);
    vi.spyOn(game, 'reset').mockImplementation((preserve?: boolean) => {
      reset(preserve);
      seed(game, gameId, oracle, true);
    });
    expect(await performUndo(gameId, 1)).toMatchObject({ success: true });
    expect(view(game)).toEqual(before);
  });
});
