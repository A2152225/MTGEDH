import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createGameIfNotExists, deleteGame, getEvents, initDb } from '../src/db/index.js';
import { registerGameActions } from '../src/socket/game-actions.js';
import { registerInteractionHandlers } from '../src/socket/interaction.js';
import { initializeAIResolutionHandler, initializePriorityResolutionHandler, registerResolutionHandlers } from '../src/socket/resolution.js';
import { ensureGame } from '../src/socket/util.js';
import { destroyPermanent } from '../src/state/modules/counters_tokens.js';
import { games } from '../src/socket/socket.js';
import { ResolutionQueueManager, ResolutionStepType } from '../src/state/resolution/index.js';
import { createInitialGameState } from '../src/state/gameState.js';

/**
 * AM-25: a dies trigger whose token carries a quoted ability ("This token can't block.") keeps the closing
 * quote, so the token is created with that ability instead of a stray can't-block step and a gap.
 * Live destroy path and stack resolution, both IR modes.
 */
type Emitted = Array<{ room?: string; event: string; payload: any }>;

function perm(id: string, name: string, typeLine: string, extra: Record<string, any> = {}, counters: Record<string, number> = {}) {
  return { id, controller: 'p1', owner: 'p1', tapped: false, summoningSickness: false, counters, damage: 0,
    card: { id: id + '_card', name, type_line: typeLine, zone: 'battlefield', ...extra } };
}

function setup(gameId: string, battlefield: any[], graveyard: any[] = []) {
  createGameIfNotExists(gameId, 'commander', 40);
  const game = ensureGame(gameId) as any;
  const players = ['p1', 'p2'];
  game.gameId = gameId;
  const st = game.state as any;
  st.players = players.map((id) => ({ id, name: id.toUpperCase(), spectator: false, life: 40 }));
  st.life = { p1: 40, p2: 40 };
  st.turnPlayer = 'p1';
  st.priority = 'p1';
  st.phase = 'main1';
  st.step = 'MAIN1';
  st.stack = [];
  st.manaPool = { p1: { white: 0, blue: 0, black: 0, red: 0, green: 0, colorless: 4 }, p2: { white: 0, blue: 0, black: 0, red: 0, green: 0, colorless: 0 } };
  st.zones = Object.fromEntries(players.map((id) => [id, { hand: [], handCount: 0, graveyard: id === 'p1' ? graveyard : [], graveyardCount: id === 'p1' ? graveyard.length : 0,
    library: [], libraryCount: 0, exile: [], exileCount: 0 }]));
  game.libraries = new Map([['p1', []], ['p2', []]]);
  st.battlefield = battlefield;
  st.__am25GameId = gameId;
  const emitted: Emitted = [];
  const io = {
    to: (room: string) => ({ emit: (event: string, payload: any) => emitted.push({ room, event, payload }) }),
    emit: (event: string, payload: any) => emitted.push({ event, payload }),
    sockets: { sockets: new Map() },
  } as any;
  const sockets: Record<string, Record<string, Function>> = {};
  for (const id of players) {
    const handlers: Record<string, Function> = {};
    const socket = { id, data: { playerId: id, spectator: false, gameId }, rooms: new Set<string>([gameId]),
      on: (event: string, handler: Function) => { handlers[event] = handler; },
      emit: (event: string, payload: any) => emitted.push({ event, payload }) } as any;
    io.sockets.sockets.set(id, socket);
    registerGameActions(io, socket);
    registerInteractionHandlers(io, socket);
    registerResolutionHandlers(io, socket);
    sockets[id] = handlers;
  }
  return { game, st, emitted, sockets };
}

// Answer p1's prompts (the player target is p1, "you may" is accepted) and resolve the stack.
async function settle(game: any, gameId: string, sockets: Record<string, Record<string, Function>>) {
  const answered: string[] = [];
  for (let i = 0; i < 16; i += 1) {
    const step = (ResolutionQueueManager.getQueue(gameId).steps as any[]).find((x: any) => String(x.playerId) === 'p1' && x.status !== 'completed');
    if (step) {
      const targets: any[] = Array.isArray(step.validTargets) ? step.validTargets : [];
      const options: any[] = Array.isArray(step.options) ? step.options : [];
      const pick = targets.find((t: any) => String(t.id) === 'p1') || targets[0];
      const yes = options.find((o: any) => /^(?:yes|accept|confirm)/i.test(String(o?.id ?? o))) || options[0];
      const selection = pick ? String(pick.id) : String(yes?.id ?? yes ?? '');
      answered.push(String(step.type) + ':' + selection);
      await sockets.p1.submitResolutionResponse({ gameId, stepId: String(step.id), selections: [selection] });
      await new Promise((resolve) => setTimeout(resolve, 25));
      continue;
    }
    if ((game.state.stack || []).length === 0) break;
    game.resolveTopOfStack();
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return answered;
}
const gapsAbout = (st: any, text: string) => [...(st.oracleAutomationGaps || []), ...((games.get(st.__am25GameId as any) as any)?.state?.oracleAutomationGaps || [])].filter((g: any) => String(g?.raw || g?.message || '').toLowerCase().includes(text));
const errors = (emitted: Emitted) => emitted.filter((e) => e.event === 'error').map((e) => e.payload?.code);


const SPEARGUARD = 'Haste\nWhen this creature dies, create a 1/1 black Rat creature token with "This token can\'t block."';
const CHORUS = 'Toxic 1 (Players dealt combat damage by this creature also get a poison counter.)\nWhen this creature dies, create a 1/1 colorless Phyrexian Mite artifact creature token with toxic 1 and "This token can\'t block."';

describe.each(['0', '1'])('Dies trigger creating a token with a quoted ability (IR primary=%s)', (mode) => {
  let seq = 0;
  let gameId = 'am25_dies_quoted_' + mode;
  const saved = { s: process.env.ORACLE_IR_SPELL_PRIMARY, t: process.env.ORACLE_IR_TRIGGER_PRIMARY };
  const reset = async () => { ResolutionQueueManager.removeQueue(gameId); games.delete(gameId as any); try { await deleteGame(gameId); } catch { /* fresh */ } };
  beforeAll(async () => {
    await initDb();
    initializePriorityResolutionHandler({ to: () => ({ emit() {} }), emit() {}, sockets: { sockets: new Map() } } as any);
    initializeAIResolutionHandler({ to: () => ({ emit() {} }), emit() {}, sockets: { sockets: new Map() } } as any);
  });
  afterEach(async () => {
    process.env.ORACLE_IR_SPELL_PRIMARY = saved.s;
    process.env.ORACLE_IR_TRIGGER_PRIMARY = saved.t;
    await reset();
  });
  const begin = async () => { process.env.ORACLE_IR_SPELL_PRIMARY = mode; process.env.ORACLE_IR_TRIGGER_PRIMARY = mode; seq += 1; gameId = 'am25_dies_quoted_' + mode + '_' + seq; await reset(); };

  for (const [name, oracle, typeLine] of [
    ['Harried Spearguard', SPEARGUARD, 'Creature — Human Soldier'],
    ['Crawling Chorus', CHORUS, 'Creature — Phyrexian Horror'],
  ] as const) {
    it(name + ': the dies trigger keeps the whole quoted ability and creates the token without a gap', async () => {
      await begin();
      const { game, sockets } = setup(gameId, [perm('src', name, typeLine, { oracle_text: oracle, power: '1', toughness: '1' })]);
      const live = () => ((games.get(gameId as any) as any)?.state || game.state) as any;
      expect(destroyPermanent(game, 'src', true)).toBe(true);
      const effects = (live().stack || []).map((x: any) => String(x.effect || x.description || ''));
      expect(effects.some((e: string) => /can't block\."?$/i.test(e.trim()) || /can't block\.\"/i.test(e)), JSON.stringify(effects)).toBe(true);
      await settle(game, gameId, sockets);
      const st = live();
      const gaps = (st.oracleAutomationGaps || []).filter((g: any) => g?.reasonCode === 'no_deterministic_target').map((g: any) => g.raw);
      expect(gaps).toEqual([]);
      const tokens = (st.battlefield || []).filter((p: any) => p.isToken || p.card?.isToken);
      expect(tokens.length).toBe(1);
      expect(String(tokens[0]?.card?.oracle_text || tokens[0]?.oracle_text || '').toLowerCase()).toContain("can't block");
    });
  }
});
