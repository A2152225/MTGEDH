import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createGameIfNotExists, deleteGame, getEvents, initDb } from '../src/db/index.js';
import { registerGameActions } from '../src/socket/game-actions.js';
import { registerInteractionHandlers } from '../src/socket/interaction.js';
import { initializeAIResolutionHandler, initializePriorityResolutionHandler, registerResolutionHandlers } from '../src/socket/resolution.js';
import { ensureGame } from '../src/socket/util.js';
import { games } from '../src/socket/socket.js';
import { ResolutionQueueManager, ResolutionStepType } from '../src/state/resolution/index.js';
import { createInitialGameState } from '../src/state/gameState.js';

/**
 * AM-25 r2: "This creature endures N" (Krumar Initiate wording) offers the endure choice (CR 701.63a): N +1/+1
 * counters on it, or an N/N white Spirit token, with no gap. Live socket activation, both IR modes.
 */
type Emitted = Array<{ room?: string; event: string; payload: any }>;
const ENDURE = '{T}: This creature endures 2. (Put two +1/+1 counters on it or create a 2/2 white Spirit creature token.)';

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

// Answer p1's prompts (a preferred option when given, else "yes"/first) and resolve the stack.
async function settle(game: any, gameId: string, sockets: Record<string, Record<string, Function>>, prefer?: RegExp) {
  const answered: string[] = [];
  for (let i = 0; i < 16; i += 1) {
    const step = (ResolutionQueueManager.getQueue(gameId).steps as any[]).find((x: any) => String(x.playerId) === 'p1' && x.status !== 'completed');
    if (step) {
      const targets: any[] = Array.isArray(step.validTargets) ? step.validTargets : [];
      const options: any[] = Array.isArray(step.options) ? step.options : Array.isArray(step.modes) ? step.modes : [];
      const pick = targets.find((t: any) => String(t.id) === 'p1') || targets[0];
      const preferred = prefer ? options.find((o: any) => prefer.test(String(o?.label ?? '') + ' ' + String(o?.id ?? o))) : undefined;
      const yes = preferred || options.find((o: any) => /^(?:yes|accept|confirm)/i.test(String(o?.id ?? o))) || options[0];
      const selection = pick ? String(pick.id) : String(yes?.id ?? yes ?? '');
      answered.push(String(step.type) + ':' + selection);
      const isMode = String(step.type) === 'mode_selection';
      await sockets.p1.submitResolutionResponse({ gameId, stepId: String(step.id), selections: isMode ? [{ id: selection, label: String(yes?.label ?? selection) }] : [selection] });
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

const opp = (id: string, name: string, typeLine: string, extra: Record<string, any> = {}, tapped = false) =>
  ({ ...perm(id, name, typeLine, extra), controller: 'p2', owner: 'p2', tapped });

describe.each(['0', '1'])('Self endure N (IR primary=%s)', (mode) => {
  let seq = 0;
  let gameId = 'am25_endure_' + mode;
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
  const begin = async () => { process.env.ORACLE_IR_SPELL_PRIMARY = mode; process.env.ORACLE_IR_TRIGGER_PRIMARY = mode; seq += 1; gameId = 'am25_endure_' + mode + '_' + seq; await reset(); };
  const run = async (prefer: RegExp) => {
    const { game, st, emitted, sockets } = setup(gameId, [perm('initiate', 'Test Initiate', 'Creature — Human Cleric', { oracle_text: ENDURE, power: '1', toughness: '1' })]);
    await sockets.p1.activateBattlefieldAbility({ gameId, permanentId: 'initiate', abilityId: 'initiate_card-ability-0' });
    const answered = await settle(game, gameId, sockets, prefer);
    const live = ((games.get(gameId as any) as any)?.state || st) as any;
    const gaps = gapsAbout(st, '').map((g: any) => g.reasonCode + ':' + g.raw);
    const debug = 'answered=' + JSON.stringify(answered) + ' errs=' + JSON.stringify(errors(emitted)) + ' gaps=' + JSON.stringify(gaps) + ' bf=' + JSON.stringify(live.battlefield.map((p: any) => [p.id, p.card?.name, p.counters]));
    return { live, gaps, answered, debug };
  };

  it('choosing counters puts two +1/+1 counters on it', async () => {
    await begin();
    const { live, gaps, answered, debug } = await run(/counter/i);
    expect(gaps, debug).toEqual([]);
    expect(answered.some((a: string) => /^mode_selection|^option_choice/.test(a)), debug).toBe(true);
    expect(Number(live.battlefield.find((p: any) => p.id === 'initiate')?.counters?.['+1/+1'] || 0), debug).toBe(2);
  });

  it('choosing the token creates a 2/2 white Spirit', async () => {
    await begin();
    const { live, gaps, debug } = await run(/spirit|token/i);
    expect(gaps, debug).toEqual([]);
    const spirit = live.battlefield.find((p: any) => p.id !== 'initiate' && /spirit/i.test(String(p.card?.type_line || '') + ' ' + String(p.card?.name || '')));
    expect(spirit ? [String(spirit.card?.power ?? spirit.basePower), String(spirit.card?.toughness ?? spirit.baseToughness)] : null, debug).toEqual(['2', '2']);
    expect(Number(live.battlefield.find((p: any) => p.id === 'initiate')?.counters?.['+1/+1'] || 0), debug).toBe(0);
  });
});
