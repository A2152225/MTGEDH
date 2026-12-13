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
 * AM-25: compound add_counter clauses the clause parser kept as one target ("put two +1/+1 counters on each
 * creature you control and a loyalty counter on each other planeswalker you control", "put a charge counter on
 * this artifact or remove one from it") put every counter, or offer the add/remove choice, instead of recording
 * a no-deterministic-target gap. Live socket activation and stack resolution, both IR modes.
 */
type Emitted = Array<{ room?: string; event: string; payload: any }>;
const SPLIT = '−9: Put five +1/+1 counters on each creature you control and five loyalty counters on each other planeswalker you control.';
const MOLE = '{0}: Put a +1/+1 counter on this creature and a +1/+1 counter on up to one target commander creature you control.';
const CHOKER = '{0}: Put a charge counter on this artifact or remove one from it.';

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

describe.each(['0', '1'])('Compound add_counter clauses (IR primary=%s)', (mode) => {
  let seq = 0;
  let gameId = 'am25_compound_counter_' + mode;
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
  const begin = async () => { process.env.ORACLE_IR_SPELL_PRIMARY = mode; process.env.ORACLE_IR_TRIGGER_PRIMARY = mode; seq += 1; gameId = 'am25_compound_counter_' + mode + '_' + seq; await reset(); };

  it('planeswalker "−9: ... on each creature you control and five loyalty counters on each other planeswalker you control" puts both kinds of counters', async () => {
    await begin();
    const { game, st, emitted, sockets } = setup(gameId, [
      perm('leader', 'Test Leader', 'Legendary Planeswalker — Test', { oracle_text: SPLIT, loyalty: '10' }, { loyalty: 10 }),
      perm('mate', 'Test Mate', 'Creature — Human', { oracle_text: '', power: '2', toughness: '2' }),
      perm('ally', 'Test Ally', 'Creature — Elf', { oracle_text: '', power: '1', toughness: '1' }),
      perm('walker', 'Test Walker', 'Legendary Planeswalker — Test', { oracle_text: '', loyalty: '3' }, { loyalty: 3 }),
      { ...perm('foe', 'Test Foe', 'Creature — Orc', { oracle_text: '', power: '1', toughness: '1' }), controller: 'p2', owner: 'p2' },
    ]);
    await sockets.p1.activateBattlefieldAbility({ gameId, permanentId: 'leader', abilityId: 'leader_card-ability-0' });
    expect(errors(emitted)).toEqual([]);
    await settle(game, gameId, sockets);
    const live = ((games.get(gameId as any) as any)?.state || st) as any;
    const byId = (id: string) => live.battlefield.find((p: any) => p.id === id);
    expect(Number(byId('mate')?.counters?.['+1/+1'] || 0)).toBe(5);
    expect(Number(byId('ally')?.counters?.['+1/+1'] || 0)).toBe(5);
    expect(Number(byId('foe')?.counters?.['+1/+1'] || 0)).toBe(0);
    expect(Number(byId('walker')?.counters?.loyalty || 0)).toBe(8);
    expect(gapsAbout(st, 'counter').map((g: any) => g.reasonCode + ':' + g.raw)).toEqual([]);
  });

  it('"... and a +1/+1 counter on up to one target commander creature you control" with no commander still grows the source', async () => {
    await begin();
    const { game, st, emitted, sockets } = setup(gameId, [perm('mole', 'Test Mole', 'Creature — Mole', { oracle_text: MOLE, power: '1', toughness: '1' })]);
    await sockets.p1.activateBattlefieldAbility({ gameId, permanentId: 'mole', abilityId: 'mole_card-ability-0' });
    expect(errors(emitted)).toEqual([]);
    await settle(game, gameId, sockets);
    const live = ((games.get(gameId as any) as any)?.state || st) as any;
    expect(Number(live.battlefield[0]?.counters?.['+1/+1'] || 0)).toBe(1);
    expect(gapsAbout(st, 'counter').map((g: any) => g.reasonCode + ':' + g.raw)).toEqual([]);
  });

  it.each([
    ['remove', /remove/i, 1],
    ['add', /^put/i, 3],
  ])('"put a charge counter on this artifact or remove one from it": choosing %s', async (_label, prefer, expected) => {
    await begin();
    const { game, st, emitted, sockets } = setup(gameId, [perm('choker', 'Test Choker', 'Artifact', { oracle_text: CHOKER }, { charge: 2 })]);
    await sockets.p1.activateBattlefieldAbility({ gameId, permanentId: 'choker', abilityId: 'choker_card-ability-0' });
    expect(errors(emitted)).toEqual([]);
    const answered = await settle(game, gameId, sockets, prefer as RegExp);
    const live = ((games.get(gameId as any) as any)?.state || st) as any;
    expect(Number(live.battlefield[0]?.counters?.charge || 0), 'answered=' + JSON.stringify(answered) + ' gaps=' + JSON.stringify(gapsAbout(st, '').map((g: any) => g.reasonCode + ':' + g.raw))).toBe(expected);
    expect(gapsAbout(st, 'counter').map((g: any) => g.reasonCode + ':' + g.raw)).toEqual([]);
  });
});
