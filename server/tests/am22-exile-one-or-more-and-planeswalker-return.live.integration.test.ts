import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createGameIfNotExists, deleteGame, initDb } from '../src/db/index.js';
import { ensureGame } from '../src/socket/util.js';
import '../src/state/modules/priority.js';
import { registerInteractionHandlers } from '../src/socket/interaction.js';
import { initializePriorityResolutionHandler, registerResolutionHandlers } from '../src/socket/resolution.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';
import { games } from '../src/socket/socket.js';

// Corpseweft: "Exile one or more creature cards from your graveyard" was not read as a cost at all, so the ability went
// on the stack for free and made a 0/0 token. It now asks which creature cards to exile (at least one) and X is twice
// the number exiled (CR 601.2h, 602.2b).
// Onakke Oathkeeper: a planeswalker card returned from the graveyard by an Oracle-IR move entered with no loyalty
// counters and died to state-based actions (CR 306.5b, 704.5i). It now enters with its printed loyalty.

type GameKey = Parameters<typeof games.delete>[0];
const io: any = { to: () => ({ emit: () => {} }), emit: () => {}, sockets: { sockets: new Map<string, any>() } };
const pool = (m: Record<string, number> = {}) => ({ white: 0, blue: 0, black: 0, red: 0, green: 0, colorless: 0, ...m });
const CORPSEWEFT = '{1}{B}, Exile one or more creature cards from your graveyard: Create a tapped X/X black Zombie Horror creature token, where X is twice the number of cards exiled this way.';
const ONAKKE = "Creatures can't attack planeswalkers you control unless their controller pays {1} for each creature they control that's attacking a planeswalker you control.\n{4}{W}{W}, Exile this card from your graveyard: Return target planeswalker card from your graveyard to the battlefield.";

describe.each([['legacy', '0'], ['IR primary', '1']] as const)('exile one or more cards as a cost; planeswalker returns (live, %s)', (_m, primary) => {
  const gameId = `test_am22_corpseweft_onakke_${primary}`;
  let emitted: Array<{ event: string; payload: any }> = [];
  let handlers: Record<string, Function> = {};
  beforeAll(async () => { await initDb(); initializePriorityResolutionHandler(io); });
  beforeEach(async () => {
    process.env.ORACLE_IR_SPELL_PRIMARY = primary; process.env.ORACLE_IR_TRIGGER_PRIMARY = primary;
    ResolutionQueueManager.removeQueue(gameId); games.delete(gameId as GameKey); await deleteGame(gameId);
  });

  function seed(battlefield: any[], graveyard: any[]) {
    createGameIfNotExists(gameId, 'commander', 40, undefined, 'p1');
    const g: any = ensureGame(gameId); g.gameId = gameId; games.set(gameId as GameKey, g);
    const s = g.state;
    s.players = [{ id: 'p1', name: 'P1', spectator: false, life: 40 }, { id: 'p2', name: 'P2', spectator: false, life: 40 }];
    s.life = { p1: 40, p2: 40 };
    s.turnPlayer = 'p1'; s.priority = 'p1'; s.phase = 'precombatMain'; s.step = 'MAIN1'; s.stack = [];
    s.battlefield = battlefield;
    s.manaPool = { p1: pool({ black: 2, white: 2, colorless: 6 }), p2: pool() };
    s.zones = {
      p1: { hand: [], handCount: 0, library: [{ id: 'l1', name: 'L1', type_line: 'Instant' }], libraryCount: 1, exile: [], graveyard, graveyardCount: graveyard.length },
      p2: { hand: [], handCount: 0, library: [], libraryCount: 0, exile: [], graveyard: [], graveyardCount: 0 },
    };
    emitted = []; handlers = {};
    const socket: any = { id: 'p1_socket', data: { playerId: 'p1', spectator: false, gameId }, rooms: new Set([gameId]),
      on: (ev: string, fn: Function) => { handlers[ev] = fn; }, emit: (event: string, payload: any) => emitted.push({ event, payload }) };
    io.sockets.sockets = new Map([[socket.id, socket]]);
    registerInteractionHandlers(io, socket); registerResolutionHandlers(io, socket);
    return g;
  }
  const errors = () => emitted.filter((e) => e.event === 'error').map((e) => e.payload);
  const pending = () => ((ResolutionQueueManager.getQueue(gameId)?.steps || []) as any[]).filter((st: any) => !(st.completed || st.resolved) && st.status !== 'cancelled');
  const creatureCard = (id: string) => ({ id, name: 'Dead ' + id, type_line: 'Creature \u2014 Zombie', mana_cost: '{B}', owner: 'p1', zone: 'graveyard' });
  const corpseweft = () => ({ id: 'cw', controller: 'p1', owner: 'p1', tapped: false, counters: {}, card: { id: 'cw_card', name: 'Corpseweft', type_line: 'Enchantment', oracle_text: CORPSEWEFT } });
  async function resolveTop(g: any) {
    g.resolveTopOfStack();
  }

  it('Corpseweft asks for one or more creature cards and makes a tapped token twice that size', async () => {
    const g = seed([corpseweft()], [creatureCard('c1'), creatureCard('c2'), { id: 'i1', name: 'Bolt', type_line: 'Instant', owner: 'p1', zone: 'graveyard' }]);
    await handlers['activateBattlefieldAbility']({ gameId, permanentId: 'cw', abilityId: 'cw_card-ability-0' });
    expect(errors(), JSON.stringify(errors())).toEqual([]);
    expect(g.state.stack.length).toBe(0);
    const step = pending().find((st: any) => st.type === 'graveyard_selection');
    expect(step, 'graveyard step').toBeTruthy();
    expect(step.minTargets).toBe(1);
    expect(step.maxTargets).toBe(2);
    expect(step.validTargets.map((t: any) => t.id).sort()).toEqual(['c1', 'c2']);
    await handlers['submitResolutionResponse']({ gameId, stepId: step.id, selections: ['c1', 'c2'] });
    expect(errors(), JSON.stringify(errors())).toEqual([]);
    expect(g.state.zones.p1.exile.map((c: any) => c.id).sort()).toEqual(['c1', 'c2']);
    expect(g.state.stack.length).toBe(1);
    expect(g.state.stack[0].xValue).toBe(4);
    await resolveTop(g);
    const token = g.state.battlefield.find((p: any) => /Zombie Horror/i.test(String(p.card?.name || '')));
    expect(token, 'Zombie Horror token').toBeTruthy();
    expect(token.tapped).toBe(true);
    expect(Number(token.basePower ?? token.card?.power)).toBe(4);
    expect(Number(token.baseToughness ?? token.card?.toughness)).toBe(4);
  });

  it('Corpseweft with no creature card in the graveyard is refused and spends nothing', async () => {
    const g = seed([corpseweft()], [{ id: 'i1', name: 'Bolt', type_line: 'Instant', owner: 'p1', zone: 'graveyard' }]);
    await handlers['activateBattlefieldAbility']({ gameId, permanentId: 'cw', abilityId: 'cw_card-ability-0' });
    expect(errors().map((e: any) => e.code)).toContain('INSUFFICIENT_CARDS');
    expect(g.state.stack.length).toBe(0);
    expect(g.state.manaPool.p1).toEqual(pool({ black: 2, white: 2, colorless: 6 }));
  });

  it('Onakke Oathkeeper returns a planeswalker card that keeps its printed loyalty', async () => {
    const g = seed([], [
      { id: 'pw', name: 'Test Walker', type_line: 'Legendary Planeswalker \u2014 Test', loyalty: '4', mana_cost: '{3}', oracle_text: '+1: You gain 1 life.', owner: 'p1', zone: 'graveyard' },
      { id: 'onakke', name: 'Onakke Oathkeeper', type_line: 'Creature \u2014 Ogre Spirit', mana_cost: '{1}{W}', power: '0', toughness: '4', oracle_text: ONAKKE, owner: 'p1', zone: 'graveyard' },
    ]);
    await handlers['activateGraveyardAbility']({ gameId, cardId: 'onakke', abilityId: 'graveyard-activated' });
    expect(errors(), JSON.stringify(errors())).toEqual([]);
    const targetStep = pending().find((st: any) => st.type === 'target_selection');
    expect(targetStep, 'target step').toBeTruthy();
    await handlers['submitResolutionResponse']({ gameId, stepId: targetStep.id, selections: ['pw'] });
    expect(errors(), JSON.stringify(errors())).toEqual([]);
    expect(g.state.stack.length).toBe(1);
    await resolveTop(g);
    const walker = g.state.battlefield.find((p: any) => p.card?.name === 'Test Walker');
    expect(walker, 'planeswalker on the battlefield').toBeTruthy();
    expect(Number(walker.counters?.loyalty)).toBe(4);
    expect(g.state.zones.p1.exile.some((c: any) => c.name === 'Onakke Oathkeeper')).toBe(true);
  });
});
