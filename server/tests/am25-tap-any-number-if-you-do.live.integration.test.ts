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
 * AM-25 r2 (G6): "You may tap any number of untapped Vampire creatures you control. If you do, put a +1/+1
 * counter on each of those Vampires." (Urge to Feed): tapping none is not "doing it", so the follow-up is a
 * no-op with no gap; tapping two puts a counter on each of those two. Live activation, both IR modes.
 */
type Emitted = Array<{ room?: string; event: string; payload: any }>;
const URGE = '{0}: You may tap any number of untapped Vampire creatures you control. If you do, put a +1/+1 counter on each of those Vampires.';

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

describe.each(['0', '1'])('Tap any number, if you do, each of those (IR primary=%s)', (mode) => {
  let seq = 0;
  let gameId = 'am25_urge_' + mode;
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
  const begin = async () => { process.env.ORACLE_IR_SPELL_PRIMARY = mode; process.env.ORACLE_IR_TRIGGER_PRIMARY = mode; seq += 1; gameId = 'am25_urge_' + mode + '_' + seq; await reset(); };
  const run = async (battlefield: any[], pick: (ids: string[]) => any, tapIds: string[] = []) => {
    const { game, st, emitted, sockets } = setup(gameId, battlefield);
    await sockets.p1.activateBattlefieldAbility({ gameId, permanentId: 'urge', abilityId: 'urge_card-ability-0' });
    const seen: string[] = [];
    for (let i = 0; i < 16; i += 1) {
      const step = (ResolutionQueueManager.getQueue(gameId).steps as any[]).find((x: any) => String(x.playerId) === 'p1' && x.status !== 'completed' && x.completed !== true);
      if (step) {
        const ids = [...(step.options || []), ...(step.validTargets || []), ...(step.validChoices || []), ...(step.permanents || [])].map((o: any) => String(o?.id ?? o?.value ?? o));
        seen.push(String(step.type) + ':' + ids.join(','));
        const selections = String(step.type) === 'tap_untap_target' ? { targetIds: tapIds, action: 'tap' } : pick(ids);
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
    const debug = 'errs=' + JSON.stringify(errors(emitted)) + ' seen=' + JSON.stringify(seen.slice(0, 4)) + ' gaps=' + JSON.stringify(gaps) + ' bf=' + JSON.stringify(live.battlefield.map((p: any) => [p.id, p.tapped, p.counters]));
    return { live, gaps, debug };
  };
  const vamp = (id: string) => perm(id, 'Test Vampire ' + id, 'Creature — Vampire', { power: '2', toughness: '2' });

  it('with no Vampires to tap, the follow-up is a no-op with no gap', async () => {
    await begin();
    const { live, gaps, debug } = await run([perm('urge', 'Test Urge', 'Artifact', { oracle_text: URGE }), perm('bear', 'Test Bear', 'Creature — Bear', { power: '2', toughness: '2' })], () => []);
    expect(gaps.filter((g: string) => /no_deterministic_target/.test(g)), debug).toEqual([]);
    expect(Number(live.battlefield.find((p: any) => p.id === 'bear')?.counters?.['+1/+1'] || 0), debug).toBe(0);
  });

  it('tapping two Vampires puts a +1/+1 counter on each of those two only', async () => {
    await begin();
    const { live, gaps, debug } = await run([perm('urge', 'Test Urge', 'Artifact', { oracle_text: URGE }), vamp('v1'), vamp('v2'), vamp('v3')], (ids) => ids.includes('v1') ? ['v1', 'v2'] : ids.includes('yes') ? ['yes'] : [ids[0]], ['v1', 'v2']);
    expect(gaps.filter((g: string) => /no_deterministic_target/.test(g)), debug).toEqual([]);
    const c = (id: string) => Number(live.battlefield.find((p: any) => p.id === id)?.counters?.['+1/+1'] || 0);
    expect([c('v1'), c('v2'), c('v3')], debug).toEqual([1, 1, 0]);
  });
});
