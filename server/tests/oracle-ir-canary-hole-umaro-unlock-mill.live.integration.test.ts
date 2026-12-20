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
import { parseOracleTextToIR } from '../../rules-engine/src/oracleIRParser.js';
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
  const card = lookupLocalCardByNameSync(name) as { oracle_text?: string; card_faces?: Array<{ name?: string; oracle_text?: string }> } | null;
  const text = String(card?.oracle_text || '').trim();
  if (text) return text;
  const faces = Array.isArray(card?.card_faces) ? card.card_faces : [];
  const joined = faces.map((face) => String(face?.oracle_text || '').trim()).filter(Boolean).join('\n');
  if (!joined) throw new Error(`Missing live oracle text for ${name}`);
  return joined;
}

function liveFaceOracle(cardName: string, faceName: string): string {
  const card = lookupLocalCardByNameSync(cardName) as { card_faces?: Array<{ name?: string; oracle_text?: string }>; oracle_text?: string } | null;
  const face = (card?.card_faces || []).find((entry) => String(entry?.name || '') === faceName);
  const text = String(face?.oracle_text || '').trim();
  if (!text) throw new Error(`Missing live face oracle for ${faceName}`);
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

function handCount(game: any, playerId: string): number {
  const zoneHand = game.state.zones?.[playerId]?.hand;
  const playerHand = game.state.players.find((player: any) => player.id === playerId)?.hand;
  return Math.max(Array.isArray(zoneHand) ? zoneHand.length : 0, Array.isArray(playerHand) ? playerHand.length : 0);
}

function graveyardCount(game: any, playerId: string): number {
  const zoneGy = game.state.zones?.[playerId]?.graveyard;
  const playerGy = game.state.players.find((player: any) => player.id === playerId)?.graveyard;
  return Math.max(Array.isArray(zoneGy) ? zoneGy.length : 0, Array.isArray(playerGy) ? playerGy.length : 0);
}

function counters(game: any, permanentId: string, kind = '+1/+1'): number {
  const perm = (game.state.battlefield || []).find((entry: any) => entry.id === permanentId);
  return Number(perm?.counters?.[kind] || 0) || 0;
}

function powerOf(game: any, permanentId: string): number {
  const perm = (game.state.battlefield || []).find((entry: any) => entry.id === permanentId);
  const printed = Number(perm?.effectivePower ?? perm?.power ?? perm?.card?.power ?? 0) || 0;
  const temp = Number(perm?.tempPowerBonus ?? perm?.temporaryPowerBoost ?? 0) || 0;
  const mods = Array.isArray(perm?.temporaryPTMods)
    ? perm.temporaryPTMods.reduce((sum: number, mod: any) => sum + (Number(mod?.power ?? mod?.powerBonus ?? 0) || 0), 0)
    : 0;
  return printed + temp + mods;
}

function hasTrample(game: any, permanentId: string): boolean {
  const perm = (game.state.battlefield || []).find((entry: any) => entry.id === permanentId);
  const bags = [perm?.keywords, perm?.grantedAbilities, perm?.temporaryAbilities, perm?.card?.keywords];
  return bags.some((bag) => Array.isArray(bag) && bag.some((entry: unknown) => /trample/i.test(String(entry))));
}

function pending(gameId: string) {
  return (ResolutionQueueManager.getQueue(gameId).steps as any[]).filter((step) => step.status !== 'completed');
}

describe('commander canary Umaro, Ghostly Keybearer, Dig Deep, Rise and Shine, Explore, Write into Being, and Clockspinning', () => {
  let gameSeq = 0;
  let gameId = 'test_oracle_ir_canary_hole_umaro_unlock_mill';
  const p1 = 'p1' as PlayerID;
  const p2 = 'p2' as PlayerID;
  const previousSpellPrimary = process.env.ORACLE_IR_SPELL_PRIMARY;
  const previousTriggerPrimary = process.env.ORACLE_IR_TRIGGER_PRIMARY;
  const previousRandom = Math.random;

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
    gameId = `test_oracle_ir_canary_hole_umaro_unlock_mill_${gameSeq}`;
    ResolutionQueueManager.removeQueue(gameId);
    games.delete(gameId as any);
    try {
      await deleteGame(gameId);
    } catch {
      // test-only cleanup
    }
  });

  afterEach(async () => {
    Math.random = previousRandom;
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
        { id: p1, name: 'P1', spectator: false, life: 40, hand: [], library: [{ id: 'draw1', name: 'Drawn Card', type_line: 'Instant' }], graveyard: [], exile: [] },
        { id: p2, name: 'P2', spectator: false, life: 40, hand: [], library: [], graveyard: [], exile: [] },
      ],
      life: { [p1]: 40, [p2]: 40 },
      turnPlayer: p1,
      priority: p1,
      turnNumber: 3,
      battlefield: [],
      stack: [],
      zones: {
        [p1]: { hand: [], handCount: 0, library: [{ id: 'draw1', name: 'Drawn Card', type_line: 'Instant' }], libraryCount: 1, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
        [p2]: { hand: [], handCount: 0, library: [], libraryCount: 0, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
      },
      ...structuredClone(overrides),
    });
    (game as any).libraries = new Map([
      [p1, (game.state.players[0] as any).library || []],
      [p2, (game.state.players[1] as any).library || []],
    ]);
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
    if (!card) throw new Error(`Missing local card ${name}`);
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
      zones: {
        [p1]: { hand: [], handCount: 0, library: [], libraryCount: 0, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
        [p2]: { hand: [], handCount: 0, library: [], libraryCount: 0, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
      },
      ...structuredClone(seed),
      life: replay.state.life,
    });
    replay.libraries = new Map([
      [p1, (replay.state.players[0] as any).library || []],
      [p2, (replay.state.players[1] as any).library || []],
    ]);
    replay.replay(getEvents(gameId).map((event: any) => ({ type: event.type, ...(event.payload || {}) })));
    return replay;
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
      const optionIds = ((prompt.availableCards || prompt.validTargets || prompt.options || prompt.modes || prompt.targets || []) as any[])
        .map((entry) => String(entry?.id || entry?.permanentId || entry?.label || entry))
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

  function umaroBoard() {
    const umaroCard = lookupLocalCardByNameSync('Umaro, Raging Yeti') as any;
    return {
      battlefield: [
        {
          id: 'umaro',
          controller: p1,
          owner: p1,
          card: { ...umaroCard, id: 'umaro-card', oracle_text: liveOracle('Umaro, Raging Yeti') },
        },
        {
          id: 'bear',
          controller: p1,
          owner: p1,
          power: 2,
          toughness: 2,
          card: { id: 'bearc', name: 'Runeclaw Bear', type_line: 'Creature — Bear', power: '2', toughness: '2' },
        },
      ],
    };
  }

  it('keeps all three Umaro modes on one at-random choice', () => {
    expect(liveOracle('Umaro, Raging Yeti')).toMatch(/choose one at random/i);
    const ir = parseOracleTextToIR(liveOracle('Umaro, Raging Yeti'), 'Umaro, Raging Yeti');
    const trigger = (ir.abilities || []).find((ability: any) => ability.type === 'triggered');
    const choose = (trigger?.steps || []).find((step: any) => step.kind === 'choose_mode') as any;
    expect(choose?.atRandom).toBe(true);
    expect((choose?.modes || []).map((mode: any) => mode.label)).toEqual(['Mode 1', 'Mode 2', 'Mode 3']);
    expect((ir.abilities || []).some((ability: any) => /^•?\s*Other creatures you control get \+3\/\+0/i.test(String(ability.text || '')))).toBe(false);
  });

  it('pumps other creatures when Umaro randomly chooses the first mode', async () => {
    Math.random = () => 0;
    const seed = umaroBoard();
    const { game, sockets } = boot(seed);
    executeTriggerEffect(game, p1, 'Umaro, Raging Yeti', triggerEffect('Umaro, Raging Yeti', 'choose one at random'), {
      id: 'umaro_combat',
      source: 'umaro',
      sourceId: 'umaro',
    });
    await drain(sockets, [], game);
    expect(powerOf(game, 'bear')).toBeGreaterThanOrEqual(5);
    expect(hasTrample(game, 'bear')).toBe(true);
    expect(powerOf(game, 'umaro')).toBeLessThan(8);
    expect(lifeOf(game, p2)).toBe(40);
    const replay = replayFrom(seed);
    expect(powerOf(replay, 'bear')).toBeGreaterThanOrEqual(5);
    expect(hasTrample(replay, 'bear')).toBe(true);
  });

  it('discards and draws when Umaro randomly chooses the second mode', async () => {
    Math.random = () => 0.4;
    const library = [
      { id: 'd1', name: 'Draw One', type_line: 'Instant' },
      { id: 'd2', name: 'Draw Two', type_line: 'Instant' },
      { id: 'd3', name: 'Draw Three', type_line: 'Instant' },
      { id: 'd4', name: 'Draw Four', type_line: 'Instant' },
    ];
    const seed = {
      ...umaroBoard(),
      players: [
        { id: p1, name: 'P1', spectator: false, life: 40, hand: [{ id: 'h1', name: 'Kept Card', type_line: 'Sorcery' }], library, graveyard: [], exile: [] },
        { id: p2, name: 'P2', spectator: false, life: 40, hand: [], library: [], graveyard: [], exile: [] },
      ],
      zones: {
        [p1]: { hand: [{ id: 'h1', name: 'Kept Card', type_line: 'Sorcery' }], handCount: 1, library, libraryCount: 4, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
        [p2]: { hand: [], handCount: 0, library: [], libraryCount: 0, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
      },
    };
    const { game, sockets } = boot(seed);
    executeTriggerEffect(game, p1, 'Umaro, Raging Yeti', triggerEffect('Umaro, Raging Yeti', 'choose one at random'), {
      id: 'umaro_combat_draw',
      source: 'umaro',
      sourceId: 'umaro',
    });
    await drain(sockets, [], game);
    expect(handCount(game, p1)).toBe(4);
    expect(graveyardCount(game, p1)).toBe(1);
    expect(powerOf(game, 'bear')).toBe(2);
    expect(lifeOf(game, p2)).toBe(40);
    const replay = replayFrom(seed);
    expect(handCount(replay, p1)).toBe(4);
    expect(graveyardCount(replay, p1)).toBe(1);
  });

  it('deals 5 damage when Umaro randomly chooses the third mode', async () => {
    Math.random = () => 0.9;
    const seed = umaroBoard();
    const { game, sockets } = boot(seed);
    executeTriggerEffect(game, p1, 'Umaro, Raging Yeti', triggerEffect('Umaro, Raging Yeti', 'choose one at random'), {
      id: 'umaro_combat_damage',
      source: 'umaro',
      sourceId: 'umaro',
      targets: [{ id: p2, kind: 'player' }],
      targetPlayerId: p2,
    });
    await drain(sockets, [p2], game);
    expect(lifeOf(game, p2)).toBe(35);
    expect(powerOf(game, 'bear')).toBe(2);
    const replay = replayFrom(seed);
    expect(lifeOf(replay, p2)).toBe(35);
    expect(lifeOf(replay, p2)).not.toBe(30);
  });

  it('unlocks a locked Room door with Ghostly Keybearer and persists it', async () => {
    expect(liveOracle('Ghostly Keybearer')).toMatch(/unlock a locked door of up to one target Room you control/i);
    const roomCard = lookupLocalCardByNameSync("Dollmaker's Shop // Porcelain Gallery") as any;
    expect(String(roomCard?.name || '')).toMatch(/Dollmaker's Shop/i);
    const seed = {
      battlefield: [
        {
          id: 'key',
          controller: p1,
          owner: p1,
          card: { ...(lookupLocalCardByNameSync('Ghostly Keybearer') as any), id: 'key-card', oracle_text: liveOracle('Ghostly Keybearer') },
        },
        {
          id: 'room1',
          controller: p1,
          owner: p1,
          doorLocked: true,
          unlockedDoors: [0],
          unlockedDoorCount: 1,
          card: { ...roomCard, id: 'room-card' },
        },
      ],
    };
    const { game, sockets } = boot(seed);
    executeTriggerEffect(game, p1, 'Ghostly Keybearer', triggerEffect('Ghostly Keybearer', 'unlock a locked door'), {
      id: 'key_damage',
      source: 'key',
      sourceId: 'key',
      targets: [{ id: 'room1', kind: 'permanent' }],
      targetPermanentId: 'room1',
    });
    await drain(sockets, ['room1'], game);
    const room = (game.state.battlefield || []).find((perm: any) => perm.id === 'room1');
    expect(Array.isArray(room?.unlockedDoors) ? room.unlockedDoors.includes(1) : room?.doorLocked === false).toBe(true);
    const replay = replayFrom(seed);
    const replayRoom = (replay.state.battlefield || []).find((perm: any) => perm.id === 'room1');
    expect(Array.isArray(replayRoom?.unlockedDoors) ? replayRoom.unlockedDoors.includes(1) : replayRoom?.doorLocked === false).toBe(true);
  });

  it('mills four and puts a counter on the chosen creature for each creature milled by Dig Deep', async () => {
    const digOracle = liveFaceOracle('Colossal Badger // Dig Deep', 'Dig Deep');
    expect(digOracle).toMatch(/put a \+1\/\+1 counter on that creature for each creature card milled this way/i);
    const library = [
      { id: 'm1', name: 'Mill Bear', type_line: 'Creature — Bear' },
      { id: 'm2', name: 'Mill Forest', type_line: 'Basic Land — Forest' },
      { id: 'm3', name: 'Mill Ox', type_line: 'Creature — Ox' },
      { id: 'm4', name: 'Mill Shock', type_line: 'Instant' },
    ];
    const seed = {
      players: [
        { id: p1, name: 'P1', spectator: false, life: 40, hand: [], library, graveyard: [], exile: [] },
        { id: p2, name: 'P2', spectator: false, life: 40, hand: [], library: [], graveyard: [], exile: [] },
      ],
      zones: {
        [p1]: { hand: [], handCount: 0, library, libraryCount: 4, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
        [p2]: { hand: [], handCount: 0, library: [], libraryCount: 0, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
      },
      battlefield: [{
        id: 'bear',
        controller: p1,
        owner: p1,
        card: { id: 'bearc', name: 'Runeclaw Bear', type_line: 'Creature — Bear', power: '2', toughness: '2' },
      }],
      stack: [spellStack('Colossal Badger // Dig Deep', {
        castAsAdventure: true,
        card: {
          ...(lookupLocalCardByNameSync('Colossal Badger // Dig Deep') as any),
          id: 'dig-card',
        },
        targets: [{ id: 'bear', kind: 'permanent' }],
        targetPermanentId: 'bear',
        targetCreatureId: 'bear',
      })],
    };
    const { game, sockets } = boot(seed);
    resolveTopOfStack(game);
    await drain(sockets, ['bear'], game);
    expect(graveyardCount(game, p1)).toBe(4);
    expect(counters(game, 'bear')).toBe(2);
    const replay = replayFrom(seed);
    expect(graveyardCount(replay, p1)).toBe(4);
    expect(counters(replay, 'bear')).toBe(2);
    expect(counters(replay, 'bear')).not.toBe(4);
  });

  it('animates the target artifact and puts four counters on it with Rise and Shine', async () => {
    expect(liveOracle('Rise and Shine')).toMatch(/each artifact that became a creature this way/i);
    const seed = {
      battlefield: [{
        id: 'ring',
        controller: p1,
        owner: p1,
        card: { id: 'ringc', name: 'Sol Ring', type_line: 'Artifact' },
      }],
      stack: [spellStack('Rise and Shine', {
        targets: [{ id: 'ring', kind: 'permanent' }],
        targetPermanentId: 'ring',
      })],
    };
    const { game, sockets } = boot(seed);
    resolveTopOfStack(game);
    await drain(sockets, ['ring'], game);
    const ring = (game.state.battlefield || []).find((perm: any) => perm.id === 'ring');
    expect(String(ring?.card?.type_line || ring?.type_line || '')).toMatch(/creature/i);
    expect(counters(game, 'ring')).toBe(4);
    const replay = replayFrom(seed);
    const replayRing = (replay.state.battlefield || []).find((perm: any) => perm.id === 'ring');
    expect(String(replayRing?.card?.type_line || replayRing?.type_line || '')).toMatch(/creature/i);
    expect(counters(replay, 'ring')).toBe(4);
    expect(counters(replay, 'ring')).not.toBe(8);
  });

  it('puts revealed Explore the Vastlands cards into hand and each player gains 3 life', async () => {
    const exploreOracle = liveFaceOracle('Wandering Archaic // Explore the Vastlands', 'Explore the Vastlands');
    expect(exploreOracle).toMatch(/each player gains 3 life/i);
    const p1Library = [
      { id: 'a1', name: 'Forest', type_line: 'Basic Land — Forest' },
      { id: 'a2', name: 'Shock', type_line: 'Instant' },
      { id: 'a3', name: 'Bear', type_line: 'Creature — Bear' },
      { id: 'a4', name: 'Rock', type_line: 'Artifact' },
      { id: 'a5', name: 'Island', type_line: 'Basic Land — Island' },
    ];
    const p2Library = [
      { id: 'b1', name: 'Mountain', type_line: 'Basic Land — Mountain' },
      { id: 'b2', name: 'Bolt', type_line: 'Instant' },
      { id: 'b3', name: 'Ox', type_line: 'Creature — Ox' },
      { id: 'b4', name: 'Mind Stone', type_line: 'Artifact' },
      { id: 'b5', name: 'Plains', type_line: 'Basic Land — Plains' },
    ];
    const seed = {
      players: [
        { id: p1, name: 'P1', spectator: false, life: 40, hand: [], library: p1Library, graveyard: [], exile: [] },
        { id: p2, name: 'P2', spectator: false, life: 40, hand: [], library: p2Library, graveyard: [], exile: [] },
      ],
      zones: {
        [p1]: { hand: [], handCount: 0, library: p1Library, libraryCount: 5, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
        [p2]: { hand: [], handCount: 0, library: p2Library, libraryCount: 5, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
      },
      stack: [spellStack('Wandering Archaic // Explore the Vastlands', {
        faceIndex: 1,
        card: {
          ...(lookupLocalCardByNameSync('Wandering Archaic // Explore the Vastlands') as any),
          id: 'explore-card',
          faceIndex: 1,
          selectedMDFCFace: 1,
          oracle_text: exploreOracle,
        },
      })],
    };
    const { game, sockets } = boot(seed);
    resolveTopOfStack(game);
    await drain(sockets, ['a1', 'a2', 'b1', 'b2', 'Forest', 'Shock', 'Mountain', 'Bolt'], game);
    expect(handCount(game, p1)).toBeGreaterThanOrEqual(1);
    expect(handCount(game, p2)).toBeGreaterThanOrEqual(1);
    expect(lifeOf(game, p1)).toBe(43);
    expect(lifeOf(game, p2)).toBe(43);
    const replay = replayFrom(seed);
    expect(handCount(replay, p1)).toBe(handCount(game, p1));
    expect(handCount(replay, p2)).toBe(handCount(game, p2));
    expect(lifeOf(replay, p1)).toBe(43);
    expect(lifeOf(replay, p2)).toBe(43);
  });

  it('manifests one looked card and puts the other on the bottom with Write into Being', async () => {
    expect(liveOracle('Write into Being')).toMatch(/Manifest one of those cards/i);
    const library = [
      { id: 'w1', name: 'Runeclaw Bear', type_line: 'Creature — Bear', power: '2', toughness: '2' },
      { id: 'w2', name: 'Shock', type_line: 'Instant' },
      { id: 'w3', name: 'Forest', type_line: 'Basic Land — Forest' },
    ];
    const seed = {
      players: [
        { id: p1, name: 'P1', spectator: false, life: 40, hand: [], library, graveyard: [], exile: [] },
        { id: p2, name: 'P2', spectator: false, life: 40, hand: [], library: [], graveyard: [], exile: [] },
      ],
      zones: {
        [p1]: { hand: [], handCount: 0, library, libraryCount: 3, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
        [p2]: { hand: [], handCount: 0, library: [], libraryCount: 0, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
      },
      stack: [spellStack('Write into Being')],
    };
    const { game, sockets } = boot(seed);
    resolveTopOfStack(game);
    await drain(sockets, ['w1', 'bottom'], game);
    const manifested = (game.state.battlefield || []).find((perm: any) => perm.faceDown === true || /creature/i.test(String(perm?.card?.type_line || perm?.type_line || '')));
    expect(manifested).toBeTruthy();
    const liveLibrary = ((game.state.players || []).find((player: any) => player.id === p1)?.library || []).map((card: any) => card.id);
    expect(liveLibrary.includes('w1')).toBe(false);
    expect(liveLibrary[liveLibrary.length - 1]).toBe('w2');
    const replay = replayFrom(seed);
    expect((replay.state.battlefield || []).length).toBe(1);
    const replayLibrary = ((replay.state.players || []).find((player: any) => player.id === p1)?.library || []).map((card: any) => card.id);
    expect(replayLibrary.includes('w1')).toBe(false);
    expect(replayLibrary[replayLibrary.length - 1]).toBe('w2');
  });

  it('lets Clockspinning remove or add the chosen counter', async () => {
    expect(liveOracle('Clockspinning')).toMatch(/Remove that counter from that permanent or card or put another of those counters on it/i);
    const seed = {
      battlefield: [{
        id: 'walker',
        controller: p1,
        owner: p1,
        counters: { loyalty: 3 },
        card: { id: 'walkerc', name: 'Test Walker', type_line: 'Planeswalker — Jace', loyalty: '3' },
      }],
      stack: [spellStack('Clockspinning', {
        targets: [{ id: 'walker', kind: 'permanent' }],
        targetPermanentId: 'walker',
      })],
    };
    const { game, sockets } = boot(seed);
    resolveTopOfStack(game);
    await drain(sockets, ['loyalty', 'remove', 'Remove'], game);
    const after = counters(game, 'walker', 'loyalty');
    expect(after === 2 || after === 4).toBe(true);
    const replay = replayFrom(seed);
    expect(counters(replay, 'walker', 'loyalty')).toBe(after);
    expect(counters(replay, 'walker', 'loyalty')).not.toBe(3);
  });
});
