import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { PlayerID } from '../../shared/src/index.js';
import { createGameIfNotExists, deleteGame, initDb } from '../src/db/index.js';
import { ensureLocalCardLookupIndexSync, lookupLocalCardByNameSync } from '../src/services/localCardLookup.js';
import { registerInteractionHandlers } from '../src/socket/interaction.js';
import { initializePriorityResolutionHandler, registerResolutionHandlers } from '../src/socket/resolution.js';
import { games } from '../src/socket/socket.js';
import { ensureGame } from '../src/socket/util.js';
import '../src/state/modules/priority.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';

type Handler = (payload: Record<string, unknown>) => unknown;

function createIo(emitted: any[], sockets: any[] = []) {
  return {
    to: (room: string) => ({ emit: (event: string, payload: any) => emitted.push({ room, event, payload }) }),
    emit: (event: string, payload: any) => emitted.push({ event, payload }),
    sockets: { sockets: new Map(sockets.map((s, i) => ['s_' + i, s])) },
  } as any;
}
function createSocket(playerId: string, gameId: string, emitted: any[]) {
  const handlers: Record<string, Handler> = {};
  const socket = {
    data: { spectator: false, playerId, gameId },
    rooms: new Set<string>([gameId]),
    on: (ev: string, fn: Handler) => { handlers[ev] = fn; },
    emit: (event: string, payload: any) => { emitted.push({ self: true, to: playerId, event, payload }); },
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

describe.each([['legacy', '0'], ['IR primary', '1']] as const)('AM-48 issue #129 Cmdr. Troi free-cast selection (%s)', (_label, primary) => {
  let gameSeq = 0;
  let gameId = 'test_am48_troi';
  const rot = 'p_rot' as PlayerID; // Troi controller
  const a2 = 'p_a2' as PlayerID; // active opponent

  beforeAll(async () => {
    await initDb();
    ensureLocalCardLookupIndexSync();
    initializePriorityResolutionHandler(createIo([]));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  beforeEach(async () => {
    if (primary === '1') {
      process.env.ORACLE_IR_SPELL_PRIMARY = '1'; process.env.ORACLE_IR_TRIGGER_PRIMARY = '1';
      process.env.ORACLE_IR_ACTIVATED_PRIMARY = '1';
    } else {
      process.env.ORACLE_IR_SPELL_PRIMARY = '0'; process.env.ORACLE_IR_TRIGGER_PRIMARY = '0';
      process.env.ORACLE_IR_ACTIVATED_PRIMARY = '0';
    }
    gameSeq += 1;
    gameId = 'test_am48_troi_' + primary + '_' + gameSeq;
    ResolutionQueueManager.removeQueue(gameId);
    games.delete(gameId as any);
    try { await deleteGame(gameId); } catch { /* */ }
  });
  afterEach(async () => {
    ResolutionQueueManager.removeQueue(gameId);
    games.delete(gameId as any);
    try { await deleteGame(gameId); } catch { /* */ }
  });

  function setup() {
    createGameIfNotExists(gameId, 'commander', 40, undefined, a2);
    const game = ensureGame(gameId) as any;
    games.set(gameId as any, game);
    const rotLib = [liveCard('Plains', 'rot_lib_1'), liveCard('Island', 'rot_lib_2')];
    const a2Lib = [liveCard('Swamp', 'a2_lib_1')];
    const hand = [
      liveCard('Terminate', 'hand_terminate'),
      liveCard("The Promise of Kahless", 'hand_kahless'),
      liveCard('Imperial Hullbreachers', 'hand_hull'),
      liveCard('Vindicate', 'hand_vindicate'),
      liveCard('Pest Control', 'hand_pest'),
    ];
    const bears = { id: 'bf_bear', controller: rot, owner: rot, tapped: false, summoningSickness: false, counters: {}, card: liveCard('Ferocious Colonist', 'bf_bear_card') };
    Object.assign(game.state as any, {
      players: [
        { id: rot, name: 'Rot', spectator: false, life: 40 },
        { id: a2, name: 'A2', spectator: false, life: 40 },
      ],
      life: { [rot]: 40, [a2]: 40 },
      turnPlayer: a2, activePlayer: a2, activePlayerId: a2, priority: rot,
      phase: 'beginning', step: 'UPKEEP', turn: 14, turnNumber: 14,
      battlefield: [
        { id: 'perm_troi', controller: rot, owner: rot, tapped: false, summoningSickness: false, counters: {}, card: liveCard('Cmdr. Troi, Outgoing Empath', 'troi_card') },
        bears,
      ],
      stack: [],
      manaPool: { [rot]: { ...ZERO }, [a2]: { ...ZERO } },
      zones: {
        [rot]: { hand: [], handCount: 0, library: rotLib.map((c) => ({ ...c })), libraryCount: 2, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
        [a2]: { hand: hand.map((c) => ({ ...c })), handCount: hand.length, library: a2Lib.map((c) => ({ ...c })), libraryCount: 1, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
      },
    });
    game.libraries = new Map([[rot, rotLib.map((c) => ({ ...c }))], [a2, a2Lib.map((c) => ({ ...c }))]]);
    const emitted: any[] = [];
    const rotSock = createSocket(rot, gameId, emitted);
    const a2Sock = createSocket(a2, gameId, emitted);
    const io = createIo(emitted, [rotSock.socket, a2Sock.socket]);
    registerInteractionHandlers(io as any, rotSock.socket as any);
    registerResolutionHandlers(io as any, rotSock.socket as any);
    registerInteractionHandlers(io as any, a2Sock.socket as any);
    registerResolutionHandlers(io as any, a2Sock.socket as any);
    return { game, emitted, rotH: rotSock.handlers, a2H: a2Sock.handlers };
  }

  const errors = (emitted: any[]) => emitted.filter((e) => e.event === 'error').map((e) => e.payload);
  const steps = () => (ResolutionQueueManager.getQueue(gameId)?.steps || []) as any[];
  const dump = (game: any, emitted: any[]) => JSON.stringify({
    errors: errors(emitted),
    steps: steps().map((s) => ({ type: s.type, playerId: s.playerId, title: s.title, troi: s.opponentMayCastFromHandCopyOrDraw, manaCost: s.manaCost, forced: s.forcedAlternateCostId, free: s.castWithoutPayingManaCost, pref: s.preferredAlternateCostId, squad: s.squadCost })),
    stack: (game.state.stack || []).map((s: any) => ({ id: s.id, name: s.card?.name || s.sourceName, controller: s.controller, copy: s.isCopy, type: s.type })),
    rotHand: (game.state.zones[rot]?.hand || []).map((c: any) => c.name),
    a2Hand: (game.state.zones[a2]?.hand || []).map((c: any) => c.name),
  });

  async function activateAndResolveTroi(s: ReturnType<typeof setup>) {
    await s.rotH.activateBattlefieldAbility({ gameId, permanentId: 'perm_troi', abilityId: 'troi_card-ability-0' });
    for (let i = 0; i < 3; i += 1) {
      const t = steps().find((st) => st.type === 'target_selection');
      if (!t) break;
      await (String(t.playerId) === rot ? s.rotH : s.a2H).submitResolutionResponse({ gameId, stepId: String(t.id), selections: [a2], cancelled: false });
    }
    if ((s.game.state.stack || []).length > 0) s.game.resolveTopOfStack();
    for (let i = 0; i < 3; i += 1) {
      const t = steps().find((st) => st.type === 'target_selection');
      if (!t) break;
      await (String(t.playerId) === rot ? s.rotH : s.a2H).submitResolutionResponse({ gameId, stepId: String(t.id), selections: [a2], cancelled: false });
    }
  }

  function troiPrompt() {
    return steps().find((st) => st.opponentMayCastFromHandCopyOrDraw === true);
  }

  // Mirrors client/src/utils/redundantFreeSpellPayment.ts: the client auto-submits the
  // empty free payment step ({ alternateCostId: 'free' }) for a forced free cast.
  function isClientAutoFreePayment(t: any) {
    if (!t || t.type !== 'mana_payment_choice' || t.spellPaymentRequired !== true) return false;
    if (String(t.forcedAlternateCostId || '').trim().toLowerCase() !== 'free') return false;
    if (t.castWithoutPayingManaCost !== true) return false;
    const mc = String(t.manaCost ?? '').replace(/\s+/g, '');
    return mc === '' || mc === '{0}' || mc === '0';
  }

  async function answerFollowups(s: ReturnType<typeof setup>) {
    for (let i = 0; i < 6; i += 1) {
      const t = steps().find((st) => !st.opponentMayCastFromHandCopyOrDraw);
      if (!t) break;
      const h = String(t.playerId) === rot ? s.rotH : s.a2H;
      if (t.type === 'target_selection') {
        await h.submitResolutionResponse({ gameId, stepId: String(t.id), selections: ['bf_bear'], cancelled: false });
      } else if (isClientAutoFreePayment(t)) {
        await h.submitResolutionResponse({ gameId, stepId: String(t.id), selections: { alternateCostId: 'free' }, cancelled: false });
      } else if (t.type === 'squad_cost_payment') {
        // Squad is an optional additional cost; decline it (pay 0 times).
        await h.submitResolutionResponse({ gameId, stepId: String(t.id), selections: 0, cancelled: false });
      } else {
        break;
      }
    }
  }

  it('queues the Troi hand free-cast prompt for the active opponent', async () => {
    const s = setup();
    await activateAndResolveTroi(s);
    const p = troiPrompt();
    if (!p) console.log('NO PROMPT', dump(s.game, s.emitted));
    expect(p).toBeTruthy();
    expect(String(p.playerId)).toBe(a2);
    expect((p.validTargets || []).map((t: any) => t.id)).toContain('hand_kahless');
  });

  for (const [label, cardId, cardName] of [
    ['sorcery', 'hand_kahless', 'The Promise of Kahless'],
    ['creature', 'hand_hull', 'Imperial Hullbreachers'],
    ['instant', 'hand_terminate', 'Terminate'],
  ] as const) {
    it('client payload { selectedCardIds } confirming a ' + label + ' casts it free, copies it, and Rot does not draw', async () => {
      const s = setup();
      await activateAndResolveTroi(s);
      const p = troiPrompt();
      expect(p).toBeTruthy();
      await s.a2H.submitResolutionResponse({ gameId, stepId: String(p.id), selections: { selectedCardIds: [cardId] }, cancelled: false });
      await answerFollowups(s);
      const d = dump(s.game, s.emitted);
      const a2Hand = (s.game.state.zones[a2]?.hand || []).map((c: any) => c.name);
      const rotHand = (s.game.state.zones[rot]?.hand || []).map((c: any) => c.name);
      if (a2Hand.includes(cardName) || rotHand.length > 0) console.log('FAIL STATE', label, d);
      expect(a2Hand).not.toContain(cardName);
      expect(rotHand).toHaveLength(0);
      const stackNames = (s.game.state.stack || []).map((x: any) => String(x.card?.name || ''));
      expect(stackNames.filter((n: string) => n === cardName).length).toBeGreaterThanOrEqual(2);
    });
  }

  it('array payload selections: [cardId] confirming a sorcery also casts it free and copies it', async () => {
    const s = setup();
    await activateAndResolveTroi(s);
    const p = troiPrompt();
    expect(p).toBeTruthy();
    await s.a2H.submitResolutionResponse({ gameId, stepId: String(p.id), selections: ['hand_vindicate'], cancelled: false });
    await answerFollowups(s);
    const d = dump(s.game, s.emitted);
    const a2Hand = (s.game.state.zones[a2]?.hand || []).map((c: any) => c.name);
    if (a2Hand.includes('Vindicate')) console.log('FAIL STATE array', d);
    expect(a2Hand).not.toContain('Vindicate');
    expect((s.game.state.zones[rot]?.hand || [])).toHaveLength(0);
  });

  it('declining (cancelled) still lets the Troi controller draw a card', async () => {
    const s = setup();
    await activateAndResolveTroi(s);
    const p = troiPrompt();
    expect(p).toBeTruthy();
    await s.a2H.submitResolutionResponse({ gameId, stepId: String(p.id), selections: {}, cancelled: true });
    expect((s.game.state.zones[rot]?.hand || [])).toHaveLength(1);
    expect((s.game.state.zones[a2]?.hand || [])).toHaveLength(5);
  });

  it('confirming with no card selected (empty selectedCardIds) counts as declining', async () => {
    const s = setup();
    await activateAndResolveTroi(s);
    const p = troiPrompt();
    expect(p).toBeTruthy();
    await s.a2H.submitResolutionResponse({ gameId, stepId: String(p.id), selections: { selectedCardIds: [] }, cancelled: false });
    expect((s.game.state.zones[rot]?.hand || [])).toHaveLength(1);
    expect((s.game.state.zones[a2]?.hand || [])).toHaveLength(5);
  });
});
