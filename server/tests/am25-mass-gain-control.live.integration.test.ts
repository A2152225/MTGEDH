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
 * AM-25: mass gain-control ("gain control of all artifacts your opponents control", "each noncommander creature
 * with mana value 3 or less", "untap all creatures and gain control of them") changes control of every matching
 * permanent instead of recording a no-deterministic-target gap. Live socket activation and stack resolution,
 * both IR modes.
 */
type Emitted = Array<{ room?: string; event: string; payload: any }>;
const TAKEOVER = '{0}: Gain control of all artifacts your opponents control until end of turn. Untap them.';
const SUBJUGATE = '{0}: Gain control of each noncommander creature with mana value 3 or less.';
const INSURRECTION = '{0}: Untap all creatures and gain control of them until end of turn.';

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

describe.each(['0', '1'])('Mass gain control (IR primary=%s)', (mode) => {
  let seq = 0;
  let gameId = 'am25_mass_control_' + mode;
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
  const begin = async () => { process.env.ORACLE_IR_SPELL_PRIMARY = mode; process.env.ORACLE_IR_TRIGGER_PRIMARY = mode; seq += 1; gameId = 'am25_mass_control_' + mode + '_' + seq; await reset(); };
  const run = async (battlefield: any[], sourceId: string) => {
    const { game, st, emitted, sockets } = setup(gameId, battlefield);
    await sockets.p1.activateBattlefieldAbility({ gameId, permanentId: sourceId, abilityId: sourceId + '_card-ability-0' });
    expect(errors(emitted)).toEqual([]);
    await settle(game, gameId, sockets);
    const live = ((games.get(gameId as any) as any)?.state || st) as any;
    const controllerOf = (id: string) => String(live.battlefield.find((p: any) => p.id === id)?.controller || '');
    const tappedOf = (id: string) => Boolean(live.battlefield.find((p: any) => p.id === id)?.tapped);
    return { st, controllerOf, tappedOf };
  };

  it('"gain control of all artifacts your opponents control until end of turn. Untap them."', async () => {
    await begin();
    const { st, controllerOf, tappedOf } = await run([
      perm('takeover', 'Test Takeover', 'Enchantment', { oracle_text: TAKEOVER }),
      opp('relic', 'Test Relic', 'Artifact', { cmc: 2 }, true),
      opp('golem', 'Test Golem', 'Artifact Creature — Golem', { cmc: 4, power: '3', toughness: '3' }, true),
      opp('bear', 'Test Bear', 'Creature — Bear', { cmc: 2, power: '2', toughness: '2' }),
    ], 'takeover');
    expect([controllerOf('relic'), controllerOf('golem'), controllerOf('bear')]).toEqual(['p1', 'p1', 'p2']);
    expect([tappedOf('relic'), tappedOf('golem')]).toEqual([false, false]);
    expect(gapsAbout(st, 'gain control').map((g: any) => g.reasonCode + ':' + g.raw)).toEqual([]);
  });

  it('"gain control of each noncommander creature with mana value 3 or less"', async () => {
    await begin();
    const { st, controllerOf } = await run([
      perm('subjugate', 'Test Subjugator', 'Enchantment', { oracle_text: SUBJUGATE }),
      opp('small', 'Test Small', 'Creature — Elf', { cmc: 2, mana_cost: '{1}{G}', power: '2', toughness: '2' }),
      opp('big', 'Test Big', 'Creature — Giant', { cmc: 5, mana_cost: '{4}{R}', power: '5', toughness: '5' }),
      opp('relic', 'Test Relic', 'Artifact', { cmc: 1, mana_cost: '{1}' }),
    ], 'subjugate');
    expect([controllerOf('small'), controllerOf('big'), controllerOf('relic')]).toEqual(['p1', 'p2', 'p2']);
    expect(gapsAbout(st, 'gain control').map((g: any) => g.reasonCode + ':' + g.raw)).toEqual([]);
  });

  it('"untap all creatures and gain control of them until end of turn"', async () => {
    await begin();
    const { st, controllerOf, tappedOf } = await run([
      perm('insurrection', 'Test Insurrection', 'Enchantment', { oracle_text: INSURRECTION }),
      opp('bear', 'Test Bear', 'Creature — Bear', { cmc: 2, power: '2', toughness: '2' }, true),
      opp('relic', 'Test Relic', 'Artifact', { cmc: 1 }),
    ], 'insurrection');
    expect([controllerOf('bear'), controllerOf('relic')]).toEqual(['p1', 'p2']);
    expect(tappedOf('bear')).toBe(false);
    expect(gapsAbout(st, 'gain control').map((g: any) => g.reasonCode + ':' + g.raw)).toEqual([]);
  });
});
