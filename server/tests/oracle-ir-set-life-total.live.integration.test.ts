import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createGameIfNotExists, deleteGame, initDb, truncateEventsForUndo } from '../src/db/index.js';
import { initializePriorityResolutionHandler, registerResolutionHandlers } from '../src/socket/resolution.js';
import { games } from '../src/socket/socket.js';
import { ensureGame } from '../src/socket/util.js';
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
// CR 119.5: "your life total becomes N" makes the player gain or lose the difference. The trigger
// fallback did not list set_life, so the step parsed and executed in the rules engine but the
// server resolved the trigger as a silent no-op (Form of the Dinosaur, Angel of Grace).
describe.each([['legacy', '0'], ['IR primary', '1']] as const)('"your life total becomes N" trigger (live, %s)', (_m, primary) => {
  beforeAll(async () => { await initDb(); initializePriorityResolutionHandler(io); });
  beforeEach(() => { process.env.ORACLE_IR_SPELL_PRIMARY = primary; process.env.ORACLE_IR_TRIGGER_PRIMARY = primary; });
  it.each([[40, 15], [9, 15]] as const)('life %i -> 15', async (start, expected) => {
    const gameId = `test_set_life_total_${primary}_${start}`;
    await resetGame(gameId);
    createGameIfNotExists(gameId, 'commander', 40, undefined, 'p1');
    const g: any = ensureGame(gameId); g.gameId = gameId; games.set(gameId as GameKey, g);
    g.state.players = [
      { id: 'p1', name: 'P1', life: start, library: [], hand: [], graveyard: [], seat: 0 },
      { id: 'p2', name: 'P2', life: 40, library: [], hand: [], graveyard: [], seat: 1 },
    ];
    g.state.life = { p1: start, p2: 40 };
    g.state.zones = { p1: { hand: [], handCount: 0, library: [], libraryCount: 0, graveyard: [], graveyardCount: 0, exile: [] }, p2: { hand: [], handCount: 0, library: [], libraryCount: 0, graveyard: [], graveyardCount: 0, exile: [] } };
    const text = 'When this enchantment enters, your life total becomes 15.';
    g.state.battlefield = [{ id: 'fotd', controller: 'p1', owner: 'p1', tapped: false, counters: {}, card: { id: 'fotd', name: 'Form of the Dinosaur', type_line: 'Enchantment', oracle_text: text } }];
    g.state.turnPlayer = 'p1'; g.state.priority = 'p1'; g.state.phase = 'precombatMain'; g.state.step = 'MAIN1';
    g.state.stack = [{ id: 'trig1', type: 'triggered_ability', controller: 'p1', source: 'fotd', sourceName: 'Form of the Dinosaur', description: 'your life total becomes 15.', effect: 'your life total becomes 15.', triggerType: 'etb' }];
    g.resolveTopOfStack();
    expect(g.state.life.p1).toBe(expected);
    expect(g.state.players.find((p: any) => p.id === 'p1')?.life).toBe(expected);
    expect(g.state.life.p2).toBe(40);
    expect(g.state.stack).toEqual([]);
    expect(g.state.oracleAutomationGaps || []).toEqual([]);
    await resetGame(gameId);
  });
});
