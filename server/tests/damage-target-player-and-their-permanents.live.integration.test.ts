import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createGameIfNotExists, deleteGame, initDb } from '../src/db/index.js';
import { ensureGame } from '../src/socket/util.js';
import '../src/state/modules/priority.js';
import { registerInteractionHandlers } from '../src/socket/interaction.js';
import { initializePriorityResolutionHandler, registerResolutionHandlers } from '../src/socket/resolution.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';
import { ResolutionStepType } from '../src/state/resolution/types.js';
import { games } from '../src/socket/socket.js';

// CR 120.3 / 115.1: "Chandra deals 10 damage to target player and each creature that player controls" damages the chosen
// player and every creature (and, for Bold Pyromancer, planeswalker) that player controls. The compound recipient was
// skipped as an unsupported target.

type GameKey = Parameters<typeof games.delete>[0];
const io: any = { to: () => ({ emit: () => {} }), emit: () => {}, sockets: { sockets: new Map() } };
const FURY = '+1: You may cast target instant or sorcery card from your graveyard this turn.\n\u22122: Chandra deals 4 damage to target creature.\n\u22128: Chandra deals 10 damage to target player and each creature that player controls.';
const BOLD = '+1: Add {R}{R}. Chandra, Bold Pyromancer deals 2 damage to target player.\n\u22123: Chandra, Bold Pyromancer deals 3 damage to target creature or planeswalker.\n\u22127: Chandra, Bold Pyromancer deals 10 damage to target player and each creature and planeswalker they control.';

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

const creature = (id: string, controller: string) => ({ id, controller, owner: controller, tapped: false, counters: {}, damage: 0,
  card: { id: id + '_card', name: 'Hill Giant', type_line: 'Creature \u2014 Giant', power: '3', toughness: '3', oracle_text: '' } });
const walker = (id: string, controller: string) => ({ id, controller, owner: controller, tapped: false, counters: { loyalty: 5 }, loyalty: 5,
  card: { id: id + '_card', name: 'Jace Beleren', type_line: 'Legendary Planeswalker \u2014 Jace', loyalty: '3', oracle_text: '+2: Each player draws a card.' } });

describe.each([['legacy', '0'], ['IR primary', '1']] as const)('damage to target player and each permanent they control (live, %s)', (_m, primary) => {
  const gameId = `test_dmg_target_player_and_theirs_${primary}`;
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

  async function activate(g: any, abilityId: string) {
    const emitted: Array<{ event: string; payload: any }> = [];
    const { socket, handlers } = mockSocket('p1', gameId, emitted);
    registerInteractionHandlers(io, socket); registerResolutionHandlers(io, socket);
    await handlers['activateBattlefieldAbility']({ gameId, permanentId: 'chandra', abilityId });
    const errors = emitted.filter((e) => e.event === 'error').map((e) => e.payload);
    expect(errors, JSON.stringify(errors)).toEqual([]);
    const step = pendingTargetStep(gameId);
    expect(step, 'target step').toBeTruthy();
    expect((step.validTargets || []).map((t: any) => String(t.id))).toContain('p2');
    await handlers['submitResolutionResponse']({ gameId, stepId: String(step.id), playerId: 'p1', selections: ['p2'], cancelled: false });
    g.resolveTopOfStack();
  }

  const onField = (g: any, id: string) => (g.state.battlefield || []).some((p: any) => p.id === id);

  it("Chandra, Flame's Fury \u22128: 10 to the player and each creature they control, not yours", async () => {
    const g = seed([
      { id: 'chandra', controller: 'p1', owner: 'p1', tapped: false, counters: { loyalty: 8 }, loyalty: 8,
        card: { id: 'chandra_card', name: "Chandra, Flame's Fury", type_line: 'Legendary Planeswalker \u2014 Chandra', oracle_text: FURY, loyalty: '4' } },
      creature('c_p2a', 'p2'), creature('c_p2b', 'p2'), creature('c_p1', 'p1'),
    ]);
    await activate(g, 'pw-ability-2');
    expect(g.state.life.p2).toBe(30);
    expect(g.state.life.p1).toBe(40);
    expect(onField(g, 'c_p2a')).toBe(false);
    expect(onField(g, 'c_p2b')).toBe(false);
    expect(onField(g, 'c_p1')).toBe(true);
  });

  it('Chandra, Bold Pyromancer \u22127: also hits their planeswalkers', async () => {
    const g = seed([
      { id: 'chandra', controller: 'p1', owner: 'p1', tapped: false, counters: { loyalty: 7 }, loyalty: 7,
        card: { id: 'chandra_card', name: 'Chandra, Bold Pyromancer', type_line: 'Legendary Planeswalker \u2014 Chandra', oracle_text: BOLD, loyalty: '5' } },
      creature('c_p2a', 'p2'), walker('w_p2', 'p2'), creature('c_p1', 'p1'),
    ]);
    await activate(g, 'pw-ability-2');
    expect(g.state.life.p2).toBe(30);
    expect(onField(g, 'c_p2a')).toBe(false);
    expect(onField(g, 'w_p2')).toBe(false);
    expect(onField(g, 'c_p1')).toBe(true);
  });
});
