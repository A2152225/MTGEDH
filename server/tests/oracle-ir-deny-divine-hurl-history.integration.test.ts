import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { PlayerID } from '../../shared/src/index.js';
import { createGameIfNotExists, deleteGame, getEvents, initDb } from '../src/db/index.js';
import { games } from '../src/socket/socket.js';
import { ensureGame } from '../src/socket/util.js';
import { createInitialGameState } from '../src/state/index.js';
import { resolveTopOfStack } from '../src/state/modules/stackResolveTopOfStackUtils.js';
import '../src/state/modules/priority.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';

const DENY_ORACLE =
  "Counter target creature or enchantment spell. If that spell is countered this way, exile it instead of putting it into its owner's graveyard.";
const HURL_ORACLE =
  "Counter target artifact or creature spell. Discover X, where X is that spell's mana value. (Exile cards from the top of your library until you exile a nonland card with that mana value or less. Cast it without paying its mana cost or put it into your hand. Put the rest on the bottom in a random order.)";
const HIGHLY_ILLOGICAL_ORACLE =
  'Kicker {1}{U} (You may pay an additional {1}{U} as you cast this spell.)\nCounter target spell with mana value 2 or less. If this spell was kicked, instead counter target spell.';

async function resetGame(gameId: string) {
  ResolutionQueueManager.removeQueue(gameId);
  games.delete(gameId as any);
  try {
    await deleteGame(gameId);
  } catch {
    // test-only cleanup
  }
}

function zoneCards(game: any, playerId: string, zone: 'graveyard' | 'exile' | 'library') {
  const fromZones = (game.state as any).zones?.[playerId]?.[zone];
  if (Array.isArray(fromZones)) return fromZones;
  const player = ((game.state as any).players || []).find((entry: any) => entry.id === playerId);
  return Array.isArray(player?.[zone]) ? player[zone] : [];
}

function names(cards: any[]): string[] {
  return cards.map((card) => String(card?.name || card?.card?.name || ''));
}

describe('Deny the Divine and Hurl into History live IR', () => {
  const gameId = 'test_oracle_ir_deny_hurl';
  const p1 = 'p1' as PlayerID;
  const p2 = 'p2' as PlayerID;
  const previousPrimary = process.env.ORACLE_IR_SPELL_PRIMARY;

  beforeAll(async () => {
    await initDb();
  });

  beforeEach(async () => {
    process.env.ORACLE_IR_SPELL_PRIMARY = '1';
    delete process.env.ORACLE_IR_SPELL_LEGACY;
    await resetGame(gameId);
    await resetGame(`${gameId}_hurl`);
  });

  afterEach(async () => {
    if (previousPrimary === undefined) delete process.env.ORACLE_IR_SPELL_PRIMARY;
    else process.env.ORACLE_IR_SPELL_PRIMARY = previousPrimary;
    await resetGame(gameId);
    await resetGame(`${gameId}_hurl`);
  });

  function seedTable(game: any, spellName: string, spellOracle: string, target: any, library: any[] = []) {
    Object.assign(game.state as any, {
      players: [
        { id: p1, name: 'P1', spectator: false, life: 40, graveyard: [], exile: [], hand: [], library: library.map((card) => ({ ...card })) },
        { id: p2, name: 'P2', spectator: false, life: 40, graveyard: [], exile: [], hand: [], library: [] },
      ],
      life: { [p1]: 40, [p2]: 40 },
      turnPlayer: p1,
      priority: p1,
      battlefield: [],
      stack: [
        target,
        {
          id: 'counter_stack',
          type: 'spell',
          controller: p1,
          owner: p1,
          card: {
            id: 'counter_card',
            name: spellName,
            type_line: 'Instant',
            oracle_text: spellOracle,
          },
          targets: [{ id: target.id, kind: 'stack' }],
        },
      ],
      zones: {
        [p1]: { hand: [], handCount: 0, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0, library: library.map((card) => ({ ...card })), libraryCount: library.length },
        [p2]: { hand: [], handCount: 0, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0, library: [], libraryCount: 0 },
      },
    });
    (game as any).libraries = new Map([[p1, library.map((card) => ({ ...card }))], [p2, []]]);
  }

  it('exiles a countered enchantment spell instead of putting it into the graveyard', () => {
    createGameIfNotExists(gameId, 'commander', 40, undefined, p1);
    const game = ensureGame(gameId);
    if (!game) throw new Error('ensureGame returned undefined');
    games.set(gameId as any, game as any);

    seedTable(game, 'Deny the Divine', DENY_ORACLE, {
      id: 'sphere_stack',
      type: 'spell',
      controller: p2,
      owner: p2,
      card: { id: 'sphere_card', name: 'Sphere of Safety', type_line: 'Enchantment', cmc: 5, mana_value: 5 },
      targets: [],
    });

    resolveTopOfStack(game as any);

    expect(((game.state as any).stack || []).map((item: any) => item.id)).not.toContain('sphere_stack');
    expect(names(zoneCards(game, p2, 'graveyard'))).not.toContain('Sphere of Safety');
    expect(names(zoneCards(game, p2, 'exile'))).toContain('Sphere of Safety');
  });

  it('discovers with the countered spell mana value after Hurl into History', () => {
    createGameIfNotExists(gameId, 'commander', 40, undefined, p1);
    const game = ensureGame(gameId);
    if (!game) throw new Error('ensureGame returned undefined');
    games.set(gameId as any, game as any);

    const library = [
      { id: 'forest-1', name: 'Forest', type_line: 'Basic Land — Forest', cmc: 0, mana_value: 0 },
      { id: 'four-1', name: 'Four Drop', type_line: 'Creature — Bear', cmc: 4, mana_value: 4, power: '3', toughness: '3' },
      { id: 'two-1', name: 'Two Drop', type_line: 'Creature — Bear', cmc: 2, mana_value: 2, power: '2', toughness: '2' },
    ];
    seedTable(game, 'Hurl into History', HURL_ORACLE, {
      id: 'ogre_stack',
      type: 'spell',
      controller: p2,
      owner: p2,
      card: { id: 'ogre_card', name: 'Hill Giant', type_line: 'Creature — Giant', cmc: 5, mana_value: 5, power: '3', toughness: '3' },
      targets: [],
    }, library);

    resolveTopOfStack(game as any);

    expect(((game.state as any).stack || []).map((item: any) => item.id)).not.toContain('ogre_stack');
    expect(names(zoneCards(game, p2, 'graveyard'))).toContain('Hill Giant');
    expect(names(zoneCards(game, p1, 'exile'))).toContain('Four Drop');
    expect(names(zoneCards(game, p1, 'library'))).toContain('Two Drop');
    expect(names(zoneCards(game, p1, 'library'))).not.toContain('Four Drop');
  });

  it('leaves a mana value 5 spell on the stack when Highly Illogical was not kicked', () => {
    createGameIfNotExists(gameId, 'commander', 40, undefined, p1);
    const game = ensureGame(gameId);
    if (!game) throw new Error('ensureGame returned undefined');
    games.set(gameId as any, game as any);

    seedTable(game, 'Highly Illogical', HIGHLY_ILLOGICAL_ORACLE, {
      id: 'titan_stack',
      type: 'spell',
      controller: p2,
      owner: p2,
      card: { id: 'titan_card', name: 'Inferno Titan', type_line: 'Creature — Giant', cmc: 6, mana_value: 6, power: '6', toughness: '6' },
      targets: [],
    });
    const source = ((game.state as any).stack || []).find((item: any) => item.id === 'counter_stack');
    if (source) source.wasKicked = false;

    resolveTopOfStack(game as any);

    expect(((game.state as any).stack || []).map((item: any) => item.id)).toContain('titan_stack');
    expect(names(zoneCards(game, p2, 'graveyard'))).not.toContain('Inferno Titan');
  });

  it('counters a mana value 2 spell when Highly Illogical was not kicked', () => {
    createGameIfNotExists(gameId, 'commander', 40, undefined, p1);
    const game = ensureGame(gameId);
    if (!game) throw new Error('ensureGame returned undefined');
    games.set(gameId as any, game as any);

    seedTable(game, 'Highly Illogical', HIGHLY_ILLOGICAL_ORACLE, {
      id: 'bear_stack',
      type: 'spell',
      controller: p2,
      owner: p2,
      card: { id: 'bear_card', name: 'Grizzly Bears', type_line: 'Creature — Bear', cmc: 2, mana_value: 2, power: '2', toughness: '2' },
      targets: [],
    });
    const source = ((game.state as any).stack || []).find((item: any) => item.id === 'counter_stack');
    if (source) source.wasKicked = false;

    resolveTopOfStack(game as any);

    expect(((game.state as any).stack || []).map((item: any) => item.id)).not.toContain('bear_stack');
    expect(names(zoneCards(game, p2, 'graveyard'))).toContain('Grizzly Bears');
  });

  it('counters a mana value 6 spell when Highly Illogical was kicked', () => {
    createGameIfNotExists(gameId, 'commander', 40, undefined, p1);
    const game = ensureGame(gameId);
    if (!game) throw new Error('ensureGame returned undefined');
    games.set(gameId as any, game as any);

    seedTable(game, 'Highly Illogical', HIGHLY_ILLOGICAL_ORACLE, {
      id: 'titan_stack',
      type: 'spell',
      controller: p2,
      owner: p2,
      card: { id: 'titan_card', name: 'Inferno Titan', type_line: 'Creature — Giant', cmc: 6, mana_value: 6, power: '6', toughness: '6' },
      targets: [],
    });
    const source = ((game.state as any).stack || []).find((item: any) => item.id === 'counter_stack');
    if (source) {
      source.wasKicked = true;
      source.card = { ...source.card, wasKicked: true };
    }

    resolveTopOfStack(game as any);

    expect(((game.state as any).stack || []).map((item: any) => item.id)).not.toContain('titan_stack');
    expect(names(zoneCards(game, p2, 'graveyard'))).toContain('Inferno Titan');
  });

  it('replays Deny the Divine exile and Hurl into History discover once', () => {
    createGameIfNotExists(gameId, 'commander', 40, undefined, p1);
    const game = ensureGame(gameId);
    if (!game) throw new Error('ensureGame returned undefined');
    games.set(gameId as any, game as any);

    seedTable(game, 'Deny the Divine', DENY_ORACLE, {
      id: 'sphere_stack',
      type: 'spell',
      controller: p2,
      owner: p2,
      card: { id: 'sphere_card', name: 'Sphere of Safety', type_line: 'Enchantment', cmc: 5, mana_value: 5 },
      targets: [],
    });
    const denyStart = getEvents(gameId).length;
    resolveTopOfStack(game as any);
    const denyEvents = getEvents(gameId).slice(denyStart).map((event: any) => ({
      type: event.type,
      ...(event.payload || {}),
    }));
    expect(denyEvents.some((event: any) => event.type === 'counterStackObject')).toBe(true);
    expect(denyEvents.some((event: any) => event.type === 'effectProgramZoneMove')).toBe(true);

    const denyReplay = createInitialGameState(`${gameId}_deny_replay`);
    seedTable(denyReplay, 'Deny the Divine', DENY_ORACLE, {
      id: 'sphere_stack',
      type: 'spell',
      controller: p2,
      owner: p2,
      card: { id: 'sphere_card', name: 'Sphere of Safety', type_line: 'Enchantment', cmc: 5, mana_value: 5 },
      targets: [],
    });
    denyReplay.replay!(denyEvents as any);
    expect(names(zoneCards(denyReplay, p2, 'exile'))).toContain('Sphere of Safety');
    expect(names(zoneCards(denyReplay, p2, 'graveyard'))).not.toContain('Sphere of Safety');
    expect(names(zoneCards(denyReplay, p2, 'exile')).filter((name) => name === 'Sphere of Safety')).toHaveLength(1);

    const hurlGameId = `${gameId}_hurl`;
    createGameIfNotExists(hurlGameId, 'commander', 40, undefined, p1);
    const hurlGame = ensureGame(hurlGameId);
    if (!hurlGame) throw new Error('ensureGame returned undefined');
    games.set(hurlGameId as any, hurlGame as any);
    const library = [
      { id: 'forest-1', name: 'Forest', type_line: 'Basic Land — Forest', cmc: 0, mana_value: 0 },
      { id: 'four-1', name: 'Four Drop', type_line: 'Creature — Bear', cmc: 4, mana_value: 4, power: '3', toughness: '3' },
      { id: 'two-1', name: 'Two Drop', type_line: 'Creature — Bear', cmc: 2, mana_value: 2, power: '2', toughness: '2' },
    ];
    seedTable(hurlGame, 'Hurl into History', HURL_ORACLE, {
      id: 'ogre_stack',
      type: 'spell',
      controller: p2,
      owner: p2,
      card: { id: 'ogre_card', name: 'Hill Giant', type_line: 'Creature — Giant', cmc: 5, mana_value: 5, power: '3', toughness: '3' },
      targets: [],
    }, library);
    const hurlStart = getEvents(hurlGameId).length;
    resolveTopOfStack(hurlGame as any);
    const hurlEvents = getEvents(hurlGameId).slice(hurlStart).map((event: any) => ({
      type: event.type,
      ...(event.payload || {}),
    }));
    expect(hurlEvents.some((event: any) => event.type === 'counterStackObject')).toBe(true);
    expect(hurlEvents.some((event: any) => event.type === 'effectProgramZoneMove')).toBe(true);

    const hurlReplay = createInitialGameState(`${hurlGameId}_replay`);
    seedTable(hurlReplay, 'Hurl into History', HURL_ORACLE, {
      id: 'ogre_stack',
      type: 'spell',
      controller: p2,
      owner: p2,
      card: { id: 'ogre_card', name: 'Hill Giant', type_line: 'Creature — Giant', cmc: 5, mana_value: 5, power: '3', toughness: '3' },
      targets: [],
    }, library);
    hurlReplay.replay!(hurlEvents as any);
    expect(names(zoneCards(hurlReplay, p2, 'graveyard'))).toContain('Hill Giant');
    expect(names(zoneCards(hurlReplay, p1, 'exile')).filter((name) => name === 'Four Drop')).toHaveLength(1);
    expect(names(zoneCards(hurlReplay, p1, 'library'))).toContain('Two Drop');
    ResolutionQueueManager.removeQueue(hurlGameId);
    games.delete(hurlGameId as any);
    void deleteGame(hurlGameId);
  });
});
