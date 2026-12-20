import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { PlayerID } from '../../shared/src/index.js';
import { createGameIfNotExists, deleteGame, getEvents, initDb } from '../src/db/index.js';
import { ensureLocalCardLookupIndexSync, lookupLocalCardByNameSync } from '../src/services/localCardLookup.js';
import { resolveCastSpellParsedTargeting } from '../src/socket/game-actions-handlers/gameActionsCastSpellParsedTargeting.js';
import { registerResolutionHandlers } from '../src/socket/resolution.js';
import { games } from '../src/socket/socket.js';
import { ensureGame } from '../src/socket/util.js';
import { fireDrawStepDelayedUnlessPayTriggers } from '../src/state/modules/oracleIrDrawStepDelayedUnlessPay.js';
import { executeTriggerEffect } from '../src/state/modules/stackExecuteTriggerEffectUtils.js';
import { resolveTopOfStack } from '../src/state/modules/stackResolveTopOfStackUtils.js';
import { extractTriggerEffectAfterPrefix } from '../../rules-engine/src/triggerEffectTextExtraction.js';
import '../src/state/modules/priority.js';
import { ResolutionQueueManager, ResolutionStepType } from '../src/state/resolution/index.js';
import { createInitialGameState } from '../src/state/index.js';

type Handler = (payload: Record<string, unknown>) => unknown;

function createIo() {
  return {
    to: () => ({ emit: () => undefined }),
    emit: () => undefined,
    sockets: { sockets: new Map() },
  };
}

function createSocket(playerId: string, gameId: string) {
  const handlers: Record<string, Handler> = {};
  const socket = {
    data: { spectator: false, playerId, gameId },
    rooms: new Set<string>([gameId]),
    on: (ev: string, fn: Handler) => {
      handlers[ev] = fn;
    },
    emit: () => undefined,
  };
  return { socket, handlers };
}

function liveOracle(name: string): string {
  const card = lookupLocalCardByNameSync(name) as { oracle_text?: string } | null;
  const text = String(card?.oracle_text || '').trim();
  if (!text) throw new Error(`Missing live oracle text for ${name}`);
  return text;
}

function triggerEffect(name: string, needle: string): string {
  const text = liveOracle(name);
  const index = text.toLowerCase().indexOf(needle.toLowerCase());
  if (index < 0) throw new Error(`Missing "${needle}" in ${name}`);
  return extractTriggerEffectAfterPrefix(text, index);
}

function lifeOf(game: any, playerId: string): number {
  return Number(game.state.life?.[playerId] ?? game.state.players.find((player: any) => player.id === playerId)?.life ?? 0);
}

function pending(gameId: string) {
  return (ResolutionQueueManager.getQueue(gameId).steps as any[]).filter((step) => step.status !== 'completed');
}

describe('punisher, repeat, delayed unless-pay, Mana Clash, and cleave', () => {
  const gameId = 'test_oracle_ir_punisher_repeat_cleave';
  const p1 = 'p1' as PlayerID;
  const p2 = 'p2' as PlayerID;
  const previousSpellPrimary = process.env.ORACLE_IR_SPELL_PRIMARY;
  const previousTriggerPrimary = process.env.ORACLE_IR_TRIGGER_PRIMARY;
  const originalRandom = Math.random;

  beforeAll(async () => {
    await initDb();
    ensureLocalCardLookupIndexSync();
  });

  beforeEach(async () => {
    process.env.ORACLE_IR_SPELL_PRIMARY = '1';
    process.env.ORACLE_IR_TRIGGER_PRIMARY = '1';
    delete process.env.ORACLE_IR_SPELL_LEGACY;
    delete process.env.ORACLE_IR_TRIGGER_LEGACY;
    ResolutionQueueManager.removeQueue(gameId);
    games.delete(gameId as any);
    try {
      await deleteGame(gameId);
    } catch {
      // test-only cleanup
    }
  });

  afterEach(async () => {
    Math.random = originalRandom;
    if (previousSpellPrimary === undefined) delete process.env.ORACLE_IR_SPELL_PRIMARY;
    else process.env.ORACLE_IR_SPELL_PRIMARY = previousSpellPrimary;
    if (previousTriggerPrimary === undefined) delete process.env.ORACLE_IR_TRIGGER_PRIMARY;
    else process.env.ORACLE_IR_TRIGGER_PRIMARY = previousTriggerPrimary;
    ResolutionQueueManager.removeQueue(gameId);
    games.delete(gameId as any);
    try {
      await deleteGame(gameId);
    } catch {
      // test-only cleanup
    }
  });

  function boot(overrides: Record<string, unknown> = {}) {
    createGameIfNotExists(gameId, 'commander', 40, undefined, p1);
    const game = ensureGame(gameId) as any;
    if (!game) throw new Error('ensureGame returned undefined');
    games.set(gameId as any, game);
    Object.assign(game.state as any, {
      players: [
        { id: p1, name: 'P1', spectator: false, life: 40, hand: [], library: [], graveyard: [], exile: [] },
        { id: p2, name: 'P2', spectator: false, life: 40, hand: [], library: [], graveyard: [], exile: [] },
      ],
      life: { [p1]: 40, [p2]: 40 },
      turnPlayer: p1,
      priority: p1,
      battlefield: [],
      stack: [],
      zones: {
        [p1]: { hand: [], handCount: 0, library: [], libraryCount: 0, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
        [p2]: { hand: [], handCount: 0, library: [], libraryCount: 0, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
      },
      ...overrides,
    });
    (game as any).libraries = new Map([[p1, []], [p2, []]]);
    const io = createIo();
    const sockets = {
      p1: createSocket(p1, gameId),
      p2: createSocket(p2, gameId),
    };
    for (const entry of Object.values(sockets)) {
      registerResolutionHandlers(io as never, entry.socket as never);
    }
    (game as any).ctx = { ...(game as any).ctx, io, gameId, state: game.state };
    return { game, sockets };
  }

  function spellStack(name: string, extra: Record<string, unknown> = {}) {
    const card = lookupLocalCardByNameSync(name) as any;
    return {
      id: `${name}-stack`,
      type: 'spell',
      controller: p1,
      owner: p1,
      card: { ...card, id: `${name}-card`, oracle_text: liveOracle(name) },
      targets: [],
      ...extra,
    };
  }

  it('lets Feed the Clan gain 5, or 10 with ferocious', () => {
    const plain = boot({ stack: [spellStack('Feed the Clan')] });
    resolveTopOfStack(plain.game);
    expect(lifeOf(plain.game, p1)).toBe(45);

    ResolutionQueueManager.removeQueue(gameId);
    const ferocious = boot({
      battlefield: [{
        id: 'brute',
        controller: p1,
        owner: p1,
        card: { id: 'brute-card', name: 'Hill Giant', type_line: 'Creature — Giant', power: '4', toughness: '3' },
      }],
      stack: [spellStack('Feed the Clan')],
    });
    resolveTopOfStack(ferocious.game);
    expect(lifeOf(ferocious.game, p1)).toBe(50);
  });

  it('draws for Winged Portent unpaid flying creatures and paid creatures', () => {
    const library = [
      { id: 'lib1', name: 'Forest', type_line: 'Basic Land — Forest' },
      { id: 'lib2', name: 'Island', type_line: 'Basic Land — Island' },
    ];
    const battlefield = [
      { id: 'flyer', controller: p1, owner: p1, card: { id: 'flyer-card', name: 'Birds of Paradise', type_line: 'Creature — Bird', oracle_text: 'Flying', power: '0', toughness: '1' } },
      { id: 'bear', controller: p1, owner: p1, card: { id: 'bear-card', name: 'Grizzly Bears', type_line: 'Creature — Bear', power: '2', toughness: '2' } },
    ];
    const unpaid = boot({
      players: [
        { id: p1, name: 'P1', spectator: false, life: 40, hand: [], library: library.map((card) => ({ ...card })), graveyard: [], exile: [] },
        { id: p2, name: 'P2', spectator: false, life: 40, hand: [], library: [], graveyard: [], exile: [] },
      ],
      battlefield,
      stack: [spellStack('Winged Portent')],
    });
    unpaid.game.libraries = new Map([[p1, library.map((card) => ({ ...card }))], [p2, []]]);
    resolveTopOfStack(unpaid.game);
    const unpaidHand = unpaid.game.state.zones?.[p1]?.hand || unpaid.game.state.players.find((player: any) => player.id === p1)?.hand || [];
    expect(unpaidHand).toHaveLength(1);

    ResolutionQueueManager.removeQueue(gameId);
    const paid = boot({
      players: [
        { id: p1, name: 'P1', spectator: false, life: 40, hand: [], library: library.map((card) => ({ ...card })), graveyard: [], exile: [] },
        { id: p2, name: 'P2', spectator: false, life: 40, hand: [], library: [], graveyard: [], exile: [] },
      ],
      battlefield,
      stack: [spellStack('Winged Portent', { alternateCostId: 'cleave', card: { ...(lookupLocalCardByNameSync('Winged Portent') as any), id: 'wing-paid', oracle_text: liveOracle('Winged Portent'), alternateCostId: 'cleave' } })],
    });
    paid.game.libraries = new Map([[p1, library.map((card) => ({ ...card }))], [p2, []]]);
    resolveTopOfStack(paid.game);
    const paidHand = paid.game.state.zones?.[p1]?.hand || paid.game.state.players.find((player: any) => player.id === p1)?.hand || [];
    expect(paidHand).toHaveLength(2);
  });

  it('keeps unpaid Alchemist\'s Retrieval on permanents you control and drops that restriction for paid cleave', () => {
    const unpaid = resolveCastSpellParsedTargeting({
      cardName: "Alchemist's Retrieval",
      oracleText: liveOracle("Alchemist's Retrieval"),
    });
    const paid = resolveCastSpellParsedTargeting({
      cardName: "Alchemist's Retrieval",
      oracleText: liveOracle("Alchemist's Retrieval"),
      alternateCostId: 'cleave',
    });
    expect(String(unpaid.targetReqs?.targetDescription || unpaid.spellSpec?.targetDescription || '')).toMatch(/you control/i);
    expect(String(paid.targetReqs?.targetDescription || paid.spellSpec?.targetDescription || '')).not.toMatch(/you control/i);
  });

  it('deals Mana Clash damage to tails and repeats until both coins are heads', () => {
    const flips = [0.9, 0.1, 0.1, 0.1];
    Math.random = () => flips.shift() ?? 0.1;
    const { game } = boot({
      stack: [spellStack('Mana Clash', { targets: [{ id: p2, kind: 'player' }], targetPlayer: p2 })],
    });
    resolveTopOfStack(game);
    expect(lifeOf(game, p1)).toBe(39);
    expect(lifeOf(game, p2)).toBe(40);
  });

  it('makes Vampire Lacerator lose 1 unless an opponent has 10 or less life', () => {
    const high = boot({
      battlefield: [{ id: 'vamp', controller: p1, owner: p1, card: { ...(lookupLocalCardByNameSync('Vampire Lacerator') as any), id: 'vamp-card' } }],
    });
    executeTriggerEffect(high.game, p1, 'Vampire Lacerator', triggerEffect('Vampire Lacerator', 'you lose'), {
      id: 'vamp_upkeep',
      source: 'vamp',
      sourceId: 'vamp',
    });
    expect(lifeOf(high.game, p1)).toBe(39);

    const low = boot({
      life: { [p1]: 40, [p2]: 10 },
      players: [
        { id: p1, name: 'P1', spectator: false, life: 40, hand: [], library: [], graveyard: [], exile: [] },
        { id: p2, name: 'P2', spectator: false, life: 10, hand: [], library: [], graveyard: [], exile: [] },
      ],
      battlefield: [{ id: 'vamp', controller: p1, owner: p1, card: { ...(lookupLocalCardByNameSync('Vampire Lacerator') as any), id: 'vamp-card' } }],
    });
    executeTriggerEffect(low.game, p1, 'Vampire Lacerator', triggerEffect('Vampire Lacerator', 'you lose'), {
      id: 'vamp_upkeep',
      source: 'vamp',
      sourceId: 'vamp',
    });
    expect(lifeOf(low.game, p1)).toBe(40);
  });

  it('lets Rottenmouth Viper put a blight counter and prompt each opponent', async () => {
    const { game, sockets } = boot({
      battlefield: [
        { id: 'viper', controller: p1, owner: p1, counters: {}, card: { ...(lookupLocalCardByNameSync('Rottenmouth Viper') as any), id: 'viper-card' } },
        { id: 'p2-bear', controller: p2, owner: p2, card: { id: 'p2-bear-card', name: 'Grizzly Bears', type_line: 'Creature — Bear', power: '2', toughness: '2' } },
      ],
    });
    executeTriggerEffect(game, p1, 'Rottenmouth Viper', triggerEffect('Rottenmouth Viper', 'put a blight'), {
      id: 'viper_etb',
      source: 'viper',
      sourceId: 'viper',
    });
    expect(Number(game.state.battlefield.find((perm: any) => perm.id === 'viper')?.counters?.blight || 0)).toBe(1);
    const prompt = pending(gameId).find((step) => step.oracleIrUnlessSacrificesChoice === true);
    expect(prompt).toBeTruthy();
    expect(String(prompt.playerId)).toBe(p2);
    await sockets.p2.handlers.submitResolutionResponse({
      gameId,
      stepId: String(prompt.id),
      selections: ['decline'],
    });
    expect(lifeOf(game, p2)).toBe(36);
  });

  it('lets Soul Charmer gain 2 unless that creature\'s controller pays {2}', async () => {
    const { game, sockets } = boot({
      battlefield: [
        { id: 'soul', controller: p1, owner: p1, card: { ...(lookupLocalCardByNameSync('Soul Charmer') as any), id: 'soul-card' } },
        { id: 'p2-bear', controller: p2, owner: p2, card: { id: 'p2-bear-card', name: 'Grizzly Bears', type_line: 'Creature — Bear', power: '2', toughness: '2' } },
      ],
    });
    executeTriggerEffect(game, p1, 'Soul Charmer', triggerEffect('Soul Charmer', 'you gain'), {
      id: 'soul_hit',
      source: 'soul',
      sourceId: 'soul',
      targetPermanentId: 'p2-bear',
      targets: [{ id: 'p2-bear', kind: 'permanent' }],
    });
    const prompt = pending(gameId).find((step) => step.oracleIrUnlessPayChoice === true);
    expect(prompt).toBeTruthy();
    expect(String(prompt.playerId)).toBe(p2);
    await sockets.p2.handlers.submitResolutionResponse({
      gameId,
      stepId: String(prompt.id),
      selections: ['decline'],
    });
    expect(lifeOf(game, p1)).toBe(42);
  });

  it('prompts Archfiend of Spite\'s damage source controller to sacrifice that many permanents', async () => {
    const { game, sockets } = boot({
      battlefield: [
        { id: 'arch', controller: p1, owner: p1, card: { ...(lookupLocalCardByNameSync('Archfiend of Spite') as any), id: 'arch-card' } },
        { id: 'p2-a', controller: p2, owner: p2, card: { id: 'p2-a-card', name: 'Grizzly Bears', type_line: 'Creature — Bear', power: '2', toughness: '2' } },
        { id: 'p2-b', controller: p2, owner: p2, card: { id: 'p2-b-card', name: 'Grizzly Bears', type_line: 'Creature — Bear', power: '2', toughness: '2' } },
        { id: 'p2-c', controller: p2, owner: p2, card: { id: 'p2-c-card', name: 'Grizzly Bears', type_line: 'Creature — Bear', power: '2', toughness: '2' } },
      ],
    });
    executeTriggerEffect(game, p1, 'Archfiend of Spite', triggerEffect('Archfiend of Spite', "that source's controller"), {
      id: 'arch_hit',
      source: 'arch',
      sourceId: 'arch',
      targetPlayer: p2,
      damageAmount: 3,
      targets: [{ id: p2, kind: 'player' }],
    });
    const prompt = pending(gameId).find((step) => step.oracleIrUnlessSacrificesChoice === true);
    expect(prompt).toBeTruthy();
    expect(String(prompt.playerId)).toBe(p2);
    await sockets.p2.handlers.submitResolutionResponse({
      gameId,
      stepId: String(prompt.id),
      selections: ['decline'],
    });
    expect(lifeOf(game, p2)).toBe(37);
    expect(lifeOf(game, p1)).toBe(40);
    const replay = createInitialGameState(`${gameId}_arch_replay`) as any;
    Object.assign(replay.state, {
      players: [
        { id: p1, name: 'P1', spectator: false, life: 40, hand: [], library: [], graveyard: [], exile: [] },
        { id: p2, name: 'P2', spectator: false, life: 40, hand: [], library: [], graveyard: [], exile: [] },
      ],
      life: { [p1]: 40, [p2]: 40 },
      battlefield: [
        { id: 'arch', controller: p1, owner: p1, card: { id: 'arch-card', name: 'Archfiend of Spite', type_line: 'Creature — Demon' } },
        { id: 'p2-a', controller: p2, owner: p2, card: { id: 'p2-a-card', name: 'Grizzly Bears', type_line: 'Creature — Bear', power: '2', toughness: '2' } },
        { id: 'p2-b', controller: p2, owner: p2, card: { id: 'p2-b-card', name: 'Grizzly Bears', type_line: 'Creature — Bear', power: '2', toughness: '2' } },
        { id: 'p2-c', controller: p2, owner: p2, card: { id: 'p2-c-card', name: 'Grizzly Bears', type_line: 'Creature — Bear', power: '2', toughness: '2' } },
      ],
    });
    replay.replay(getEvents(gameId).map((event: any) => ({ type: event.type, ...(event.payload || {}) })));
    expect(lifeOf(replay, p2)).toBe(37);
    expect(lifeOf(replay, p2)).not.toBe(34);
  });

  it('schedules Glass Asp delayed unless-pay and fires it on that player\'s draw step', async () => {
    const { game, sockets } = boot({
      battlefield: [{ id: 'asp', controller: p1, owner: p1, card: { ...(lookupLocalCardByNameSync('Glass Asp') as any), id: 'asp-card' } }],
    });
    const start = getEvents(gameId).length;
    executeTriggerEffect(game, p1, 'Glass Asp', triggerEffect('Glass Asp', 'that player loses'), {
      id: 'asp_hit',
      source: 'asp',
      sourceId: 'asp',
      targetPlayer: p2,
      targets: [{ id: p2, kind: 'player' }],
    });
    expect((game.state.delayedTriggerRegistry?.triggers || []).length).toBe(1);
    const scheduled = getEvents(gameId).slice(start).map((event: any) => ({ type: event.type, ...(event.payload || {}) }));
    expect(scheduled.some((event: any) => event.type === 'executeEffect' && event.effectType === 'registerDelayedTrigger')).toBe(true);

    const replay = createInitialGameState(`${gameId}_glass_schedule`) as any;
    Object.assign(replay.state, {
      players: [
        { id: p1, name: 'P1', spectator: false, life: 40, hand: [], library: [], graveyard: [], exile: [] },
        { id: p2, name: 'P2', spectator: false, life: 40, hand: [], library: [], graveyard: [], exile: [] },
      ],
      life: { [p1]: 40, [p2]: 40 },
      battlefield: [{ id: 'asp', controller: p1, owner: p1, card: { id: 'asp-card', name: 'Glass Asp', type_line: 'Creature — Snake' } }],
    });
    replay.replay(scheduled);
    expect((replay.state.delayedTriggerRegistry?.triggers || []).length).toBe(1);

    fireDrawStepDelayedUnlessPayTriggers(game, p2);
    const prompt = pending(gameId).find((step) => step.oracleIrUnlessPayChoice === true);
    expect(prompt).toBeTruthy();
    await sockets.p2.handlers.submitResolutionResponse({
      gameId,
      stepId: String(prompt.id),
      selections: ['decline'],
    });
    expect(lifeOf(game, p2)).toBe(38);
    expect((game.state.delayedTriggerRegistry?.triggers || []).length).toBe(0);

    const events = getEvents(gameId).slice(start).map((event: any) => ({ type: event.type, ...(event.payload || {}) }));
    const fired = createInitialGameState(`${gameId}_glass_fire`) as any;
    Object.assign(fired.state, {
      players: [
        { id: p1, name: 'P1', spectator: false, life: 40, hand: [], library: [], graveyard: [], exile: [] },
        { id: p2, name: 'P2', spectator: false, life: 40, hand: [], library: [], graveyard: [], exile: [] },
      ],
      life: { [p1]: 40, [p2]: 40 },
      battlefield: [{ id: 'asp', controller: p1, owner: p1, card: { id: 'asp-card', name: 'Glass Asp', type_line: 'Creature — Snake' } }],
    });
    fired.replay(events);
    expect(lifeOf(fired, p2)).toBe(38);
    expect(lifeOf(fired, p2)).not.toBe(36);
  });

  it('resolves Forbidden Ritual sacrifice, unless, and optional repeat', async () => {
    const { game, sockets } = boot({
      battlefield: [
        { id: 'p1-bear', controller: p1, owner: p1, card: { id: 'p1-bear-card', name: 'Grizzly Bears', type_line: 'Creature — Bear', power: '2', toughness: '2' } },
        { id: 'p2-bear', controller: p2, owner: p2, card: { id: 'p2-bear-card', name: 'Grizzly Bears', type_line: 'Creature — Bear', power: '2', toughness: '2' } },
      ],
      stack: [spellStack('Forbidden Ritual', { targets: [{ id: p2, kind: 'player' }], targetPlayer: p2 })],
    });
    resolveTopOfStack(game);
    const sacrifice = pending(gameId).find((step) => step.type === ResolutionStepType.TARGET_SELECTION);
    if (sacrifice) {
      await sockets.p1.handlers.submitResolutionResponse({
        gameId,
        stepId: String(sacrifice.id),
        selections: ['p1-bear'],
      });
    }
    expect(game.state.battlefield.some((perm: any) => perm.id === 'p1-bear')).toBe(false);
    const unless = pending(gameId).find((step) => step.oracleIrUnlessSacrificesChoice === true);
    expect(unless).toBeTruthy();
    await sockets.p2.handlers.submitResolutionResponse({
      gameId,
      stepId: String(unless.id),
      selections: ['decline'],
    });
    expect(lifeOf(game, p2)).toBe(38);
    const repeat = pending(gameId).find((step) => step.oracleIrRepeatProcessChoice === true);
    expect(repeat).toBeTruthy();
    await sockets.p1.handlers.submitResolutionResponse({
      gameId,
      stepId: String(repeat.id),
      selections: ['decline'],
    });
    expect(pending(gameId).some((step) => step.oracleIrRepeatProcessChoice === true)).toBe(false);
    const replay = createInitialGameState(`${gameId}_ritual_replay`) as any;
    Object.assign(replay.state, {
      players: [
        { id: p1, name: 'P1', spectator: false, life: 40, hand: [], library: [], graveyard: [], exile: [] },
        { id: p2, name: 'P2', spectator: false, life: 40, hand: [], library: [], graveyard: [], exile: [] },
      ],
      life: { [p1]: 40, [p2]: 40 },
      battlefield: [
        { id: 'p1-bear', controller: p1, owner: p1, card: { id: 'p1-bear-card', name: 'Grizzly Bears', type_line: 'Creature — Bear', power: '2', toughness: '2' } },
        { id: 'p2-bear', controller: p2, owner: p2, card: { id: 'p2-bear-card', name: 'Grizzly Bears', type_line: 'Creature — Bear', power: '2', toughness: '2' } },
      ],
    });
    replay.replay(getEvents(gameId).map((event: any) => ({ type: event.type, ...(event.payload || {}) })));
    expect(lifeOf(replay, p2)).toBe(38);
    expect(lifeOf(replay, p2)).not.toBe(36);
  });

  it('lets Mind Bomb deal 3 minus each player\'s discarded cards', async () => {
    const p1Hand = [{ id: 'p1-opt', name: 'Opt', type_line: 'Instant', zone: 'hand' }];
    const p2Hand = [
      { id: 'p2-opt', name: 'Opt', type_line: 'Instant', zone: 'hand' },
      { id: 'p2-opt-2', name: 'Opt', type_line: 'Instant', zone: 'hand' },
    ];
    const { game, sockets } = boot({
      players: [
        { id: p1, name: 'P1', spectator: false, life: 40, hand: p1Hand.map((card) => ({ ...card })), library: [], graveyard: [], exile: [] },
        { id: p2, name: 'P2', spectator: false, life: 40, hand: p2Hand.map((card) => ({ ...card })), library: [], graveyard: [], exile: [] },
      ],
      zones: {
        [p1]: { hand: p1Hand.map((card) => ({ ...card })), handCount: 1, library: [], libraryCount: 0, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
        [p2]: { hand: p2Hand.map((card) => ({ ...card })), handCount: 2, library: [], libraryCount: 0, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
      },
      stack: [spellStack('Mind Bomb')],
    });
    resolveTopOfStack(game);
    for (let guard = 0; guard < 6; guard += 1) {
      const prompt = pending(gameId)[0];
      if (!prompt) break;
      const playerId = String(prompt.playerId) === p2 ? p2 : p1;
      const socket = sockets[playerId];
      expect(prompt.type).toBe(ResolutionStepType.DISCARD_SELECTION);
      const discardId = playerId === p2 ? 'p2-opt' : undefined;
      await socket.handlers.submitResolutionResponse({
        gameId,
        stepId: String(prompt.id),
        selections: discardId ? [discardId] : [],
      });
    }
    expect(lifeOf(game, p1)).toBe(37);
    expect(lifeOf(game, p2)).toBe(38);
    const replay = createInitialGameState(`${gameId}_bomb_replay`) as any;
    Object.assign(replay.state, {
      players: [
        { id: p1, name: 'P1', spectator: false, life: 40, hand: p1Hand.map((card) => ({ ...card })), library: [], graveyard: [], exile: [] },
        { id: p2, name: 'P2', spectator: false, life: 40, hand: p2Hand.map((card) => ({ ...card })), library: [], graveyard: [], exile: [] },
      ],
      life: { [p1]: 40, [p2]: 40 },
      zones: {
        [p1]: { hand: p1Hand.map((card) => ({ ...card })), handCount: 1, library: [], libraryCount: 0, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
        [p2]: { hand: p2Hand.map((card) => ({ ...card })), handCount: 2, library: [], libraryCount: 0, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
      },
    });
    replay.replay(getEvents(gameId).map((event: any) => ({ type: event.type, ...(event.payload || {}) })));
    expect(lifeOf(replay, p1)).toBe(37);
    expect(lifeOf(replay, p2)).toBe(38);
    expect(lifeOf(replay, p1)).not.toBe(34);
  });
});
