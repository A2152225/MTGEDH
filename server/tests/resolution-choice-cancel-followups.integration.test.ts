/**
 * Live socket path for resolution-time choices beyond optional targets: option, mode and library
 * search prompts cannot be cancelled, timeouts answer them with a default, squad cost prompts can be
 * cancelled, and cycles are counted per card name for the whole game.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createGameIfNotExists, deleteGame, getEvents, initDb } from '../src/db/index.js';
import { registerGameActions } from '../src/socket/game-actions.js';
import { registerInteractionHandlers } from '../src/socket/interaction.js';
import { initializePriorityResolutionHandler, registerResolutionHandlers } from '../src/socket/resolution.js';
import { games } from '../src/socket/socket.js';
import { ensureGame, transformDbEventsForReplay } from '../src/socket/util.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';
import { scheduleResolutionStepTimeoutForGame } from '../src/socket/resolution-handlers/resolutionStepTimeoutAndCancelHandlers.js';
import '../src/state/modules/priority.js';

type Emitted = { to?: string; event: string; payload: any };
type Handlers = Record<string, (...args: any[]) => any>;

const CARDS: Record<string, any> = {
  squad: { name: 'Ultramarines Honour Guard', mana_cost: '{3}{W}', cmc: 4, type_line: 'Creature - Astartes Warrior', power: '2', toughness: '2', colors: ['W'], keywords: ['Squad'], oracle_text: 'Squad {2} (As an additional cost to cast this spell, you may pay {2} any number of times. When this creature enters, create that many tokens that are copies of it.)\nOther creatures you control get +1/+1.' },
  offspring: { name: 'Rust-Shield Rampager', mana_cost: '{3}{G}', cmc: 4, type_line: 'Creature - Raccoon Warrior', power: '4', toughness: '4', colors: ['G'], keywords: ['Offspring'], oracle_text: "Offspring {2} (You may pay an additional {2} as you cast this spell. If you do, when this creature enters, create a 1/1 token copy of it.)\nThis creature can't be blocked by creatures with power 2 or less." },
  rampant: { name: 'Rampant Growth', mana_cost: '{1}{G}', cmc: 2, type_line: 'Sorcery', colors: ['G'], oracle_text: 'Search your library for a basic land card, put that card onto the battlefield tapped, then shuffle.' },
  tutor: { name: 'Demonic Tutor', mana_cost: '{1}{B}', cmc: 2, type_line: 'Sorcery', colors: ['B'], oracle_text: 'Search your library for a card, put that card into your hand, then shuffle.' },
  solemn: { name: 'Solemn Simulacrum', mana_cost: '{4}', cmc: 4, type_line: 'Artifact Creature - Golem', power: '2', toughness: '2', colors: [], oracle_text: 'When this creature enters, you may search your library for a basic land card, put that card onto the battlefield tapped, then shuffle.\nWhen this creature dies, you may draw a card.' },
  exarch: { name: 'Inquisitor Exarch', mana_cost: '{W}{W}', cmc: 2, type_line: 'Creature - Phyrexian Cleric', power: '2', toughness: '2', colors: ['W'], oracle_text: 'When this creature enters, choose one \u2014\n\u2022 You gain 2 life.\n\u2022 Target opponent loses 2 life.' },
  duneblast: { name: 'Duneblast', mana_cost: '{4}{W}{B}{G}', cmc: 7, type_line: 'Sorcery', colors: ['B', 'G', 'W'], oracle_text: 'Choose up to one creature. Destroy the rest.' },
  yidaro: { name: 'Yidaro, Wandering Monster', mana_cost: '{5}{R}{R}', cmc: 7, type_line: 'Legendary Creature - Dinosaur Turtle', power: '8', toughness: '8', colors: ['R'], keywords: ['Haste', 'Trample', 'Cycling'], oracle_text: "Trample, haste\nCycling {1}{R}\nWhen you cycle this card, shuffle it into your library from your graveyard. If you've cycled a card named Yidaro, Wandering Monster four or more times this game, put it onto the battlefield from your graveyard instead. (Do this before you draw.)" },
  bears: { name: 'Grizzly Bears', mana_cost: '{1}{G}', cmc: 2, type_line: 'Creature - Bear', oracle_text: '', power: '2', toughness: '2', colors: ['G'] },
  wilds: { name: 'Evolving Wilds', mana_cost: '', cmc: 0, type_line: 'Land', colors: [], oracle_text: '{T}, Sacrifice this land: Search your library for a basic land card, put it onto the battlefield tapped, then shuffle.' },
  forest: { name: 'Forest', mana_cost: '', cmc: 0, type_line: 'Basic Land - Forest', oracle_text: '({T}: Add {G}.)', colors: [] },
};
const card = (key: string, id: string, zone: string, extra: any = {}) => ({ keywords: [], ...structuredClone(CARDS[key]), id, zone, ...extra });
const spell = (text: string, id = 'sp') => card('rampant', id, 'hand', { name: 'Generic Charm', mana_cost: '{G}', cmc: 1, oracle_text: text });
const creature = (text: string, id = 'sp') => card('bears', id, 'hand', { name: 'Generic Scout', oracle_text: text });
const perm = (key: string, id: string, pid: string, extra: any = {}) => {
  const c = card(key, id + '_card', 'battlefield');
  return {
    id, controller: pid, owner: pid, tapped: false, counters: {}, summoningSickness: false, card: c,
    ...(c.power !== undefined ? { basePower: Number(c.power), baseToughness: Number(c.toughness) } : {}), ...extra,
  };
};
const pool = (mana: Record<string, number> = {}) => ({ white: 0, blue: 0, black: 0, red: 0, green: 0, colorless: 0, ...mana });
const RICH = { white: 10, blue: 10, black: 10, red: 10, green: 10, colorless: 10 };
const zones = (pid: string, hand: any[], lib: string[]) => {
  const library = lib.map((key, i) => card(key, pid + '_lib_' + i, 'library'));
  return { hand, handCount: hand.length, library, libraryCount: library.length, graveyard: [] as any[], graveyardCount: 0, exile: [] as any[], exileCount: 0 };
};
const tick = async () => { await new Promise((r) => setImmediate(r)); await new Promise((r) => setTimeout(r, 5)); };

let seq = 0;
const open: string[] = [];
type Setup = { active?: boolean; hand?: any[]; board?: any[]; mana?: Record<string, number>; lib?: string[] };

function setup(opts: Setup = {}) {
  const gameId = 'test_am86_followups_' + (++seq);
  open.push(gameId);
  ResolutionQueueManager.removeQueue(gameId);
  games.delete(gameId as any);
  createGameIfNotExists(gameId, 'commander', 40, undefined, 'p1');
  const game: any = ensureGame(gameId);
  games.set(gameId as any, game);
  const lib = opts.lib ?? ['forest', 'bears', 'forest', 'bears', 'forest', 'bears'];
  const seed = () => {
    const z1 = zones('p1', structuredClone(opts.hand ?? []), lib);
    const z2 = zones('p2', [], lib);
    Object.assign(game.state, {
      players: [
        { id: 'p1', name: 'P1', spectator: false, life: 40, isAI: false },
        { id: 'p2', name: 'P2', spectator: false, life: 40, isAI: false },
      ],
      active: opts.active ?? false, startingLife: 40, life: { p1: 40, p2: 40 },
      phase: 'precombatMain', step: 'MAIN1', turnPlayer: 'p1', activePlayer: 'p1', priority: 'p1', turnNumber: 3,
      stack: [], landsPlayedThisTurn: { p1: 0, p2: 0 },
      manaPool: { p1: pool(opts.mana ?? RICH), p2: pool() },
      battlefield: structuredClone(opts.board ?? [perm('bears', 'b1', 'p1'), perm('bears', 'b2', 'p2')]),
      zones: { p1: z1, p2: z2 },
    });
    delete game.state.cyclesByCardName;
    // A real game records its RNG seed; without one, replay shuffles differently.
    game.applyEvent({ type: 'rngSeed', seed: 86 });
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
  const answer = async (step: any, selections: any, extra: any = {}) => {
    await h[step.playerId].submitResolutionResponse({ gameId, stepId: String(step.id), selections, cancelled: false, ...extra });
    await tick();
  };
  const cancel = async (step: any) => {
    await h[step.playerId].cancelResolutionStep({ gameId, stepId: String(step.id) });
    await tick();
  };
  /** Pass priority until a prompt appears or the stack is empty. */
  const advance = async () => {
    for (let i = 0; i < 10; i++) {
      await tick();
      if (pending().length) return pending()[0];
      if (!(game.state.stack || []).length) return undefined;
      await h[String(game.state.priority || 'p1')].passPriority({ gameId });
    }
    return pending()[0];
  };
  const cast = async (cardId = 'sp') => {
    await h.p1.requestCastSpell({ gameId, cardId });
    await tick();
    const pay = pending()[0];
    if (pay?.type === 'mana_payment_choice') await answer(pay, { payment: [] });
    return advance();
  };
  const replay = async () => {
    game.reset(true);
    await game.replayAsync(transformDbEventsForReplay(getEvents(gameId) as any), { yieldEvery: 100000 });
  };
  const zone = (z: string, pid = 'p1') => ((z === 'library' ? game.libraries.get(pid) : game.state.zones[pid][z]) || []).map((c: any) => String(c.id));
  return { gameId, game, io, h, emitted, pending, errors, answer, cancel, advance, cast, replay, zone };
}
type Table = ReturnType<typeof setup>;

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

async function expectCancelRejected(t: Table, step: any) {
  const before = fullSnapshot(t.game);
  const mark = t.errors().length;
  const seen = t.emitted.length;
  await t.cancel(step);
  expect(t.errors().slice(mark).map((e) => e.code)).toEqual(['STEP_MANDATORY']);
  expect(t.pending().map((s) => s.id)).toContain(step.id);
  expect(t.emitted.slice(seen).some((e) => e.event === 'resolutionStepPrompt' && e.payload.step.id === step.id)).toBe(true);
  const again = t.emitted.length;
  await t.answer(step, [], { cancelled: true });
  expect(t.errors().slice(mark).map((e) => e.code)).toEqual(['STEP_MANDATORY', 'STEP_MANDATORY']);
  expect(t.pending().map((s) => s.id)).toContain(step.id);
  expect(t.emitted.slice(again).some((e) => e.event === 'resolutionStepPrompt' && e.payload.step.id === step.id)).toBe(true);
  expect(fullSnapshot(t.game)).toEqual(before);
}
const life = (t: Table) => t.game.state.life?.p1 ?? t.game.state.players[0].life;
const boardNames = (t: Table) => (t.game.state.battlefield as any[]).map((p) => p.card?.name).sort();
const digest = (t: Table) => ({
  hand: t.zone('hand'), graveyard: t.zone('graveyard'), library: t.zone('library'), board: boardNames(t),
  life: life(t), stack: (t.game.state.stack || []).length, pending: t.pending().map((s) => s.type),
});
async function expectNoReplayDrift(t: Table) {
  const live = digest(t);
  await t.replay();
  expect(digest(t)).toEqual(live);
}
const mayGain = () => creature('When this creature enters, you may gain 3 life.');
const maySearch = () => creature('When this creature enters, you may search your library for a creature card, reveal it, put it into your hand, then shuffle.');

describe('squad cost prompt cancel', () => {
  it.each(['cancelResolutionStep', 'cancelled'])('%s rolls the whole cast back', async (route) => {
    const t = setup({ hand: [card('squad', 'sp', 'hand')] });
    const before = fullSnapshot(t.game);
    const step = await t.cast();
    expect(step?.type).toBe('squad_cost_payment');
    expect(shown(t, step)).toMatchObject({ cancellable: true });
    if (route === 'cancelled') await t.answer(step, [], { cancelled: true }); else await t.cancel(step);
    expect(t.errors()).toEqual([]);
    expect(t.pending()).toEqual([]);
    expect(t.zone('hand')).toEqual(['sp']);
    expect(t.game.state.stack).toHaveLength(0);
    expect(fullSnapshot(t.game)).toEqual(before);
    await t.replay();
    expect(t.pending()).toEqual([]);
    expect(Object.keys(t.game.state.pendingSpellCasts || {})).toEqual([]);
    expect(t.zone('hand')).toEqual(['sp']);
  });

  it('the spell can be cast again after cancelling', async () => {
    const t = setup({ hand: [card('squad', 'sp', 'hand')] });
    await t.cancel(await t.cast());
    const step = await t.cast();
    expect(step?.type).toBe('squad_cost_payment');
    await t.answer(step, 1);
    const pay = t.pending()[0];
    if (pay?.type === 'mana_payment_choice') await t.answer(pay, { payment: [] });
    expect(await t.advance()).toBeUndefined();
    expect(t.errors()).toEqual([]);
    expect(boardNames(t).filter((n) => n === 'Ultramarines Honour Guard')).toHaveLength(2);
  });
});

describe('option choices during resolution', () => {
  it('a "you may" choice rejects Cancel and accepts the decline option', async () => {
    const t = setup({ hand: [mayGain()] });
    const step = await t.cast();
    expect(step?.type, JSON.stringify(t.errors())).toBe('option_choice');
    expect(shown(t, step)).toMatchObject({ resolutionTimeChoice: true, cancellable: false, canDecline: true });
    const decline = shown(t, step).declineChoiceId;
    expect(step.options.map((o: any) => o.id)).toContain(decline);
    await expectCancelRejected(t, step);
    await t.answer(step, [decline]);
    expect(await t.advance()).toBeUndefined();
    expect(life(t)).toBe(40);
  });

  it('declined: true is the same answer as the decline option', async () => {
    const t = setup({ hand: [mayGain()] });
    const step = await t.cast();
    await t.answer(step, [], { declined: true });
    expect(t.errors()).toEqual([]);
    expect(await t.advance()).toBeUndefined();
    expect(life(t)).toBe(40);
  });

  it('accepting still works', async () => {
    const t = setup({ hand: [mayGain()] });
    const step = await t.cast();
    await t.answer(step, [step.options[0].id]);
    expect(await t.advance()).toBeUndefined();
    expect(life(t)).toBe(43);
  });

  it('a mandatory mode choice cannot be cancelled or declined', async () => {
    const t = setup({ hand: [creature('When this creature enters, choose one \u2014\n\u2022 You gain 3 life.\n\u2022 Draw a card.')] });
    const step = await t.cast();
    expect(['mode_selection', 'modal_choice']).toContain(step?.type);
    expect(shown(t, step)).toMatchObject({ resolutionTimeChoice: true, cancellable: false, canDecline: false });
    await expectCancelRejected(t, step);
    await t.answer(step, [], { declined: true });
    expect(t.errors().at(-1)?.code).toBe('INVALID_SELECTION');
    expect(t.pending().map((s) => s.id)).toEqual([step.id]);
    await t.answer(step, [(step.modes || step.options)[0].id]);
    expect(await t.advance()).toBeUndefined();
    expect(life(t)).toBe(43);
  });

  it('a cast-time option prompt can still be cancelled', async () => {
    const t = setup({ hand: [card('offspring', 'sp', 'hand')] });
    const step = await t.cast();
    expect(step?.offspringCastChoice).toBe(true);
    expect(shown(t, step).resolutionTimeChoice).toBeUndefined();
    await t.cancel(step);
    expect(t.errors()).toEqual([]);
    expect(t.pending()).toEqual([]);
  });
});

describe('library searches during resolution', () => {
  it('a search for a stated quality rejects Cancel and may fail to find', async () => {
    const t = setup({ hand: [card('rampant', 'sp', 'hand')] });
    const step = await t.cast();
    expect(step?.type).toBe('library_search');
    expect(t.pending().map((s) => s.description)).toHaveLength(1);
    expect(shown(t, step)).toMatchObject({ resolutionTimeChoice: true, cancellable: false, canDecline: true, minSelections: 0 });
    await expectCancelRejected(t, step);
    await t.answer(step, []);
    expect(await t.advance()).toBeUndefined();
    expect(t.zone('library')).toHaveLength(6);
    expect(boardNames(t)).not.toContain('Forest');
    expect(t.zone('graveyard')).toEqual(['sp']);
    await expectNoReplayDrift(t);
  });

  it('an activated search follows the same rule', async () => {
    const t = setup({ board: [perm('wilds', 'w', 'p1')] });
    await t.h.p1.activateBattlefieldAbility({ gameId: t.gameId, permanentId: 'w', abilityId: 'w_card-ability-0' });
    const step = await t.advance();
    expect(step?.type, JSON.stringify(t.errors())).toBe('library_search');
    await expectCancelRejected(t, step);
    await t.answer(step, [], { declined: true });
    expect(await t.advance()).toBeUndefined();
    expect(t.zone('library')).toHaveLength(6);
  });

  it('a search for "a card" must find one', async () => {
    const t = setup({ hand: [card('tutor', 'sp', 'hand')] });
    const step = await t.cast();
    expect(step?.type).toBe('library_search');
    expect(shown(t, step)).toMatchObject({ resolutionTimeChoice: true, cancellable: false, canDecline: false, minSelections: 1 });
    await expectCancelRejected(t, step);
    await t.answer(step, []);
    expect(t.errors().at(-1)?.code).toBe('INVALID_SELECTION_COUNT');
    await t.answer(step, [], { declined: true });
    expect(t.errors().at(-1)?.code).toBe('INVALID_SELECTION');
    expect(t.pending().map((s) => s.id)).toEqual([step.id]);
    await t.answer(step, ['p1_lib_1']);
    expect(await t.advance()).toBeUndefined();
    expect(t.zone('hand')).toEqual(['p1_lib_1']);
  });

  it('a "you may search" trigger can be declined', async () => {
    const t = setup({ hand: [maySearch()] });
    let step = await t.cast();
    expect(step, JSON.stringify(t.errors())).toBeTruthy();
    await expectCancelRejected(t, step);
    expect(shown(t, step).canDecline).toBe(true);
    await t.answer(step, [], { declined: true });
    step = await t.advance();
    expect(step).toBeUndefined();
    expect(t.zone('hand')).toEqual([]);
  });
});

async function timeOut(t: Table, step: any) {
  initializePriorityResolutionHandler(t.io);
  step.timeoutMs = 20;
  scheduleResolutionStepTimeoutForGame(t.gameId, step);
  for (let i = 0; i < 100 && t.pending().some((s) => s.id === step.id); i++) await new Promise((r) => setTimeout(r, 10));
  await new Promise((r) => setTimeout(r, 50));
  const done = (ResolutionQueueManager.getQueue(t.gameId).completedSteps as any[]).find((s) => s.id === step.id);
  expect(done?.response, 'timed-out step was answered, not dropped').toBeTruthy();
  expect((getEvents(t.gameId) as any[]).some((e) => e.type === 'resolutionStepTimeoutRecovery')).toBe(false);
  return done.response;
}

describe('timeouts on resolution choices', () => {
  it('an optional target choice defaults to none', async () => {
    const t = setup({ active: true, hand: [card('duneblast', 'sp', 'hand')] });
    const response = await timeOut(t, await t.cast());
    expect(response.selections).toEqual([]);
    expect(await t.advance()).toBeUndefined();
    expect(boardNames(t)).toEqual([]);
    await expectNoReplayDrift(t);
  });

  it('a "you may" option defaults to decline', async () => {
    const t = setup({ active: true, hand: [mayGain()] });
    await timeOut(t, await t.cast());
    expect(await t.advance()).toBeUndefined();
    expect(life(t)).toBe(40);
    await expectNoReplayDrift(t);
  });

  it('a mandatory search takes a legal card', async () => {
    const t = setup({ active: true, hand: [card('tutor', 'sp', 'hand')] });
    const response = await timeOut(t, await t.cast());
    expect(response.selections).toHaveLength(1);
    expect(await t.advance()).toBeUndefined();
    expect(t.zone('hand')).toEqual([...response.selections]);
    await expectNoReplayDrift(t);
  });
});

describe('Yidaro, Wandering Monster', () => {
  const cycle = async (t: Table, id: string) => {
    await t.h.p1.activateCycling({ gameId: t.gameId, cardId: id, abilityId: 'cycling' });
    await tick();
    expect(t.errors()).toEqual([]);
  };
  const count = (t: Table) => t.game.state.cyclesByCardName?.p1?.['yidaro, wandering monster'];

  it('records the cycle and shuffles the card into the library', async () => {
    const t = setup({ hand: [card('yidaro', 'y1', 'hand')] });
    await cycle(t, 'y1');
    expect(count(t)).toBe(1);
    expect(await t.advance()).toBeUndefined();
    expect(t.zone('graveyard')).toEqual([]);
    expect([...t.zone('library'), ...t.zone('hand')]).toContain('y1');
    expect(t.zone('hand')).toHaveLength(1);
    await expectNoReplayDrift(t);
    expect(count(t)).toBe(1);
  });

  it('the fourth cycle puts it onto the battlefield', async () => {
    const t = setup({ hand: ['y1', 'y2', 'y3', 'y4'].map((id) => card('yidaro', id, 'hand')) });
    for (const id of ['y1', 'y2', 'y3']) {
      await cycle(t, id);
      expect(await t.advance()).toBeUndefined();
      expect(boardNames(t)).not.toContain('Yidaro, Wandering Monster');
    }
    await cycle(t, 'y4');
    expect(count(t)).toBe(4);
    expect(await t.advance()).toBeUndefined();
    expect(boardNames(t)).toContain('Yidaro, Wandering Monster');
    expect(t.zone('graveyard')).toEqual([]);
    await expectNoReplayDrift(t);
    expect(count(t)).toBe(4);
  });
});
