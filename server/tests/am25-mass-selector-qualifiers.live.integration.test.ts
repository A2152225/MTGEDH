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
 * AM-25: mass selectors with qualifiers the shared resolver did not read ("each 1/1 creature you control",
 * "attacking Spirits", "each Saga you control", "entered the battlefield under your control this turn",
 * comma lists of creature types) resolve to the matching permanents instead of a no-deterministic-target gap.
 * Live socket activation and stack resolution, both IR modes.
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


const DIAMOND = 'Flying\n{1}{S}: Snow creatures you control get +1/+1 until end of turn.';
const PENDELHAVEN = '{T}: Each 1/1 creature you control gets +1/+2 until end of turn.';
const BLOOD_AGE = '{T}: Attacking Spirits get +1/+0 until end of turn.';
const SATSUKI = '{T}: Put a lore counter on each Saga you control. Activate only as a sorcery.';
const SHAILE = 'Flying, vigilance\n{T}: Put a +1/+1 counter on each creature that entered the battlefield under your control this turn.';
const OAKHOLLOW = '{T}: Add {C}.\n{G}, {T}: Put a +1/+1 counter on each Frog, Rabbit, Raccoon, or Squirrel you control that entered the battlefield this turn.';
const bear = (id: string, extra: Record<string, any> = {}, typeLine = 'Creature — Bear', controller = 'p1') => ({
  ...perm(id, id, typeLine, { power: String(extra.power ?? 2), toughness: String(extra.toughness ?? 2), colors: extra.colors || ['G'] }),
  controller, owner: controller, ...extra });
const pt = (st: any, id: string) => {
  const p = st.battlefield.find((x: any) => x.id === id);
  const mods = (p?.temporaryEffects || p?.modifiers || []) as any[];
  return { p, counters: Number(p?.counters?.['+1/+1'] || 0), lore: Number(p?.counters?.lore || 0), mods: JSON.stringify(mods) };
};
const powerOf = (game: any, st: any, id: string) => {
  const p = st.battlefield.find((x: any) => x.id === id);
  if (typeof game.getEffectivePower === 'function') return Number(game.getEffectivePower(p));
  return Number(p?.effectivePower ?? p?.power ?? p?.card?.power);
};

describe.each(['0', '1'])('Mass selector qualifiers (IR primary=%s)', (mode) => {
  let seq = 0;
  let gameId = 'am25_mass_' + mode;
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
  const begin = async () => { process.env.ORACLE_IR_SPELL_PRIMARY = mode; process.env.ORACLE_IR_TRIGGER_PRIMARY = mode; seq += 1; gameId = 'am25_mass_' + mode + '_' + seq; await reset(); };
  const run = async (battlefield: any[], sourceId: string, abilityIndex = 0) => {
    const { game, st, emitted, sockets } = setup(gameId, battlefield);
    await sockets.p1.activateBattlefieldAbility({ gameId, permanentId: sourceId, abilityId: sourceId + '_card-ability-' + abilityIndex });
    expect(errors(emitted)).toEqual([]);
    await settle(game, gameId, sockets);
    const live = ((games.get(gameId as any) as any)?.state || st) as any;
    return { game, st: live };
  };
  const ndt = (st: any) => (st.oracleAutomationGaps || []).filter((g: any) => g?.reasonCode === 'no_deterministic_target').map((g: any) => g.raw);

  it('"Each 1/1 creature you control" (Pendelhaven Elder) pumps only your 1/1 creatures', async () => {
    await begin();
    const { game, st } = await run([
      bear('elder', { power: 1, toughness: 1, card: { id: 'elder_card', name: 'Pendelhaven Elder', type_line: 'Creature — Elf Shaman', oracle_text: PENDELHAVEN, power: '1', toughness: '1' } }),
      bear('small', { power: 1, toughness: 1 }), bear('big'), bear('opp_small', { power: 1, toughness: 1 }, 'Creature — Bear', 'p2'),
    ], 'elder');
    expect(ndt(st)).toEqual([]);
    expect(powerOf(game, st, 'small')).toBe(2);
    expect(powerOf(game, st, 'big')).toBe(2);
    expect(powerOf(game, st, 'opp_small')).toBe(1);
  });

  it('"Attacking Spirits" (Blood Age General) pumps attacking Spirits only', async () => {
    await begin();
    const { game, st } = await run([
      bear('general', { card: { id: 'general_card', name: 'Blood Age General', type_line: 'Creature — Spirit Warrior', oracle_text: BLOOD_AGE, power: '2', toughness: '2' } }),
      bear('spirit_attacking', { attacking: true }, 'Creature — Spirit'), bear('spirit_home', {}, 'Creature — Spirit'), bear('bear_attacking', { attacking: true }),
    ], 'general');
    expect(ndt(st)).toEqual([]);
    expect(powerOf(game, st, 'spirit_attacking')).toBe(3);
    expect(powerOf(game, st, 'spirit_home')).toBe(2);
    expect(powerOf(game, st, 'bear_attacking')).toBe(2);
  });

  it('"each Saga you control" (Satsuki) puts a lore counter on your Sagas only', async () => {
    await begin();
    const { st } = await run([
      bear('satsuki', { card: { id: 'satsuki_card', name: 'Satsuki, the Living Lore', type_line: 'Legendary Creature — Human Druid', oracle_text: SATSUKI, power: '1', toughness: '3' } }),
      { ...perm('saga', 'Test Saga', 'Enchantment — Saga', { oracle_text: '' }), counters: { lore: 1 } },
      { ...perm('opp_saga', 'Other Saga', 'Enchantment — Saga', { oracle_text: '' }), controller: 'p2', owner: 'p2', counters: { lore: 1 } },
    ], 'satsuki');
    expect(ndt(st)).toEqual([]);
    expect(pt(st, 'saga').lore).toBe(2);
    expect(pt(st, 'opp_saga').lore).toBe(1);
  });

  it('"each creature that entered the battlefield under your control this turn" (Shaile) counts only new arrivals you control', async () => {
    await begin();
    const { st } = await run([
      bear('shaile', { card: { id: 'shaile_card', name: 'Shaile, Dean of Radiance', type_line: 'Legendary Creature — Bird Cleric', oracle_text: SHAILE, power: '1', toughness: '1' } }),
      bear('new_one', { enteredThisTurn: true }), bear('old_one'), bear('opp_new', { enteredThisTurn: true }, 'Creature — Bear', 'p2'),
    ], 'shaile');
    expect(ndt(st)).toEqual([]);
    expect(pt(st, 'new_one').counters).toBe(1);
    expect(pt(st, 'old_one').counters).toBe(0);
    expect(pt(st, 'opp_new').counters).toBe(0);
  });

  it('"each Frog, Rabbit, Raccoon, or Squirrel you control that entered the battlefield this turn" (Oakhollow Village)', async () => {
    await begin();
    const { game, st, emitted, sockets } = setup(gameId, [
      { ...perm('village', 'Oakhollow Village', 'Land', { oracle_text: OAKHOLLOW }) },
      bear('frog', { enteredThisTurn: true }, 'Creature — Frog'), bear('squirrel', { enteredThisTurn: true }, 'Creature — Squirrel'),
      bear('old_rabbit', {}, 'Creature — Rabbit'), bear('new_bear', { enteredThisTurn: true }),
    ]);
    st.manaPool.p1.green = 1;
    await sockets.p1.activateBattlefieldAbility({ gameId, permanentId: 'village', abilityId: 'village_card-ability-1' });
    expect(errors(emitted)).toEqual([]);
    await settle(game, gameId, sockets);
    const live = ((games.get(gameId as any) as any)?.state || st) as any;
    expect(ndt(live)).toEqual([]);
    expect(pt(live, 'frog').counters).toBe(1);
    expect(pt(live, 'squirrel').counters).toBe(1);
    expect(pt(live, 'old_rabbit').counters).toBe(0);
    expect(pt(live, 'new_bear').counters).toBe(0);
  });
});
