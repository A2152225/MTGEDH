import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { PlayerID } from '../../shared/src/index.js';
import { createGameIfNotExists, deleteGame, getEvents, initDb } from '../src/db/index.js';
import { ensureLocalCardLookupIndexSync, lookupLocalCardByNameSync } from '../src/services/localCardLookup.js';
import { registerResolutionHandlers } from '../src/socket/resolution.js';
import { games } from '../src/socket/socket.js';
import { ensureGame } from '../src/socket/util.js';
import { executeTriggerEffect } from '../src/state/modules/stackExecuteTriggerEffectUtils.js';
import { resolveTopOfStack } from '../src/state/modules/stackResolveTopOfStackUtils.js';
import { extractTriggerEffectAfterPrefix } from '../../rules-engine/src/triggerEffectTextExtraction.js';
import '../src/state/modules/priority.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';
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

function radOf(game: any, playerId: string): number {
  const player = game.state.players.find((entry: any) => entry.id === playerId);
  return Number(player?.counters?.rad ?? player?.radCounters ?? game.state.radCounters?.[playerId] ?? 0);
}

function pending(gameId: string) {
  return (ResolutionQueueManager.getQueue(gameId).steps as any[]).filter((step) => step.status !== 'completed');
}

function names(cards: any[] | undefined): string[] {
  return (cards || []).map((card) => String(card?.name || card?.card?.name || '')).filter(Boolean);
}

describe('commander canary copy, counter, sacrifice, and amount holes', () => {
  const gameId = 'test_oracle_ir_canary_hole_copy_counter_amounts';
  const p1 = 'p1' as PlayerID;
  const p2 = 'p2' as PlayerID;
  const previousSpellPrimary = process.env.ORACLE_IR_SPELL_PRIMARY;
  const previousTriggerPrimary = process.env.ORACLE_IR_TRIGGER_PRIMARY;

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

  function replayFrom(seed: Record<string, unknown>) {
    const replay = createInitialGameState(`${gameId}_replay`) as any;
    const life = {
      [p1]: 40,
      [p2]: 40,
      ...((seed.life as Record<string, number> | undefined) || {}),
    };
    replay.state.life = replay.state.life || {};
    Object.assign(replay.state.life, life);
    if (replay.ctx?.life && replay.ctx.life !== replay.state.life) {
      Object.assign(replay.ctx.life, life);
    } else if (replay.ctx) {
      replay.ctx.life = replay.state.life;
    }
    Object.assign(replay.state, {
      players: [
        { id: p1, name: 'P1', spectator: false, life: life[p1], hand: [], library: [], graveyard: [], exile: [] },
        { id: p2, name: 'P2', spectator: false, life: life[p2], hand: [], library: [], graveyard: [], exile: [] },
      ],
      ...seed,
      life: replay.state.life,
    });
    replay.replay(getEvents(gameId).map((event: any) => ({ type: event.type, ...(event.payload || {}) })));
    return replay;
  }

  it('counters a mana-value-4 spell with Disdainful Stroke and leaves a cheaper spell', () => {
    const countered = boot({
      battlefield: [{ id: 'bear', controller: p1, owner: p1, card: { id: 'bear-card', name: 'Grizzly Bears', type_line: 'Creature — Bear', power: '2', toughness: '2' } }],
      stack: [
        { id: 'wrath', type: 'spell', controller: p2, owner: p2, card: { id: 'wrath-card', name: 'Wrath of God', type_line: 'Sorcery', cmc: 4, manaValue: 4, oracle_text: 'Destroy all creatures.' } },
        spellStack('Disdainful Stroke', { targets: [{ id: 'wrath', kind: 'spell' }], targetSpellId: 'wrath' }),
      ],
    });
    resolveTopOfStack(countered.game);
    expect(names(countered.game.state.battlefield).sort()).toEqual(['Grizzly Bears']);
    expect(names(countered.game.state.zones?.[p2]?.graveyard)).toContain('Wrath of God');

    ResolutionQueueManager.removeQueue(gameId);
    const cheap = boot({
      stack: [
        { id: 'bolt', type: 'spell', controller: p2, owner: p2, card: { id: 'bolt-card', name: 'Lightning Bolt', type_line: 'Instant', cmc: 1, manaValue: 1, oracle_text: 'Lightning Bolt deals 3 damage to any target.' } },
        spellStack('Disdainful Stroke', { targets: [{ id: 'bolt', kind: 'spell' }], targetSpellId: 'bolt' }),
      ],
    });
    resolveTopOfStack(cheap.game);
    expect((cheap.game.state.stack || []).map((item: any) => item.card?.name)).toContain('Lightning Bolt');
    expect(names(cheap.game.state.zones?.[p1]?.graveyard)).toContain('Disdainful Stroke');
  });

  it('counters a mana-value-1 spell with Minor Misstep', () => {
    const { game } = boot({
      stack: [
        { id: 'bolt', type: 'spell', controller: p2, owner: p2, card: { id: 'bolt-card', name: 'Lightning Bolt', type_line: 'Instant', cmc: 1, manaValue: 1, oracle_text: 'Lightning Bolt deals 3 damage to any target.' } },
        spellStack('Minor Misstep', { targets: [{ id: 'bolt', kind: 'spell' }], targetSpellId: 'bolt' }),
      ],
    });
    resolveTopOfStack(game);
    expect(game.state.stack || []).toEqual([]);
    expect(names(game.state.zones?.[p2]?.graveyard)).toContain('Lightning Bolt');
  });

  it('lets Protean Thaumaturge copy another creature and keep this ability', () => {
    const { game } = boot({
      battlefield: [
        { id: 'protean', controller: p1, owner: p1, power: 1, toughness: 1, card: { ...(lookupLocalCardByNameSync('Protean Thaumaturge') as any), id: 'protean-card', oracle_text: liveOracle('Protean Thaumaturge') } },
        { id: 'bear', controller: p2, owner: p2, power: 2, toughness: 2, card: { id: 'bear-card', name: 'Grizzly Bears', type_line: 'Creature — Bear', power: '2', toughness: '2' } },
      ],
    });
    executeTriggerEffect(game, p1, 'Protean Thaumaturge', triggerEffect('Protean Thaumaturge', 'you may have this creature become a copy'), {
      id: 'protean_copy',
      source: 'protean',
      sourceId: 'protean',
      targetPermanentId: 'bear',
      targetCreatureId: 'bear',
      targets: [{ id: 'bear', kind: 'permanent' }],
    });
    const protean = game.state.battlefield.find((perm: any) => perm.id === 'protean');
    expect(protean?.card?.name).toBe('Grizzly Bears');
    expect(String(protean?.card?.oracle_text || '')).toMatch(/become a copy of another target creature/i);
  });

  it('makes each player sacrifice an enchantment to Simplify and leaves creatures', () => {
    const { game } = boot({
      battlefield: [
        { id: 'p1-ench', controller: p1, owner: p1, card: { id: 'p1-ench-card', name: 'Pacifism', type_line: 'Enchantment — Aura' } },
        { id: 'p2-ench', controller: p2, owner: p2, card: { id: 'p2-ench-card', name: 'Pacifism', type_line: 'Enchantment — Aura' } },
        { id: 'bear', controller: p1, owner: p1, card: { id: 'bear-card', name: 'Grizzly Bears', type_line: 'Creature — Bear', power: '2', toughness: '2' } },
      ],
      stack: [spellStack('Simplify')],
    });
    resolveTopOfStack(game);
    expect(names(game.state.battlefield)).toEqual(['Grizzly Bears']);
    expect(names(game.state.zones?.[p1]?.graveyard)).toEqual(expect.arrayContaining(['Pacifism', 'Simplify']));
    expect(names(game.state.zones?.[p2]?.graveyard)).toContain('Pacifism');
  });

  it('makes each player sacrifice X lands of their choice to Tectonic Break', async () => {
    const { game, sockets } = boot({
      battlefield: [
        { id: 'l1', controller: p1, owner: p1, card: { id: 'l1c', name: 'Forest', type_line: 'Basic Land — Forest' } },
        { id: 'l2', controller: p1, owner: p1, card: { id: 'l2c', name: 'Forest', type_line: 'Basic Land — Forest' } },
        { id: 'l3', controller: p1, owner: p1, card: { id: 'l3c', name: 'Forest', type_line: 'Basic Land — Forest' } },
        { id: 'm1', controller: p2, owner: p2, card: { id: 'm1c', name: 'Island', type_line: 'Basic Land — Island' } },
        { id: 'm2', controller: p2, owner: p2, card: { id: 'm2c', name: 'Island', type_line: 'Basic Land — Island' } },
        { id: 'm3', controller: p2, owner: p2, card: { id: 'm3c', name: 'Island', type_line: 'Basic Land — Island' } },
      ],
      stack: [spellStack('Tectonic Break', { xValue: 2 })],
    });
    resolveTopOfStack(game);
    for (let guard = 0; guard < 6; guard += 1) {
      const prompt = pending(gameId)[0];
      if (!prompt) break;
      const playerId = String(prompt.playerId) === p2 ? p2 : p1;
      const optionIds = ((prompt.validTargets || prompt.options || prompt.targets || []) as any[])
        .map((entry) => String(entry?.id || entry?.permanentId || entry))
        .filter(Boolean);
      const selections = optionIds.slice(0, 2);
      await sockets[playerId].handlers.submitResolutionResponse({
        gameId,
        stepId: String(prompt.id),
        selections,
        cancelled: false,
      });
    }
    const remaining = (game.state.battlefield || []).map((perm: any) => perm.id).sort();
    expect(remaining).toEqual(['l3', 'm3']);
  });

  it('gives each opponent rad counters equal to Feral Ghoul last-known power', () => {
    const snapshot = {
      id: 'ghoul',
      controller: p1,
      owner: p1,
      power: 4,
      toughness: 3,
      counters: { '+1/+1': 1 },
      card: { ...(lookupLocalCardByNameSync('Feral Ghoul') as any), id: 'ghoul-card', oracle_text: liveOracle('Feral Ghoul'), power: '3', toughness: '3' },
    };
    const { game } = boot({
      battlefield: [],
      zones: {
        [p1]: { hand: [], handCount: 0, library: [], libraryCount: 0, graveyard: [{ id: 'ghoul-card', name: 'Feral Ghoul', type_line: 'Creature — Zombie Mutant' }], graveyardCount: 1, exile: [], exileCount: 0 },
        [p2]: { hand: [], handCount: 0, library: [], libraryCount: 0, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
      },
    });
    executeTriggerEffect(game, p1, 'Feral Ghoul', triggerEffect('Feral Ghoul', 'each opponent gets'), {
      id: 'ghoul_dies',
      source: 'ghoul',
      sourceId: 'ghoul',
      sourceLastKnown: snapshot,
      sourcePermanentSnapshot: snapshot,
      dyingCreature: snapshot,
    });
    expect(radOf(game, p2)).toBe(4);
    expect(radOf(game, p1)).toBe(0);
    const replay = replayFrom({});
    expect(radOf(replay, p2)).toBe(4);
    expect(radOf(replay, p2)).not.toBe(8);
  });

  it('loses 4 life to Bellowing Saddlebrute unless you attacked this turn', () => {
    const idle = boot({
      battlefield: [{ id: 'saddle', controller: p1, owner: p1, card: { ...(lookupLocalCardByNameSync('Bellowing Saddlebrute') as any), id: 'saddle-card', oracle_text: liveOracle('Bellowing Saddlebrute') } }],
    });
    executeTriggerEffect(idle.game, p1, 'Bellowing Saddlebrute', triggerEffect('Bellowing Saddlebrute', 'you lose 4 life'), {
      id: 'saddle_etb',
      source: 'saddle',
      sourceId: 'saddle',
    });
    expect(lifeOf(idle.game, p1)).toBe(36);
    const idleReplay = replayFrom({});
    expect(lifeOf(idleReplay, p1)).toBe(36);
    expect(lifeOf(idleReplay, p1)).not.toBe(32);

    ResolutionQueueManager.removeQueue(gameId);
    const attacked = boot({
      battlefield: [{ id: 'saddle', controller: p1, owner: p1, attackedThisTurn: true, card: { ...(lookupLocalCardByNameSync('Bellowing Saddlebrute') as any), id: 'saddle-card', oracle_text: liveOracle('Bellowing Saddlebrute') } }],
    });
    executeTriggerEffect(attacked.game, p1, 'Bellowing Saddlebrute', triggerEffect('Bellowing Saddlebrute', 'you lose 4 life'), {
      id: 'saddle_etb_attacked',
      source: 'saddle',
      sourceId: 'saddle',
    });
    expect(lifeOf(attacked.game, p1)).toBe(40);
  });

  it('deals Combustion Technique damage from Lesson cards and exiles the creature if it dies', () => {
    const lesson = { id: 'lesson1', name: 'Introduction to Annihilation', type_line: 'Sorcery — Lesson' };
    const { game } = boot({
      players: [
        { id: p1, name: 'P1', spectator: false, life: 40, hand: [], library: [], graveyard: [lesson], exile: [] },
        { id: p2, name: 'P2', spectator: false, life: 40, hand: [], library: [], graveyard: [], exile: [] },
      ],
      zones: {
        [p1]: { hand: [], handCount: 0, library: [], libraryCount: 0, graveyard: [lesson], graveyardCount: 1, exile: [], exileCount: 0 },
        [p2]: { hand: [], handCount: 0, library: [], libraryCount: 0, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
      },
      battlefield: [{ id: 'bear', controller: p2, owner: p2, power: 2, toughness: 2, card: { id: 'bear-card', name: 'Grizzly Bears', type_line: 'Creature — Bear', power: '2', toughness: '2' } }],
      stack: [spellStack('Combustion Technique', { targets: [{ id: 'bear', kind: 'permanent' }], targetPermanentId: 'bear', targetCreatureId: 'bear' })],
    });
    resolveTopOfStack(game);
    expect(game.state.battlefield.find((perm: any) => perm.id === 'bear')).toBeUndefined();
    expect(names(game.state.zones?.[p2]?.exile)).toContain('Grizzly Bears');
    expect(names(game.state.zones?.[p2]?.graveyard)).not.toContain('Grizzly Bears');
  });

  it('deals Triumphant Chomp damage equal to the greater of 2 or dinosaur power', () => {
    const floor = boot({
      battlefield: [{ id: 'giant', controller: p2, owner: p2, power: 3, toughness: 3, card: { id: 'giant-card', name: 'Hill Giant', type_line: 'Creature — Giant', power: '3', toughness: '3' } }],
      stack: [spellStack('Triumphant Chomp', { targets: [{ id: 'giant', kind: 'permanent' }], targetPermanentId: 'giant', targetCreatureId: 'giant' })],
    });
    resolveTopOfStack(floor.game);
    expect(floor.game.state.battlefield.find((perm: any) => perm.id === 'giant')).toBeTruthy();

    ResolutionQueueManager.removeQueue(gameId);
    const dino = boot({
      battlefield: [
        { id: 'dino', controller: p1, owner: p1, power: 4, toughness: 5, card: { id: 'dino-card', name: 'Ripjaw Raptor', type_line: 'Creature — Dinosaur', power: '4', toughness: '5' } },
        { id: 'giant', controller: p2, owner: p2, power: 3, toughness: 3, card: { id: 'giant-card', name: 'Hill Giant', type_line: 'Creature — Giant', power: '3', toughness: '3' } },
      ],
      stack: [spellStack('Triumphant Chomp', { targets: [{ id: 'giant', kind: 'permanent' }], targetPermanentId: 'giant', targetCreatureId: 'giant' })],
    });
    resolveTopOfStack(dino.game);
    expect(dino.game.state.battlefield.find((perm: any) => perm.id === 'giant')).toBeUndefined();
  });

  it('makes Mathemagics draw 2^X cards', () => {
    const library = Array.from({ length: 8 }, (_, i) => ({ id: `lib${i}`, name: `Card ${i}`, type_line: 'Instant' }));
    const { game } = boot({
      players: [
        { id: p1, name: 'P1', spectator: false, life: 40, hand: [], library: [], graveyard: [], exile: [] },
        { id: p2, name: 'P2', spectator: false, life: 40, hand: [], library: library.map((card) => ({ ...card })), graveyard: [], exile: [] },
      ],
      zones: {
        [p1]: { hand: [], handCount: 0, library: [], libraryCount: 0, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
        [p2]: { hand: [], handCount: 0, library: library.map((card) => ({ ...card })), libraryCount: 8, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
      },
      stack: [spellStack('Mathemagics', { xValue: 3, targets: [{ id: p2, kind: 'player' }], targetPlayer: p2 })],
    });
    game.libraries = new Map([[p1, []], [p2, library.map((card) => ({ ...card }))]]);
    resolveTopOfStack(game);
    expect((game.state.zones?.[p2]?.hand || []).length).toBe(8);
  });

  it('exchanges two target players life totals and creates a Horror equal to the difference', () => {
    const { game } = boot({
      players: [
        { id: p1, name: 'P1', spectator: false, life: 40, hand: [], library: [], graveyard: [], exile: [] },
        { id: p2, name: 'P2', spectator: false, life: 30, hand: [], library: [], graveyard: [], exile: [] },
      ],
      life: { [p1]: 40, [p2]: 30 },
      stack: [spellStack('Profane Transfusion', { targets: [{ id: p1, kind: 'player' }, { id: p2, kind: 'player' }] })],
    });
    resolveTopOfStack(game);
    expect(lifeOf(game, p1)).toBe(30);
    expect(lifeOf(game, p2)).toBe(40);
    const horror = (game.state.battlefield || []).find((perm: any) => /horror/i.test(String(perm?.card?.name || perm?.name || '')));
    expect(Number(horror?.power ?? horror?.card?.power)).toBe(10);
    expect(Number(horror?.toughness ?? horror?.card?.toughness)).toBe(10);
    const replay = replayFrom({
      players: [
        { id: p1, name: 'P1', spectator: false, life: 40, hand: [], library: [], graveyard: [], exile: [] },
        { id: p2, name: 'P2', spectator: false, life: 30, hand: [], library: [], graveyard: [], exile: [] },
      ],
      life: { [p1]: 40, [p2]: 30 },
    });
    expect(lifeOf(replay, p1)).toBe(30);
    expect(lifeOf(replay, p2)).toBe(40);
    expect(lifeOf(replay, p1)).not.toBe(20);
  });
});
