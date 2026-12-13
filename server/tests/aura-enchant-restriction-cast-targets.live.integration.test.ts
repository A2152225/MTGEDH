import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { createGameIfNotExists, deleteGame, initDb } from '../src/db/index.js';
import { registerGameActions } from '../src/socket/game-actions.js';
import { initializePriorityResolutionHandler } from '../src/socket/resolution.js';
import { ensureGame } from '../src/socket/util.js';
import { games } from '../src/socket/socket.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';
import { ResolutionStepType } from '../src/state/resolution/types.js';
import '../src/state/modules/priority.js';

// CR 303.4a / 601.2c: an Aura spell's legal hosts are what its whole enchant ability allows. The first word
// after "Enchant" is often an adjective (nonblack, tapped, red, modified, noncommander, instant card ...),
// not a type-line word; reading it as one left these Auras with no legal target at all.

type GameKey = Parameters<typeof games.delete>[0];

function noopIo() {
  return { to: (_room: string) => ({ emit: () => {} }), emit: () => {}, sockets: { sockets: new Map() } } as any;
}

function mockSocket(playerId: string, gameId: string, emitted: Array<{ event: string; payload: any }>) {
  const handlers: Record<string, Function> = {};
  const socket = {
    data: { playerId, spectator: false, gameId },
    rooms: new Set<string>([gameId]),
    on: (event: string, handler: Function) => { handlers[event] = handler; },
    emit: (event: string, payload: any) => { emitted.push({ event, payload }); },
  } as any;
  return { socket, handlers };
}

function creature(id: string, controller: string, name: string, colors: string[], extra: Record<string, unknown> = {}, typeLine = 'Creature \u2014 Bear') {
  return { id, controller, owner: controller, tapped: false, counters: {}, ...extra, card: { id: id + '_card', name, type_line: typeLine, oracle_text: '', colors, power: '2', toughness: '2' } };
}

function board() {
  return [
    creature('green_bear', 'p1', 'Grizzly Bears', ['G']),
    creature('black_zombie', 'p2', 'Walking Corpse', ['B'], {}, 'Creature \u2014 Zombie'),
    creature('tapped_giant', 'p2', 'Hill Giant', ['R'], { tapped: true }, 'Creature \u2014 Giant'),
    creature('countered_cub', 'p1', 'Sweep Cub', ['W'], { counters: { '+1/+1': 1 } }),
    creature('equipped_knight', 'p2', 'Knight', ['W'], {}, 'Creature \u2014 Knight'),
    creature('wall_p1', 'p1', 'Wall of Wood', ['G'], {}, 'Creature \u2014 Wall'),
    creature('commander_p1', 'p1', 'Commander Bear', ['G']),
    { id: 'sword', controller: 'p2', owner: 'p2', tapped: false, attachedTo: 'equipped_knight', card: { id: 'sword_card', name: 'Short Sword', type_line: 'Artifact \u2014 Equipment', oracle_text: 'Equipped creature gets +1/+1.', colors: [] } },
    { id: 'forest', controller: 'p1', owner: 'p1', tapped: false, card: { id: 'forest_card', name: 'Forest', type_line: 'Basic Land \u2014 Forest', oracle_text: '{T}: Add {G}.', colors: [] } },
  ];
}

const AURAS: Array<{ name: string; oracle: string; expected: string[] }> = [
  { name: 'Call to Serve', oracle: 'Enchant nonblack creature\nEnchanted creature gets +1/+2, has flying, and is an Angel in addition to its other types.',
    expected: ['green_bear', 'tapped_giant', 'countered_cub', 'equipped_knight', 'wall_p1', 'commander_p1'] },
  { name: 'Entangling Vines', oracle: "Enchant tapped creature\nEnchanted creature doesn't untap during its controller's untap step.", expected: ['tapped_giant'] },
  { name: 'Controlled Instincts', oracle: "Enchant red or green creature\nEnchanted creature doesn't untap during its controller's untap step.",
    expected: ['green_bear', 'tapped_giant', 'wall_p1', 'commander_p1'] },
  { name: 'Lion Umbra', oracle: 'Enchant modified creature (Equipment, Auras its controller controls, and counters are modifications.)\nEnchanted creature gets +3/+3 and has reach and vigilance.',
    expected: ['countered_cub', 'equipped_knight'] },
  { name: 'Krovikan Plague', oracle: 'Enchant non-Wall creature you control\nTap enchanted creature: This Aura deals 1 damage to any target.',
    expected: ['green_bear', 'countered_cub', 'commander_p1'] },
  { name: 'Become the Pilot', oracle: 'Enchant noncommander creature\nYou control enchanted creature.',
    expected: ['green_bear', 'black_zombie', 'tapped_giant', 'countered_cub', 'equipped_knight', 'wall_p1'] },
  { name: 'Soul Tithe', oracle: 'Enchant nonland permanent\nAt the beginning of the upkeep of enchanted permanent\'s controller, that player sacrifices it unless they pay {X}, where X is its mana value.',
    expected: ['green_bear', 'black_zombie', 'tapped_giant', 'countered_cub', 'equipped_knight', 'wall_p1', 'commander_p1', 'sword'] },
  { name: 'Spellweaver Volute', oracle: 'Enchant instant card in a graveyard\nWhenever you cast a sorcery spell, copy the enchanted instant card.', expected: ['gy_bolt'] },
];

describe.each([['legacy', '0'], ['IR primary', '1']] as const)('Aura enchant restrictions pick legal cast hosts (live, %s)', (_mode, primary) => {
  const gameId = `test_aura_enchant_restriction_${primary}`;

  async function resetGame() {
    ResolutionQueueManager.removeQueue(gameId);
    games.delete(gameId as GameKey);
    await deleteGame(gameId);
  }

  beforeAll(async () => {
    await initDb();
    initializePriorityResolutionHandler(noopIo());
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

  afterEach(async () => {
    await resetGame();
  });

  function setup(aura: { name: string; oracle: string }) {
    process.env.ORACLE_IR_SPELL_PRIMARY = primary;
    process.env.ORACLE_IR_TRIGGER_PRIMARY = primary;
    createGameIfNotExists(gameId, 'commander', 40);
    const game: any = ensureGame(gameId);
    if (!game) throw new Error('ensureGame returned undefined');
    game.state.players = [
      { id: 'p1', name: 'P1', spectator: false, life: 40 },
      { id: 'p2', name: 'P2', spectator: false, life: 40 },
    ];
    game.state.priority = 'p1';
    game.state.turnPlayer = 'p1';
    game.state.phase = 'precombatMain';
    game.state.step = 'MAIN1';
    game.state.stack = [];
    game.state.battlefield = board();
    game.state.commandZone = { p1: { commanderIds: ['commander_p1_card'], inCommandZone: [] } };
    const hand = [{ id: 'aura_1', name: aura.name, type_line: 'Enchantment \u2014 Aura', mana_cost: '{W}', cmc: 1, colors: ['W'], oracle_text: aura.oracle }];
    game.state.zones = {
      p1: { hand, handCount: 1, library: [], libraryCount: 0, exile: [], graveyardCount: 1,
        graveyard: [{ id: 'gy_bolt', name: 'Lightning Bolt', type_line: 'Instant', oracle_text: 'Lightning Bolt deals 3 damage to any target.', owner: 'p1' }] },
      p2: { hand: [], handCount: 0, library: [], libraryCount: 0, exile: [], graveyardCount: 1,
        graveyard: [{ id: 'gy_bears', name: 'Grizzly Bears', type_line: 'Creature \u2014 Bear', oracle_text: '', owner: 'p2' }] },
    };
    return game;
  }

  for (const aura of AURAS) {
    it(`requestCastSpell offers exactly the legal hosts for ${aura.name}`, async () => {
      await resetGame();
      setup(aura);
      const emitted: Array<{ event: string; payload: any }> = [];
      const { socket, handlers } = mockSocket('p1', gameId, emitted);
      registerGameActions(noopIo(), socket);

      await handlers['requestCastSpell']({ gameId, cardId: 'aura_1' });

      const errors = emitted.filter((e) => e.event === 'error').map((e) => e.payload);
      expect(errors, JSON.stringify(errors)).toEqual([]);
      const step: any = ResolutionQueueManager.getStepsForPlayer(gameId, 'p1' as any)
        .find((s: any) => s.type === ResolutionStepType.TARGET_SELECTION);
      expect(step).toBeTruthy();
      expect(step.minTargets).toBe(1);
      expect(step.maxTargets).toBe(1);
      const ids = (step.validTargets || []).map((t: any) => String(t.id)).sort();
      expect(ids).toEqual([...aura.expected].sort());
    });
  }

  it('castSpellFromHand prompts only nonblack hosts for Call to Serve', async () => {
    await resetGame();
    setup(AURAS[0]);
    const emitted: Array<{ event: string; payload: any }> = [];
    const { socket, handlers } = mockSocket('p1', gameId, emitted);
    registerGameActions(noopIo(), socket);

    await handlers['castSpellFromHand']({ gameId, cardId: 'aura_1' });

    const errors = emitted.filter((e) => e.event === 'error').map((e) => e.payload);
    expect(errors.filter((e: any) => e?.code === 'NO_VALID_TARGETS'), JSON.stringify(errors)).toEqual([]);
    const step: any = ResolutionQueueManager.getStepsForPlayer(gameId, 'p1' as any)
      .find((s: any) => s.type === ResolutionStepType.TARGET_SELECTION);
    expect(step).toBeTruthy();
    const ids = (step.validTargets || []).map((t: any) => String(t.id)).sort();
    expect(ids).toEqual([...AURAS[0].expected].sort());
  });
});
