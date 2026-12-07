import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createGameIfNotExists, deleteGame, initDb, truncateEventsForUndo } from '../src/db/index.js';
import { initializePriorityResolutionHandler, registerResolutionHandlers } from '../src/socket/resolution.js';
import { games } from '../src/socket/socket.js';
import { ensureGame } from '../src/socket/util.js';
import '../src/state/modules/priority.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';
import GameManager from '../src/GameManager.js';
import { continuePlaneswalkerAbilityAfterChosenX } from '../src/socket/interaction-handlers/interactionActivatePlaneswalkerContinueAfterX.js';

type GameKey = Parameters<typeof games.delete>[0];
const io: any = { to: () => ({ emit: () => {} }), emit: () => {}, sockets: { sockets: new Map() } };
const JACE = "Compleated ({U/P} can be paid with {U} or 2 life. If life was paid, this planeswalker enters with two fewer loyalty counters.)\n+1: Until your next turn, up to one target creature gets -3/-0.\n\u22122: Target player mills three cards. Then if a graveyard has twenty or more cards in it, you draw three cards. Otherwise, you draw a card.\n\u2212X: Target player mills three times X cards.";

function createSocket(playerId: string, gameId: string) {
  const handlers: Record<string, (...args: any[]) => any> = {};
  const socket = { data: { spectator: false, playerId, gameId }, rooms: new Set<string>([gameId]), on: (ev: string, fn: any) => { handlers[ev] = fn; }, emit: () => undefined };
  return { socket, handlers };
}
function pending(gameId: string): any[] {
  return ((ResolutionQueueManager.getQueue(gameId)?.steps || []) as any[]).filter((s) => !(s.completed || s.resolved));
}
async function resetGame(gameId: string) {
  ResolutionQueueManager.removeQueue(gameId); GameManager.deleteGame(gameId); games.delete(gameId as GameKey);
  try { truncateEventsForUndo(gameId, 0); } catch {}
  await deleteGame(gameId);
}

// CR 606.4 / 107.3m: the X chosen for a loyalty cost of \u2212X is the X in the effect, and it must survive
// the target prompt (a targeted \u2212X ability used to lose X there and resolve with X undefined).
describe.each([['legacy', '0'], ['IR primary', '1']] as const)('Jace, the Perfected Mind \u2212X keeps the chosen X through targeting (live, %s)', (_m, primary) => {
  beforeAll(async () => { await initDb(); initializePriorityResolutionHandler(io); });
  beforeEach(() => { process.env.ORACLE_IR_SPELL_PRIMARY = primary; process.env.ORACLE_IR_TRIGGER_PRIMARY = primary; });
  it('-X with X=2: target player mills six', async () => {
    const gameId = `test_pw_minus_x_jace_${primary}`;
    await resetGame(gameId);
    createGameIfNotExists(gameId, 'commander', 40, undefined, 'p1');
    const g: any = ensureGame(gameId); g.gameId = gameId; games.set(gameId as GameKey, g);
    g.state.players = [
      { id: 'p1', name: 'P1', life: 40, library: [], hand: [], graveyard: [], seat: 0 },
      { id: 'p2', name: 'P2', life: 40, library: [], hand: [], graveyard: [], seat: 1 },
    ];
    g.state.life = { p1: 40, p2: 40 };
    const lib = Array.from({ length: 10 }, (_, i) => ({ id: `p2_l${i}`, name: `Card ${i}`, type_line: 'Instant', zone: 'library', owner: 'p2' }));
    g.state.zones = { p1: { hand: [], handCount: 0, library: [], libraryCount: 0, graveyard: [], graveyardCount: 0, exile: [] }, p2: { hand: [], handCount: 0, library: lib.map((c) => ({ ...c })), libraryCount: 10, graveyard: [], graveyardCount: 0, exile: [] } };
    g.libraries.set('p2', lib.map((c) => ({ ...c })));
    g.state.battlefield = [{ id: 'jace', controller: 'p1', owner: 'p1', tapped: false, counters: { loyalty: 5 }, loyalty: 5, card: { id: 'jace', name: 'Jace, the Perfected Mind', type_line: 'Legendary Planeswalker \u2014 Jace', oracle_text: JACE, loyalty: '5' } }];
    g.state.turnPlayer = 'p1'; g.state.priority = 'p1'; g.state.phase = 'precombatMain'; g.state.step = 'MAIN1'; g.state.stack = [];
    const { socket, handlers } = createSocket('p1', gameId);
    registerResolutionHandlers(io, socket as any);
    const ok = continuePlaneswalkerAbilityAfterChosenX({ io, game: g, gameId, playerId: 'p1' as any, permanentId: 'jace', cardName: 'Jace, the Perfected Mind', abilityIndex: 3, abilityText: 'Target player mills three times X cards.', isMinusX: true, xValue: 2 });
    expect(ok).toBe(true);
    for (let i = 0; i < 6; i++) {
      const step = pending(gameId)[0];
      if (!step) break;
      const ids = [...(step.validTargets || []), ...(step.options || [])].map((t: any) => String(t?.id ?? t));
      expect(String(step.type)).toBe('target_selection');
      await handlers.submitResolutionResponse({ gameId, stepId: String(step.id), playerId: 'p1', selections: ids.includes('p2') ? ['p2'] : [ids[0]], cancelled: false });
    }
    const stackItem = (g.state.stack || []).find((s: any) => String(s?.source || '') === 'jace');
    expect(stackItem?.targets).toEqual(['p2']);
    expect(stackItem?.xValue).toBe(2);
    expect(g.state.battlefield[0]?.counters?.loyalty).toBe(3);
    g.resolveTopOfStack();
    expect(g.state.zones.p2.graveyard.length).toBe(6);
    expect((g.libraries.get('p2') || []).length).toBe(4);
    const xGaps = (g.state.oracleAutomationGaps || []).filter((gap: any) => /three times x/i.test(String(gap?.raw || '')));
    expect(xGaps, JSON.stringify(xGaps)).toEqual([]);
    await resetGame(gameId);
  });
});
