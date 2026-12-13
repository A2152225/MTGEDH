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

// CR 115.1: "Target opponent loses 2 life for each creature card in their graveyard" and "Target player exiles all
// land cards from their graveyard" target a player. The graveyard-card clause matcher used to run across the player
// noun and verb and ask for a graveyard card instead, so both were rejected with NO_VALID_TARGETS.

type GameKey = Parameters<typeof games.delete>[0];
const io: any = { to: () => ({ emit: () => {} }), emit: () => {}, sockets: { sockets: new Map() } };
const LILIANA = '+1: Return up to one target creature card from your graveyard to your hand.\n\u22123: Destroy target creature. Its controller loses 2 life.\n\u22127: Target opponent loses 2 life for each creature card in their graveyard.';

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

const creatureCard = (id: string) => ({ id, name: 'Grizzly Bears', type_line: 'Creature \u2014 Bear', oracle_text: '', owner: 'p2', zone: 'graveyard' });
const landCard = (id: string) => ({ id, name: 'Forest', type_line: 'Basic Land \u2014 Forest', oracle_text: '', owner: 'p2', zone: 'graveyard' });

describe.each([['legacy', '0'], ['IR primary', '1']] as const)('player-target clauses that mention a graveyard (live, %s)', (_m, primary) => {
  const gameId = `test_gy_clause_player_target_${primary}`;
  async function reset() {
    ResolutionQueueManager.removeQueue(gameId); games.delete(gameId as GameKey); await deleteGame(gameId);
  }
  beforeAll(async () => { await initDb(); initializePriorityResolutionHandler(io); });
  beforeEach(async () => {
    process.env.ORACLE_IR_SPELL_PRIMARY = primary; process.env.ORACLE_IR_TRIGGER_PRIMARY = primary;
    await reset();
  });

  function seed(battlefield: any[], hand: any[]) {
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
      p1: { hand, handCount: hand.length, library: [], libraryCount: 0, graveyard: [], graveyardCount: 0, exile: [] },
      p2: { hand: [], handCount: 0, library: [], libraryCount: 0, exile: [], graveyardCount: 4,
        graveyard: [creatureCard('gy_c1'), creatureCard('gy_c2'), creatureCard('gy_c3'), landCard('gy_l1')] },
    };
    return g;
  }

  it('Liliana, Death Mage \u22127 targets an opponent and drains 2 per creature card', async () => {
    const g = seed([{ id: 'lili', controller: 'p1', owner: 'p1', tapped: false, counters: { loyalty: 8 }, loyalty: 8,
      card: { id: 'lili_card', name: 'Liliana, Death Mage', type_line: 'Legendary Planeswalker \u2014 Liliana', oracle_text: LILIANA, loyalty: '7' } }], []);
    const emitted: Array<{ event: string; payload: any }> = [];
    const { socket, handlers } = mockSocket('p1', gameId, emitted);
    registerInteractionHandlers(io, socket); registerResolutionHandlers(io, socket);

    await handlers['activateBattlefieldAbility']({ gameId, permanentId: 'lili', abilityId: 'pw-ability-2' });

    const errors = emitted.filter((e) => e.event === 'error').map((e) => e.payload);
    expect(errors, JSON.stringify(errors)).toEqual([]);
    const step = pendingTargetStep(gameId);
    expect(step, 'target step').toBeTruthy();
    const ids = (step.validTargets || []).map((t: any) => String(t.id));
    expect(ids).toEqual(['p2']);
    await handlers['submitResolutionResponse']({ gameId, stepId: String(step.id), playerId: 'p1', selections: ['p2'], cancelled: false });
    expect(g.state.battlefield.find((p: any) => p.id === 'lili')?.counters?.loyalty).toBe(1);
    g.resolveTopOfStack();
    expect(g.state.life.p2).toBe(34);
    expect(g.state.life.p1).toBe(40);
  });

  it('Mudhole asks for a player, and the chosen player exiles only lands from their graveyard', async () => {
    const g = seed([], [{ id: 'mudhole', name: 'Mudhole', type_line: 'Instant', mana_cost: '{2}{R}', cmc: 3, colors: ['R'],
      oracle_text: 'Target player exiles all land cards from their graveyard.' }]);
    const emitted: Array<{ event: string; payload: any }> = [];
    const { socket, handlers } = mockSocket('p1', gameId, emitted);
    registerGameActions(io, socket);

    await handlers['requestCastSpell']({ gameId, cardId: 'mudhole' });

    const errors = emitted.filter((e) => e.event === 'error').map((e) => e.payload);
    expect(errors, JSON.stringify(errors)).toEqual([]);
    const step = pendingTargetStep(gameId);
    expect(step, 'target step').toBeTruthy();
    const ids = (step.validTargets || []).map((t: any) => String(t.id)).sort();
    expect(ids).toEqual(['p1', 'p2']);
    expect(ids.some((id: string) => id.startsWith('gy_'))).toBe(false);
  });
});
