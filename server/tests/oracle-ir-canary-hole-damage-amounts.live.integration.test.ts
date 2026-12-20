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

function lifeOf(game: any, playerId: string): number {
  return Number(game.state.life?.[playerId] ?? game.state.players.find((player: any) => player.id === playerId)?.life ?? 0);
}

function pending(gameId: string) {
  return (ResolutionQueueManager.getQueue(gameId).steps as any[]).filter((step) => step.status !== 'completed');
}

function counters(game: any, permanentId: string, kind = '+1/+1'): number {
  const perm = (game.state.battlefield || []).find((entry: any) => entry.id === permanentId);
  return Number(perm?.counters?.[kind] || 0) || 0;
}

describe('commander canary leftover damage and amount holes', () => {
  let gameSeq = 0;
  let gameId = 'test_oracle_ir_canary_hole_damage_amounts';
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
    gameSeq += 1;
    gameId = `test_oracle_ir_canary_hole_damage_amounts_${gameSeq}`;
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
      ...structuredClone(overrides),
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
      ...structuredClone(seed),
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

  async function drain(
    sockets: Record<string, { handlers: Record<string, Handler> }>,
    picks: string[],
    game?: any,
  ) {
    for (let guard = 0; guard < 12; guard += 1) {
      const prompt = pending(gameId)[0];
      if (!prompt) {
        if (game && Array.isArray(game.state?.stack) && game.state.stack.length > 0) {
          resolveTopOfStack(game);
          continue;
        }
        break;
      }
      const playerId = String(prompt.playerId) === p2 ? p2 : p1;
      const optionIds = ((prompt.validTargets || prompt.options || prompt.colors || prompt.targets || []) as any[])
        .map((entry) => String(entry?.id || entry?.permanentId || entry))
        .filter(Boolean);
      const wanted = picks.find((id) => optionIds.includes(id))
        || (optionIds.length === 0 ? picks.find((id) => /^(yes|no|accept|decline)$/i.test(id)) : undefined)
        || optionIds[0];
      if (!wanted) break;
      await sockets[playerId].handlers.submitResolutionResponse({
        gameId,
        stepId: String(prompt.id),
        selections: [wanted],
        cancelled: false,
      });
    }
  }

  const showerBoard = [
    { id: 't1', controller: p2, owner: p2, power: 6, toughness: 6, card: { id: 't1c', name: 'Target Ox', type_line: 'Creature — Ox', power: '6', toughness: '6' } },
    { id: 't2', controller: p1, owner: p1, power: 6, toughness: 6, card: { id: 't2c', name: 'Ally Ox', type_line: 'Creature — Ox', power: '6', toughness: '6' } },
    { id: 'idle', controller: p2, owner: p2, power: 6, toughness: 6, card: { id: 'idlec', name: 'Idle Ox', type_line: 'Creature — Ox', power: '6', toughness: '6' } },
  ];

  it('deals 2 damage to each Shower of Coals target without threshold', async () => {
    expect(liveOracle('Shower of Coals')).toMatch(/2 damage to each of up to three targets/i);
    expect(liveOracle('Shower of Coals')).toMatch(/seven or more cards in your graveyard/i);
    const { game, sockets } = boot({
      battlefield: showerBoard,
      stack: [spellStack('Shower of Coals', {
        targets: [{ id: 't1', kind: 'permanent' }, { id: 't2', kind: 'permanent' }],
        chosenObjectIds: ['t1', 't2'],
      })],
    });
    resolveTopOfStack(game);
    await drain(sockets, ['t1', 't2'], game);
    expect(marked(game, 't1')).toBe(2);
    expect(marked(game, 't2')).toBe(2);
    expect(marked(game, 'idle')).toBe(0);
    const replay = replayFrom({ battlefield: showerBoard });
    expect(marked(replay, 't1')).toBe(2);
    expect(marked(replay, 't1')).not.toBe(4);
    expect(marked(replay, 'idle')).toBe(0);
  });

  it('deals 4 damage to each Shower of Coals target with threshold', async () => {
    const gy = Array.from({ length: 7 }, (_, index) => ({
      id: `gy-${index}`,
      name: `Grave Card ${index}`,
      type_line: 'Instant',
    }));
    const { game, sockets } = boot({
      battlefield: showerBoard,
      ...seedGraveyard(gy),
      stack: [spellStack('Shower of Coals', {
        targets: [{ id: 't1', kind: 'permanent' }, { id: 't2', kind: 'permanent' }],
        chosenObjectIds: ['t1', 't2'],
      })],
    });
    resolveTopOfStack(game);
    await drain(sockets, ['t1', 't2'], game);
    expect(marked(game, 't1')).toBe(4);
    expect(marked(game, 't2')).toBe(4);
    expect(marked(game, 'idle')).toBe(0);
    const replay = replayFrom({ battlefield: showerBoard, ...seedGraveyard(gy) });
    expect(marked(replay, 't1')).toBe(4);
    expect(marked(replay, 'idle')).toBe(0);
  });

  const strokeBoard = [
    { id: 'a', controller: p2, owner: p2, power: 8, toughness: 8, card: { id: 'ac', name: 'Stroke Ox A', type_line: 'Creature — Ox', power: '8', toughness: '8' } },
    { id: 'b', controller: p2, owner: p2, power: 8, toughness: 8, card: { id: 'bc', name: 'Stroke Ox B', type_line: 'Creature — Ox', power: '8', toughness: '8' } },
    { id: 'idle', controller: p2, owner: p2, power: 8, toughness: 8, card: { id: 'idlec', name: 'Idle Ox', type_line: 'Creature — Ox', power: '8', toughness: '8' } },
  ];

  it('divides 7 Sundering Stroke damage among the chosen targets', async () => {
    expect(liveOracle('Sundering Stroke')).toMatch(/divided as you choose among one, two, or three targets/i);
    const { game, sockets } = boot({
      battlefield: strokeBoard,
      stack: [spellStack('Sundering Stroke', {
        targets: [{ id: 'a', kind: 'permanent' }, { id: 'b', kind: 'permanent' }],
        chosenObjectIds: ['a', 'b'],
        damageDivisionByTargetId: { a: 4, b: 3 },
        manaSpentBreakdown: { white: 0, blue: 0, black: 0, red: 1, green: 0, colorless: 6 },
      })],
    });
    resolveTopOfStack(game);
    await drain(sockets, ['a', 'b'], game);
    expect(marked(game, 'a')).toBe(4);
    expect(marked(game, 'b')).toBe(3);
    expect(marked(game, 'idle')).toBe(0);
    const replay = replayFrom({ battlefield: strokeBoard });
    expect(marked(replay, 'a')).toBe(4);
    expect(marked(replay, 'b')).toBe(3);
    expect(marked(replay, 'idle')).toBe(0);
  });

  it('deals 7 Sundering Stroke damage to each chosen target when seven red mana was spent', async () => {
    expect(liveOracle('Sundering Stroke')).toMatch(/at least seven red mana was spent/i);
    const { game, sockets } = boot({
      battlefield: strokeBoard,
      stack: [spellStack('Sundering Stroke', {
        targets: [{ id: 'a', kind: 'permanent' }, { id: 'b', kind: 'permanent' }],
        chosenObjectIds: ['a', 'b'],
        manaSpentBreakdown: { white: 0, blue: 0, black: 0, red: 7, green: 0, colorless: 0 },
      })],
    });
    resolveTopOfStack(game);
    await drain(sockets, ['a', 'b'], game);
    expect(marked(game, 'a')).toBe(7);
    expect(marked(game, 'b')).toBe(7);
    expect(marked(game, 'idle')).toBe(0);
    const replay = replayFrom({ battlefield: strokeBoard });
    expect(marked(replay, 'a')).toBe(7);
    expect(marked(replay, 'b')).toBe(7);
    expect(marked(replay, 'idle')).toBe(0);
  });

  const flareBoard = [
    { id: 'mine', controller: p1, owner: p1, power: 3, toughness: 3, card: { id: 'minec', name: 'Flare Bear', type_line: 'Creature — Bear', power: '3', toughness: '3' } },
    { id: 'small', controller: p1, owner: p1, power: 1, toughness: 1, card: { id: 'smallc', name: 'Flare Squire', type_line: 'Creature — Human', power: '1', toughness: '1' } },
    { id: 'theirs', controller: p2, owner: p2, power: 8, toughness: 8, card: { id: 'theirsc', name: 'Flare Giant', type_line: 'Creature — Giant', power: '8', toughness: '8' } },
    { id: 'spare', controller: p2, owner: p2, power: 2, toughness: 2, card: { id: 'sparec', name: 'Spare Bear', type_line: 'Creature — Bear', power: '2', toughness: '2' } },
  ];

  it('deals Mega Flare damage equal to greatest power only to the chosen opponent creature', async () => {
    expect(liveOracle('Mega Flare')).toMatch(/each of the chosen creatures/i);
    const { game, sockets } = boot({
      battlefield: flareBoard,
      stack: [spellStack('Mega Flare')],
    });
    resolveTopOfStack(game);
    await drain(sockets, ['theirs'], game);
    expect(marked(game, 'theirs')).toBe(3);
    expect(marked(game, 'spare')).toBe(0);
    expect(marked(game, 'mine')).toBe(0);
    expect(marked(game, 'small')).toBe(0);
    expect(names(game.state.battlefield)).not.toContain('Dragon');
    const replay = replayFrom({ battlefield: flareBoard });
    expect(marked(replay, 'theirs')).toBe(3);
    expect(marked(replay, 'spare')).toBe(0);
    expect(marked(replay, 'mine')).toBe(0);
  });

  it('creates a kicked Mega Flare Dragon and still damages only the chosen creature', async () => {
    expect(liveOracle('Mega Flare')).toMatch(/If this spell was kicked, create a 6\/6 red Dragon/i);
    const { game, sockets } = boot({
      battlefield: flareBoard,
      stack: [spellStack('Mega Flare', { wasKicked: true, card: { ...(lookupLocalCardByNameSync('Mega Flare') as any), id: 'Mega Flare-card', oracle_text: liveOracle('Mega Flare'), wasKicked: true } })],
    });
    resolveTopOfStack(game);
    await drain(sockets, ['theirs'], game);
    const dragon = (game.state.battlefield || []).find((perm: any) => /Dragon/i.test(String(perm?.card?.name || perm?.name || '')));
    expect(dragon).toBeTruthy();
    expect(Number(dragon?.power ?? dragon?.card?.power)).toBe(6);
    expect(JSON.stringify(dragon).toLowerCase()).toMatch(/flying/);
    expect(marked(game, 'theirs')).toBe(6);
    expect(marked(game, 'spare')).toBe(0);
    expect(marked(game, 'mine')).toBe(0);
    const replay = replayFrom({ battlefield: flareBoard });
    const replayedDragon = (replay.state.battlefield || []).find((perm: any) => /Dragon/i.test(String(perm?.card?.name || perm?.name || '')));
    expect(replayedDragon).toBeTruthy();
    expect(marked(replay, 'theirs')).toBe(6);
    expect(marked(replay, 'spare')).toBe(0);
  });

  const spiteBoard = [
    { id: 'y1', controller: p1, owner: p1, card: { id: 'y1c', name: 'Forest', type_line: 'Basic Land — Forest' } },
    { id: 'o1', controller: p2, owner: p2, card: { id: 'o1c', name: 'Island', type_line: 'Basic Land — Island' } },
    { id: 'o2', controller: p2, owner: p2, card: { id: 'o2c', name: 'Island', type_line: 'Basic Land — Island' } },
    { id: 'o3', controller: p2, owner: p2, card: { id: 'o3c', name: 'Island', type_line: 'Basic Land — Island' } },
  ];

  it('deals Spiteful Repossession land-difference damage and creates that many Treasures', () => {
    expect(liveOracle('Spiteful Repossession')).toMatch(/equal to the difference/i);
    expect(liveOracle('Spiteful Repossession')).toMatch(/Treasure tokens equal to the damage dealt this way/i);
    const { game } = boot({
      battlefield: spiteBoard,
      stack: [spellStack('Spiteful Repossession')],
    });
    resolveTopOfStack(game);
    expect(lifeOf(game, p2)).toBe(38);
    expect(lifeOf(game, p1)).toBe(40);
    const treasures = (game.state.battlefield || []).filter((perm: any) => /Treasure/i.test(String(perm?.card?.name || perm?.name || '')));
    expect(treasures).toHaveLength(2);
    const replay = replayFrom({ battlefield: spiteBoard });
    expect(lifeOf(replay, p2)).toBe(38);
    expect(lifeOf(replay, p2)).not.toBe(36);
    const replayTreasures = (replay.state.battlefield || []).filter((perm: any) => /Treasure/i.test(String(perm?.card?.name || perm?.name || '')));
    expect(replayTreasures).toHaveLength(2);
  });

  it('deals Chandra\'s Fury 4 to the targeted player and 1 to each creature they control', async () => {
    expect(liveOracle("Chandra's Fury")).toMatch(/4 damage to target player or planeswalker and 1 damage to each creature/i);
    const furyBoard = [
      { id: 'theirs', controller: p2, owner: p2, power: 3, toughness: 3, card: { id: 'theirsc', name: 'Fury Bear', type_line: 'Creature — Bear', power: '3', toughness: '3' } },
      { id: 'mine', controller: p1, owner: p1, power: 3, toughness: 3, card: { id: 'minec', name: 'Own Bear', type_line: 'Creature — Bear', power: '3', toughness: '3' } },
    ];
    const seed = {
      battlefield: furyBoard,
      stack: [spellStack("Chandra's Fury", { targets: [{ id: p2, kind: 'player' }], targetPlayerId: p2 })],
    };
    const { game } = boot(seed);
    resolveTopOfStack(game);
    expect(lifeOf(game, p2)).toBe(36);
    expect(lifeOf(game, p1)).toBe(40);
    expect(marked(game, 'theirs')).toBe(1);
    expect(marked(game, 'mine')).toBe(0);
    const replay = replayFrom(seed);
    expect(lifeOf(replay, p2)).toBe(36);
    expect(marked(replay, 'theirs')).toBe(1);
    expect(marked(replay, 'mine')).toBe(0);
    expect(lifeOf(replay, p2)).not.toBe(32);
  });

  it('deals Chandra\'s Fury 4 to a targeted planeswalker and 1 to its controller\'s creatures', async () => {
    expect(liveOracle("Chandra's Fury")).toMatch(/target player or planeswalker/i);
    const walkerBoard = [
      { id: 'walker', controller: p2, owner: p2, counters: { loyalty: 5 }, card: { id: 'walkerc', name: 'Test Walker', type_line: 'Planeswalker — Jace', loyalty: '5' } },
      { id: 'theirs', controller: p2, owner: p2, power: 3, toughness: 3, card: { id: 'theirsc', name: 'Fury Bear', type_line: 'Creature — Bear', power: '3', toughness: '3' } },
      { id: 'mine', controller: p1, owner: p1, power: 3, toughness: 3, card: { id: 'minec', name: 'Own Bear', type_line: 'Creature — Bear', power: '3', toughness: '3' } },
    ];
    const seed = {
      battlefield: walkerBoard,
      stack: [spellStack("Chandra's Fury", { targets: [{ id: 'walker', kind: 'permanent' }], targetPermanentId: 'walker' })],
    };
    const { game } = boot(seed);
    resolveTopOfStack(game);
    expect(counters(game, 'walker', 'loyalty')).toBe(1);
    expect(marked(game, 'theirs')).toBe(1);
    expect(marked(game, 'mine')).toBe(0);
    expect(lifeOf(game, p2)).toBe(40);
    const replay = replayFrom(seed);
    expect(counters(replay, 'walker', 'loyalty')).toBe(1);
    expect(marked(replay, 'theirs')).toBe(1);
    expect(counters(replay, 'walker', 'loyalty')).not.toBe(5);
  });

  const spoutBoard = [
    { id: 'ground', controller: p2, owner: p2, power: 4, toughness: 4, card: { id: 'groundc', name: 'Ground Bear', type_line: 'Creature — Bear', power: '4', toughness: '4' } },
    { id: 'flyer', controller: p1, owner: p1, power: 4, toughness: 4, card: { id: 'flyerc', name: 'Sky Bird', type_line: 'Creature — Bird', keywords: ['Flying'], oracle_text: 'Flying', power: '4', toughness: '4' } },
  ];

  it('deals Firespout 3 to creatures without flying when red mana was spent', async () => {
    expect(liveOracle('Firespout')).toMatch(/3 damage to each creature without flying if \{R\} was spent/i);
    const seed = {
      battlefield: spoutBoard,
      stack: [spellStack('Firespout', { manaSpentBreakdown: { red: 1, green: 0, white: 0, blue: 0, black: 0, colorless: 2 } })],
    };
    const { game } = boot(seed);
    resolveTopOfStack(game);
    expect(marked(game, 'ground')).toBe(3);
    expect(marked(game, 'flyer')).toBe(0);
    const replay = replayFrom(seed);
    expect(marked(replay, 'ground')).toBe(3);
    expect(marked(replay, 'flyer')).toBe(0);
    expect(marked(replay, 'ground')).not.toBe(6);
  });

  it('deals Firespout 3 to creatures with flying when green mana was spent', async () => {
    expect(liveOracle('Firespout')).toMatch(/3 damage to each creature with flying if \{G\} was spent/i);
    const seed = {
      battlefield: spoutBoard,
      stack: [spellStack('Firespout', { manaSpentBreakdown: { red: 0, green: 1, white: 0, blue: 0, black: 0, colorless: 2 } })],
    };
    const { game } = boot(seed);
    resolveTopOfStack(game);
    expect(marked(game, 'ground')).toBe(0);
    expect(marked(game, 'flyer')).toBe(3);
    const replay = replayFrom(seed);
    expect(marked(replay, 'flyer')).toBe(3);
    expect(marked(replay, 'ground')).toBe(0);
    expect(marked(replay, 'flyer')).not.toBe(6);
  });

  it('deals both Firespout halves when red and green mana were spent', async () => {
    expect(liveOracle('Firespout')).toMatch(/Do both if \{R\}\{G\} was spent/i);
    const seed = {
      battlefield: spoutBoard,
      stack: [spellStack('Firespout', { manaSpentBreakdown: { red: 1, green: 1, white: 0, blue: 0, black: 0, colorless: 1 } })],
    };
    const { game } = boot(seed);
    resolveTopOfStack(game);
    expect(marked(game, 'ground')).toBe(3);
    expect(marked(game, 'flyer')).toBe(3);
    const replay = replayFrom(seed);
    expect(marked(replay, 'ground')).toBe(3);
    expect(marked(replay, 'flyer')).toBe(3);
  });

  it('deals Sudden Demise X damage only to creatures of the chosen color', async () => {
    expect(liveOracle('Sudden Demise')).toMatch(/deals X damage to each creature of the chosen color/i);
    const demiseBoard = [
      { id: 'red', controller: p2, owner: p2, power: 4, toughness: 4, card: { id: 'redc', name: 'Red Bear', type_line: 'Creature — Bear', colors: ['R'], mana_cost: '{R}', power: '4', toughness: '4' } },
      { id: 'green', controller: p1, owner: p1, power: 4, toughness: 4, card: { id: 'greenc', name: 'Green Bear', type_line: 'Creature — Bear', colors: ['G'], mana_cost: '{G}', power: '4', toughness: '4' } },
    ];
    const seed = {
      battlefield: demiseBoard,
      stack: [spellStack('Sudden Demise', { xValue: 2 })],
    };
    const { game, sockets } = boot(seed);
    resolveTopOfStack(game);
    await drain(sockets, ['R'], game);
    expect(marked(game, 'red')).toBe(2);
    expect(marked(game, 'green')).toBe(0);
    const replay = replayFrom(seed);
    expect(marked(replay, 'red')).toBe(2);
    expect(marked(replay, 'green')).toBe(0);
    expect(marked(replay, 'red')).not.toBe(4);
  });

  it('deals Bolg excess damage and amasses Goblins equal to that excess', async () => {
    expect(liveOracle('Bolg of the North')).toMatch(/amass Goblins X, where X is that excess damage/i);
    const bolgBoard = [
      { id: 'bolg', controller: p1, owner: p1, power: 5, toughness: 5, card: { ...(lookupLocalCardByNameSync('Bolg of the North') as any), id: 'bolg-card', oracle_text: liveOracle('Bolg of the North') } },
      { id: 'fodder', controller: p1, owner: p1, power: 3, toughness: 3, card: { id: 'fodderc', name: 'Fodder Bear', type_line: 'Creature — Bear', power: '3', toughness: '3' } },
      { id: 'victim', controller: p2, owner: p2, power: 1, toughness: 1, card: { id: 'victimc', name: 'Victim Squire', type_line: 'Creature — Human', power: '1', toughness: '1' } },
    ];
    const { game, sockets } = boot({ battlefield: bolgBoard });
    executeTriggerEffect(game, p1, 'Bolg of the North', triggerEffect('Bolg of the North', 'you may sacrifice another creature'), {
      id: 'bolg_etb',
      source: 'bolg',
      sourceId: 'bolg',
    });
    await drain(sockets, ['yes', 'fodder', 'victim'], game);
    expect(names(zoneCards(game, p1, 'graveyard'))).toContain('Fodder Bear');
    expect(names(zoneCards(game, p2, 'graveyard'))).toContain('Victim Squire');
    const army = (game.state.battlefield || []).find((perm: any) => /Army/i.test(String(perm?.card?.name || perm?.name || perm?.card?.type_line || '')));
    expect(army).toBeTruthy();
    expect(counters(game, String(army?.id || ''), '+1/+1')).toBe(2);
    const replay = replayFrom({ battlefield: bolgBoard });
    expect(names(zoneCards(replay, p2, 'graveyard'))).toContain('Victim Squire');
    const replayArmy = (replay.state.battlefield || []).find((perm: any) => /Army/i.test(String(perm?.card?.name || perm?.name || perm?.card?.type_line || '')));
    expect(replayArmy).toBeTruthy();
    expect(counters(replay, String(replayArmy?.id || ''), '+1/+1')).toBe(2);
    expect(counters(replay, String(replayArmy?.id || ''), '+1/+1')).not.toBe(4);
  });
});
