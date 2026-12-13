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
 * AM-25: a counter for "this enchantment" from a trigger whose source already left the battlefield
 * (Quest for Ancient Secrets sees itself go to the graveyard, then its ability shuffles it away) does
 * nothing (CR 400.7) instead of recording a no-deterministic-target gap. A source still on the battlefield
 * keeps getting its counter. Live socket activation and stack resolution, both IR modes.
 */
type Emitted = Array<{ room?: string; event: string; payload: any }>;
const QUEST = 'Whenever a card is put into your graveyard from anywhere, you may put a quest counter on this enchantment.\nRemove five quest counters from this enchantment and sacrifice it: Target player shuffles their graveyard into their library.';
const GROWER = '{1}: Put a +1/+1 counter on this creature.';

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

describe.each(['0', '1'])('Counters on a source that left the battlefield (IR primary=%s)', (mode) => {
  let seq = 0;
  let gameId = 'am25_self_counter_left_' + mode;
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
  const begin = async () => { process.env.ORACLE_IR_SPELL_PRIMARY = mode; process.env.ORACLE_IR_TRIGGER_PRIMARY = mode; seq += 1; gameId = 'am25_self_counter_left_' + mode + '_' + seq; await reset(); };

  it('Quest for Ancient Secrets: its own quest-counter trigger after it was sacrificed and shuffled away records no gap', async () => {
    await begin();
    const graveyard = [{ id: 'g1', name: 'Forest', type_line: 'Basic Land — Forest', zone: 'graveyard' }, { id: 'g2', name: 'Shock', type_line: 'Instant', zone: 'graveyard' }];
    const { game, st, emitted, sockets } = setup(gameId, [
      perm('quest', 'Quest for Ancient Secrets', 'Enchantment', { oracle_text: QUEST, mana_cost: '{U}', cmc: 1 }, { quest: 5 }),
      perm('ward', 'Test Ward', 'Enchantment', { oracle_text: '' }),
      { ...perm('opp_ench', 'Opposing Ward', 'Enchantment', { oracle_text: '' }), controller: 'p2', owner: 'p2' },
    ], graveyard);
    await sockets.p1.activateBattlefieldAbility({ gameId, permanentId: 'quest', abilityId: 'quest_card-ability-1' });
    expect(errors(emitted)).toEqual([]);
    const answered = await settle(game, gameId, sockets);
    expect(st.battlefield.map((p: any) => p.id)).toEqual(['ward', 'opp_ench']);
    expect(st.battlefield.every((p: any) => !Number(p.counters?.quest || 0))).toBe(true);
    expect((st.zones.p1.library as any[]).map((c: any) => c.name)).toContain('Quest for Ancient Secrets');
    expect(gapsAbout(st, 'quest counter').map((g: any) => g.reasonCode + ':' + g.raw), 'answered=' + JSON.stringify(answered)).toEqual([]);
  });

  it('a source still on the battlefield keeps getting its own counter', async () => {
    await begin();
    const { game, st, emitted, sockets } = setup(gameId, [perm('grower', 'Test Grower', 'Creature — Ooze', { oracle_text: GROWER, power: '1', toughness: '1' })]);
    await sockets.p1.activateBattlefieldAbility({ gameId, permanentId: 'grower', abilityId: 'grower_card-ability-0' });
    expect(errors(emitted)).toEqual([]);
    await settle(game, gameId, sockets);
    expect(Number(st.battlefield[0]?.counters?.['+1/+1'] || 0)).toBe(1);
    expect(gapsAbout(st, 'counter').length, JSON.stringify(gapsAbout(st, 'counter').map((g: any) => g.reasonCode + ':' + g.raw + ':' + g.sourceId))).toBe(0);
  });
});
