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

function marked(game: any, permanentId: string): number {
  const perm = (game.state.battlefield || []).find((entry: any) => entry.id === permanentId);
  return Math.max(
    Number(perm?.damageMarked || 0) || 0,
    Number(perm?.markedDamage || 0) || 0,
    Number(perm?.damage || 0) || 0,
    Number(perm?.counters?.damage || 0) || 0,
  );
}

function handCount(game: any, playerId: string): number {
  const zoneHand = game.state.zones?.[playerId]?.hand;
  const playerHand = game.state.players.find((player: any) => player.id === playerId)?.hand;
  return Math.max(Array.isArray(zoneHand) ? zoneHand.length : 0, Array.isArray(playerHand) ? playerHand.length : 0);
}

function pending(gameId: string) {
  return (ResolutionQueueManager.getQueue(gameId).steps as any[]).filter((step) => step.status !== 'completed');
}

describe('commander canary replacement, quest, and this-game combat life holes', () => {
  let gameSeq = 0;
  let gameId = 'test_oracle_ir_canary_hole_replacement_life';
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
    gameId = `test_oracle_ir_canary_hole_replacement_life_${gameSeq}`;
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
    (game as any).libraries = new Map([[p1, (game.state.players[0] as any).library || []], [p2, []]]);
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
        { id: p1, name: 'P1', spectator: false, life: life[p1], hand: [], library: [{ id: 'draw1', name: 'Drawn Card', type_line: 'Instant' }], graveyard: [], exile: [] },
        { id: p2, name: 'P2', spectator: false, life: life[p2], hand: [], library: [], graveyard: [], exile: [] },
      ],
      turnNumber: 3,
      zones: {
        [p1]: { hand: [], handCount: 0, library: [{ id: 'draw1', name: 'Drawn Card', type_line: 'Instant' }], libraryCount: 1, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
        [p2]: { hand: [], handCount: 0, library: [], libraryCount: 0, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
      },
      ...structuredClone(seed),
      life: replay.state.life,
    });
    replay.libraries = new Map([[p1, (replay.state.players[0] as any).library || []], [p2, (replay.state.players[1] as any).library || []]]);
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
      const optionIds = ((prompt.validTargets || prompt.options || prompt.modes || prompt.targets || []) as any[])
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

  it('makes later Lightning Bolt damage 2 after Equal Treatment and draws a card', async () => {
    expect(liveOracle('Equal Treatment')).toMatch(/deals 2 damage to that permanent or player instead/i);
    expect(liveOracle('Lightning Bolt')).toMatch(/deals 3 damage to any target/i);
    const ox = { id: 'ox', controller: p2, owner: p2, power: 6, toughness: 6, card: { id: 'oxc', name: 'Target Ox', type_line: 'Creature — Ox', power: '6', toughness: '6' } };
    const { game, sockets } = boot({
      battlefield: [ox],
      stack: [spellStack('Equal Treatment')],
    });
    resolveTopOfStack(game);
    await drain(sockets, [], game);
    expect(handCount(game, p1)).toBe(1);
    game.state.stack = [spellStack('Lightning Bolt', {
      targets: [{ id: 'ox', kind: 'permanent' }],
      targetPermanentId: 'ox',
      targetCreatureId: 'ox',
    })];
    resolveTopOfStack(game);
    await drain(sockets, ['ox'], game);
    expect(marked(game, 'ox')).toBe(2);
    expect(getEvents(gameId).some((event: any) => (
      event.type === 'executeEffect'
      && String(event.payload?.effectType || event.effectType || '') === 'stampLastingEffect'
    ))).toBe(true);
    const replay = replayFrom({ battlefield: [ox] });
    expect(marked(replay, 'ox')).toBe(2);
    expect(marked(replay, 'ox')).not.toBe(4);
  });

  function vengeanceSeed(quest: number) {
    return {
      battlefield: [{
        id: 'quest',
        controller: p1,
        owner: p1,
        counters: { quest },
        card: { ...(lookupLocalCardByNameSync('Vengeance Mission') as any), id: 'quest-card', oracle_text: liveOracle('Vengeance Mission') },
      }],
    };
  }

  it('makes Vengeance Mission lose 1 life below seven quest counters', () => {
    expect(liveOracle('Vengeance Mission')).toMatch(/seven or more quest counters/i);
    const seed = vengeanceSeed(5);
    const { game } = boot(seed);
    executeTriggerEffect(game, p1, 'Vengeance Mission', triggerEffect('Vengeance Mission', 'put a quest counter'), {
      id: 'quest_dies_below',
      source: 'quest',
      sourceId: 'quest',
      targetOpponentId: p2,
      targetPlayerId: p2,
    });
    expect(Number(game.state.battlefield.find((perm: any) => perm.id === 'quest')?.counters?.quest || 0)).toBe(6);
    expect(lifeOf(game, p2)).toBe(39);
    const replay = replayFrom(seed);
    expect(lifeOf(replay, p2)).toBe(39);
    expect(lifeOf(replay, p2)).not.toBe(38);
  });

  it('makes Vengeance Mission lose 2 life at seven quest counters', () => {
    expect(liveOracle('Vengeance Mission')).toMatch(/seven or more quest counters/i);
    const seed = vengeanceSeed(6);
    const { game } = boot(seed);
    executeTriggerEffect(game, p1, 'Vengeance Mission', triggerEffect('Vengeance Mission', 'put a quest counter'), {
      id: 'quest_dies_seven',
      source: 'quest',
      sourceId: 'quest',
      targetOpponentId: p2,
      targetPlayerId: p2,
    });
    expect(Number(game.state.battlefield.find((perm: any) => perm.id === 'quest')?.counters?.quest || 0)).toBe(7);
    expect(lifeOf(game, p2)).toBe(38);
    const replay = replayFrom(seed);
    expect(lifeOf(replay, p2)).toBe(38);
    expect(lifeOf(replay, p2)).not.toBe(36);
  });

  it('makes Gollum opponents lose life equal to life gained this turn after combat damage this game', () => {
    expect(liveOracle('Gollum, Obsessed Stalker')).toMatch(/dealt combat damage this game by a creature named Gollum/i);
    const seed = {
      battlefield: [{
        id: 'gollum',
        controller: p1,
        owner: p1,
        card: { ...(lookupLocalCardByNameSync('Gollum, Obsessed Stalker') as any), id: 'gollum-card', oracle_text: liveOracle('Gollum, Obsessed Stalker') },
      }],
      combatDamageThisGameByName: { 'Gollum, Obsessed Stalker': { [p2]: 1 } },
      lifeGainedThisTurn: { [p1]: 3 },
    };
    const { game } = boot(seed);
    executeTriggerEffect(game, p1, 'Gollum, Obsessed Stalker', triggerEffect('Gollum, Obsessed Stalker', 'each opponent dealt combat damage this game'), {
      id: 'gollum_end',
      source: 'gollum',
      sourceId: 'gollum',
    });
    expect(lifeOf(game, p2)).toBe(37);
    expect(lifeOf(game, p1)).toBe(40);
    const replay = replayFrom(seed);
    expect(lifeOf(replay, p2)).toBe(37);
    expect(lifeOf(replay, p2)).not.toBe(34);
  });

  it('taps opponent creatures and freezes them on a Cone of Cold 10-19 roll', async () => {
    expect(liveOracle('Cone of Cold')).toMatch(/don't untap during their controllers' next untap steps/i);
    const ox = { id: 'ox', controller: p2, owner: p2, tapped: false, power: 2, toughness: 2, card: { id: 'oxc', name: 'Target Ox', type_line: 'Creature — Ox', power: '2', toughness: '2' } };
    const ally = { id: 'ally', controller: p1, owner: p1, tapped: false, power: 2, toughness: 2, card: { id: 'allyc', name: 'Ally Ox', type_line: 'Creature — Ox', power: '2', toughness: '2' } };
    const { game, sockets } = boot({
      battlefield: [ox, ally],
      stack: [spellStack('Cone of Cold', { dieRollResults: [12], card: { ...(lookupLocalCardByNameSync('Cone of Cold') as any), id: 'cone-card', oracle_text: liveOracle('Cone of Cold'), dieRollResults: [12] } })],
    });
    resolveTopOfStack(game);
    await drain(sockets, [], game);
    const tappedOx = game.state.battlefield.find((perm: any) => perm.id === 'ox');
    const tappedAlly = game.state.battlefield.find((perm: any) => perm.id === 'ally');
    expect(Boolean(tappedOx?.tapped)).toBe(true);
    expect(Boolean(tappedAlly?.tapped)).toBe(false);
    expect(Boolean(tappedOx?.doesntUntapNextTurn)).toBe(true);
    const replay = replayFrom({ battlefield: [ox, ally] });
    const replayOx = replay.state.battlefield.find((perm: any) => perm.id === 'ox');
    expect(Boolean(replayOx?.tapped)).toBe(true);
    expect(Boolean(replayOx?.doesntUntapNextTurn)).toBe(true);
  });

  it('puts the target on the owner library on a Power of Persuasion 10-19 roll', async () => {
    expect(liveOracle('Power of Persuasion')).toMatch(/top or bottom of their library/i);
    const bear = { id: 'bear', controller: p2, owner: p2, power: 2, toughness: 2, card: { id: 'bearc', name: 'Grizzly Bears', type_line: 'Creature — Bear', power: '2', toughness: '2' } };
    const { game, sockets } = boot({
      battlefield: [bear],
      stack: [spellStack('Power of Persuasion', {
        targets: ['bear'],
        targetPermanentId: 'bear',
        dieRollResults: [12],
        card: { ...(lookupLocalCardByNameSync('Power of Persuasion') as any), id: 'pop-card', oracle_text: liveOracle('Power of Persuasion'), dieRollResults: [12] },
      })],
    });
    resolveTopOfStack(game);
    await drain(sockets, ['bottom', 'top', 'bear'], game);
    expect(game.state.battlefield.some((perm: any) => perm.id === 'bear')).toBe(false);
    const p2Library = game.state.zones?.[p2]?.library || game.state.players.find((player: any) => player.id === p2)?.library || [];
    expect(p2Library.some((card: any) => String(card?.name || card?.card?.name || '') === 'Grizzly Bears')).toBe(true);
    const replay = replayFrom({ battlefield: [bear] });
    expect(replay.state.battlefield.some((perm: any) => perm.id === 'bear')).toBe(false);
  });

  it('puts an odor counter on an opponent creature for Olinda', async () => {
    expect(liveOracle('Olinda the Oblivious')).toMatch(/odor counter/i);
    const olinda = {
      id: 'olinda',
      controller: p1,
      owner: p1,
      card: { ...(lookupLocalCardByNameSync('Olinda the Oblivious') as any), id: 'olinda-card', oracle_text: liveOracle('Olinda the Oblivious') },
    };
    const ox = { id: 'ox', controller: p2, owner: p2, power: 2, toughness: 2, card: { id: 'oxc', name: 'Target Ox', type_line: 'Creature — Ox', power: '2', toughness: '2' } };
    const seed = { battlefield: [olinda, ox] };
    const { game, sockets } = boot(seed);
    executeTriggerEffect(game, p1, 'Olinda the Oblivious', triggerEffect('Olinda the Oblivious', 'for each opponent'), {
      id: 'olinda_etb',
      source: 'olinda',
      sourceId: 'olinda',
    });
    await drain(sockets, ['ox'], game);
    expect(Number(game.state.battlefield.find((perm: any) => perm.id === 'ox')?.counters?.odor || 0)).toBe(1);
    const replay = replayFrom(seed);
    expect(Number(replay.state.battlefield.find((perm: any) => perm.id === 'ox')?.counters?.odor || 0)).toBe(1);
  });

  it('creates a Shelob Food copy of a creature a Spider damaged this turn', () => {
    expect(liveOracle('Shelob, Child of Ungoliant')).toMatch(/Food artifact/i);
    const shelob = {
      id: 'shelob',
      controller: p1,
      owner: p1,
      card: { ...(lookupLocalCardByNameSync('Shelob, Child of Ungoliant') as any), id: 'shelob-card', oracle_text: liveOracle('Shelob, Child of Ungoliant') },
    };
    const spider = {
      id: 'spider',
      controller: p1,
      owner: p1,
      card: { id: 'spiderc', name: 'Giant Spider', type_line: 'Creature — Spider', power: '2', toughness: '4' },
    };
    const ox = {
      id: 'ox',
      controller: p2,
      owner: p2,
      power: 2,
      toughness: 2,
      damageMarked: 2,
      markedDamageBySource: { spider: 2 },
      damageSourceIds: ['spider'],
      card: { id: 'oxc', name: 'Target Ox', type_line: 'Creature — Ox', power: '2', toughness: '2' },
    };
    const seed = {
      battlefield: [shelob, spider],
      players: [
        { id: p1, name: 'P1', spectator: false, life: 40, hand: [], library: [], graveyard: [], exile: [] },
        { id: p2, name: 'P2', spectator: false, life: 40, hand: [], library: [], graveyard: [ox.card], exile: [] },
      ],
    };
    const { game } = boot(seed);
    executeTriggerEffect(game, p1, 'Shelob, Child of Ungoliant', triggerEffect('Shelob, Child of Ungoliant', 'create a token'), {
      id: 'shelob_dies',
      source: 'shelob',
      sourceId: 'shelob',
      targetPermanentId: 'ox',
      dyingPermanentId: 'ox',
      lastKnownPermanent: ox,
    });
    const food = (game.state.battlefield || []).find((perm: any) => /food/i.test(String(perm?.card?.type_line || perm?.type_line || '')) || /ox/i.test(String(perm?.card?.name || '')));
    expect(food).toBeTruthy();
    const replay = replayFrom(seed);
    expect((replay.state.battlefield || []).some((perm: any) => /food/i.test(String(perm?.card?.type_line || perm?.type_line || '')) || /ox/i.test(String(perm?.card?.name || '')))).toBe(true);
  });

  it('chooses a Typhoid Mary mode at random unless a card was discarded this turn', async () => {
    expect(liveOracle('Typhoid Mary, Fractured')).toMatch(/choose one at random/i);
    const mary = {
      id: 'mary',
      controller: p1,
      owner: p1,
      card: { ...(lookupLocalCardByNameSync('Typhoid Mary, Fractured') as any), id: 'mary-card', oracle_text: liveOracle('Typhoid Mary, Fractured') },
    };
    const randomSeed = { battlefield: [mary] };
    const random = boot(randomSeed);
    executeTriggerEffect(random.game, p1, 'Typhoid Mary, Fractured', triggerEffect('Typhoid Mary, Fractured', 'choose one at random'), {
      id: 'mary_attack',
      source: 'mary',
      sourceId: 'mary',
    });
    await drain(random.sockets, ['Mary', 'Typhoid Mary', 'Bloody Mary'], random.game);
    const treasure = (random.game.state.battlefield || []).some((perm: any) => /treasure/i.test(String(perm?.card?.name || perm?.name || '')));
    const drew = handCount(random.game, p1) > 0;
    const drained = lifeOf(random.game, p2) === 38 && lifeOf(random.game, p1) === 42;
    expect(treasure || drew || drained).toBe(true);
    expect(pending(gameId)).toHaveLength(0);
    const randomReplay = replayFrom(randomSeed);
    expect(
      (randomReplay.state.battlefield || []).some((perm: any) => /treasure/i.test(String(perm?.card?.name || perm?.name || '')))
      || handCount(randomReplay, p1) > 0
      || (lifeOf(randomReplay, p2) === 38 && lifeOf(randomReplay, p1) === 42),
    ).toBe(true);
  });

  it('lets Typhoid Mary choose Bloody Mary after a discard this turn', async () => {
    expect(liveOracle('Typhoid Mary, Fractured')).toMatch(/if you discarded a card this turn, you choose one instead/i);
    const mary = {
      id: 'mary',
      controller: p1,
      owner: p1,
      card: { ...(lookupLocalCardByNameSync('Typhoid Mary, Fractured') as any), id: 'mary-card', oracle_text: liveOracle('Typhoid Mary, Fractured') },
    };
    const discardedSeed = { battlefield: [mary], discardedCardThisTurn: { [p1]: true } };
    const discarded = boot(discardedSeed);
    executeTriggerEffect(discarded.game, p1, 'Typhoid Mary, Fractured', triggerEffect('Typhoid Mary, Fractured', 'choose one at random'), {
      id: 'mary_attack_discard',
      source: 'mary',
      sourceId: 'mary',
    });
    await drain(discarded.sockets, ['Bloody Mary'], discarded.game);
    expect(lifeOf(discarded.game, p2)).toBe(38);
    expect(lifeOf(discarded.game, p1)).toBe(42);
    const discardedReplay = replayFrom(discardedSeed);
    expect(lifeOf(discardedReplay, p2)).toBe(38);
    expect(lifeOf(discardedReplay, p1)).toBe(42);
  });
});
