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
 * AM-25 r2: pronoun bindings after targets. "Sacrifice it at the beginning of the next end step" after
 * "target creature you control gains trample and gets +X/+0" (Fatal Frenzy) schedules the sacrifice of that
 * creature; "Each of them gets +1/+1" after "Untap two target creatures" (Hope and Glory) pumps both targets.
 * Live socket activation and stack resolution, both IR modes.
 */
type Emitted = Array<{ room?: string; event: string; payload: any }>;
const FRENZY = '{0}: Until end of turn, target creature you control gains trample and gets +X/+0, where X is its power. Sacrifice it at the beginning of the next end step.';
const GLORY = '{0}: Untap two target creatures. Each of them gets +1/+1 until end of turn.';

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

describe.each(['0', '1'])('Pronoun bindings after targets (IR primary=%s)', (mode) => {
  let seq = 0;
  let gameId = 'am25_bind_' + mode;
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
  const begin = async () => { process.env.ORACLE_IR_SPELL_PRIMARY = mode; process.env.ORACLE_IR_TRIGGER_PRIMARY = mode; seq += 1; gameId = 'am25_bind_' + mode + '_' + seq; await reset(); };
  const run = async (battlefield: any[], sourceId: string, picks: string[]) => {
    const { game, st, emitted, sockets } = setup(gameId, battlefield);
    await sockets.p1.activateBattlefieldAbility({ gameId, permanentId: sourceId, abilityId: sourceId + '_card-ability-0' });
    const seen: string[] = [];
    for (let i = 0; i < 16; i += 1) {
      const step = (ResolutionQueueManager.getQueue(gameId).steps as any[]).find((x: any) => String(x.playerId) === 'p1' && x.status !== 'completed' && x.completed !== true);
      if (step) {
        const ids = [...(step.options || []), ...(step.validTargets || []), ...(step.validChoices || [])].map((o: any) => String(o?.id ?? o?.value ?? o));
        seen.push(String(step.type) + ':' + ids.join(','));
        const chosen = picks.filter((p) => ids.includes(p));
        const selections = String(step.type) === 'tap_untap_target' ? { targetIds: picks, action: 'untap' } : chosen.length > 0 ? chosen.slice(0, Math.max(1, Number(step.maxTargets || step.maxSelections || chosen.length))) : ids.includes('yes') ? ['yes'] : [ids[0]];
        await sockets.p1.submitResolutionResponse({ gameId, stepId: String(step.id), selections });
        await new Promise((resolve) => setTimeout(resolve, 25));
        continue;
      }
      if ((game.state.stack || []).length === 0) break;
      game.resolveTopOfStack();
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    const live = ((games.get(gameId as any) as any)?.state || st) as any;
    const gaps = gapsAbout(st, '').map((g: any) => g.reasonCode + ':' + g.raw);
    const debug = 'errs=' + JSON.stringify(errors(emitted)) + ' seen=' + JSON.stringify(seen.slice(0, 4)) + ' gaps=' + JSON.stringify(gaps);
    return { live, gaps, debug };
  };
  const pumpOf = (live: any, id: string) => JSON.stringify(live.battlefield.find((p: any) => p.id === id)?.modifiers || []);

  it('"Sacrifice it at the beginning of the next end step" after a target creature schedules that creature\'s sacrifice', async () => {
    await begin();
    const { live, gaps, debug } = await run([
      perm('frenzy', 'Test Frenzy', 'Artifact', { oracle_text: FRENZY }),
      perm('bear', 'Test Bear', 'Creature — Bear', { power: '2', toughness: '2' }),
    ], 'frenzy', ['bear']);
    expect(gaps.filter((g: string) => /no_deterministic_target/.test(g)), debug).toEqual([]);
    expect(pumpOf(live, 'bear'), debug).toMatch(/"power":2\b/);
    expect(JSON.stringify(live.delayedTriggerRegistry || {}), debug + ' reg=' + JSON.stringify(live.delayedTriggerRegistry || {}).slice(0, 900)).toMatch(/bear/);
  });

  it('"Each of them gets +1/+1" after "Untap two target creatures" pumps both targets', async () => {
    await begin();
    const { live, gaps, debug } = await run([
      perm('glory', 'Test Glory', 'Artifact', { oracle_text: GLORY }),
      { ...perm('bear', 'Test Bear', 'Creature — Bear', { power: '2', toughness: '2' }), tapped: true },
      { ...perm('elf', 'Test Elf', 'Creature — Elf', { power: '1', toughness: '1' }), tapped: true },
    ], 'glory', ['bear', 'elf']);
    expect(gaps.filter((g: string) => /no_deterministic_target/.test(g)), debug).toEqual([]);
    expect([pumpOf(live, 'bear'), pumpOf(live, 'elf')], debug).toEqual([expect.stringMatching(/"power":1\b/), expect.stringMatching(/"power":1\b/)]);
    expect(live.battlefield.filter((p: any) => ['bear', 'elf'].includes(p.id) && !p.tapped).length, debug).toBe(2);
  });
});
