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

// CR 608.2c / 615: "Until end of turn, Gideon ... becomes a creature ... Prevent all damage that would be dealt to him this
// turn." "Him" is the planeswalker itself; the prevention step had no recipient and was skipped.

type GameKey = Parameters<typeof games.delete>[0];
const io: any = { to: () => ({ emit: () => {} }), emit: () => {}, sockets: { sockets: new Map() } };
const JURA = '+2: During target opponent\'s next turn, creatures that player controls attack Gideon Jura if able.\n\u22122: Destroy target tapped creature.\n0: Until end of turn, Gideon Jura becomes a 6/6 Human Soldier creature that\'s still a planeswalker. Prevent all damage that would be dealt to him this turn.';
const ALLY = '+1: Until end of turn, Gideon becomes a 5/5 Human Soldier Ally creature with indestructible that\'s still a planeswalker. Prevent all damage that would be dealt to him this turn.\n0: Create a 2/2 white Knight Ally creature token.\n\u22124: You get an emblem with "Creatures you control get +1/+1."';

function mockSocket(playerId: string, gameId: string, emitted: Array<{ event: string; payload: any }>) {
  const handlers: Record<string, Function> = {};
  const socket = { data: { playerId, spectator: false, gameId }, rooms: new Set<string>([gameId]),
    on: (ev: string, fn: Function) => { handlers[ev] = fn; }, emit: (event: string, payload: any) => { emitted.push({ event, payload }); } } as any;
  return { socket, handlers };
}

describe.each([['legacy', '0'], ['IR primary', '1']] as const)('planeswalker "prevent all damage that would be dealt to him" (live, %s)', (_m, primary) => {
  const gameId = `test_pw_prevent_him_${primary}`;
  async function reset() {
    ResolutionQueueManager.removeQueue(gameId); games.delete(gameId as GameKey); await deleteGame(gameId);
  }
  beforeAll(async () => { await initDb(); initializePriorityResolutionHandler(io); });
  beforeEach(async () => {
    process.env.ORACLE_IR_SPELL_PRIMARY = primary; process.env.ORACLE_IR_TRIGGER_PRIMARY = primary;
    await reset();
  });

  function seed(battlefield: any[]) {
    createGameIfNotExists(gameId, 'commander', 40, undefined, 'p1');
    const g: any = ensureGame(gameId); g.gameId = gameId; games.set(gameId as GameKey, g);
    g.state.players = [
      { id: 'p1', name: 'P1', spectator: false, life: 40 },
      { id: 'p2', name: 'P2', spectator: false, life: 40 },
    ];
    g.state.life = { p1: 40, p2: 40 };
    g.state.turnPlayer = 'p1'; g.state.priority = 'p1'; g.state.phase = 'precombatMain'; g.state.step = 'MAIN1'; g.state.stack = [];
    g.state.battlefield = battlefield;
    g.state.zones = {
      p1: { hand: [], handCount: 0, library: [], libraryCount: 0, graveyard: [], graveyardCount: 0, exile: [] },
      p2: { hand: [], handCount: 0, library: [], libraryCount: 0, graveyard: [], graveyardCount: 0, exile: [] },
    };
    return g;
  }

  async function activate(name: string, oracle: string, loyalty: number, abilityId: string) {
    const g = seed([{ id: 'gid', controller: 'p1', owner: 'p1', tapped: false, counters: { loyalty }, loyalty,
      card: { id: 'gid_card', name, type_line: 'Legendary Planeswalker \u2014 Gideon', oracle_text: oracle, loyalty: String(loyalty) } }]);
    const emitted: Array<{ event: string; payload: any }> = [];
    const { socket, handlers } = mockSocket('p1', gameId, emitted);
    registerInteractionHandlers(io, socket); registerResolutionHandlers(io, socket);
    await handlers['activateBattlefieldAbility']({ gameId, permanentId: 'gid', abilityId });
    const errors = emitted.filter((e) => e.event === 'error').map((e) => e.payload);
    expect(errors, JSON.stringify(errors)).toEqual([]);
    g.resolveTopOfStack();
    return g;
  }

  function preventsDamageToGideon(g: any): boolean {
    return ((g.state.damagePreventionEffects || []) as any[]).some((e: any) => String(e?.targetPermanentId || '') === 'gid');
  }

  it('Gideon Jura 0: prevents all damage to Gideon this turn', async () => {
    const g = await activate('Gideon Jura', JURA, 6, 'pw-ability-2');
    expect(preventsDamageToGideon(g), JSON.stringify(g.state.damagePreventionEffects || [])).toBe(true);
  });

  it('Gideon, Ally of Zendikar +1: prevents all damage to Gideon this turn', async () => {
    const g = await activate('Gideon, Ally of Zendikar', ALLY, 4, 'pw-ability-0');
    expect(g.state.battlefield.find((p: any) => p.id === 'gid')?.counters?.loyalty).toBe(5);
    expect(preventsDamageToGideon(g), JSON.stringify(g.state.damagePreventionEffects || [])).toBe(true);
  });
});
