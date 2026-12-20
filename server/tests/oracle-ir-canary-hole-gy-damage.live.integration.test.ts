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

function names(cards: any[] | undefined): string[] {
  return (cards || []).map((card) => String(card?.name || card?.card?.name || '')).filter(Boolean);
}

function zoneCards(game: any, playerId: string, zone: 'hand' | 'graveyard' | 'exile'): any[] {
  return game.state.zones?.[playerId]?.[zone]
    || game.state.players.find((player: any) => player.id === playerId)?.[zone]
    || [];
}

function marked(game: any, permanentId: string): number {
  const perm = (game.state.battlefield || []).find((entry: any) => entry.id === permanentId);
  return Math.max(
    Number(perm?.damageMarked || 0) || 0,
    Number(perm?.markedDamage || 0) || 0,
    Number(perm?.damage || 0) || 0,
    Number(perm?.counters?.damage || 0) || 0,
  );
}

function pending(gameId: string) {
  return (ResolutionQueueManager.getQueue(gameId).steps as any[]).filter((step) => step.status !== 'completed');
}

describe('commander canary graveyard-return and damage-selector holes', () => {
  const gameId = 'test_oracle_ir_canary_hole_gy_damage';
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
      turnNumber: 3,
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
      turnNumber: 3,
      ...seed,
      life: replay.state.life,
    });
    replay.replay(getEvents(gameId).map((event: any) => ({ type: event.type, ...(event.payload || {}) })));
    return replay;
  }

  function seedGraveyard(cards: any[]) {
    return {
      players: [
        { id: p1, name: 'P1', spectator: false, life: 40, hand: [], library: [], graveyard: cards, exile: [] },
        { id: p2, name: 'P2', spectator: false, life: 40, hand: [], library: [], graveyard: [], exile: [] },
      ],
      zones: {
        [p1]: { hand: [], handCount: 0, library: [], libraryCount: 0, graveyard: cards, graveyardCount: cards.length, exile: [], exileCount: 0 },
        [p2]: { hand: [], handCount: 0, library: [], libraryCount: 0, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
      },
    };
  }

  it('returns the greatest-power graveyard creature to hand for Desecrator Hag', () => {
    expect(liveOracle('Desecrator Hag')).toMatch(/greatest power/i);
    const small = { id: 'gy-small', name: 'Small Bear', type_line: 'Creature — Bear', power: '2', toughness: '2' };
    const big = { id: 'gy-big', name: 'Big Bear', type_line: 'Creature — Bear', power: '5', toughness: '5' };
    const { game } = boot({
      battlefield: [{ id: 'hag', controller: p1, owner: p1, card: { ...(lookupLocalCardByNameSync('Desecrator Hag') as any), id: 'hag-card', oracle_text: liveOracle('Desecrator Hag') } }],
      ...seedGraveyard([small, big]),
    });
    executeTriggerEffect(game, p1, 'Desecrator Hag', triggerEffect('Desecrator Hag', 'return to your hand'), {
      id: 'hag_etb',
      source: 'hag',
      sourceId: 'hag',
    });
    expect(names(zoneCards(game, p1, 'hand'))).toEqual(['Big Bear']);
    expect(names(zoneCards(game, p1, 'graveyard'))).toEqual(['Small Bear']);
    const replay = replayFrom(seedGraveyard([small, big]));
    expect(names(zoneCards(replay, p1, 'hand'))).toEqual(['Big Bear']);
    expect(names(zoneCards(replay, p1, 'graveyard'))).toEqual(['Small Bear']);
  });

  it('returns a this-turn battlefield creature from the graveyard for Moira', () => {
    expect(liveOracle('Moira, Urborg Haunt')).toMatch(/put there from the battlefield this turn/i);
    const fresh = {
      id: 'gy-fresh',
      name: 'Fresh Bear',
      type_line: 'Creature — Bear',
      power: '2',
      toughness: '2',
      putIntoGraveyardTurn: 3,
      putIntoGraveyardFrom: 'battlefield',
    };
    const stale = { id: 'gy-stale', name: 'Stale Bear', type_line: 'Creature — Bear', power: '4', toughness: '4', putIntoGraveyardTurn: 1, putIntoGraveyardFrom: 'battlefield' };
    const { game } = boot({
      battlefield: [{ id: 'moira', controller: p1, owner: p1, card: { ...(lookupLocalCardByNameSync('Moira, Urborg Haunt') as any), id: 'moira-card', oracle_text: liveOracle('Moira, Urborg Haunt') } }],
      ...seedGraveyard([fresh, stale]),
    });
    executeTriggerEffect(game, p1, 'Moira, Urborg Haunt', triggerEffect('Moira, Urborg Haunt', 'return to the battlefield'), {
      id: 'moira_combat',
      source: 'moira',
      sourceId: 'moira',
      targets: [{ id: 'gy-fresh', kind: 'card' }],
      targetCardId: 'gy-fresh',
    });
    expect(names(game.state.battlefield)).toEqual(expect.arrayContaining(['Moira, Urborg Haunt', 'Fresh Bear']));
    expect(names(zoneCards(game, p1, 'graveyard'))).toEqual(['Stale Bear']);
    const replay = replayFrom(seedGraveyard([fresh, stale]));
    expect(names(replay.state.battlefield)).toEqual(expect.arrayContaining(['Fresh Bear']));
    expect(names(zoneCards(replay, p1, 'graveyard'))).toEqual(['Stale Bear']);
  });

  it('returns Karai graveyard targets to hand unless sneak was paid', () => {
    expect(liveOracle('Karai, Future of the Foot')).toMatch(/sneak cost was paid this turn/i);
    const gy = { id: 'gy-ninja', name: 'Ninja Target', type_line: 'Creature — Human Ninja', power: '2', toughness: '2' };
    const unsneak = boot({
      battlefield: [{ id: 'karai', controller: p1, owner: p1, card: { ...(lookupLocalCardByNameSync('Karai, Future of the Foot') as any), id: 'karai-card', oracle_text: liveOracle('Karai, Future of the Foot') } }],
      ...seedGraveyard([gy]),
    });
    executeTriggerEffect(unsneak.game, p1, 'Karai, Future of the Foot', triggerEffect('Karai, Future of the Foot', 'return target creature card'), {
      id: 'karai_combat',
      source: 'karai',
      sourceId: 'karai',
      targets: [{ id: 'gy-ninja', kind: 'card' }],
      targetCardId: 'gy-ninja',
    });
    expect(names(zoneCards(unsneak.game, p1, 'hand'))).toEqual(['Ninja Target']);
    expect(names(unsneak.game.state.battlefield)).toEqual(['Karai, Future of the Foot']);
    const unsneakReplay = replayFrom(seedGraveyard([gy]));
    expect(names(zoneCards(unsneakReplay, p1, 'hand'))).toEqual(['Ninja Target']);

    ResolutionQueueManager.removeQueue(gameId);
    const sneak = boot({
      battlefield: [{
        id: 'karai',
        controller: p1,
        owner: p1,
        sneakCostPaid: true,
        paidSneakCost: true,
        card: { ...(lookupLocalCardByNameSync('Karai, Future of the Foot') as any), id: 'karai-card', oracle_text: liveOracle('Karai, Future of the Foot') },
      }],
      ...seedGraveyard([gy]),
    });
    executeTriggerEffect(sneak.game, p1, 'Karai, Future of the Foot', triggerEffect('Karai, Future of the Foot', 'return target creature card'), {
      id: 'karai_sneak',
      source: 'karai',
      sourceId: 'karai',
      targets: [{ id: 'gy-ninja', kind: 'card' }],
      targetCardId: 'gy-ninja',
    });
    expect(names(sneak.game.state.battlefield)).toEqual(expect.arrayContaining(['Karai, Future of the Foot', 'Ninja Target']));
    expect(names(zoneCards(sneak.game, p1, 'hand'))).toEqual([]);
  });

  it('returns a Spirit card from the graveyard for Angel of Flight Alabaster', () => {
    expect(liveOracle('Angel of Flight Alabaster')).toMatch(/target Spirit card from your graveyard/i);
    const spirit = { id: 'gy-spirit', name: 'Keening Spirit', type_line: 'Creature — Spirit', power: '2', toughness: '2' };
    const bear = { id: 'gy-bear', name: 'Grizzly Bears', type_line: 'Creature — Bear', power: '2', toughness: '2' };
    const { game } = boot({
      battlefield: [{ id: 'angel', controller: p1, owner: p1, card: { ...(lookupLocalCardByNameSync('Angel of Flight Alabaster') as any), id: 'angel-card', oracle_text: liveOracle('Angel of Flight Alabaster') } }],
      ...seedGraveyard([spirit, bear]),
    });
    executeTriggerEffect(game, p1, 'Angel of Flight Alabaster', triggerEffect('Angel of Flight Alabaster', 'return target Spirit card'), {
      id: 'angel_upkeep',
      source: 'angel',
      sourceId: 'angel',
      targets: [{ id: 'gy-spirit', kind: 'card' }],
      targetCardId: 'gy-spirit',
    });
    expect(names(zoneCards(game, p1, 'hand'))).toEqual(['Keening Spirit']);
    expect(names(zoneCards(game, p1, 'graveyard'))).toEqual(['Grizzly Bears']);
    const replay = replayFrom(seedGraveyard([spirit, bear]));
    expect(names(zoneCards(replay, p1, 'hand'))).toEqual(['Keening Spirit']);
  });

  it('returns graveyard creatures as 1/1 Spirits with flying and exiles Storm of Souls', () => {
    expect(liveOracle('Storm of Souls')).toMatch(/1\/1 Spirit with flying/i);
    const bear = { id: 'gy-bear', name: 'Grizzly Bears', type_line: 'Creature — Bear', power: '2', toughness: '2' };
    const { game } = boot({
      ...seedGraveyard([bear]),
      stack: [spellStack('Storm of Souls')],
    });
    resolveTopOfStack(game);
    const returned = (game.state.battlefield || []).find((perm: any) => String(perm?.card?.name || perm?.name) === 'Grizzly Bears');
    expect(returned).toBeTruthy();
    expect(Number(returned?.power ?? returned?.basePower ?? returned?.card?.power)).toBe(1);
    expect(Number(returned?.toughness ?? returned?.baseToughness ?? returned?.card?.toughness)).toBe(1);
    expect(String(returned?.type_line || returned?.card?.type_line || '')).toMatch(/Spirit/i);
    expect(JSON.stringify(returned).toLowerCase()).toMatch(/flying/);
    expect(names(game.state.battlefield)).not.toContain('Storm of Souls');
    expect(names(zoneCards(game, p1, 'exile'))).toContain('Storm of Souls');
    const replay = replayFrom(seedGraveyard([bear]));
    const replayed = (replay.state.battlefield || []).find((perm: any) => String(perm?.card?.name || perm?.name) === 'Grizzly Bears');
    expect(Number(replayed?.power ?? replayed?.basePower ?? replayed?.card?.power)).toBe(1);
    expect(Number(replayed?.toughness ?? replayed?.baseToughness ?? replayed?.card?.toughness)).toBe(1);
    expect(String(replayed?.type_line || replayed?.card?.type_line || '')).toMatch(/Spirit/i);
    expect(JSON.stringify(replayed).toLowerCase()).toMatch(/flying/);
    expect(names(zoneCards(replay, p1, 'exile'))).toContain('Storm of Souls');
  });

  it('deals 2 damage only to creatures already dealt damage this turn with Inflame', () => {
    expect(liveOracle('Inflame')).toMatch(/each creature dealt damage this turn/i);
    const { game } = boot({
      battlefield: [
        { id: 'hurt', controller: p1, owner: p1, power: 5, toughness: 5, damageMarked: 1, markedDamage: 1, card: { id: 'hurt-card', name: 'Hurt Bear', type_line: 'Creature — Bear', power: '5', toughness: '5' } },
        { id: 'fresh', controller: p2, owner: p2, power: 5, toughness: 5, card: { id: 'fresh-card', name: 'Fresh Bear', type_line: 'Creature — Bear', power: '5', toughness: '5' } },
      ],
      stack: [spellStack('Inflame')],
    });
    resolveTopOfStack(game);
    expect(marked(game, 'hurt')).toBe(3);
    expect(marked(game, 'fresh')).toBe(0);
    const replay = replayFrom({
      battlefield: [
        { id: 'hurt', controller: p1, owner: p1, power: 5, toughness: 5, damageMarked: 1, markedDamage: 1, card: { id: 'hurt-card', name: 'Hurt Bear', type_line: 'Creature — Bear', power: '5', toughness: '5' } },
        { id: 'fresh', controller: p2, owner: p2, power: 5, toughness: 5, card: { id: 'fresh-card', name: 'Fresh Bear', type_line: 'Creature — Bear', power: '5', toughness: '5' } },
      ],
    });
    expect(marked(replay, 'hurt')).toBe(3);
    expect(marked(replay, 'hurt')).not.toBe(5);
    expect(marked(replay, 'fresh')).toBe(0);
  });

  it('deals 2 damage to each attacking creature with Lava Storm', async () => {
    expect(liveOracle('Lava Storm')).toMatch(/each attacking creature or/i);
    const { game, sockets } = boot({
      battlefield: [
        { id: 'atk', controller: p1, owner: p1, attacking: true, isAttacking: true, power: 2, toughness: 4, card: { id: 'atk-card', name: 'Attack Bear', type_line: 'Creature — Bear', power: '2', toughness: '4' } },
        { id: 'blk', controller: p2, owner: p2, blocking: true, isBlocking: true, power: 2, toughness: 4, card: { id: 'blk-card', name: 'Block Bear', type_line: 'Creature — Bear', power: '2', toughness: '4' } },
        { id: 'idle', controller: p2, owner: p2, power: 2, toughness: 4, card: { id: 'idle-card', name: 'Idle Bear', type_line: 'Creature — Bear', power: '2', toughness: '4' } },
      ],
      stack: [spellStack('Lava Storm', { selectedModes: ['each attacking creature'] })],
    });
    resolveTopOfStack(game);
    for (const prompt of pending(gameId)) {
      await sockets.p1.handlers.submitResolutionResponse({
        gameId,
        stepId: String(prompt.id),
        selections: ['each attacking creature'],
        cancelled: false,
      });
    }
    expect(marked(game, 'atk')).toBe(2);
    expect(marked(game, 'blk')).toBe(0);
    expect(marked(game, 'idle')).toBe(0);
    const replay = replayFrom({
      battlefield: [
        { id: 'atk', controller: p1, owner: p1, attacking: true, isAttacking: true, power: 2, toughness: 4, card: { id: 'atk-card', name: 'Attack Bear', type_line: 'Creature — Bear', power: '2', toughness: '4' } },
        { id: 'blk', controller: p2, owner: p2, blocking: true, isBlocking: true, power: 2, toughness: 4, card: { id: 'blk-card', name: 'Block Bear', type_line: 'Creature — Bear', power: '2', toughness: '4' } },
        { id: 'idle', controller: p2, owner: p2, power: 2, toughness: 4, card: { id: 'idle-card', name: 'Idle Bear', type_line: 'Creature — Bear', power: '2', toughness: '4' } },
      ],
    });
    expect(marked(replay, 'atk')).toBe(2);
    expect(marked(replay, 'atk')).not.toBe(4);
  });

  it('has both Grim Contest creatures deal toughness damage to the other', () => {
    expect(liveOracle('Grim Contest')).toMatch(/damage equal to its toughness to the other/i);
    const { game } = boot({
      battlefield: [
        { id: 'mine', controller: p1, owner: p1, power: 1, toughness: 4, card: { id: 'mine-card', name: 'Wall of Stone', type_line: 'Creature — Wall', power: '1', toughness: '4' } },
        { id: 'theirs', controller: p2, owner: p2, power: 3, toughness: 2, card: { id: 'theirs-card', name: 'Hill Giant', type_line: 'Creature — Giant', power: '3', toughness: '2' } },
      ],
      stack: [spellStack('Grim Contest', {
        targets: [{ id: 'mine', kind: 'permanent' }, { id: 'theirs', kind: 'permanent' }],
        chosenObjectIds: ['mine', 'theirs'],
      })],
    });
    resolveTopOfStack(game);
    expect(marked(game, 'mine')).toBe(2);
    expect(names(game.state.battlefield).sort()).toEqual(['Wall of Stone']);
    expect(names(zoneCards(game, p2, 'graveyard'))).toContain('Hill Giant');
    const replay = replayFrom({
      battlefield: [
        { id: 'mine', controller: p1, owner: p1, power: 1, toughness: 4, card: { id: 'mine-card', name: 'Wall of Stone', type_line: 'Creature — Wall', power: '1', toughness: '4' } },
        { id: 'theirs', controller: p2, owner: p2, power: 3, toughness: 2, card: { id: 'theirs-card', name: 'Hill Giant', type_line: 'Creature — Giant', power: '3', toughness: '2' } },
      ],
    });
    expect(marked(replay, 'mine')).toBe(2);
    expect(marked(replay, 'mine')).not.toBe(4);
    expect(names(replay.state.battlefield)).not.toContain('Hill Giant');
    expect(names(zoneCards(replay, p2, 'graveyard'))).toContain('Hill Giant');
  });
});
