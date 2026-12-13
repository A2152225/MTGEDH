import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createGameIfNotExists, deleteGame, initDb } from '../src/db/index.js';
import { ensureGame } from '../src/socket/util.js';
import '../src/state/modules/priority.js';
import { registerGameActions } from '../src/socket/game-actions.js';
import { registerInteractionHandlers } from '../src/socket/interaction.js';
import { initializePriorityResolutionHandler, registerResolutionHandlers } from '../src/socket/resolution.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';
import { ResolutionStepType } from '../src/state/resolution/types.js';
import { games } from '../src/socket/socket.js';

// CR 115.1 / 601.2c: adjective-qualified targets ("target tapped nonblack creature", "target Aura attached to a land",
// "target creature or planeswalker that's black or red", "target nonbasic land an opponent controls") must offer
// exactly the objects that fit every qualifier. parseTargetRequirements returned needsTargets=false for most of these,
// so no target was chosen, and "target land ... becomes a creature with haste" was read as "target land with haste".

type GameKey = Parameters<typeof games.delete>[0];
const io: any = { to: () => ({ emit: () => {} }), emit: () => {}, sockets: { sockets: new Map() } };

function mockSocket(playerId: string, gameId: string, emitted: Array<{ event: string; payload: any }>) {
  const handlers: Record<string, Function> = {};
  const socket = { data: { playerId, spectator: false, gameId }, rooms: new Set<string>([gameId]),
    on: (ev: string, fn: Function) => { handlers[ev] = fn; }, emit: (event: string, payload: any) => { emitted.push({ event, payload }); } } as any;
  return { socket, handlers };
}

function pendingTargetStep(gameId: string): any {
  return ((ResolutionQueueManager.getQueue(gameId)?.steps || []) as any[])
    .find((s: any) => !(s.completed || s.resolved) && s.type === ResolutionStepType.TARGET_SELECTION);
}

const perm = (id: string, controller: string, name: string, typeLine: string, extra: any = {}, card: any = {}) => ({
  id, controller, owner: controller, tapped: false, counters: {}, summoningSickness: false, ...extra,
  card: { id: id + '_card', name, type_line: typeLine, oracle_text: '', ...card },
});
const rod = (oracle: string) => perm('rod', 'p1', 'Test Rod', 'Artifact', {}, { oracle_text: oracle });

describe.each([['legacy', '0'], ['IR primary', '1']] as const)('qualified target phrases (live, %s)', (_m, primary) => {
  const gameId = `test_qualified_targets_${primary}`;
  async function reset() {
    ResolutionQueueManager.removeQueue(gameId); games.delete(gameId as GameKey); await deleteGame(gameId);
  }
  beforeAll(async () => { await initDb(); initializePriorityResolutionHandler(io); });
  beforeEach(async () => {
    process.env.ORACLE_IR_SPELL_PRIMARY = primary; process.env.ORACLE_IR_TRIGGER_PRIMARY = primary;
    await reset();
  });

  function seed(battlefield: any[], hand: any[] = []) {
    createGameIfNotExists(gameId, 'commander', 40, undefined, 'p1');
    const g: any = ensureGame(gameId); g.gameId = gameId; games.set(gameId as GameKey, g);
    g.state.players = [
      { id: 'p1', name: 'P1', spectator: false, life: 40 },
      { id: 'p2', name: 'P2', spectator: false, life: 40 },
    ];
    g.state.life = { p1: 40, p2: 40 };
    g.state.turnPlayer = 'p1'; g.state.priority = 'p1'; g.state.phase = 'precombatMain'; g.state.step = 'MAIN1'; g.state.stack = [];
    g.state.battlefield = battlefield;
    g.state.manaPool = { p1: { white: 9, blue: 0, black: 0, red: 9, green: 0, colorless: 9 } };
    g.state.zones = {
      p1: { hand, handCount: hand.length, library: [], libraryCount: 0, exile: [], graveyard: [], graveyardCount: 0 },
      p2: { hand: [], handCount: 0, library: [], libraryCount: 0, exile: [], graveyard: [], graveyardCount: 0 },
    };
    return g;
  }

  async function activateRod(): Promise<string[]> {
    const emitted: Array<{ event: string; payload: any }> = [];
    const { socket, handlers } = mockSocket('p1', gameId, emitted);
    registerInteractionHandlers(io, socket); registerResolutionHandlers(io, socket);
    await handlers['activateBattlefieldAbility']({ gameId, permanentId: 'rod', abilityId: 'rod_card-ability-0' });
    const errors = emitted.filter((e) => e.event === 'error').map((e) => e.payload);
    expect(errors, JSON.stringify(errors)).toEqual([]);
    const step = pendingTargetStep(gameId);
    expect(step, 'target step').toBeTruthy();
    return (step.validTargets || []).map((t: any) => String(t.id)).sort();
  }

  async function castFromHand(cardId: string): Promise<string[]> {
    const emitted: Array<{ event: string; payload: any }> = [];
    const { socket, handlers } = mockSocket('p1', gameId, emitted);
    registerGameActions(io, socket);
    await handlers['requestCastSpell']({ gameId, cardId });
    const errors = emitted.filter((e) => e.event === 'error').map((e) => e.payload);
    expect(errors, JSON.stringify(errors)).toEqual([]);
    const step = pendingTargetStep(gameId);
    expect(step, 'target step').toBeTruthy();
    return (step.validTargets || []).map((t: any) => String(t.id)).sort();
  }

  it('"target tapped nonblack creature" offers only tapped creatures that are not black', async () => {
    seed([
      rod('{T}: Destroy target tapped nonblack creature.'),
      perm('tapped_black', 'p2', 'Black Knight', 'Creature \u2014 Human Knight', { tapped: true }, { colors: ['B'], mana_cost: '{B}{B}' }),
      perm('tapped_green', 'p2', 'Grizzly Bears', 'Creature \u2014 Bear', { tapped: true }, { colors: ['G'], mana_cost: '{1}{G}' }),
      perm('untapped_green', 'p2', 'Runeclaw Bear', 'Creature \u2014 Bear', {}, { colors: ['G'], mana_cost: '{1}{G}' }),
    ]);
    expect(await activateRod()).toEqual(['tapped_green']);
  });

  it('"target tapped or blocking creature" offers creatures that are tapped or blocking', async () => {
    seed([
      rod('{T}: Destroy target tapped or blocking creature.'),
      perm('tapped_bear', 'p2', 'Grizzly Bears', 'Creature \u2014 Bear', { tapped: true }),
      perm('blocking_bear', 'p2', 'Runeclaw Bear', 'Creature \u2014 Bear', { blocking: ['attacker'] }),
      perm('idle_bear', 'p2', 'Idle Bear', 'Creature \u2014 Bear'),
    ]);
    expect(await activateRod()).toEqual(['blocking_bear', 'tapped_bear']);
  });

  it('"target blocked creature" offers attackers that are blocked (blockedBy list or blocked flag)', async () => {
    seed([
      rod('{1}{W}, {T}: Prevent all combat damage that would be dealt by target blocked creature this turn.'),
      perm('blocked_list', 'p2', 'Grizzly Bears', 'Creature \u2014 Bear', { attacking: 'p1', blockedBy: ['blocker'] }),
      perm('blocked_flag', 'p2', 'Runeclaw Bear', 'Creature \u2014 Bear', { attacking: 'p1', blocked: true }),
      perm('unblocked', 'p2', 'Free Bear', 'Creature \u2014 Bear', { attacking: 'p1', blockedBy: [] }),
      perm('blocker', 'p1', 'Wall Bear', 'Creature \u2014 Bear', { blocking: ['blocked_list'] }),
    ]);
    expect(await activateRod()).toEqual(['blocked_flag', 'blocked_list']);
  });

  it('"target Aura attached to a land" offers only Auras on lands', async () => {
    seed([
      rod('{T}: Destroy target Aura attached to a land.'),
      perm('forest', 'p2', 'Forest', 'Basic Land \u2014 Forest'),
      perm('bear', 'p2', 'Grizzly Bears', 'Creature \u2014 Bear'),
      perm('land_aura', 'p2', 'Utopia Sprawl', 'Enchantment \u2014 Aura', { attachedTo: 'forest' }),
      perm('creature_aura', 'p2', 'Rancor', 'Enchantment \u2014 Aura', { attachedTo: 'bear' }),
    ]);
    expect(await activateRod()).toEqual(['land_aura']);
  });

  it('"target land you control becomes a creature with haste" does not require the land to have haste', async () => {
    seed([
      perm('my_forest', 'p1', 'Forest', 'Basic Land \u2014 Forest'),
      perm('my_swamp', 'p1', 'Swamp', 'Basic Land \u2014 Swamp'),
      perm('their_forest', 'p2', 'Forest', 'Basic Land \u2014 Forest'),
    ], [{ id: 'awaken', name: 'Test Awakening', type_line: 'Sorcery', mana_cost: '{R}', cmc: 1, colors: ['R'],
      oracle_text: "Target land you control becomes a 3/3 Elemental creature with haste until end of turn. It's still a land." }]);
    expect(await castFromHand('awaken')).toEqual(['my_forest', 'my_swamp']);
  });

  it('Devout Decree offers only creatures and planeswalkers that are black or red', async () => {
    seed([
      perm('black_bear', 'p2', 'Dread Bear', 'Creature \u2014 Bear', {}, { colors: ['B'], mana_cost: '{1}{B}' }),
      perm('green_bear', 'p2', 'Grizzly Bears', 'Creature \u2014 Bear', {}, { colors: ['G'], mana_cost: '{1}{G}' }),
      perm('red_walker', 'p2', 'Chandra', 'Legendary Planeswalker \u2014 Chandra', { counters: { loyalty: 4 } }, { colors: ['R'], mana_cost: '{2}{R}{R}', loyalty: '4' }),
      perm('red_artifact', 'p2', 'Red Relic', 'Artifact', {}, { colors: ['R'], mana_cost: '{R}' }),
    ], [{ id: 'decree', name: 'Devout Decree', type_line: 'Sorcery', mana_cost: '{1}{W}', cmc: 2, colors: ['W'],
      oracle_text: "Exile target creature or planeswalker that's black or red. Scry 1." }]);
    expect(await castFromHand('decree')).toEqual(['black_bear', 'red_walker']);
  });

  it('"target nonbasic land an opponent controls" offers only the opponent\'s nonbasic lands', async () => {
    seed([
      perm('their_basic', 'p2', 'Forest', 'Basic Land \u2014 Forest'),
      perm('their_nonbasic', 'p2', 'Gaea\'s Cradle', 'Legendary Land'),
      perm('my_nonbasic', 'p1', 'Strip Mine', 'Land'),
    ], [{ id: 'quake', name: 'Test Quake', type_line: 'Sorcery', mana_cost: '{R}', cmc: 1, colors: ['R'],
      oracle_text: 'Destroy target nonbasic land an opponent controls.' }]);
    expect(await castFromHand('quake')).toEqual(['their_nonbasic']);
  });
});
