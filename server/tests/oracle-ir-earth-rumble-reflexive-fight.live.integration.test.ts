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
const ER = "Earthbend 2. When you do, up to one target creature you control fights target creature an opponent controls. (To earthbend 2, target land you control becomes a 0/0 creature with haste that's still a land. Put two +1/+1 counters on it. When it dies or is exiled, return it to the battlefield tapped.)";
function createSocket(playerId: string, gameId: string) {
  const handlers: Record<string, (...args: any[]) => any> = {};
  const socket = { data: { spectator: false, playerId, gameId }, rooms: new Set<string>([gameId]), on: (ev: string, fn: any) => { handlers[ev] = fn; }, emit: () => undefined };
  return { socket, handlers };
}
function pending(gameId: string): any[] {
  return ((ResolutionQueueManager.getQueue(gameId)?.steps || []) as any[]).filter((s) => !(s.completed || s.resolved));
}
const perm = (id: string, name: string, tl: string, ctl: string, p?: number, t?: number) => ({ id, controller: ctl, owner: ctl, tapped: false, counters: {}, damage: 0, ...(p !== undefined ? { basePower: p, baseToughness: t } : {}), card: { id, name, type_line: tl, oracle_text: '', ...(p !== undefined ? { power: String(p), toughness: String(t) } : {}) } });
// CR 603.12: a reflexive "When you do, ..." follow-up triggers once its antecedent (here earthbend)
// happened and goes on the stack with its own targets. The server used to queue only the
// created-token shape, so Earth Rumble's fight never happened (first a fake "Queued" log, then a gap).
// Legacy (IR spell primary off) used to resolve Earth Rumble as a silent no-op: the uncategorized-spell fallback
// did not list earthbend, so its all-or-nothing check dropped the whole spell.
describe.each([['legacy', '0'], ['IR primary', '1']] as const)('Earth Rumble: earthbend, then the reflexive fight (live, %s)', (_m, primary) => {
  beforeAll(async () => { await initDb(); initializePriorityResolutionHandler(io); });
  beforeEach(() => { process.env.ORACLE_IR_SPELL_PRIMARY = primary; process.env.ORACLE_IR_TRIGGER_PRIMARY = primary; });
  it('earthbend 2 puts two +1/+1 counters on the land; the reflexive fight is queued and resolves with its targets', async () => {
    const gameId = `test_earth_rumble_reflexive_fight_${primary}`;
    await resetGame(gameId);
    createGameIfNotExists(gameId, 'commander', 40, undefined, 'p1');
    const g: any = ensureGame(gameId); g.gameId = gameId; games.set(gameId as GameKey, g);
    g.state.players = [
      { id: 'p1', name: 'P1', life: 40, library: [], hand: [], graveyard: [], seat: 0 },
      { id: 'p2', name: 'P2', life: 40, library: [], hand: [], graveyard: [], seat: 1 },
    ];
    g.state.life = { p1: 40, p2: 40 };
    g.state.zones = { p1: { hand: [], handCount: 0, library: [], libraryCount: 0, graveyard: [], graveyardCount: 0, exile: [] }, p2: { hand: [], handCount: 0, library: [], libraryCount: 0, graveyard: [], graveyardCount: 0, exile: [] } };
    g.state.battlefield = [perm('forest1', 'Forest', 'Basic Land — Forest', 'p1'), perm('bear1', 'Big Bear', 'Creature — Bear', 'p1', 4, 4), perm('ogre', 'Ogre', 'Creature — Ogre', 'p2', 3, 3)];
    g.state.turnPlayer = 'p1'; g.state.priority = 'p1'; g.state.phase = 'precombatMain'; g.state.step = 'MAIN1';
    g.state.stack = [{ id: 'er1', cardId: 'er1', type: 'spell', controller: 'p1', targets: ['forest1'], card: { id: 'er1', name: 'Earth Rumble', type_line: 'Sorcery', oracle_text: ER, owner: 'p1' } }];
    const { socket, handlers } = createSocket('p1', gameId);
    registerResolutionHandlers(io, socket as any);
    g.resolveTopOfStack();
    const seen: any[] = [];
    for (let i = 0; i < 8; i++) {
      if ((g.state.stack || []).length > 0 && pending(gameId).length === 0) { seen.push('resolve:' + g.state.stack.map((s: any) => s.type + ':' + (s.description || s.card?.name)).join('|')); g.resolveTopOfStack(); continue; }
      const step = pending(gameId)[0];
      if (!step) break;
      const ids = [...(step.validTargets || []), ...(step.options || [])].map((t: any) => String(t?.id ?? t));
      seen.push(`${step.type}:${step.description}:${ids.join(',')}`);
      const pick = ids.includes('bear1') ? ['bear1'] : ids.includes('ogre') ? ['ogre'] : ids.includes('forest1') ? ['forest1'] : [ids[0]];
      await handlers.submitResolutionResponse({ gameId, stepId: String(step.id), playerId: 'p1', selections: pick, cancelled: false });
    }
    const debug = JSON.stringify({ seen, battlefield: g.state.battlefield, gaps: g.state.oracleAutomationGaps || [] });
    const byId = (id: string) => (g.state.battlefield || []).find((p: any) => p.id === id);
    expect(seen.some((entry) => /^resolve:triggered_ability:up to one target creature you control fights/.test(entry)), debug).toBe(true);
    expect(byId('forest1')?.counters?.['+1/+1'], debug).toBe(2);
    expect(Number(byId('bear1')?.damage ?? byId('bear1')?.markedDamage ?? 0), debug).toBe(3);
    expect(byId('ogre'), debug).toBeUndefined();
    expect(g.state.zones.p2.graveyard.map((c: any) => c.id), debug).toContain('ogre');
    expect(g.state.stack || [], debug).toEqual([]);
    expect(pending(gameId), debug).toEqual([]);
    expect((g.state.oracleAutomationGaps || []).filter((gap: any) => /when you do|fights/i.test(String(gap?.raw || ''))), debug).toEqual([]);
    await resetGame(gameId);
  });
});
