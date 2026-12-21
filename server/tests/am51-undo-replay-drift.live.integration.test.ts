import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { PlayerID } from '../../shared/src/index.js';
import { appendEvent, createGameIfNotExists, deleteGame, getEvents, initDb } from '../src/db/index.js';
import { ensureLocalCardLookupIndexSync, lookupLocalCardByNameSync } from '../src/services/localCardLookup.js';
import { registerGameActions } from '../src/socket/game-actions.js';
import { games } from '../src/socket/socket.js';
import { ensureGame, transformDbEventsForReplay } from '../src/socket/util.js';
import { advanceStepPersistingEvent } from '../src/socket/step-advance.js';
import { performUndo } from '../src/socket/undo-handlers/undoPerformReplay.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';
import { isGameRestoring } from '../src/gameRestoreState.js';
import { deferGamePacketWhileRestoring } from '../src/socket/restoreActionGate.js';
// Socket middleware path a live client packet takes before reaching its handler.
const DELIVER = (packet: any[], run: () => unknown) => new Promise<void>((resolve, reject) => {
  deferGamePacketWhileRestoring(packet, (err?: Error) => { if (err) { reject(err); return; } Promise.resolve(run()).then(() => resolve(), reject); });
});

// Live game_mxwnbqet: an undo removed the nextStep UPKEEP->DRAW row, yet the live game kept playing
// from DRAW (the next passPriority row is stamped T11 DRAW and no nextStep->DRAW row exists). Every
// replay / later undo then stayed one step behind, and skipDeclareAttackers / cleanup discards grew the
// lag to 3-6 steps (replay ended T16 DRAW vs live T16 DECLARE_BLOCKERS), cascading draws and combat.
// Replay must use each row's persisted turn/step stamp to re-align instead of drifting.

type Handler = (payload?: Record<string, unknown>) => unknown;

function createIo(emitted: any[]) {
  return {
    to: (room: string) => ({ emit: (event: string, payload: any) => emitted.push({ room, event, payload }) }),
    emit: (event: string, payload: any) => emitted.push({ event, payload }),
    in: () => ({ fetchSockets: async () => [] }),
    sockets: { sockets: new Map() },
  } as any;
}
function createSocket(playerId: string, gameId: string, emitted: any[]) {
  const handlers: Record<string, Handler> = {};
  const socket = {
    id: 'sock_' + playerId,
    data: { spectator: false, playerId, gameId },
    rooms: new Set<string>([gameId]),
    on: (ev: string, fn: Handler) => { handlers[ev] = fn; },
    emit: (event: string, payload: any) => { emitted.push({ self: playerId, event, payload }); },
    join: () => {},
    to: () => ({ emit: () => {} }),
  };
  return { socket, handlers };
}
function liveCard(name: string, id: string) {
  const card = lookupLocalCardByNameSync(name) as any;
  if (!card) throw new Error('Missing local card ' + name);
  return { ...card, id, oracle_text: String(card.oracle_text || '') };
}

const p1 = 'p1' as PlayerID;
const p2 = 'p2' as PlayerID;

describe.each([['legacy', '0'], ['IR primary', '1']] as const)('AM-51 undo/replay step drift (%s)', (_label, primary) => {
  let gameSeq = 0;
  let gameId = 'test_am51_drift';
  beforeAll(async () => { await initDb(); ensureLocalCardLookupIndexSync(); });
  beforeEach(async () => {
    if (primary === '1') {
      process.env.ORACLE_IR_SPELL_PRIMARY = '1'; process.env.ORACLE_IR_TRIGGER_PRIMARY = '1';
      delete process.env.ORACLE_IR_SPELL_LEGACY; delete process.env.ORACLE_IR_TRIGGER_LEGACY;
    } else {
      delete process.env.ORACLE_IR_SPELL_PRIMARY; delete process.env.ORACLE_IR_TRIGGER_PRIMARY;
      process.env.ORACLE_IR_SPELL_LEGACY = '1'; process.env.ORACLE_IR_TRIGGER_LEGACY = '1';
    }
    gameSeq += 1;
    gameId = 'test_am51_drift_' + primary + '_' + gameSeq;
    ResolutionQueueManager.removeQueue(gameId);
    games.delete(gameId as any);
    try { await deleteGame(gameId); } catch { /* */ }
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    ResolutionQueueManager.removeQueue(gameId);
    games.delete(gameId as any);
    try { await deleteGame(gameId); } catch { /* */ }
  });

  function setup() {
    createGameIfNotExists(gameId, 'commander', 40, undefined, p1);
    const game = ensureGame(gameId) as any;
    games.set(gameId as any, game);
    game.gameId = gameId;
    const lib = (pid: string) => ['Island', 'Plains', 'Mountain', 'Swamp', 'Forest', 'Wastes'].map((n, i) => liveCard(n, pid + '_lib_' + i));
    const seed = () => {
      Object.assign(game.state as any, {
        players: [
          { id: p1, name: 'A2', spectator: false, life: 40 },
          { id: p2, name: 'Rot', spectator: false, life: 40 },
        ],
        life: { [p1]: 40, [p2]: 40 },
        startingLife: 40,
        turnPlayer: p1, activePlayer: p1, priority: p1,
        phase: 'beginning', step: 'UPKEEP', turn: 6, turnNumber: 6,
        stack: [],
        attackersDeclaredBy: [],
        blockersDeclaredBy: [],
        zones: {
          [p1]: { hand: [], handCount: 0, library: lib(p1), libraryCount: 6, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
          [p2]: { hand: [], handCount: 0, library: lib(p2), libraryCount: 6, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
        },
        battlefield: [],
      });
    };
    seed();
    const emitted: any[] = [];
    const io = createIo(emitted);
    const s1 = createSocket(p1, gameId, emitted);
    const s2 = createSocket(p2, gameId, emitted);
    io.sockets.sockets.set(s1.socket.id, s1.socket);
    io.sockets.sockets.set(s2.socket.id, s2.socket);
    registerGameActions(io as any, s1.socket as any);
    registerGameActions(io as any, s2.socket as any);
    // performUndo / reset rebuild from an empty state; re-seed the persisted starting board.
    const reset = game.reset.bind(game);
    vi.spyOn(game, 'reset').mockImplementation((preserve?: boolean) => { reset(preserve); seed(); });
    return { game, io, emitted, h1: s1.handlers, h2: s2.handlers };
  }

  const step = (game: any) => String(game.state.step || '').toUpperCase();
  const snapshot = (game: any) => ({
    turn: Number(game.state.turnNumber),
    step: step(game),
    hand1: ((game.state.zones?.[p1]?.hand || []) as any[]).map((c) => c.id),
    lib1: ((game.state.zones?.[p1]?.library || []) as any[]).map((c) => c.id),
    life: { ...(game.state.life || {}) },
  });

  async function passRound(game: any, io: any, h1: Record<string, Handler>, h2: Record<string, Handler>, from: string) {
    await h1.passPriority({ gameId });
    await new Promise((r) => setTimeout(r, 20));
    if (step(game) === from && game.state.priority === p2) await h2.passPriority({ gameId });
    await new Promise((r) => setTimeout(r, 20));
    if (step(game) === from) advanceStepPersistingEvent(io, game, gameId, { reason: 'testAdvance' });
  }

  async function replaySnapshot(game: any) {
    game.reset(true);
    await game.replayAsync(transformDbEventsForReplay(getEvents(gameId) as any), { yieldEvery: 100000 });
    return snapshot(game);
  }

  it('re-aligns replay when live advanced a step without a persisted nextStep (undo boundary)', async () => {
    const { game, io, h1, h2 } = setup();
    // Live advance that never reached the log (what game_mxwnbqet did after its undo).
    game.nextStep();
    expect(step(game)).toBe('DRAW');
    expect(game.state.zones[p1].hand.length).toBe(1);
    await passRound(game, io, h1, h2, 'DRAW');
    expect(step(game)).toBe('MAIN1');
    const passRow = (getEvents(gameId) as any[]).find((e) => e.type === 'passPriority');
    expect(passRow?.step).toBe('DRAW');
    const live = snapshot(game);

    // Full replay (server restart / reload) must land exactly on the live state.
    expect(await replaySnapshot(game)).toEqual(live);

    // Undo the next action: must come back to the same MAIN1 state, not DRAW with a missing card.
    advanceStepPersistingEvent(io, game, gameId, { reason: 'testAdvance' });
    expect(step(game)).toBe('BEGIN_COMBAT');
    expect(await performUndo(gameId, 1)).toMatchObject({ success: true });
    expect(snapshot(game)).toEqual(live);
  });

  it('keeps a fully persisted flow identical (no spurious catch-up)', async () => {
    const { game, io, h1, h2 } = setup();
    advanceStepPersistingEvent(io, game, gameId, { reason: 'testAdvance' });
    expect(step(game)).toBe('DRAW');
    await passRound(game, io, h1, h2, 'DRAW');
    expect(step(game)).toBe('MAIN1');
    const live = snapshot(game);
    expect(await replaySnapshot(game)).toEqual(live);
    advanceStepPersistingEvent(io, game, gameId, { reason: 'testAdvance' });
    expect(await performUndo(gameId, 1)).toMatchObject({ success: true });
    expect(snapshot(game)).toEqual(live);
  });

  it('never catches up across a turn boundary or for step-changing rows', async () => {
    const { game } = setup();
    const events = transformDbEventsForReplay([
      { type: 'passPriority', payload: { by: p1 }, turnNumber: 7, step: 'MAIN1' } as any,
    ]);
    expect(Object.keys(events[0])).toEqual(['type', 'by']);
    game.reset(true);
    await game.replayAsync(events, { yieldEvery: 100000 });
    expect(Number(game.state.turnNumber)).toBe(6);
    expect(step(game)).toBe('UPKEEP');
  });
  it('defers a socket action that arrives while undo is replaying instead of mutating unpersisted state', async () => {
    const { game, io, h1, h2 } = setup();
    // A long enough log that performUndo's replayAsync yields to the event loop mid-replay.
    for (let i = 0; i < 60; i++) appendEvent(gameId, 0, 'updatePermanentPos', { permanentId: 'none', x: i, y: 0, z: 0 });
    advanceStepPersistingEvent(io, game, gameId, { reason: 'testAdvance' });
    await passRound(game, io, h1, h2, 'DRAW');
    expect(step(game)).toBe('MAIN1');
    advanceStepPersistingEvent(io, game, gameId, { reason: 'testAdvance' });
    expect(step(game)).toBe('BEGIN_COMBAT');

    const undoDone = performUndo(gameId, 1);
    // replayAsync yields to the event loop mid-restore; a client packet lands in that window.
    await new Promise((r) => setImmediate(r));
    expect(isGameRestoring(gameId)).toBe(true);
    const delivered = DELIVER(['passPriority', { gameId }], () => h1.passPriority({ gameId }));
    expect(await undoDone).toMatchObject({ success: true });
    await delivered;
    await new Promise((r) => setTimeout(r, 20));

    const rows = (getEvents(gameId) as any[]);
    const live = { ...snapshot(game), priority: game.state.priority };
    expect(rows[rows.length - 1]?.type).toBe('passPriority');
    expect(rows[rows.length - 1]?.step).toBe('MAIN1');
    game.reset(true);
    await game.replayAsync(transformDbEventsForReplay(getEvents(gameId) as any), { yieldEvery: 100000 });
    expect({ ...snapshot(game), priority: game.state.priority }).toEqual(live);
  });
});
