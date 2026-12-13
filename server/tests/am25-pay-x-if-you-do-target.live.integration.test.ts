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
 * AM-25 r2: "When this creature enters, you may pay {X}. If you do, target creature gets +X/+0 until end of turn."
 * (Squealing Devil). The target is chosen as the trigger goes on the stack (CR 603.3d), X is paid on resolution,
 * and the chosen creature gets +X/+0 with no no-deterministic-target gap. Live ETB queue + socket prompts, both IR modes.
 */
type Emitted = Array<{ room?: string; event: string; payload: any }>;
import { queueSelfETBTriggersForPermanent } from '../src/state/modules/triggerEtbEntryEffects.js';
const DEVIL = 'Fear\nWhen this creature enters, you may pay {X}. If you do, target creature gets +X/+0 until end of turn.';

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

describe.each(['0', '1'])('Pay X, if you do target creature gets +X/+0 (IR primary=%s)', (mode) => {
  let seq = 0;
  let gameId = 'am25_pay_x_if_you_do_' + mode;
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
  const begin = async () => { process.env.ORACLE_IR_SPELL_PRIMARY = mode; process.env.ORACLE_IR_TRIGGER_PRIMARY = mode; seq += 1; gameId = 'am25_pay_x_if_you_do_' + mode + '_' + seq; await reset(); };
  const liveOf = (st: any) => ((games.get(gameId as any) as any)?.state || st) as any;

  it('ETB: pay X=2, the targeted creature gets +2/+0', async () => {
    await begin();
    const { game, st, sockets, emitted } = setup(gameId, [
      perm('devil', 'Test Devil', 'Creature — Devil', { oracle_text: DEVIL, power: '2', toughness: '3' }),
      perm('bear', 'Test Bear', 'Creature — Bear', { oracle_text: '', power: '2', toughness: '2' }),
    ]);
    st.manaPool.p1.colorless = 2;
    queueSelfETBTriggersForPermanent(game, st.battlefield[0], 'p1');
    const seen: string[] = [];
    for (let i = 0; i < 14; i += 1) {
      const step = (ResolutionQueueManager.getQueue(gameId).steps as any[]).find((x: any) => String(x.playerId) === 'p1' && x.status !== 'completed' && x.completed !== true);
      if (step) {
        const ids = [...(step.options || []), ...(step.validTargets || []), ...(step.validChoices || [])].map((o: any) => String(o?.id ?? o?.value ?? o));
        seen.push(String(step.type) + ':' + ids.join(',') + (step.id ? '#' + String(step.id).slice(-4) : ''));
        let selections: any = [ids[0]];
        if (ids.includes('bear')) selections = ['bear'];
        else if (ids.includes('pay_2')) selections = ['pay_2'];
        else if (ids.includes('yes')) selections = ['yes'];
        else if (String(step.type) === 'x_value_selection') selections = 2;
        await sockets.p1.submitResolutionResponse({ gameId, stepId: String(step.id), selections });
        await new Promise((resolve) => setTimeout(resolve, 25));
        continue;
      }
      if ((game.state.stack || []).length === 0) break;
      game.resolveTopOfStack();
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    const live = liveOf(st);
    const bear = live.battlefield.find((p: any) => p.id === 'bear');
    const debug = 'errs=' + JSON.stringify(emitted.filter((e) => e.event === 'error').map((e) => e.payload).slice(0, 2)) + ' seen=' + JSON.stringify(seen.slice(0, 3)) + ' gaps=' + JSON.stringify(gapsAbout(st, '').map((g: any) => g.reasonCode + ':' + g.raw)) + ' bear=' + JSON.stringify({ m: bear?.modifiers, pb: bear?.powerBonus, tp: bear?.tempPowerBonus });
    expect(gapsAbout(st, 'gets +x').map((g: any) => g.reasonCode + ':' + g.raw), debug).toEqual([]);
    expect(Number(live.manaPool?.p1?.colorless ?? -1), debug).toBe(0);
    expect(JSON.stringify(bear?.modifiers || []), debug).toMatch(/"power":2\b/);
  });

  it('ETB: a target inside a granted quoted ability is not this trigger\'s target (Thief of Existence)', async () => {
    await begin();
    const THIEF = 'When this creature enters, exile up to one target noncreature, nonland permanent an opponent controls with mana value 4 or less. If you do, this creature gains "When this creature leaves the battlefield, target opponent draws a card."';
    const { game, st, sockets, emitted } = setup(gameId, [
      perm('thief', 'Test Thief', 'Creature — Eldrazi', { oracle_text: THIEF, power: '4', toughness: '4' }),
      { ...perm('trinket', 'Test Trinket', 'Artifact', { oracle_text: '', mana_cost: '{1}', cmc: 1 }), controller: 'p2', owner: 'p2' },
    ]);
    queueSelfETBTriggersForPermanent(game, st.battlefield[0], 'p1');
    const queued = JSON.stringify((liveOf(st).stack || []).map((s: any) => ({ d: String(s.description || ''), e: String(s.effect || ''), t: s.targetType, c: s.targetConstraint, r: s.requiresTarget, k: Object.keys(s).join(' ') })));
    const seen: string[] = [];
    for (let i = 0; i < 14; i += 1) {
      const step = (ResolutionQueueManager.getQueue(gameId).steps as any[]).find((x: any) => String(x.playerId) === 'p1' && x.status !== 'completed' && x.completed !== true);
      if (step) {
        const ids = [...(step.options || []), ...(step.validTargets || []), ...(step.validChoices || [])].map((o: any) => String(o?.id ?? o?.value ?? o));
        seen.push(String(step.type) + ':' + ids.join(','));
        const selections = ids.includes('trinket') ? ['trinket'] : ids.includes('yes') ? ['yes'] : [ids[0]];
        await sockets.p1.submitResolutionResponse({ gameId, stepId: String(step.id), selections });
        await new Promise((resolve) => setTimeout(resolve, 25));
        continue;
      }
      if ((game.state.stack || []).length === 0) break;
      game.resolveTopOfStack();
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    const live = liveOf(st);
    const debug = 'queued=' + queued + ' errs=' + JSON.stringify(errors(emitted)) + ' seen=' + JSON.stringify(seen.slice(0, 4)) + ' gaps=' + JSON.stringify(gapsAbout(st, '').map((g: any) => g.reasonCode + ':' + g.raw));
    expect(seen.some((s) => /trinket/.test(s)), debug).toBe(true);
    expect(seen.some((s) => /^target_selection:(?:[^,]*,)*p2(?:,|$)/.test(s)), debug).toBe(false);
    expect(live.battlefield.some((p: any) => p.id === 'trinket'), debug).toBe(false);
    expect((live.zones?.p2?.exile || []).some((c: any) => /trinket/.test(String(c?.id || ''))), debug).toBe(true);
  });
});
