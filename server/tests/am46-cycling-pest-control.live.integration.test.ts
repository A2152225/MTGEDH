import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { PlayerID } from '../../shared/src/index.js';
import { createGameIfNotExists, deleteGame, getEvents, initDb } from '../src/db/index.js';
import { ensureLocalCardLookupIndexSync, lookupLocalCardByNameSync } from '../src/services/localCardLookup.js';
import { registerInteractionHandlers } from '../src/socket/interaction.js';
import { games } from '../src/socket/socket.js';
import { ensureGame } from '../src/socket/util.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';

type Handler = (payload: Record<string, unknown>) => unknown;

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
const ZERO = { white: 0, blue: 0, black: 0, red: 0, green: 0, colorless: 0 };

describe.each([['legacy', '0'], ['IR primary', '1']] as const)('AM-46 cycling pays from untapped mana sources (%s)', (_label, primary) => {
  let gameSeq = 0;
  let gameId = 'test_am46_cycling';
  const p1 = 'p1' as PlayerID;
  const p2 = 'p2' as PlayerID;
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
    gameId = 'test_am46_cycling_' + primary + '_' + gameSeq;
    ResolutionQueueManager.removeQueue(gameId);
    games.delete(gameId as any);
    try { await deleteGame(gameId); } catch { /* */ }
  });
  afterEach(async () => {
    ResolutionQueueManager.removeQueue(gameId);
    games.delete(gameId as any);
    try { await deleteGame(gameId); } catch { /* */ }
  });

  function setup(handName: string, lands: string[], pool: Record<string, number> = ZERO) {
    createGameIfNotExists(gameId, 'commander', 40, undefined, p1);
    const game = ensureGame(gameId) as any;
    games.set(gameId as any, game);
    const library = [liveCard('Plains', 'lib_1'), liveCard('Swamp', 'lib_2'), liveCard('Island', 'lib_3')];
    Object.assign(game.state as any, {
      players: [
        { id: p1, name: 'P1', spectator: false, life: 40 },
        { id: p2, name: 'P2', spectator: false, life: 40 },
      ],
      life: { [p1]: 40, [p2]: 40 },
      turnPlayer: p1, activePlayer: p1, priority: p1,
      phase: 'precombatMain', step: 'MAIN1', turn: 12, turnNumber: 12,
      battlefield: lands.map((n, i) => ({ id: 'land_' + i, controller: p1, owner: p1, tapped: false, summoningSickness: false, counters: {}, card: liveCard(n, 'land_' + i + '_card') })),
      stack: [],
      manaPool: { [p1]: { ...pool }, [p2]: { ...ZERO } },
      zones: {
        [p1]: { hand: [liveCard(handName, 'hand_card_1')], handCount: 1, library: library.map((c) => ({ ...c })), libraryCount: 3, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
        [p2]: { hand: [], handCount: 0, library: [], libraryCount: 0, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
      },
    });
    game.libraries = new Map([[p1, library.map((c) => ({ ...c }))], [p2, []]]);
    const emitted: any[] = [];
    const io = createIo(emitted);
    const sock = createSocket(p1, gameId, emitted);
    registerInteractionHandlers(io as any, sock.socket as any);
    return { game, emitted, handlers: sock.handlers };
  }
  const errors = (emitted: any[]) => emitted.filter((e) => e.event === 'error').map((e) => e.payload);
  const poolTotal = (game: any) => Object.values(game.state.manaPool[p1] || {}).reduce((a: number, b: any) => a + Number(b || 0), 0);
  const tappedLands = (game: any) => (game.state.battlefield || []).filter((p: any) => p.tapped).length;

  it('cycles Pest Control (Cycling {2}) by auto-tapping two untapped lands when the pool is empty', async () => {
    const { game, emitted, handlers } = setup('Pest Control', ['Plains', 'Swamp', 'Mountain']);
    await handlers.activateCycling({ gameId, cardId: 'hand_card_1', abilityId: 'hand_card_1-cycling-0' });
    expect(errors(emitted)).toEqual([]);
    const z = game.state.zones[p1];
    expect(z.graveyard.map((c: any) => c.name)).toContain('Pest Control');
    expect(z.hand.map((c: any) => c.name)).not.toContain('Pest Control');
    expect(game.state.stack.map((s: any) => s.abilityType)).toEqual(['cycling']);
    expect(tappedLands(game)).toBe(2);
    expect(poolTotal(game)).toBe(0);

    game.resolveTopOfStack();
    expect(game.state.zones[p1].hand).toHaveLength(1);
  });

  it('cycles a typecycling card (Ash Barrens, Basic landcycling {1}) by auto-tapping a land', async () => {
    const { game, emitted, handlers } = setup('Ash Barrens', ['Forest']);
    await handlers.activateCycling({ gameId, cardId: 'hand_card_1', abilityId: 'hand_card_1-cycling-0' });
    expect(errors(emitted)).toEqual([]);
    expect(game.state.zones[p1].graveyard.map((c: any) => c.name)).toContain('Ash Barrens');
    expect(game.state.stack.map((s: any) => s.abilityType)).toEqual(['typecycling']);
    expect(tappedLands(game)).toBe(1);
  });

  it('uses floated mana first and taps only what is still missing (Pest Control, {W} floating + one land)', async () => {
    const { game, emitted, handlers } = setup('Pest Control', ['Swamp', 'Mountain'], { ...ZERO, white: 1 });
    await handlers.activateCycling({ gameId, cardId: 'hand_card_1', abilityId: 'cycling' });
    expect(errors(emitted)).toEqual([]);
    expect(game.state.zones[p1].graveyard.map((c: any) => c.name)).toContain('Pest Control');
    expect(tappedLands(game)).toBe(1);
    expect(poolTotal(game)).toBe(0);
  });

  it('still pays Pest Control cycling from mana already in the pool without tapping lands', async () => {
    const { game, emitted, handlers } = setup('Pest Control', ['Plains', 'Swamp'], { ...ZERO, colorless: 2 });
    await handlers.activateCycling({ gameId, cardId: 'hand_card_1', abilityId: 'hand_card_1-cycling-0' });
    expect(errors(emitted)).toEqual([]);
    expect(game.state.zones[p1].graveyard.map((c: any) => c.name)).toContain('Pest Control');
    expect(tappedLands(game)).toBe(0);
    expect(poolTotal(game)).toBe(0);
  });

  it('rejects cycling when neither the pool nor untapped sources can pay, leaving lands and hand unchanged', async () => {
    const { game, emitted, handlers } = setup('Pest Control', ['Plains']);
    await handlers.activateCycling({ gameId, cardId: 'hand_card_1', abilityId: 'hand_card_1-cycling-0' });
    expect(errors(emitted).map((e: any) => e.code)).toEqual(['INSUFFICIENT_MANA']);
    expect(game.state.zones[p1].hand.map((c: any) => c.name)).toContain('Pest Control');
    expect(tappedLands(game)).toBe(0);
    expect(game.state.stack).toHaveLength(0);
  });

  it('records the auto-tapped lands so a reload replays them tapped', async () => {
    const { game, handlers } = setup('Pest Control', ['Plains', 'Swamp']);
    await handlers.activateCycling({ gameId, cardId: 'hand_card_1', abilityId: 'hand_card_1-cycling-0' });
    const events = (getEvents(gameId) as any[]).map((e) => e.type);
    expect(events).toContain('activateCycling');
    expect(events).toContain('manaSourcePaymentTap');
  });
});
