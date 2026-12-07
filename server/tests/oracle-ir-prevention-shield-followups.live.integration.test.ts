import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createGameIfNotExists, deleteGame, initDb, truncateEventsForUndo } from '../src/db/index.js';
import { registerGameActions } from '../src/socket/game-actions.js';
import { registerInteractionHandlers } from '../src/socket/interaction.js';
import { registerResolutionHandlers } from '../src/socket/resolution.js';
import { games } from '../src/socket/socket.js';
import { ensureGame } from '../src/socket/util.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';
import GameManager from '../src/GameManager.js';
import { dealCombatDamage } from '../src/state/modules/turn.js';

// Prevention shields with a "that much" follow-up: the follow-up clause is armed on its own shield (no
// deal_damage / draw unknown_amount gap). Timing per CR 615: "If damage is prevented this way, ..." is
// part of the prevention effect and happens at once (no stack); its "any target" is the target chosen as
// the spell was cast (CR 601.2c). "When/Whenever damage is prevented this way" is a triggered ability on
// the stack. Covers "that source's controller" (Deflecting Palm), "any target" with a prevent-the-next-X
// shield (Divine Deflection), "When ... and you draw that many cards" (New Way Forward), the colored-source
// gate (Honorable Passage), Samite Ministration, two shields from one source in a turn, combat damage,
// and "you and/or permanents you control" covering damage to a permanent.
// Live paths: triggers resolved from the stack, an opponent's trigger damage, and dealCombatDamage.

type Handler = (payload: Record<string, unknown>) => unknown;
type GameKey = Parameters<typeof games.delete>[0];
type Card = { id: string; name: string; type_line: string; zone: string };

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

async function resetGame(gameId: string) {
  ResolutionQueueManager.removeQueue(gameId);
  // ensureGame prefers GameManager's own map; drop the game there too so a reused id starts fresh.
  GameManager.deleteGame(gameId);
  games.delete(gameId as GameKey);
  try {
    truncateEventsForUndo(gameId, 0);
  } catch {
    // fresh game
  }
  await deleteGame(gameId);
}

function gaps(state: any): string[] {
  return (state.oracleAutomationGaps || []).map((gap: any) => `${gap.stepKind}|${gap.reasonCode}|${gap.raw}`);
}

function handIds(game: any): string[] {
  return game.state.zones.p1.hand.map((card: any) => card.id);
}

async function boot(gameId: string, sourceText: string, extraBattlefield: any[] = []) {
  await resetGame(gameId);
  createGameIfNotExists(gameId, 'commander', 40, undefined, 'p1');
  const game = ensureGame(gameId) as any;
  if (!game) throw new Error('ensureGame returned undefined');
  const state = game.state;
  state.players = ['p1', 'p2'].map((id) => ({ id, name: id, spectator: false, life: 40, library: [], hand: [] }));
  state.life = { p1: 40, p2: 40 };
  const hand: Card[] = ['x', 'y'].map((s) => ({ id: `p1_hand_${s}`, name: `Hand ${s}`, type_line: 'Sorcery', zone: 'hand' }));
  const library: Card[] = ['a', 'b', 'c', 'd'].map((s) => ({ id: `p1_lib_${s}`, name: `Lib ${s}`, type_line: 'Instant', zone: 'library' }));
  state.zones = {
    p1: { hand, handCount: 2, library: library.map((c) => ({ ...c })), libraryCount: 4, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
    p2: { hand: [], handCount: 0, library: [], libraryCount: 0, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
  };
  state.players[0].library = library.map((c) => ({ ...c }));
  game.libraries = new Map([['p1', library.map((c) => ({ ...c }))]]);
  state.battlefield = [{
    id: 'src_1', controller: 'p1', owner: 'p1', tapped: false, summoningSickness: false, counters: {},
    card: { id: 'src_card', name: 'Test Augur', type_line: 'Artifact Creature — Construct', power: '1', toughness: '1', oracle_text: sourceText },
  }, ...extraBattlefield];
  state.stack = [];
  state.turnPlayer = 'p1';
  state.priority = 'p1';
  state.activePlayer = 'p1';
  state.phase = 'precombatMain';
  state.step = 'MAIN1';
  const { socket, handlers } = createSocket('p1', gameId);
  const io = createIo();
  registerGameActions(io as never, socket as never);
  registerResolutionHandlers(io as never, socket as never);
  registerInteractionHandlers(io as never, socket as never);
  return { game, state, handlers };
}

function opponentSource(colors: string[]) {
  return {
    id: 'opp_src', controller: 'p2', owner: 'p2', tapped: false, summoningSickness: false, counters: {},
    card: { id: 'opp_src_card', name: 'Opp Pinger', type_line: 'Creature — Goblin', power: '1', toughness: '1', colors, oracle_text: '' },
  };
}

function pushTrigger(game: any, id: string, controller: string, source: string, effect: string, extra: Record<string, unknown> = {}) {
  game.state.stack = [...(game.state.stack || []), {
    id, type: 'triggered_ability', controller, source, permanentId: source,
    sourceName: source === 'src_1' ? 'Test Augur' : 'Opp Pinger', description: effect, effect, triggerType: 'etb', mandatory: true, ...extra,
  }];
}

function lifeOf(game: any, pid: string): number {
  return Number(game.state.life?.[pid] ?? game.state.players.find((p: any) => p.id === pid)?.life);
}

function followUpItems(game: any): any[] {
  return (game.state.stack || []).filter((item: any) => item.triggerType === 'reflexive_prevented_this_way');
}

function shieldsWithFollowUps(game: any): any[] {
  return (game.state.damagePreventionEffects || []).filter((effect: any) => Array.isArray(effect.followUps));
}

function damageOn(game: any, id: string): number {
  const permanent = game.state.battlefield.find((entry: any) => entry.id === id);
  return Number(permanent?.damageMarked || permanent?.markedDamage || 0);
}

const PALM = 'the next time a source of your choice would deal damage to you this turn, prevent that damage. If damage is prevented this way, this creature deals that much damage to that source\'s controller.';
const DEFLECTION = 'prevent the next X damage that would be dealt to you and/or permanents you control this turn. If damage is prevented this way, this creature deals that much damage to any target.';

async function shield(gameId: string, shieldText: string, colors: string[], extra: Record<string, unknown> = {}) {
  const { game } = await boot(gameId, `When this creature enters, ${shieldText}`, [opponentSource(colors)]);
  pushTrigger(game, 'shield_trigger', 'p1', 'src_1', shieldText, { targets: ['opp_src'], ...extra });
  game.resolveTopOfStack();
  expect(gaps(game.state)).toEqual([]);
  expect(shieldsWithFollowUps(game)).toHaveLength(1);
  return game;
}

async function shieldThenPing(gameId: string, shieldText: string, pingAmount: number, colors: string[], extra: Record<string, unknown> = {}) {
  const game = await shield(gameId, shieldText, colors, extra);
  pushTrigger(game, 'ping_trigger', 'p2', 'opp_src', `this creature deals ${pingAmount} damage to each opponent.`);
  game.resolveTopOfStack();
  return game;
}

// Both resolution paths: legacy (Oracle IR primary off) and production (spell and trigger IR primary on).
describe.each([
  ['legacy', '0'],
  ['IR primary', '1'],
] as const)('prevention shield "that much" follow-ups (live, %s)', (_mode, primary) => {
  beforeAll(async () => {
    await initDb();
  });

  beforeEach(() => {
    // vitest.setup resets both flags to '0' before each test; opt in per mode.
    process.env.ORACLE_IR_SPELL_PRIMARY = primary;
    process.env.ORACLE_IR_TRIGGER_PRIMARY = primary;
  });

  it('"If damage is prevented this way, ... deals that much damage to that source\'s controller"', async () => {
    const gameId = 'test_prevention_followup_source_controller';
    const game = await shieldThenPing(gameId, PALM, 3, ['R']);
    expect(lifeOf(game, 'p1')).toBe(40);
    // One-shot shield against the chosen source: used up by the prevention.
    expect((game.state.damagePreventionEffects || []).filter((effect: any) => effect.sourceId === 'src_1')).toEqual([]);
    // Part of the prevention effect: dealt at once, nothing on the stack.
    expect(followUpItems(game)).toEqual([]);
    expect(game.state.stack).toEqual([]);
    expect(lifeOf(game, 'p2')).toBe(37);
    await resetGame(gameId);
  });

  it('"Prevent the next X damage ... If damage is prevented this way, ... that much damage to any target"', async () => {
    const gameId = 'test_prevention_followup_any_target';
    // "Any target" was chosen as the spell was cast (p2); the shield uses it when it prevents damage.
    const game = await shieldThenPing(gameId, DEFLECTION, 3, ['R'], { xValue: 2, targets: ['p2'] });
    expect(lifeOf(game, 'p1')).toBe(39);
    expect(followUpItems(game)).toEqual([]);
    expect(lifeOf(game, 'p2')).toBe(38);
    await resetGame(gameId);
  });

  it('"When damage is prevented this way, ... and you draw that many cards" carries both parts', async () => {
    const gameId = 'test_prevention_followup_when_and_draw';
    const game = await shieldThenPing(gameId, 'the next time a source of your choice would deal damage to you this turn, prevent that damage. When damage is prevented this way, this creature deals that much damage to that source\'s controller and you draw that many cards.', 2, ['R']);
    expect(lifeOf(game, 'p1')).toBe(40);
    // A "When" follow-up is a reflexive triggered ability: both parts wait on the stack.
    const followUps = followUpItems(game);
    expect(followUps.map((item: any) => String(item.description))).toEqual(['you draw 2 cards', 'Test Augur deals 2 damage to target player']);
    game.resolveTopOfStack();
    game.resolveTopOfStack();
    expect(lifeOf(game, 'p2')).toBe(38);
    expect(handIds(game)).toHaveLength(4);
    await resetGame(gameId);
  });

  it('"Whenever damage from a black or red source is prevented this way this turn, you gain that much life" repeats', async () => {
    const gameId = 'test_prevention_followup_whenever_gain';
    const text = 'prevent all damage that would be dealt to you this turn by a source of your choice. Whenever damage from a black or red source is prevented this way this turn, you gain that much life.';
    const game = await shieldThenPing(gameId, text, 2, ['R']);
    expect(lifeOf(game, 'p1')).toBe(40);
    expect(followUpItems(game)).toHaveLength(1);
    game.resolveTopOfStack();
    expect(lifeOf(game, 'p1')).toBe(42);
    pushTrigger(game, 'ping_trigger_2', 'p2', 'opp_src', 'this creature deals 3 damage to each opponent.');
    game.resolveTopOfStack();
    expect(lifeOf(game, 'p1')).toBe(42);
    game.resolveTopOfStack();
    expect(lifeOf(game, 'p1')).toBe(45);
    await resetGame(gameId);
  });

  it('"If damage from a red source is prevented this way" does nothing for a green source', async () => {
    const gameId = 'test_prevention_followup_color_gate';
    const text = 'the next time a source of your choice would deal damage to you this turn, prevent that damage. If damage from a red source is prevented this way, this creature deals that much damage to the source\'s controller.';
    const game = await shieldThenPing(gameId, text, 3, ['G']);
    expect(lifeOf(game, 'p1')).toBe(40);
    expect(lifeOf(game, 'p2')).toBe(40);
    expect(followUpItems(game)).toEqual([]);
    await resetGame(gameId);
  });

  it('two shields from the same source this turn each keep and fire their own follow-up', async () => {
    const gameId = 'test_prevention_followup_same_turn_reuse';
    const game = await shield(gameId, PALM, ['R']);
    pushTrigger(game, 'shield_trigger_2', 'p1', 'src_1', PALM, { targets: ['opp_src'] });
    game.resolveTopOfStack();
    const shields = shieldsWithFollowUps(game);
    expect(shields).toHaveLength(2);
    expect(new Set(shields.map((effect: any) => effect.id)).size).toBe(2);
    expect(shields.every((effect: any) => effect.followUps.length === 1)).toBe(true);
    pushTrigger(game, 'ping_1', 'p2', 'opp_src', 'this creature deals 3 damage to each opponent.');
    game.resolveTopOfStack();
    expect(lifeOf(game, 'p2')).toBe(37);
    pushTrigger(game, 'ping_2', 'p2', 'opp_src', 'this creature deals 2 damage to each opponent.');
    game.resolveTopOfStack();
    expect(lifeOf(game, 'p1')).toBe(40);
    expect(lifeOf(game, 'p2')).toBe(35);
    expect(shieldsWithFollowUps(game)).toEqual([]);
    await resetGame(gameId);
  });

  it('combat damage from the chosen attacker is prevented and dealt back at once', async () => {
    const gameId = 'test_prevention_followup_combat';
    const game = await shield(gameId, PALM, ['R']);
    const attacker = game.state.battlefield.find((entry: any) => entry.id === 'opp_src');
    attacker.card.power = '3';
    attacker.card.toughness = '3';
    attacker.attacking = 'p1';
    attacker.blockedBy = [];
    game.state.turnPlayer = 'p2';
    game.state.activePlayer = 'p2';
    dealCombatDamage(game as any);
    expect(lifeOf(game, 'p1')).toBe(40);
    expect(lifeOf(game, 'p2')).toBe(37);
    expect(followUpItems(game)).toEqual([]);
    expect(shieldsWithFollowUps(game)).toEqual([]);
    await resetGame(gameId);
  });

  it('targeted trigger damage to a player that a shield fully prevents is not dealt again by another path', async () => {
    const gameId = 'test_prevention_full_player_no_fallthrough';
    const shieldText = 'prevent the next 3 damage that would be dealt to you this turn.';
    const { game } = await boot(gameId, `When this creature enters, ${shieldText}`, [opponentSource(['R'])]);
    pushTrigger(game, 'shield_trigger', 'p1', 'src_1', shieldText);
    game.resolveTopOfStack();
    expect((game.state.damagePreventionEffects || []).filter((effect: any) => effect.sourceId === 'src_1')).toHaveLength(1);
    pushTrigger(game, 'ping_player', 'p2', 'opp_src', 'this creature deals 3 damage to target player.', { targets: ['p1'] });
    game.resolveTopOfStack();
    expect(lifeOf(game, 'p1')).toBe(40);
    expect((game.state.damagePreventionEffects || []).filter((effect: any) => effect.sourceId === 'src_1')).toEqual([]);
    // A later hit is not prevented (the shield was used once, not twice).
    pushTrigger(game, 'ping_player_2', 'p2', 'opp_src', 'this creature deals 2 damage to target player.', { targets: ['p1'] });
    game.resolveTopOfStack();
    expect(lifeOf(game, 'p1')).toBe(38);
    await resetGame(gameId);
  });

  it('"you and/or permanents you control" shields a permanent from trigger and combat damage', async () => {
    const gameId = 'test_prevention_followup_permanents_you_control';
    const game = await shield(gameId, DEFLECTION, ['R'], { xValue: 4, targets: ['p2'] });
    expect(shieldsWithFollowUps(game)[0]?.protectedControllerId).toBe('p1');
    // Noncombat: an opponent's trigger hits p1's creature.
    pushTrigger(game, 'ping_creature', 'p2', 'opp_src', 'this creature deals 3 damage to target creature.', { targets: ['src_1'] });
    game.resolveTopOfStack();
    expect(damageOn(game, 'src_1')).toBe(0);
    expect(lifeOf(game, 'p2')).toBe(37);
    expect(shieldsWithFollowUps(game)[0]?.remainingAmount).toBe(1);
    // Combat: p1's creature blocks; the last 1 of the shield prevents 1 of the attacker's 2.
    const attacker = game.state.battlefield.find((entry: any) => entry.id === 'opp_src');
    attacker.card.power = '2';
    attacker.card.toughness = '5';
    attacker.attacking = 'p1';
    attacker.blockedBy = ['src_1'];
    const blocker = game.state.battlefield.find((entry: any) => entry.id === 'src_1');
    blocker.blocking = ['opp_src'];
    game.state.turnPlayer = 'p2';
    game.state.activePlayer = 'p2';
    dealCombatDamage(game as any);
    expect(lifeOf(game, 'p1')).toBe(40);
    expect(lifeOf(game, 'p2')).toBe(36);
    expect(shieldsWithFollowUps(game)).toEqual([]);
    await resetGame(gameId);
  });
});
