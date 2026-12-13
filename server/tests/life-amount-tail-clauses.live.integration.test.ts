import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { PlayerID } from '../../shared/src/index.js';
import GameManager from '../src/GameManager.js';
import { createGameIfNotExists, deleteGame, initDb } from '../src/db/index.js';
import { executeTriggerEffect } from '../src/state/modules/stackExecuteTriggerEffectUtils.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';
import { initializePriorityResolutionHandler } from '../src/socket/resolution.js';
import { games } from '../src/socket/socket.js';
import { ensureGame } from '../src/socket/util.js';

// CR 608.2c: "you gain 3 life and get {E}{E}{E}", "each opponent loses 1 life, you gain 1 life, and you draw a card",
// "you lose 2 life unless you control another Pirate": the life amount is the leading number and the rest is a sibling
// instruction or a condition. These were parsed as an unknown life amount and did nothing.

const io: any = { to: () => ({ emit: () => {} }), emit: () => {} };

async function resetGame(gameId: string) {
  ResolutionQueueManager.removeQueue(gameId);
  GameManager.deleteGame(gameId);
  games.delete(gameId as any);
  await deleteGame(gameId);
}

function seed(gameId: string, battlefield: any[] = []) {
  createGameIfNotExists(gameId, 'commander', 40);
  const game: any = ensureGame(gameId);
  if (!game) throw new Error('ensureGame returned undefined');
  game.gameId = gameId;
  game.state.players = [
    { id: 'p1', name: 'P1', spectator: false, life: 40, isAI: false },
    { id: 'p2', name: 'P2', spectator: false, life: 40, isAI: false },
  ];
  game.state.startingLife = 40;
  game.state.life = { p1: 40, p2: 40 };
  game.state.phase = 'main1'; game.state.step = 'MAIN1';
  game.state.turnPlayer = 'p1'; game.state.priority = 'p1';
  game.state.stack = [];
  game.state.battlefield = battlefield;
  const lib = [{ id: 'p1_lib_0', name: 'Island', type_line: 'Basic Land \u2014 Island', oracle_text: '', owner: 'p1', zone: 'library' }];
  game.state.zones = {
    p1: { hand: [], handCount: 0, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0, library: lib.map((c) => ({ ...c })), libraryCount: 1 },
    p2: { hand: [], handCount: 0, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0, library: [], libraryCount: 0 },
  };
  game.libraries = new Map<PlayerID, any[]>([['p1' as PlayerID, lib.map((c) => ({ ...c }))], ['p2' as PlayerID, []]]);
  return game;
}

function source(id: string, name: string, typeLine: string, oracle: string) {
  return { id, controller: 'p1', owner: 'p1', counters: {}, tapped: false, card: { id: id + '_card', name, type_line: typeLine, oracle_text: oracle } };
}

function run(game: any, perm: any, effect: string) {
  executeTriggerEffect(game, 'p1' as PlayerID, perm.card.name, effect, {
    source: perm.id, permanentId: perm.id, triggerType: 'etb', card: perm.card,
  } as any);
}

function handCount(game: any): number {
  return (game.state.zones.p1.hand || []).length;
}

describe.each([['legacy', '0'], ['IR primary', '1']] as const)('life amount with a trailing instruction or condition (live, %s)', (_m, primary) => {
  const gameId = `test_life_amount_tail_${primary}`;
  beforeAll(async () => { await initDb(); initializePriorityResolutionHandler(io); await new Promise((r) => setTimeout(r, 0)); });
  beforeEach(async () => { process.env.ORACLE_IR_SPELL_PRIMARY = primary; process.env.ORACLE_IR_TRIGGER_PRIMARY = primary; await resetGame(gameId); });
  afterEach(async () => { await resetGame(gameId); });

  it('Intimidation Campaign: each opponent loses 1, you gain 1, you draw a card', () => {
    const text = 'When this enchantment enters, each opponent loses 1 life, you gain 1 life, and you draw a card.';
    const perm = source('campaign', 'Intimidation Campaign', 'Enchantment', text);
    const game = seed(gameId, [perm]);
    run(game, perm, 'Each opponent loses 1 life, you gain 1 life, and you draw a card.');
    expect(game.state.life.p2).toBe(39);
    expect(game.state.life.p1).toBe(41);
    expect(handCount(game)).toBe(1);
  });

  it("Woodweaver's Puzzleknot: you gain 3 life and get three energy", () => {
    const text = 'When this artifact enters, you gain 3 life and get {E}{E}{E} (three energy counters).';
    const perm = source('knot', "Woodweaver's Puzzleknot", 'Artifact', text);
    const game = seed(gameId, [perm]);
    run(game, perm, 'You gain 3 life and get {E}{E}{E} (three energy counters).');
    expect(game.state.life.p1).toBe(43);
    expect(Number(game.state.energy?.p1 || 0)).toBe(3);
  });

  it('Fathom Fleet Boarder: loses 2 life only without another Pirate', () => {
    const text = 'When this creature enters, you lose 2 life unless you control another Pirate.';
    const boarder = source('boarder', 'Fathom Fleet Boarder', 'Creature \u2014 Orc Pirate', text);
    const alone = seed(gameId, [boarder]);
    run(alone, boarder, 'You lose 2 life unless you control another Pirate.');
    expect(alone.state.life.p1).toBe(38);
  });

  it('Fathom Fleet Boarder: no life loss with another Pirate', () => {
    const text = 'When this creature enters, you lose 2 life unless you control another Pirate.';
    const boarder = source('boarder', 'Fathom Fleet Boarder', 'Creature \u2014 Orc Pirate', text);
    const mate = source('mate', 'Deckhand', 'Creature \u2014 Human Pirate', '');
    const crewed = seed(gameId, [boarder, mate]);
    run(crewed, boarder, 'You lose 2 life unless you control another Pirate.');
    expect(crewed.state.life.p1).toBe(40);
  });

  it('Raving Oni-Slave: loses 3 life only without a Demon', () => {
    const text = "When this creature enters or leaves the battlefield, you lose 3 life if you don't control a Demon.";
    const oni = source('oni', 'Raving Oni-Slave', 'Creature \u2014 Ogre Warrior', text);
    const alone = seed(gameId, [oni]);
    run(alone, oni, "You lose 3 life if you don't control a Demon.");
    expect(alone.state.life.p1).toBe(37);
  });

  it('Raving Oni-Slave: no life loss with a Demon', () => {
    const text = "When this creature enters or leaves the battlefield, you lose 3 life if you don't control a Demon.";
    const oni = source('oni', 'Raving Oni-Slave', 'Creature \u2014 Ogre Warrior', text);
    const demon = source('demon', 'Sweep Demon', 'Creature \u2014 Demon', '');
    const g = seed(gameId, [oni, demon]);
    run(g, oni, "You lose 3 life if you don't control a Demon.");
    expect(g.state.life.p1).toBe(40);
  });

  it('Bleak Coven Vampires (intervening if): with three artifacts, target player loses 4 and you gain 4', () => {
    const text = 'Metalcraft \u2014 When this creature enters, if you control three or more artifacts, target player loses 4 life and you gain 4 life.';
    const perm = source('bcv', 'Bleak Coven Vampires', 'Creature \u2014 Vampire Warrior', text);
    const arts = [1, 2, 3].map((i) => source('art' + i, 'Ornithopter', 'Artifact Creature \u2014 Thopter', ''));
    const game = seed(gameId, [perm, ...arts]);
    executeTriggerEffect(game, 'p1' as PlayerID, perm.card.name, 'If you control three or more artifacts, target player loses 4 life and you gain 4 life.', {
      source: perm.id, permanentId: perm.id, triggerType: 'etb', card: perm.card, targets: ['p2'],
    } as any);
    expect(game.state.life.p2).toBe(36);
    expect(game.state.life.p1).toBe(44);
  });

  it('Bleak Coven Vampires (intervening if): without three artifacts, nothing happens', () => {
    const text = 'Metalcraft \u2014 When this creature enters, if you control three or more artifacts, target player loses 4 life and you gain 4 life.';
    const perm = source('bcv', 'Bleak Coven Vampires', 'Creature \u2014 Vampire Warrior', text);
    const game = seed(gameId, [perm]);
    executeTriggerEffect(game, 'p1' as PlayerID, perm.card.name, 'If you control three or more artifacts, target player loses 4 life and you gain 4 life.', {
      source: perm.id, permanentId: perm.id, triggerType: 'etb', card: perm.card, targets: ['p2'],
    } as any);
    expect(game.state.life.p2).toBe(40);
    expect(game.state.life.p1).toBe(40);
  });
});
