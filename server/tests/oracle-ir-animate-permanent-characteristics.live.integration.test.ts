import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createGameIfNotExists, deleteGame, initDb, truncateEventsForUndo } from '../src/db/index.js';
import { registerGameActions } from '../src/socket/game-actions.js';
import { registerInteractionHandlers } from '../src/socket/interaction.js';
import { initializePriorityResolutionHandler, registerResolutionHandlers } from '../src/socket/resolution.js';
import { games } from '../src/socket/socket.js';
import { ensureGame } from '../src/socket/util.js';
import '../src/state/modules/priority.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';
import { listGrantedActivatedAbilityLinesForPermanent } from '../src/state/modules/grantedActivatedAbilityResolution.js';
import { permanentHasKeywordAbility } from '../../rules-engine/src/permanentKeywordAbilities.js';
import GameManager from '../src/GameManager.js';

// Oracle text quoted from oracle-cards (Scryfall), 2026-12-06.
const MISHRA = "{1}: This land becomes a 2/2 Assembly-Worker artifact creature until end of turn. It's still a land.";
const COLONNADE = "{3}{W}{U}: Until end of turn, this land becomes a 4/4 white and blue Elemental creature with flying and vigilance. It's still a land.";
const GENJU_FENS = "{2}: Until end of turn, enchanted Swamp becomes a 2/2 black Spirit creature with \"{B}: This creature gets +1/+1 until end of turn.\" It's still a land.";
const SPHERE_FLY = '{2}: Until end of turn, this artifact becomes a 2/1 Construct artifact creature with flying.';
const SPHERE_GROUND = '{2}: Until end of turn, this artifact becomes a 3/2 Construct artifact creature and loses flying.';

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
const typeLine = (p: any) => String(p?.card?.type_line || p?.type_line || '');
// Activate through the socket handler (costs paid from the pool), then resolve the ability from the stack.
async function activate(g: any, handlers: any, gameId: string, permanentId: string, index: number) {
  await handlers.activateBattlefieldAbility({ gameId, permanentId, abilityId: `${permanentId}_card-ability-${index}` });
  expect((g.state.stack || []).length, JSON.stringify({ stack: g.state.stack, pending: ResolutionQueueManager.getQueue(gameId)?.steps })).toBe(1);
  g.resolveTopOfStack();
}

// Animations used to drop "It's still a land" (CR 205.1b), ignore P/T for "this land" / enchanted lands, never wear
// off, and keep quoted abilities and "loses flying" as opaque text.
describe.each([['legacy', '0'], ['IR primary', '1']] as const)('animate a permanent (live, %s)', (_m, primary) => {
  beforeAll(async () => { await initDb(); initializePriorityResolutionHandler(io); });
  beforeEach(() => { process.env.ORACLE_IR_SPELL_PRIMARY = primary; process.env.ORACLE_IR_TRIGGER_PRIMARY = primary; });

  it("Mishra's Factory becomes a 2/2 Assembly-Worker artifact creature that's still a land, until end of turn", async () => {
    const gameId = `test_animate_mishra_${primary}`;
    await resetGame(gameId);
    const { g, handlers } = setup(gameId, [perm('mf', "Mishra's Factory", 'Land', MISHRA)]);
    await activate(g, handlers, gameId, 'mf', 0);
    const mf = byId(g, 'mf');
    const debug = JSON.stringify({ mf, gaps: g.state.oracleAutomationGaps || [] });
    expect(typeLine(mf), debug).toMatch(/\bLand\b/);
    expect(typeLine(mf), debug).toMatch(/\bArtifact\b/);
    expect(typeLine(mf), debug).toMatch(/\bCreature\b/);
    expect(typeLine(mf), debug).toMatch(/Assembly-Worker/);
    expect([mf.power, mf.toughness], debug).toEqual([2, 2]);
    const effect = (mf.temporaryEffects || []).find((e: any) => e?.expiresAt === 'end_of_turn' && e?.animateRevert);
    expect(effect?.animateRevert?.card?.type_line, debug).toBe('Land');
    expect(g.state.oracleAutomationGaps || [], debug).toEqual([]);
    await resetGame(gameId);
  });

  it('Celestial Colonnade becomes a 4/4 white and blue Elemental with flying and vigilance, still a land', async () => {
    const gameId = `test_animate_colonnade_${primary}`;
    await resetGame(gameId);
    const { g, handlers } = setup(gameId, [perm('cc', 'Celestial Colonnade', 'Land', COLONNADE)]);
    await activate(g, handlers, gameId, 'cc', 0);
    const cc = byId(g, 'cc');
    const debug = JSON.stringify({ cc, gaps: g.state.oracleAutomationGaps || [] });
    expect(typeLine(cc), debug).toMatch(/^Land Creature — Elemental$/);
    expect([cc.power, cc.toughness], debug).toEqual([4, 4]);
    expect(cc.colors, debug).toEqual(['W', 'U']);
    expect(permanentHasKeywordAbility(cc, 'flying', g.state.battlefield), debug).toBe(true);
    expect(permanentHasKeywordAbility(cc, 'vigilance', g.state.battlefield), debug).toBe(true);
    expect(g.state.oracleAutomationGaps || [], debug).toEqual([]);
    await resetGame(gameId);
  });

  it('Genju of the Fens animates the enchanted Swamp and grants its quoted, activatable ability', async () => {
    const gameId = `test_animate_genju_fens_${primary}`;
    await resetGame(gameId);
    const { g, handlers } = setup(gameId, [
      perm('sw', 'Swamp', 'Basic Land — Swamp'),
      perm('genju', 'Genju of the Fens', 'Enchantment — Aura', `Enchant Swamp\n${GENJU_FENS}`, { attachedTo: 'sw' }),
    ]);
    await activate(g, handlers, gameId, 'genju', 0);
    const sw = byId(g, 'sw');
    const debug = JSON.stringify({ sw, gaps: g.state.oracleAutomationGaps || [] });
    expect(typeLine(sw), debug).toBe('Basic Land Creature — Swamp Spirit');
    expect([sw.power, sw.toughness], debug).toEqual([2, 2]);
    expect(sw.colors, debug).toEqual(['B']);
    expect(listGrantedActivatedAbilityLinesForPermanent(sw, g.state), debug).toContain('{B}: This creature gets +1/+1 until end of turn.');
    expect(typeLine(byId(g, 'genju')), debug).toBe('Enchantment — Aura');
    // The granted "{B}: This creature gets +1/+1" is activatable from the animated land and resolves.
    await handlers.activateBattlefieldAbility({ gameId, permanentId: 'sw', abilityId: 'sw_card-granted-0' });
    expect((g.state.stack || []).length, JSON.stringify({ stack: g.state.stack, sw: byId(g, 'sw') })).toBe(1);
    g.resolveTopOfStack();
    const pumped = byId(g, 'sw');
    const pt = [Number(pumped.effectivePower ?? pumped.power), Number(pumped.effectiveToughness ?? pumped.toughness)];
    expect(pt, JSON.stringify(pumped)).toEqual([3, 3]);
    expect(g.state.oracleAutomationGaps || [], debug).toEqual([]);
    await resetGame(gameId);
  });

  it.each([
    ['flying, then loses flying', [SPHERE_FLY, SPHERE_GROUND], [3, 2], false],
    ['loses flying, then flying', [SPHERE_GROUND, SPHERE_FLY], [2, 1], true],
  ] as const)('Chimeric Sphere: %s (layer 6 timestamps)', async (_label, order, pt, flying) => {
    const gameId = `test_animate_sphere_${primary}_${flying}`;
    await resetGame(gameId);
    const { g, handlers } = setup(gameId, [perm('cs', 'Chimeric Sphere', 'Artifact', `${SPHERE_FLY}\n${SPHERE_GROUND}`)]);
    for (const text of order) await activate(g, handlers, gameId, 'cs', text === SPHERE_FLY ? 0 : 1);
    const cs = byId(g, 'cs');
    const debug = JSON.stringify({ cs, gaps: g.state.oracleAutomationGaps || [] });
    expect(typeLine(cs), debug).toBe('Artifact Creature — Construct');
    expect([cs.power, cs.toughness], debug).toEqual([...pt]);
    expect(permanentHasKeywordAbility(cs, 'flying', g.state.battlefield), debug).toBe(flying);
    expect(g.state.oracleAutomationGaps || [], debug).toEqual([]);
    await resetGame(gameId);
  });
});
