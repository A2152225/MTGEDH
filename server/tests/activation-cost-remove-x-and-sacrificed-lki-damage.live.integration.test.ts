import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createGameIfNotExists, deleteGame, getEvents, initDb, truncateEventsForUndo } from '../src/db/index.js';
import { createInitialGameState } from '../src/state/index.js';
import { registerGameActions } from '../src/socket/game-actions.js';
import { registerInteractionHandlers } from '../src/socket/interaction.js';
import { initializePriorityResolutionHandler, registerResolutionHandlers } from '../src/socket/resolution.js';
import { games } from '../src/socket/socket.js';
import { ensureGame, transformDbEventsForReplay } from '../src/socket/util.js';
import '../src/state/modules/priority.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';
import GameManager from '../src/GameManager.js';

type GameKey = Parameters<typeof games.delete>[0];
const io: any = { to: () => ({ emit: () => {} }), emit: () => {}, sockets: { sockets: new Map() } };
async function resetGame(gameId: string) {
  ResolutionQueueManager.removeQueue(gameId); GameManager.deleteGame(gameId); games.delete(gameId as GameKey);
  try { truncateEventsForUndo(gameId, 0); } catch {}
  await deleteGame(gameId);
}
// Card ids differ from permanent ids, as on the sweep board and in real games.
const perm = (id: string, name: string, typeLine: string, oracle = '', extra: Record<string, unknown> = {}) => ({
  id, controller: 'p1', owner: 'p1', tapped: false, summoningSickness: false, counters: {}, damage: 0, timestamp: 1001, ...extra,
  card: { id: `${id}_card`, name, type_line: typeLine, oracle_text: oracle },
});
function createSocket(playerId: string, gameId: string) {
  const handlers: Record<string, (payload: Record<string, unknown>) => any> = {};
  const socket = { data: { spectator: false, playerId, gameId }, rooms: new Set<string>([gameId]), on: (ev: string, fn: any) => { handlers[ev] = fn; }, emit: () => undefined };
  return { socket, handlers };
}

function setup(gameId: string, battlefield: any[]) {
  createGameIfNotExists(gameId, 'commander', 40, undefined, 'p1');
  const g: any = ensureGame(gameId); g.gameId = gameId; games.set(gameId as GameKey, g);
  g.state.players = [
    { id: 'p1', name: 'P1', life: 40, library: [], hand: [], graveyard: [], seat: 0 },
    { id: 'p2', name: 'P2', life: 40, library: [], hand: [], graveyard: [], seat: 1 },
  ];
  g.state.life = { p1: 40, p2: 40 };
  g.state.zones = { p1: { hand: [], handCount: 0, library: [], libraryCount: 0, graveyard: [], graveyardCount: 0, exile: [] }, p2: { hand: [], handCount: 0, library: [], libraryCount: 0, graveyard: [], graveyardCount: 0, exile: [] } };
  g.state.battlefield = battlefield;
  g.state.turnPlayer = 'p1'; g.state.priority = 'p1'; g.state.phase = 'precombatMain'; g.state.step = 'MAIN1';
  g.state.stack = [];
  g.state.activePlayer = 'p1';
  g.state.manaPool = { p1: { white: 9, blue: 9, black: 9, red: 9, green: 9, colorless: 9 } };
  const { socket, handlers } = createSocket('p1', gameId);
  registerGameActions(io as never, socket as never);
  registerResolutionHandlers(io as never, socket as never);
  registerInteractionHandlers(io as never, socket as never);
  return { g, handlers };
}
const byId = (g: any, id: string) => (g.state.battlefield || []).find((p: any) => p.id === id);

function checkPendingActivation(game: any) {
  const { players, zones, life, battlefield, manaPool } = game.state;
  const seed = structuredClone({ players, zones, life, battlefield, manaPool, stack: [] });
  const view = (g: any) => ({
    stack: g.state.stack.map((s: any) => ({
      id: s.id, targets: s.targets, announcement: s.oracleIrAnnouncement, x: s.xValue,
      removed: s.removedCountersForCost, sacrifices: s.lastSacrificedPermanents,
    })),
    board: g.state.battlefield.map((p: any) => [p.id, p.counters]),
    prompts: ResolutionQueueManager.getQueue(g.gameId).steps.map(s => s.id),
  });
  return () => {
    const id = `${game.gameId}_reload`;
    const fresh = createInitialGameState(id) as any;
    fresh.gameId = id;
    Object.assign(fresh.state, seed);
    fresh.replay(transformDbEventsForReplay(getEvents(game.gameId)));
    try {
      expect(view(fresh)).toEqual(view(game));
    } finally {
      ResolutionQueueManager.removeQueue(id);
    }
  };
}

// Oracle text quoted from oracle-cards (Scryfall), 2026-12-06.
const CRUEL_SADIST = '{B}, {T}, Pay 1 life: Put a +1/+1 counter on Cruel Sadist.\n{2}{B}, {T}, Remove X +1/+1 counters from Cruel Sadist: It deals X damage to target creature.';
const AUNTIE_BLYTE = 'Whenever you are dealt damage, put that many +1/+1 counters on Auntie Blyte.\n{1}{R}, {T}, Remove X +1/+1 counters from Auntie Blyte: It deals X damage to any target.';
const BOSH = "Trample\n{3}{R}, Sacrifice an artifact: Bosh deals damage equal to the sacrificed artifact's mana value to any target.";
const BLOODFIRE = "Enchant creature you control\n{R}, Sacrifice enchanted creature: This Aura deals damage equal to the sacrificed creature's power to each creature.";
const FIERY = "Chroma — {2}, Sacrifice a creature: This enchantment deals damage to any target equal to the number of red mana symbols in the sacrificed creature's mana cost.";

// CR 602.2b: announce the target first, then choose the object paying the cost.
async function answerSteps(handlers: any, gameId: string, picks: string[]) {
  for (const pick of picks) {
    const step: any = (ResolutionQueueManager.getQueue(gameId)?.steps || [])[0];
    expect(step, `expected a prompt for ${pick}`).toBeTruthy();
    const options = (step.validTargets || step.options || []).map((o: any) => String(o?.id ?? o));
    expect(options, JSON.stringify(step).slice(0, 600)).toContain(pick);
    await handlers.submitResolutionResponse({ gameId, stepId: String(step.id), selections: [pick] });
  }
}

const victim = () => ({ ...perm('vic', 'Victim', 'Creature — Bear', '', { power: 2, toughness: 9, basePower: 2, baseToughness: 9 }), controller: 'p2', owner: 'p2' });

// "Remove X counters" costs used to be skipped (X damage for free), and costs that read a sacrificed permanent's
// last-known information ("the sacrificed artifact's mana value", "Sacrifice enchanted creature") left damage unknown.
describe.each([['legacy', '0'], ['IR primary', '1']] as const)('activation costs feeding damage amounts (live, %s)', (_m, primary) => {
  beforeAll(async () => { await initDb(); initializePriorityResolutionHandler(io); });
  beforeEach(() => { process.env.ORACLE_IR_SPELL_PRIMARY = primary; process.env.ORACLE_IR_TRIGGER_PRIMARY = primary; });

  it('Cruel Sadist: X = 2 removes two +1/+1 counters and deals 2 damage', async () => {
    const gameId = `test_cost_remove_x_sadist_${primary}`;
    await resetGame(gameId);
    const { g, handlers } = setup(gameId, [perm('src', 'Cruel Sadist', 'Creature — Human Assassin', CRUEL_SADIST, { counters: { '+1/+1': 3 }, power: 1, toughness: 1 }), victim()]);
    const checkReplay = checkPendingActivation(g);
    await handlers.activateBattlefieldAbility({ gameId, permanentId: 'src', abilityId: 'src_card-ability-1', xValue: 2 });
    await answerSteps(handlers, gameId, ['vic']);
    const debug = JSON.stringify({ stack: g.state.stack, src: byId(g, 'src') });
    expect(byId(g, 'src')?.counters?.['+1/+1'], debug).toBe(1);
    expect((g.state.stack || []).length, debug).toBe(1);
    checkReplay();
    g.resolveTopOfStack();
    expect(byId(g, 'vic')?.damage, JSON.stringify({ vic: byId(g, 'vic'), gaps: g.state.oracleAutomationGaps })).toBe(2);
    await resetGame(gameId);
  });

  it('Auntie Blyte: remove-X cost needs an announced X and enough counters', async () => {
    const gameId = `test_cost_remove_x_blyte_${primary}`;
    await resetGame(gameId);
    const { g, handlers } = setup(gameId, [perm('src', 'Auntie Blyte, Bad Influence', 'Legendary Creature — Devil Advisor', AUNTIE_BLYTE, { counters: { '+1/+1': 3 } }), victim()]);
    await handlers.activateBattlefieldAbility({ gameId, permanentId: 'src', abilityId: 'src_card-ability-0' });
    expect(ResolutionQueueManager.getQueue(gameId)?.steps || []).toEqual([]);
    expect(g.state.stack || []).toEqual([]);
    await handlers.activateBattlefieldAbility({ gameId, permanentId: 'src', abilityId: 'src_card-ability-0', xValue: 5 });
    expect(ResolutionQueueManager.getQueue(gameId)?.steps || []).toEqual([]);
    expect(g.state.stack || []).toEqual([]);
    expect(byId(g, 'src')?.counters?.['+1/+1']).toBe(3);
    expect(byId(g, 'src')?.tapped).toBe(false);
    await resetGame(gameId);
  });

  it("Bosh, Iron Golem deals damage equal to the sacrificed artifact's mana value", async () => {
    const gameId = `test_cost_sac_artifact_bosh_${primary}`;
    await resetGame(gameId);
    const stone = { ...perm('art', 'Mind Stone', 'Artifact', ''), card: { id: 'art_card', name: 'Mind Stone', type_line: 'Artifact', oracle_text: '', mana_cost: '{2}', cmc: 2 } };
    const { g, handlers } = setup(gameId, [perm('src', 'Bosh, Iron Golem', 'Legendary Artifact Creature — Golem', BOSH, { power: 6, toughness: 7 }), stone, victim()]);
    const checkReplay = checkPendingActivation(g);
    await handlers.activateBattlefieldAbility({ gameId, permanentId: 'src', abilityId: 'src_card-ability-0' });
    await answerSteps(handlers, gameId, ['vic', 'art']);
    expect(byId(g, 'art')).toBeUndefined();
    checkReplay();
    g.resolveTopOfStack();
    expect(byId(g, 'vic')?.damage, JSON.stringify({ vic: byId(g, 'vic'), gaps: g.state.oracleAutomationGaps })).toBe(2);
    expect(g.state.oracleAutomationGaps || []).toEqual([]);
    await resetGame(gameId);
  });

  it("Fiery Bombardment counts red mana symbols in the sacrificed creature's mana cost", async () => {
    const gameId = `test_cost_sac_chroma_fiery_${primary}`;
    await resetGame(gameId);
    const fodder = { ...perm('fod', 'Fodder', 'Creature — Goblin', ''), card: { id: 'fod_card', name: 'Fodder', type_line: 'Creature — Goblin', oracle_text: '', mana_cost: '{1}{R}{R}', cmc: 3, power: '1', toughness: '1' } };
    const { g, handlers } = setup(gameId, [perm('src', 'Fiery Bombardment', 'Enchantment', FIERY), fodder, victim()]);
    await handlers.activateBattlefieldAbility({ gameId, permanentId: 'src', abilityId: 'src_card-ability-0' });
    await answerSteps(handlers, gameId, ['vic', 'fod']);
    expect(byId(g, 'fod')).toBeUndefined();
    g.resolveTopOfStack();
    expect(byId(g, 'vic')?.damage, JSON.stringify({ vic: byId(g, 'vic'), gaps: g.state.oracleAutomationGaps })).toBe(2);
    await resetGame(gameId);
  });

  it("Bloodfire Infusion sacrifices the enchanted creature and deals its power to each creature", async () => {
    const gameId = `test_cost_sac_enchanted_bloodfire_${primary}`;
    await resetGame(gameId);
    const { g, handlers } = setup(gameId, [
      perm('host', 'Host', 'Creature — Ogre', '', { power: 4, toughness: 4, basePower: 4, baseToughness: 4 }),
      perm('src', 'Bloodfire Infusion', 'Enchantment — Aura', BLOODFIRE, { attachedTo: 'host' }),
      victim(),
    ]);
    await handlers.activateBattlefieldAbility({ gameId, permanentId: 'src', abilityId: 'src_card-ability-0' });
    expect(byId(g, 'host'), JSON.stringify({ stack: g.state.stack, q: ResolutionQueueManager.getQueue(gameId)?.steps })).toBeUndefined();
    expect((g.state.stack || []).length).toBe(1);
    g.resolveTopOfStack();
    expect(byId(g, 'vic')?.damage, JSON.stringify({ vic: byId(g, 'vic'), gaps: g.state.oracleAutomationGaps })).toBe(4);
    await resetGame(gameId);
  });

  it("Bloodfire Infusion can't be activated when you don't control the enchanted creature", async () => {
    const gameId = `test_cost_sac_enchanted_foreign_${primary}`;
    await resetGame(gameId);
    const { g, handlers } = setup(gameId, [
      { ...perm('host', 'Host', 'Creature — Ogre', '', { power: 4, toughness: 4 }), controller: 'p2', owner: 'p2' },
      perm('src', 'Bloodfire Infusion', 'Enchantment — Aura', BLOODFIRE, { attachedTo: 'host' }),
    ]);
    await handlers.activateBattlefieldAbility({ gameId, permanentId: 'src', abilityId: 'src_card-ability-0' });
    expect(byId(g, 'host')).toBeTruthy();
    expect(g.state.stack || []).toEqual([]);
    await resetGame(gameId);
  });
});
