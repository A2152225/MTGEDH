/**
 * Live socket path for optional ("up to one", minTargets 0) choice prompts.
 * A choice raised while a spell or ability resolves cannot be cancelled: the player picks or
 * answers with an empty selection. Cast- and activation-time prompts still cancel and roll back.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createGameIfNotExists, deleteGame, getEvents, initDb } from '../src/db/index.js';
import { registerGameActions } from '../src/socket/game-actions.js';
import { registerInteractionHandlers } from '../src/socket/interaction.js';
import { initializePriorityResolutionHandler, registerResolutionHandlers } from '../src/socket/resolution.js';
import { games } from '../src/socket/socket.js';
import { emitResolutionStepPrompt } from '../src/socket/resolution-handlers/emitResolutionStepPrompt.js';
import { ensureGame, transformDbEventsForReplay } from '../src/socket/util.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';
import '../src/state/modules/priority.js';

type Emitted = { to?: string; event: string; payload: any };
type Handlers = Record<string, (...args: any[]) => any>;

const CARDS: Record<string, any> = {
  duneblast: { name: 'Duneblast', mana_cost: '{4}{W}{B}{G}', cmc: 7, type_line: 'Sorcery', oracle_text: 'Choose up to one creature. Destroy the rest.', colors: ['B', 'G', 'W'] },
  reactor: { name: 'Dragonspark Reactor', mana_cost: '{1}{R}', cmc: 2, type_line: 'Artifact', colors: ['R'], oracle_text: 'Whenever this artifact or another artifact you control enters, put a charge counter on this artifact.\n{4}, Sacrifice this artifact: It deals damage equal to the number of charge counters on it to target player and that much damage to up to one target creature.' },
  scout: { name: 'Gladecover Scout', mana_cost: '{G}', cmc: 1, type_line: 'Creature - Elf Scout', oracle_text: "Hexproof (This creature can't be the target of spells or abilities your opponents control.)", power: '1', toughness: '1', colors: ['G'], keywords: ['Hexproof'] },
  insect: { name: 'Deadly Insect', mana_cost: '{4}{G}', cmc: 5, type_line: 'Creature - Insect', oracle_text: "Shroud (This creature can't be the target of spells or abilities.)", power: '6', toughness: '1', colors: ['G'], keywords: ['Shroud'] },
  bears: { name: 'Grizzly Bears', mana_cost: '{1}{G}', cmc: 2, type_line: 'Creature - Bear', oracle_text: '', power: '2', toughness: '2', colors: ['G'] },
  giant: { name: 'Hill Giant', mana_cost: '{3}{R}', cmc: 4, type_line: 'Creature - Giant', oracle_text: '', power: '3', toughness: '3', colors: ['R'] },
  forest: { name: 'Forest', mana_cost: '', cmc: 0, type_line: 'Basic Land - Forest', oracle_text: '({T}: Add {G}.)', colors: [] },
  few: { name: 'Fortunate Few', mana_cost: '{3}{W}{W}', cmc: 5, type_line: 'Sorcery', colors: ['W'], oracle_text: "Choose a nonland permanent you don't control, then each other player chooses a nonland permanent they don't control that hasn't been chosen this way. Destroy all other nonland permanents." },
  cobble: { name: 'Corpse Cobble', mana_cost: '{U}{B}', cmc: 2, type_line: 'Instant', colors: ['B', 'U'], oracle_text: 'As an additional cost to cast this spell, sacrifice any number of creatures.\nCreate an X/X blue and black Zombie creature token with menace, where X is the total power of the sacrificed creatures.' },
};
const card = (key: string, id: string, zone: string, extra: any = {}) => ({ keywords: [], ...structuredClone(CARDS[key]), id, zone, ...extra });
const perm = (key: string, id: string, pid: string, extra: any = {}) => {
  const c = card(key, id + '_card', 'battlefield');
  return {
    id, controller: pid, owner: pid, tapped: false, counters: {}, summoningSickness: false, card: c,
    ...(c.power !== undefined ? { basePower: Number(c.power), baseToughness: Number(c.toughness) } : {}), ...extra,
  };
};
const pool = (mana: Record<string, number> = {}) => ({ white: 0, blue: 0, black: 0, red: 0, green: 0, colorless: 0, ...mana });
const zones = (pid: string, hand: any[]) => {
  const library = ['forest', 'bears', 'giant', 'scout', 'insect'].map((key, i) => card(key, pid + '_lib_' + i, 'library'));
  return { hand, handCount: hand.length, library, libraryCount: library.length, graveyard: [] as any[], graveyardCount: 0, exile: [] as any[], exileCount: 0 };
};
const tick = async () => { await new Promise((r) => setImmediate(r)); await new Promise((r) => setTimeout(r, 5)); };

let seq = 0;
const open: string[] = [];

type Setup = { hand?: any[]; board?: any[]; mana?: Record<string, number>; opponentIsAI?: boolean };

function setup(opts: Setup = {}) {
  const gameId = 'test_am85_optional_choice_' + (++seq);
  open.push(gameId);
  ResolutionQueueManager.removeQueue(gameId);
  games.delete(gameId as any);
  createGameIfNotExists(gameId, 'commander', 40, undefined, 'p1');
  const game: any = ensureGame(gameId);
  games.set(gameId as any, game);
  const seed = () => {
    const z1 = zones('p1', structuredClone(opts.hand ?? [card('duneblast', 'dune', 'hand')]));
    const z2 = zones('p2', [card('bears', 'p2_hand', 'hand')]);
    Object.assign(game.state, {
      players: [
        { id: 'p1', name: 'P1', spectator: false, life: 40, isAI: false },
        { id: 'p2', name: 'P2', spectator: false, life: 40, isAI: opts.opponentIsAI ?? false },
      ],
      startingLife: 40, life: { p1: 40, p2: 40 },
      phase: 'precombatMain', step: 'MAIN1', turnPlayer: 'p1', activePlayer: 'p1', priority: 'p1', turnNumber: 3,
      stack: [], landsPlayedThisTurn: { p1: 0, p2: 0 },
      manaPool: { p1: pool(opts.mana ?? { white: 1, black: 1, green: 1 }), p2: pool() },
      battlefield: structuredClone(opts.board ?? [
        perm('bears', 'bears', 'p1'), perm('giant', 'giant', 'p2'), perm('scout', 'scout', 'p2'), perm('insect', 'insect', 'p2'),
        ...[0, 1, 2, 3].map((i) => perm('forest', 'land' + i, 'p1')),
      ]),
      zones: { p1: z1, p2: z2 },
    });
    game.libraries = game.libraries || new Map();
    game.libraries.set('p1', z1.library);
    game.libraries.set('p2', z2.library);
  };
  seed();
  // Replay rebuilds from an empty state; re-seed the starting board the way a real game's opening events would.
  const reset = game.reset.bind(game);
  game.reset = (preserve?: boolean) => { reset(preserve); seed(); };

  const emitted: Emitted[] = [];
  const io: any = {
    to: () => ({ emit: (event: string, payload: any) => emitted.push({ event, payload }) }),
    emit: (event: string, payload: any) => emitted.push({ event, payload }),
    in: () => ({ fetchSockets: async () => [] }),
    sockets: { sockets: new Map() },
  };
  const h: Record<string, Handlers> = {};
  for (const pid of ['p1', 'p2']) {
    const handlers: Handlers = {};
    const socket: any = {
      id: 'sock_' + pid, data: { playerId: pid, spectator: false, gameId }, rooms: new Set([gameId]),
      on: (event: string, fn: any) => { handlers[event] = fn; },
      emit: (event: string, payload: any) => emitted.push({ to: pid, event, payload }),
      to: () => ({ emit: (event: string, payload: any) => emitted.push({ event, payload }) }),
      join: () => {}, leave: () => {},
    };
    io.sockets.sockets.set(socket.id, socket);
    registerResolutionHandlers(io, socket);
    registerGameActions(io, socket);
    registerInteractionHandlers(io, socket);
    h[pid] = handlers;
  }
  const pending = () => ((ResolutionQueueManager.getQueue(gameId)?.steps || []) as any[]).filter((s) => s.status === 'pending');
  const errors = () => emitted.filter((e) => e.event === 'error').map((e) => e.payload);
  const answer = async (step: any, selections: any) => {
    await h[step.playerId].submitResolutionResponse({ gameId, stepId: String(step.id), selections, cancelled: false });
    await tick();
  };
  const cancel = async (step: any, pid = step.playerId) => {
    await h[pid].cancelResolutionStep({ gameId, stepId: String(step.id) });
    await tick();
  };
  const creatures = () => (game.state.battlefield as any[]).filter((p) => /Creature/.test(p.card?.type_line || '')).map((p) => p.id).sort();
  const lands = () => (game.state.battlefield as any[]).filter((p) => /Land/.test(p.card?.type_line || ''));
  /** Pass priority until a prompt appears or the stack is empty. */
  const advance = async () => {
    for (let i = 0; i < 8; i++) {
      await tick();
      if (pending().length) return pending()[0];
      if (!(game.state.stack || []).length) return undefined;
      await h[String(game.state.priority || 'p1')].passPriority({ gameId });
    }
    return pending()[0];
  };
  const cast = async (cardId = 'dune') => {
    await h.p1.requestCastSpell({ gameId, cardId });
    await tick();
    const pay = pending()[0];
    if (pay?.type === 'mana_payment_choice') {
      const payment = lands().filter((p) => !p.tapped).map((p) => ({ permanentId: p.id, mana: 'G', count: 1 }));
      await answer(pay, { payment });
    }
    return advance();
  };
  const replay = async () => {
    game.reset(true);
    await game.replayAsync(transformDbEventsForReplay(getEvents(gameId) as any), { yieldEvery: 100000 });
  };
  return { gameId, game, io, h, emitted, pending, errors, answer, cancel, creatures, lands, advance, cast, replay };
}
type Table = ReturnType<typeof setup>;

/**
 * Every serializable field of the game state. Lazily created defaults (empty lists and maps, false, 0)
 * and the layer timestamps the engine assigns on first use carry no change, so they are dropped.
 */
function fullSnapshot(game: any): any {
  const prune = (v: any): any => {
    if (Array.isArray(v)) return v.length ? v.map(prune) : undefined;
    if (v && typeof v === 'object') {
      const entries = Object.keys(v).sort()
        .filter((k) => k !== 'timestamp' && k !== 'timestampCounter' && k !== 'image_uris')
        .map((k) => [k, prune(v[k])] as const).filter(([, x]) => x !== undefined);
      return entries.length ? Object.fromEntries(entries) : undefined;
    }
    return v === false || v === 0 || v === null || v === '' ? undefined : v;
  };
  return prune(JSON.parse(JSON.stringify(game.state, (_k, v) => (v instanceof Map ? Object.fromEntries(v) : v instanceof Set ? [...v] : v))));
}
const shown = (t: Table, step: any) => [...t.emitted].reverse().find((e) => e.event === 'resolutionStepPrompt' && e.payload?.step?.id === step.id)?.payload.step;
const ids = (step: any) => (step.validTargets || []).map((v: any) => String(v?.id ?? v)).sort();

async function expectCancelRejected(t: Table, step: any) {
  const before = fullSnapshot(t.game);
  const mark = t.errors().length;
  await t.cancel(step);
  expect(t.errors().slice(mark).map((e) => e.code)).toEqual(['STEP_MANDATORY']);
  expect(t.pending().map((s) => s.id)).toEqual([step.id]);
  await t.h[step.playerId].submitResolutionResponse({ gameId: t.gameId, stepId: String(step.id), selections: [], cancelled: true });
  await tick();
  expect(t.errors().slice(mark).map((e) => e.code)).toEqual(['STEP_MANDATORY', 'STEP_MANDATORY']);
  expect(t.pending().map((s) => s.id)).toEqual([step.id]);
  expect(fullSnapshot(t.game)).toEqual(before);
}

beforeAll(async () => {
  await initDb();
  initializePriorityResolutionHandler({ to: () => ({ emit: () => {} }), emit: () => {}, sockets: { sockets: new Map() } } as any);
});
afterEach(async () => {
  while (open.length) {
    const id = open.pop()!;
    ResolutionQueueManager.removeQueue(id);
    games.delete(id as any);
    try { await deleteGame(id); } catch { /* cleanup */ }
  }
});


const genericBoard = () => [perm('bears', 'b1', 'p1'), perm('bears', 'b2', 'p1'), perm('giant', 'g1', 'p2'), perm('giant', 'g2', 'p2'), ...[0, 1, 2, 3].map((i) => perm('forest', 'land' + i, 'p1'))];
describe('optional choices made during resolution', () => {
  it('Duneblast: choose none destroys every creature', async () => {
    const t = setup();
    const step = await t.cast();
    expect(step?.oracleIrKeeperChoice, JSON.stringify(t.errors())).toBe(true);
    expect(step.minTargets).toBe(0);
    await t.answer(step, []);
    expect(await t.advance()).toBeUndefined();
    expect(t.errors()).toEqual([]);
    expect(t.creatures()).toEqual([]);
    expect(t.game.state.zones.p1.graveyard.map((c: any) => c.name)).toContain('Duneblast');
  });

  it.each(['bears', 'scout', 'insect'])('Duneblast: %s is offered and survives when chosen', async (keep) => {
    const t = setup();
    const step = await t.cast();
    expect(ids(step)).toEqual(['bears', 'giant', 'insect', 'scout']);
    expect(ids(shown(t, step))).toEqual(['bears', 'giant', 'insect', 'scout']);
    await t.answer(step, [keep]);
    expect(await t.advance()).toBeUndefined();
    expect(t.errors()).toEqual([]);
    expect(t.creatures()).toEqual([keep]);
  });

  it('Duneblast: the client prompt is marked as a non-cancellable resolution choice', async () => {
    const t = setup();
    const step = await t.cast();
    expect(shown(t, step)).toMatchObject({ resolutionTimeChoice: true, cancellable: false, minTargets: 0 });
  });

  it('Duneblast: Cancel is rejected on both routes, the step stays open and choose none still works', async () => {
    const t = setup();
    const step = await t.cast();
    await expectCancelRejected(t, step);
    await t.answer(step, []);
    expect(await t.advance()).toBeUndefined();
    expect(t.creatures()).toEqual([]);
    const live = t.game.state.zones.p1.graveyard.map((c: any) => c.id).sort();
    await t.replay();
    expect(t.creatures()).toEqual([]);
    expect(t.game.state.zones.p1.graveyard.map((c: any) => c.id).sort()).toEqual(live);
    expect(t.pending()).toEqual([]);
  });

  it('a rejected Cancel re-sends the prompt', async () => {
    const t = setup();
    const step = await t.cast();
    const mark = t.emitted.length;
    await t.cancel(step);
    expect(t.emitted.slice(mark).some((e) => e.event === 'resolutionStepPrompt' && e.payload.step.id === step.id)).toBe(true);
  });

  it('another player cannot cancel or answer the choice', async () => {
    const t = setup();
    const step = await t.cast();
    await t.cancel(step, 'p2');
    await t.h.p2.submitResolutionResponse({ gameId: t.gameId, stepId: String(step.id), selections: [], cancelled: false });
    expect(t.errors().map((e) => e.code)).toEqual(['NOT_YOUR_STEP', 'NOT_YOUR_STEP']);
    expect(t.pending().map((s) => s.id)).toEqual([step.id]);
  });

  it('the same rule covers a generic optional resolution choice', async () => {
    const t = setup({ hand: [card('duneblast', 'dune', 'hand', { name: 'Generic Offering', oracle_text: 'Sacrifice any number of creatures, then draw that many cards.' })], board: genericBoard() });
    const step = await t.cast();
    expect(step?.type, JSON.stringify(t.errors())).toBe('target_selection');
    expect(step.minTargets).toBe(0);
    await expectCancelRejected(t, step);
    expect(shown(t, step)).toMatchObject({ resolutionTimeChoice: true, cancellable: false });
    await t.answer(step, []);
    expect(await t.advance()).toBeUndefined();
    expect(t.creatures()).toEqual(['b1', 'b2', 'g1', 'g2']);
    expect(t.game.state.zones.p1.hand).toHaveLength(0);
  });

  it('the same rule covers an "up to one" triggered ability target', async () => {
    const t = setup({ hand: [card('bears', 'dune', 'hand', { name: 'Generic Exiler', mana_cost: '{4}{W}{B}{G}', cmc: 7, oracle_text: 'When this creature enters, exile up to one target creature an opponent controls.' })], board: genericBoard() });
    const step = await t.cast();
    expect(step?.type, JSON.stringify(t.errors())).toBe('target_selection');
    expect(step.minTargets).toBe(0);
    await expectCancelRejected(t, step);
    expect(shown(t, step)).toMatchObject({ resolutionTimeChoice: true, cancellable: false });
    await t.answer(step, []);
    expect(await t.advance()).toBeUndefined();
    expect(t.creatures()).toEqual(expect.arrayContaining(['b1', 'b2', 'g1', 'g2']));
    expect(t.game.state.stack).toHaveLength(0);
  });

  it('a mandatory resolution choice still rejects Cancel', async () => {
    const t = setup({ hand: [card('few', 'few', 'hand')], mana: { white: 2, green: 1 }, board: [perm('bears', 'b1', 'p1'), perm('bears', 'b2', 'p1'), perm('giant', 'g1', 'p2'), perm('giant', 'g2', 'p2'), perm('forest', 'l1', 'p1'), perm('forest', 'l2', 'p1')] });
    const step = await t.cast('few');
    expect(step?.minTargets, JSON.stringify(t.errors())).toBe(1);
    await t.cancel(step);
    expect(t.errors().map((e) => e.code)).toEqual(['STEP_MANDATORY']);
    expect(t.pending().map((s) => s.id)).toEqual([step.id]);
  });
});

describe('optional prompts while casting or activating', () => {
  const reactor = () => setup({ hand: [], mana: { red: 4 }, board: [perm('reactor', 'rx', 'p1', { counters: { charge: 3 } }), perm('bears', 'bears', 'p1'), perm('giant', 'giant', 'p2')] });
  async function toCreaturePrompt(t: Table) {
    await t.h.p1.activateBattlefieldAbility({ gameId: t.gameId, permanentId: 'rx', abilityId: 'rx_card-ability-0' });
    await tick();
    await t.answer(t.pending()[0], ['p2']);
    const step = t.pending()[0];
    expect(step?.battlefieldAbilityTargetSelection).toBe(true);
    expect(step.minTargets).toBe(0);
    expect(shown(t, step).resolutionTimeChoice).toBeUndefined();
    expect(shown(t, step).cancellable).not.toBe(false);
    return step;
  }

  it('Dragonspark Reactor: choose none damages only the player', async () => {
    const t = reactor();
    await t.answer(await toCreaturePrompt(t), []);
    expect(await t.advance()).toBeUndefined();
    expect(t.errors()).toEqual([]);
    expect(t.game.state.life.p2).toBe(37);
    expect(t.creatures()).toEqual(['bears', 'giant']);
    expect(t.game.state.battlefield.some((p: any) => Number(p.damage || p.damageMarked || 0) > 0)).toBe(false);
  });

  it('Dragonspark Reactor: Cancel rolls the whole activation back', async () => {
    const t = reactor();
    const before = fullSnapshot(t.game);
    await t.cancel(await toCreaturePrompt(t));
    expect(t.errors()).toEqual([]);
    expect(t.pending()).toEqual([]);
    expect(t.game.state.manaPool.p1.red).toBe(4);
    expect(t.game.state.battlefield.find((p: any) => p.id === 'rx').counters).toEqual({ charge: 3 });
    expect(fullSnapshot(t.game)).toEqual(before);
  });

  it('Dragonspark Reactor: a replay after Cancel does not bring the prompt back', async () => {
    const t = reactor();
    await t.cancel(await toCreaturePrompt(t));
    await t.replay();
    expect(t.pending().map((s) => s.description)).toEqual([]);
    expect(t.game.state.manaPool.p1.red).toBe(4);
    expect(t.game.state.stack).toHaveLength(0);
  });

  it('a spell\'s cast-time "up to one" target stays cancellable', async () => {
    const t = setup({ hand: [card('duneblast', 'up', 'hand', { name: 'Generic Removal', oracle_text: 'Destroy up to one target creature.' })], board: genericBoard().slice(0, 4) });
    const before = fullSnapshot(t.game);
    const step = await t.cast('up');
    expect(step?.spellCastContext?.effectId).toBeTruthy();
    expect(step.minTargets).toBe(0);
    expect(shown(t, step).resolutionTimeChoice).toBeUndefined();
    await t.cancel(step);
    expect(t.errors()).toEqual([]);
    expect(t.pending()).toEqual([]);
    expect(t.game.state.zones.p1.hand.map((c: any) => c.id)).toEqual(['up']);
    expect(fullSnapshot(t.game)).toEqual(before);
  });

  it('Corpse Cobble: the cost prompt stays cancellable', async () => {
    const t = setup({ hand: [card('cobble', 'cc', 'hand')], mana: { blue: 1, black: 1 }, board: genericBoard().slice(0, 4) });
    const before = fullSnapshot(t.game);
    const step = await t.cast('cc');
    expect(step?.spellAnyNumberSacrificeCost).toBe(true);
    expect(shown(t, step).resolutionTimeChoice).toBeUndefined();
    await t.cancel(step);
    expect(t.errors()).toEqual([]);
    expect(t.pending()).toEqual([]);
    expect(t.game.state.zones.p1.hand.map((c: any) => c.id)).toEqual(['cc']);
    expect(t.game.state.manaPool.p1).toMatchObject({ blue: 1, black: 1 });
    expect(fullSnapshot(t.game)).toEqual(before);
  });
});

describe('client prompt carries the fields that label its buttons', () => {
  it('Dragonspark Reactor: the emitted prompt marks an activated ability', async () => {
    const t = setup({ hand: [], mana: { red: 4 }, board: [perm('reactor', 'rx', 'p1', { counters: { charge: 3 } }), perm('bears', 'bears', 'p1'), perm('giant', 'giant', 'p2')] });
    await t.h.p1.activateBattlefieldAbility({ gameId: t.gameId, permanentId: 'rx', abilityId: 'rx_card-ability-0' });
    await tick();
    const first = t.pending()[0];
    expect(shown(t, first).battlefieldAbilityTargetSelection).toBe(true);
    await t.answer(first, ['p2']);
    const step = t.pending()[0];
    expect(shown(t, step)).toMatchObject({ battlefieldAbilityTargetSelection: true, minTargets: 0 });
  });

  it('Corpse Cobble: the emitted prompt marks a casting cost', async () => {
    const t = setup({ hand: [card('cobble', 'cc', 'hand')], mana: { blue: 1, black: 1 }, board: genericBoard().slice(0, 4) });
    const step = await t.cast('cc');
    const prompt = shown(t, step);
    expect(prompt?.spellAnyNumberSacrificeCost === true || typeof prompt?.spellCastContext?.effectId === 'string').toBe(true);
    expect(prompt.spellAnyNumberSacrificeCost).toBe(true);
  });

  it('a cast-time target prompt sends only the effect id of its cast context', async () => {
    const t = setup({ hand: [card('duneblast', 'up', 'hand', { name: 'Generic Removal', oracle_text: 'Destroy up to one target creature.' })], board: genericBoard().slice(0, 4) });
    const step = await t.cast('up');
    expect(shown(t, step).spellCastContext).toEqual({ effectId: step.spellCastContext.effectId });
    const secret = { id: 'hidden-opponent-card' };
    const socket: any = { emit: (event: string, payload: any) => t.emitted.push({ event, payload }) };
    const internal: any = {
      ...step,
      spellCastContext: { ...step.spellCastContext, hand: [secret], library: [secret] },
      battlefieldAbilityTargetSelection: { hand: [secret] },
    };
    emitResolutionStepPrompt(socket, t.gameId, internal);
    const prompt = shown(t, step);
    expect(prompt.spellCastContext).toEqual({ effectId: step.spellCastContext.effectId });
    expect(prompt.battlefieldAbilityTargetSelection).toBeUndefined();
    expect(JSON.stringify(prompt)).not.toContain('hidden-opponent-card');
    expect(internal.spellCastContext.hand).toEqual([secret]);

    emitResolutionStepPrompt(socket, t.gameId, { ...step, spellCastContext: { effectId: secret } });
    expect(shown(t, step).spellCastContext).toBeUndefined();
  });

  it('Duneblast: the emitted keeper prompt carries both keeper and resolution markers', async () => {
    const t = setup();
    const step = await t.cast();
    expect(shown(t, step)).toMatchObject({ oracleIrKeeperChoice: true, resolutionTimeChoice: true, cancellable: false });
  });
});
