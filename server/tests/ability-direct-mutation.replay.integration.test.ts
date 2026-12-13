import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { initDb, createGameIfNotExists, deleteGame, getEvents } from '../src/db/index.js';
import { createInitialGameState } from '../src/state/index.js';
import { ensureGame } from '../src/socket/util.js';
import '../src/state/modules/priority.js';
import { initializePriorityResolutionHandler } from '../src/socket/resolution.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';
import { games } from '../src/socket/socket.js';
import { resolveTopOfStack } from '../src/state/modules/stackResolveTopOfStackUtils.js';
import { destroyPermanent } from '../src/state/modules/counters_tokens.js';
import { sacrificePermanent } from '../src/state/modules/upkeep-triggers.js';
import { persistingImmediateBattlefieldAction } from '../src/state/modules/stackResolveAbilityDirectMutationPersistence.js';

/**
 * Monstrosity, outlast and adapt write counters and flags straight onto the source permanent when the ability
 * resolves. A reload replays saved events only, so each change must be saved. Invented names avoid local-DB hydration.
 */
const usedGameIds = new Set<string>();

function seed(state: any) {
  const zone = () => ({ hand: [], handCount: 0, graveyard: [], graveyardCount: 0, libraryCount: 0, exile: [], exileCount: 0 });
  state.players = [{ id: 'p1', name: 'P1', spectator: false, life: 40 }];
  state.life = { p1: 40 };
  state.turnPlayer = 'p1';
  state.priority = 'p1';
  state.stack = [];
  state.zones = { p1: zone() };
  state.battlefield = [{
    id: 'perm_beast', controller: 'p1', owner: 'p1', tapped: false, counters: {}, basePower: 2, baseToughness: 2,
    card: { id: 'beast', name: 'Test Beast', type_line: 'Creature - Beast', oracle_text: '', zone: 'battlefield', power: '2', toughness: '2' },
  }];
}

function view(state: any) {
  const perm = (state.battlefield || []).find((entry: any) => entry.id === 'perm_beast');
  return { counters: { ...(perm?.counters || {}) }, monstrous: perm?.isMonstrous === true || perm?.monstrous === true };
}

function resolveAndReplay(gameId: string, abilityType: string, params: Record<string, unknown>) {
  usedGameIds.add(gameId);
  createGameIfNotExists(gameId, 'commander', 40);
  const game = ensureGame(gameId)!;
  seed(game.state as any);
  const start = getEvents(gameId).length;
  (game.state as any).stack.push({
    id: `ability-${abilityType}`, type: 'ability', controller: 'p1', source: 'perm_beast', sourceName: 'Test Beast', abilityType, ...params,
  });
  resolveTopOfStack(game as any);
  const saved = getEvents(gameId).slice(start);
  const replayGame = createInitialGameState(`${gameId}_replay`);
  seed(replayGame.state as any);
  replayGame.replay!(saved.map((event: any) => ({ type: event.type, ...(event.payload || {}) })) as any);
  return { live: view(game.state), replayed: view(replayGame.state) };
}

describe('direct ability mutations survive reload', () => {
  beforeAll(async () => {
    await initDb();
    initializePriorityResolutionHandler({ to: () => ({ emit: () => {} }), emit: () => {} } as any);
  });

  afterEach(async () => {
    for (const id of usedGameIds) {
      ResolutionQueueManager.removeQueue(id);
      games.delete(id as any);
      await deleteGame(id);
    }
    usedGameIds.clear();
  });

  it('keeps the counters and the monstrous flag after monstrosity', () => {
    const { live, replayed } = resolveAndReplay('direct_monstrosity', 'monstrosity', { monstrosityParams: { amount: 3 } });
    expect(live).toEqual({ counters: { '+1/+1': 3 }, monstrous: true });
    expect(replayed).toEqual(live);
  });

  it('keeps the counter after outlast', () => {
    const { live, replayed } = resolveAndReplay('direct_outlast', 'outlast', { outlastParams: { amount: 1 } });
    expect(live.counters).toEqual({ '+1/+1': 1 });
    expect(replayed).toEqual(live);
  });

  it('keeps the counters after adapt', () => {
    const { live, replayed } = resolveAndReplay('direct_adapt', 'adapt', { adaptParams: { amount: 2 } });
    expect(live.counters).toEqual({ '+1/+1': 2 });
    expect(replayed).toEqual(live);
  });

  // Target-selection steps with an immediate action (Aura Shards, "sacrifice the chosen permanents") change the board
  // directly. Hivespine Wolverine's destroy mode reaches destroyPermanent this way.
  it.each([
    ['destroy_artifact_enchantment', 'destroy', (game: any) => destroyPermanent(game, 'perm_beast', true)],
    ['sacrifice_selected_permanents', 'sacrifice', (game: any) => sacrificePermanent(game, 'perm_beast', 'p1')],
  ] as const)('keeps the removal after the %s immediate action', async (action, id, remove) => {
    const gameId = `direct_${id}`;
    usedGameIds.add(gameId);
    createGameIfNotExists(gameId, 'commander', 40);
    const game = ensureGame(gameId)!;
    seed(game.state as any);
    const start = getEvents(gameId).length;
    await persistingImmediateBattlefieldAction(game, gameId, { action, sourceId: 'src', sourceName: 'Test Source' }, async () => {
      remove(game);
      return true;
    });
    const saved = getEvents(gameId).slice(start);
    const replayGame = createInitialGameState(`${gameId}_replay`);
    seed(replayGame.state as any);
    replayGame.replay!(saved.map((event: any) => ({ type: event.type, ...(event.payload || {}) })) as any);
    expect((game.state as any).battlefield).toHaveLength(0);
    expect((replayGame.state as any).battlefield).toHaveLength(0);
    expect((replayGame.state as any).zones.p1.graveyard.map((card: any) => card.name)).toEqual(['Test Beast']);
  });

  // Activated and triggered abilities used to return from resolveTopOfStack without a state-based action check.
  it('runs state-based actions after an ability resolves (an orphaned Aura goes to the graveyard)', () => {
    const gameId = 'direct_sba_after_ability';
    usedGameIds.add(gameId);
    createGameIfNotExists(gameId, 'commander', 40);
    const game = ensureGame(gameId)!;
    seed(game.state as any);
    (game.state as any).battlefield.push({
      id: 'perm_aura', controller: 'p1', owner: 'p1', tapped: false, counters: {}, attachedTo: 'perm_gone',
      card: { id: 'aura', name: 'Test Aura', type_line: 'Enchantment - Aura', oracle_text: 'Enchant creature', zone: 'battlefield' },
    });
    (game.state as any).battlefield.push({
      id: 'perm_sword', controller: 'p1', owner: 'p1', tapped: false, counters: {},
      card: { id: 'sword', name: 'Test Sword', type_line: 'Artifact - Equipment', oracle_text: 'Equip {1}', zone: 'battlefield' },
    });
    (game.state as any).stack.push({
      id: 'ability-equip', type: 'ability', controller: 'p1', source: 'perm_sword', sourceName: 'Test Sword',
      abilityType: 'equip', targets: ['perm_beast'],
      equipParams: { equipmentId: 'perm_sword', targetCreatureId: 'perm_beast', equipmentName: 'Test Sword', targetCreatureName: 'Test Beast' },
    });
    resolveTopOfStack(game as any);
    expect((game.state as any).battlefield.map((perm: any) => perm.id)).toEqual(['perm_beast', 'perm_sword']);
    expect((game.state as any).zones.p1.graveyard.map((card: any) => card.name)).toEqual(['Test Aura']);
  });
});
