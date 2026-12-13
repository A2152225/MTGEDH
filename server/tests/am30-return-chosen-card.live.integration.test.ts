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
 * AM-30: move_zone binding after a choice. "exile up to one target non-Warrior creature you control, then return it
 * to the battlefield under its owner's control" (Icewind Stalwart) returns the exiled creature; "choose target
 * artifact card in your graveyard. You may sacrifice an artifact. If you do, return the chosen card to the
 * battlefield" (Daretti) returns the chosen card. Live ETB queue + socket prompts, both IR modes.
 */
type Emitted = Array<{ room?: string; event: string; payload: any }>;
import { queueSelfETBTriggersForPermanent } from '../src/state/modules/triggerEtbEntryEffects.js';
const STALWART = 'When this creature enters, exile up to one target non-Warrior creature you control, then return it to the battlefield under its owner\'s control.';
const DARETTI = 'When this creature enters, choose target artifact card in your graveyard. You may sacrifice an artifact. If you do, return the chosen card to the battlefield.';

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

describe.each(['0', '1'])('Return the chosen / exiled card (IR primary=%s)', (mode) => {
  let seq = 0;
  let gameId = 'am30_return_' + mode;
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
  const begin = async () => { process.env.ORACLE_IR_SPELL_PRIMARY = mode; process.env.ORACLE_IR_TRIGGER_PRIMARY = mode; seq += 1; gameId = 'am30_return_' + mode + '_' + seq; await reset(); };
  const liveOf = (st: any) => ((games.get(gameId as any) as any)?.state || st) as any;
  const drive = async (game: any, sockets: any, picks: string[]) => {
    const seen: string[] = [];
    for (let i = 0; i < 16; i += 1) {
      const step = (ResolutionQueueManager.getQueue(gameId).steps as any[]).find((x: any) => String(x.playerId) === 'p1' && x.status !== 'completed' && x.completed !== true);
      if (step) {
        const ids = [...(step.options || []), ...(step.validTargets || []), ...(step.validChoices || []), ...(step.cards || []), ...(step.permanents || [])].map((o: any) => String(o?.id ?? o?.value ?? o));
        seen.push(String(step.type) + ':' + ids.join(','));
        const chosen = picks.filter((p) => ids.includes(p));
        const selections = chosen.length > 0 ? chosen.slice(0, 1) : ids.includes('yes') ? ['yes'] : [ids[0]];
        await sockets.p1.submitResolutionResponse({ gameId, stepId: String(step.id), selections });
        await new Promise((resolve) => setTimeout(resolve, 25));
        continue;
      }
      if ((game.state.stack || []).length === 0) break;
      game.resolveTopOfStack();
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    return seen;
  };

  it('"exile up to one target creature you control, then return it" returns that creature', async () => {
    await begin();
    const { game, st, sockets, emitted } = setup(gameId, [
      perm('stalwart', 'Test Stalwart', 'Creature — Tiefling Warrior', { oracle_text: STALWART, power: '3', toughness: '3' }),
      perm('bear', 'Test Bear', 'Creature — Bear', { power: '2', toughness: '2' }),
    ]);
    queueSelfETBTriggersForPermanent(game, st.battlefield[0], 'p1');
    const seen = await drive(game, sockets, ['bear']);
    const live = liveOf(st);
    const debug = 'seen=' + JSON.stringify(seen) + ' errs=' + JSON.stringify(errors(emitted)) + ' gaps=' + JSON.stringify(gapsAbout(st, '').map((g: any) => g.reasonCode + ':' + g.raw)) + ' bf=' + JSON.stringify(live.battlefield.map((p: any) => [p.id, p.card?.name])) + ' exile=' + JSON.stringify((live.zones?.p1?.exile || []).map((c: any) => c.name));
    expect(gapsAbout(st, '').map((g: any) => g.reasonCode + ':' + g.raw), debug).toEqual([]);
    expect(live.battlefield.some((p: any) => p.card?.name === 'Test Bear'), debug).toBe(true);
    expect((live.zones?.p1?.exile || []).some((c: any) => c.name === 'Test Bear'), debug).toBe(false);
  });

  it('"choose target artifact card in your graveyard ... If you do, return the chosen card" returns it', async () => {
    await begin();
    const relic = { id: 'relic_card', name: 'Test Relic', type_line: 'Artifact', owner: 'p1', zone: 'graveyard', oracle_text: '' };
    const { game, st, sockets, emitted } = setup(gameId, [
      perm('daretti', 'Test Daretti', 'Creature — Goblin Artificer', { oracle_text: DARETTI, power: '2', toughness: '2' }),
      perm('trinket', 'Test Trinket', 'Artifact', { oracle_text: '' }),
    ], [relic]);
    queueSelfETBTriggersForPermanent(game, st.battlefield[0], 'p1');
    const seen = await drive(game, sockets, ['relic_card', 'trinket']);
    const live = liveOf(st);
    const debug = 'seen=' + JSON.stringify(seen) + ' errs=' + JSON.stringify(errors(emitted)) + ' gaps=' + JSON.stringify(gapsAbout(st, '').map((g: any) => g.reasonCode + ':' + g.raw)) + ' bf=' + JSON.stringify(live.battlefield.map((p: any) => [p.id, p.card?.name])) + ' gy=' + JSON.stringify((live.zones?.p1?.graveyard || []).map((c: any) => c.name));
    expect(gapsAbout(st, '').map((g: any) => g.reasonCode + ':' + g.raw), debug).toEqual([]);
    expect(live.battlefield.some((p: any) => p.card?.name === 'Test Relic'), debug).toBe(true);
    expect(live.battlefield.some((p: any) => p.id === 'trinket'), debug).toBe(false);
  });

  it('"exile up to one target ..." with no target chosen leaves the entering creature alone', async () => {
    await begin();
    const { game, st, sockets, emitted } = setup(gameId, [
      perm('stalwart', 'Test Stalwart', 'Creature — Tiefling Warrior', { oracle_text: STALWART, power: '3', toughness: '3' }),
      perm('bear', 'Test Bear', 'Creature — Bear', { power: '2', toughness: '2' }),
    ]);
    queueSelfETBTriggersForPermanent(game, st.battlefield[0], 'p1');
    for (let i = 0; i < 8; i += 1) {
      const step = (ResolutionQueueManager.getQueue(gameId).steps as any[]).find((x: any) => String(x.playerId) === 'p1' && x.status !== 'completed' && x.completed !== true);
      if (step) {
        await sockets.p1.submitResolutionResponse({ gameId, stepId: String(step.id), selections: [] });
        await new Promise((resolve) => setTimeout(resolve, 25));
        continue;
      }
      if ((game.state.stack || []).length === 0) break;
      game.resolveTopOfStack();
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    const live = liveOf(st);
    const debug = 'errs=' + JSON.stringify(errors(emitted)) + ' bf=' + JSON.stringify(live.battlefield.map((p: any) => [p.id, p.card?.name])) + ' exile=' + JSON.stringify((live.zones?.p1?.exile || []).map((c: any) => c.name));
    expect(live.battlefield.some((p: any) => p.id === 'stalwart'), debug).toBe(true);
    expect(live.battlefield.some((p: any) => p.id === 'bear'), debug).toBe(true);
    expect((live.zones?.p1?.exile || []).length, debug).toBe(0);
  });
});
