import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { PlayerID } from '../../shared/src/index.js';
import { createGameIfNotExists, deleteGame, getEvents, initDb } from '../src/db/index.js';
import { ensureLocalCardLookupIndexSync, lookupLocalCardByNameSync } from '../src/services/localCardLookup.js';
import { registerCombatHandlers } from '../src/socket/combat.js';
import { games } from '../src/socket/socket.js';
import { ensureGame } from '../src/socket/util.js';
import { advanceStepPersistingEvent } from '../src/socket/step-advance.js';
import { persistAndResolveTopOfStack } from '../src/socket/util-handlers/appendGameEvent.js';
import { performUndo } from '../src/socket/undo-handlers/undoPerformReplay.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';

// Live game_mxwnbqet: A2 attacked Rot with Ferocious Colonist (and later more creatures). After the
// declaration the client auto-sent skipDeclareAttackers (no untapped creature left that could attack),
// which persists a redundant "declareAttackers attackers: []" before nextStep skipDeclareAttackers.
// Live play keeps the declared attackers, but replay applied the empty declaration as "clear all
// attackers", so every undo / reload rebuilt combat damage as 0 and Rot's life went back to 40.

type Handler = (payload?: Record<string, unknown>) => unknown;

function createIo(emitted: any[]) {
  return {
    to: (room: string) => ({ emit: (event: string, payload: any) => emitted.push({ room, event, payload }) }),
    emit: (event: string, payload: any) => emitted.push({ event, payload }),
    sockets: { sockets: new Map() },
  } as any;
}
function createSocket(playerId: string, gameId: string, emitted: any[]) {
  const handlers: Record<string, Handler> = {};
  const socket = {
    data: { spectator: false, playerId, gameId },
    rooms: new Set<string>([gameId]),
    on: (ev: string, fn: Handler) => { handlers[ev] = fn; },
    emit: (event: string, payload: any) => { emitted.push({ self: true, event, payload }); },
  };
  return { socket, handlers };
}
function liveCard(name: string, id: string) {
  const card = lookupLocalCardByNameSync(name) as any;
  if (!card) throw new Error('Missing local card ' + name);
  const oracle = String(card.oracle_text || '').trim()
    || (card.card_faces || []).map((f: any) => String(f?.oracle_text || '').trim()).filter(Boolean).join('\n');
  return { ...card, id, oracle_text: oracle };
}

const p1 = 'p1' as PlayerID;
const p2 = 'p2' as PlayerID;

describe.each([['legacy', '0'], ['IR primary', '1']] as const)('AM-47 undo keeps combat damage life loss (%s)', (_label, primary) => {
  let gameSeq = 0;
  let gameId = 'test_am47_undo_life';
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
    gameId = 'test_am47_undo_life_' + primary + '_' + gameSeq;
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

  function setup(attackerNames: string[], defenderNames: string[] = []) {
    createGameIfNotExists(gameId, 'commander', 40, undefined, p1);
    const game = ensureGame(gameId) as any;
    games.set(gameId as any, game);
    game.gameId = gameId;
    const seed = () => {
      Object.assign(game.state as any, {
        players: [
          { id: p1, name: 'A2', spectator: false, life: 40 },
          { id: p2, name: 'Rot', spectator: false, life: 40 },
        ],
        life: { [p1]: 40, [p2]: 40 },
        startingLife: 40,
        turnPlayer: p1, activePlayer: p1, priority: p1,
        phase: 'combat', step: 'DECLARE_ATTACKERS', turn: 6, turnNumber: 6,
        stack: [],
        attackersDeclaredBy: [],
        blockersDeclaredBy: [],
        zones: {
          [p1]: { hand: [], handCount: 0, library: [], libraryCount: 0, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
          [p2]: { hand: [], handCount: 0, library: [], libraryCount: 0, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
        },
        battlefield: [
          ...attackerNames.map((n, i) => ({ id: 'atk_' + i, controller: p1, owner: p1, tapped: false, summoningSickness: false, counters: {}, card: liveCard(n, 'atk_card_' + i) })),
          ...defenderNames.map((n, i) => ({ id: 'def_' + i, controller: p2, owner: p2, tapped: false, summoningSickness: false, counters: {}, card: liveCard(n, 'def_card_' + i) })),
        ],
      });
    };
    seed();
    const emitted: any[] = [];
    const io = createIo(emitted);
    const s1 = createSocket(p1, gameId, emitted);
    const s2 = createSocket(p2, gameId, emitted);
    registerCombatHandlers(io as any, s1.socket as any);
    registerCombatHandlers(io as any, s2.socket as any);
    // performUndo resets to an empty pre-game state; re-seed the pre-combat board (life 40) the way
    // the persisted history would rebuild it, then let the kept events replay on top.
    const reset = game.reset.bind(game);
    vi.spyOn(game, 'reset').mockImplementation((preserve?: boolean) => { reset(preserve); seed(); });
    return { game, io, emitted, h1: s1.handlers, h2: s2.handlers };
  }

  const life = (game: any, pid: string) => Number((game.state.life || {})[pid]);
  const step = (game: any) => String(game.state.step || '').toUpperCase();
  const errors = (emitted: any[]) => emitted.filter((e) => e.event === 'error').map((e) => e.payload);

  async function drainStack(game: any, h: Record<string, Handler>, max = 12) {
    for (let i = 0; i < max; i++) {
      const pending = ResolutionQueueManager.getPendingSummary(gameId) as any;
      if ((game.state.stack || []).length === 0 && !pending?.hasPending) return;
      if ((game.state.stack || []).length > 0) persistAndResolveTopOfStack(game, gameId, { auto: true });
      await Promise.resolve();
    }
  }

  async function advanceUntil(game: any, io: any, targets: string[], max = 8) {
    for (let i = 0; i < max && !targets.includes(step(game)); i++) {
      await drainStack(game, {});
      advanceStepPersistingEvent(io, game, gameId, { reason: 'testAdvance' });
    }
  }
  it('replays Ferocious Colonist combat damage after undo instead of resetting the opponent to 40', async () => {
    const { game, io, emitted, h1, h2 } = setup(['Ferocious Colonist']);
    await h1.declareAttackers({ gameId, attackers: [{ creatureId: 'atk_0', targetPlayerId: p2 }] });
    expect(errors(emitted)).toEqual([]);
    expect((game.state.battlefield[0] as any).attacking).toBeTruthy();
    await drainStack(game, h1);

    // Client auto-skip once no untapped creature can attack any more.
    await h1.skipDeclareAttackers({ gameId });
    const decls = (getEvents(gameId) as any[]).filter((e) => e.type === 'declareAttackers');
    expect(decls.length).toBe(2);
    expect(decls[1].payload.attackers).toEqual([]);
    expect((game.state.battlefield[0] as any).attacking).toBeTruthy();

    await advanceUntil(game, io, ['DECLARE_BLOCKERS']);
    await h2.skipDeclareBlockers({ gameId });
    await advanceUntil(game, io, ['END_COMBAT', 'MAIN2']);
    const liveLife = life(game, p2);
    expect(liveLife).toBeLessThan(40);

    // A later action, then undo back to just after combat.
    advanceStepPersistingEvent(io, game, gameId, { reason: 'testAdvance' });
    expect(await performUndo(gameId, 1)).toMatchObject({ success: true });
    expect(life(game, p2)).toBe(liveLife);
    expect(Number((game.state.players.find((p: any) => p.id === p2) || {}).life)).toBe(liveLife);
  });

  it('still replays a genuine no-attack skip with no life change', async () => {
    const { game, io, h1 } = setup(['Ferocious Colonist']);
    await h1.skipDeclareAttackers({ gameId });
    await advanceUntil(game, io, ['END_COMBAT', 'MAIN2']);
    expect(life(game, p2)).toBe(40);
    advanceStepPersistingEvent(io, game, gameId, { reason: 'testAdvance' });
    expect(await performUndo(gameId, 1)).toMatchObject({ success: true });
    expect(life(game, p2)).toBe(40);
  });
});
