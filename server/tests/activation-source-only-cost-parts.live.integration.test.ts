import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createGameIfNotExists, deleteGame, initDb } from '../src/db/index.js';
import { ensureGame } from '../src/socket/util.js';
import '../src/state/modules/priority.js';
import { registerInteractionHandlers } from '../src/socket/interaction.js';
import { initializePriorityResolutionHandler, registerResolutionHandlers } from '../src/socket/resolution.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';
import { games } from '../src/socket/socket.js';

// CR 602.2b / 601.2h: an activation cost can mix a prompt-based part (exile cards from your graveyard, remove
// counters) with parts that touch only the source ("Sacrifice this artifact", "and this creature", "and sacrifice
// it"). These used to be rejected as UNSUPPORTED_COST; a shortened legendary name ("from Karlov") was read as
// another permanent. Source-only parts are now paid when the activation commits, and nothing when it's cancelled.

type GameKey = Parameters<typeof games.delete>[0];
const io: any = { to: () => ({ emit: () => {} }), emit: () => {}, sockets: { sockets: new Map() } };

const creatureCard = (id: string, name: string) => ({ id, name, type_line: 'Creature \u2014 Bear', oracle_text: '', mana_cost: '{1}{G}', owner: 'p1', zone: 'graveyard' });

describe.each([['legacy', '0'], ['IR primary', '1']] as const)('activation costs with source-only parts (live, %s)', (_m, primary) => {
  const gameId = `test_am22_source_only_costs_${primary}`;
  let emitted: Array<{ event: string; payload: any }> = [];
  let handlers: Record<string, Function> = {};
  async function reset() { ResolutionQueueManager.removeQueue(gameId); games.delete(gameId as GameKey); await deleteGame(gameId); }
  beforeAll(async () => { await initDb(); initializePriorityResolutionHandler(io); });
  beforeEach(async () => {
    process.env.ORACLE_IR_SPELL_PRIMARY = primary; process.env.ORACLE_IR_TRIGGER_PRIMARY = primary;
    await reset();
  });

  function seed(source: { name: string; type_line: string; oracle_text: string; counters?: Record<string, number> }, extraBattlefield: any[] = []) {
    createGameIfNotExists(gameId, 'commander', 40, undefined, 'p1');
    const g: any = ensureGame(gameId); g.gameId = gameId; games.set(gameId as GameKey, g);
    g.state.players = [{ id: 'p1', name: 'P1', spectator: false, life: 40 }, { id: 'p2', name: 'P2', spectator: false, life: 40 }];
    g.state.life = { p1: 40, p2: 40 };
    g.state.turnPlayer = 'p1'; g.state.priority = 'p1'; g.state.phase = 'precombatMain'; g.state.step = 'MAIN1'; g.state.stack = [];
    g.state.battlefield = [{ id: 'src', controller: 'p1', owner: 'p1', tapped: false, summoningSickness: false, counters: source.counters || {},
      card: { id: 'src_card', name: source.name, type_line: source.type_line, oracle_text: source.oracle_text } }, ...extraBattlefield];
    g.state.manaPool = { p1: { white: 9, blue: 9, black: 9, red: 9, green: 9, colorless: 9 } };
    g.state.zones = {
      p1: { hand: [{ id: 'h1', name: 'Hand Card', type_line: 'Instant' }], handCount: 1, library: [{ id: 'l1', name: 'Lib 1', type_line: 'Instant' }, { id: 'l2', name: 'Lib 2', type_line: 'Instant' }], libraryCount: 2,
        exile: [], graveyard: [creatureCard('gy1', 'Bear One'), creatureCard('gy2', 'Bear Two'), creatureCard('gy3', 'Bear Three')], graveyardCount: 3 },
      p2: { hand: [], handCount: 0, library: [], libraryCount: 0, exile: [], graveyard: [], graveyardCount: 0 },
    };
    emitted = []; handlers = {};
    const socket: any = { data: { playerId: 'p1', spectator: false, gameId }, rooms: new Set([gameId]),
      on: (ev: string, fn: Function) => { handlers[ev] = fn; }, emit: (event: string, payload: any) => emitted.push({ event, payload }) };
    registerInteractionHandlers(io, socket); registerResolutionHandlers(io, socket);
    return g;
  }
  const errors = () => emitted.filter((e) => e.event === 'error').map((e) => e.payload);
  const pending = () => ((ResolutionQueueManager.getQueue(gameId)?.steps || []) as any[]).filter((s: any) => !(s.completed || s.resolved));
  const onBattlefield = (g: any, id: string) => (g.state.battlefield || []).some((p: any) => p?.id === id);

  it('Coin of Fate: exiles two creature cards and sacrifices itself; cancelling pays nothing', async () => {
    const coin = { name: 'Coin of Fate', type_line: 'Artifact',
      oracle_text: '{3}{W}, {T}, Exile two creature cards from your graveyard, Sacrifice this artifact: You gain 3 life.' };
    let g = seed(coin);
    await handlers['activateBattlefieldAbility']({ gameId, permanentId: 'src', abilityId: 'src_card-ability-0' });
    expect(errors(), JSON.stringify(errors())).toEqual([]);
    let step = pending().find((s: any) => s.type === 'graveyard_selection');
    expect(step, 'graveyard step').toBeTruthy();
    await handlers['submitResolutionResponse']({ gameId, stepId: step.id, cancelled: true, selections: [] });
    expect(onBattlefield(g, 'src')).toBe(true);
    expect(g.state.zones.p1.graveyard.map((c: any) => c.id)).toEqual(['gy1', 'gy2', 'gy3']);
    expect(g.state.battlefield[0].tapped).toBe(false);

    await reset();
    g = seed(coin);
    await handlers['activateBattlefieldAbility']({ gameId, permanentId: 'src', abilityId: 'src_card-ability-0' });
    step = pending().find((s: any) => s.type === 'graveyard_selection');
    await handlers['submitResolutionResponse']({ gameId, stepId: step.id, selections: ['gy1', 'gy2'] });
    expect(errors(), JSON.stringify(errors())).toEqual([]);
    expect(onBattlefield(g, 'src')).toBe(false);
    expect(g.state.zones.p1.graveyard.some((c: any) => c.name === 'Coin of Fate')).toBe(true);
    expect(g.state.zones.p1.exile.map((c: any) => c.id).sort()).toEqual(['gy1', 'gy2']);
    expect((g.state.stack || []).length).toBe(1);
  });

  it('Zombie Assassin: "Exile two cards from your graveyard and this creature" exiles the source after targets', async () => {
    const g = seed({ name: 'Zombie Assassin', type_line: 'Creature \u2014 Zombie Assassin',
      oracle_text: "{T}, Exile two cards from your graveyard and this creature: Destroy target nonblack creature. It can't be regenerated." },
    [{ id: 'victim', controller: 'p2', owner: 'p2', tapped: false, counters: {}, card: { id: 'victim_card', name: 'Grizzly Bears', type_line: 'Creature \u2014 Bear', colors: ['G'], oracle_text: '' } }]);
    await handlers['activateBattlefieldAbility']({ gameId, permanentId: 'src', abilityId: 'src_card-ability-0' });
    expect(errors(), JSON.stringify(errors())).toEqual([]);
    const gyStep = pending().find((s: any) => s.type === 'graveyard_selection');
    expect(gyStep, 'graveyard step').toBeTruthy();
    await handlers['submitResolutionResponse']({ gameId, stepId: gyStep.id, selections: ['gy1', 'gy2'] });
    expect(errors(), JSON.stringify(errors())).toEqual([]);
    const targetStep = pending().find((s: any) => s.type === 'target_selection');
    expect(targetStep, 'target step').toBeTruthy();
    expect(onBattlefield(g, 'src')).toBe(true);
    await handlers['submitResolutionResponse']({ gameId, stepId: targetStep.id, selections: ['victim'] });
    expect(errors(), JSON.stringify(errors())).toEqual([]);
    expect(onBattlefield(g, 'src')).toBe(false);
    expect(g.state.zones.p1.exile.map((c: any) => c.id)).toEqual(expect.arrayContaining(['gy1', 'gy2']));
    expect(g.state.zones.p1.exile.some((c: any) => c.name === 'Zombie Assassin')).toBe(true);
    expect((g.state.stack || []).length).toBe(1);
  });

  it('Karlov: "Remove six +1/+1 counters from Karlov" removes them from the source', async () => {
    const g = seed({ name: 'Karlov of the Ghost Council', type_line: 'Legendary Creature \u2014 Spirit Advisor', counters: { '+1/+1': 7 },
      oracle_text: '{W}{B}, Remove six +1/+1 counters from Karlov: Exile target creature.' },
    [{ id: 'victim', controller: 'p2', owner: 'p2', tapped: false, counters: {}, card: { id: 'victim_card', name: 'Grizzly Bears', type_line: 'Creature \u2014 Bear', oracle_text: '' } }]);
    await handlers['activateBattlefieldAbility']({ gameId, permanentId: 'src', abilityId: 'src_card-ability-0' });
    expect(errors(), JSON.stringify(errors())).toEqual([]);
    const targetStep = pending().find((s: any) => s.type === 'target_selection');
    expect(targetStep, 'target step').toBeTruthy();
    await handlers['submitResolutionResponse']({ gameId, stepId: targetStep.id, selections: ['victim'] });
    expect(errors(), JSON.stringify(errors())).toEqual([]);
    expect(Number(g.state.battlefield.find((p: any) => p.id === 'src')?.counters?.['+1/+1'] || 0)).toBe(1);
    expect((g.state.stack || []).length).toBe(1);
  });

  it('Grimoire of the Dead: "Remove three study counters from ~ and sacrifice it" also sacrifices the source', async () => {
    const g = seed({ name: 'Grimoire of the Dead', type_line: 'Legendary Artifact', counters: { study: 3 },
      oracle_text: '{1}, {T}, Discard a card: Put a study counter on Grimoire of the Dead.\n{T}, Remove three study counters from Grimoire of the Dead and sacrifice it: Put all creature cards from all graveyards onto the battlefield under your control.' });
    await handlers['activateBattlefieldAbility']({ gameId, permanentId: 'src', abilityId: 'src_card-ability-1' });
    expect(errors(), JSON.stringify(errors())).toEqual([]);
    expect(onBattlefield(g, 'src')).toBe(false);
    expect(g.state.zones.p1.graveyard.some((c: any) => c.name === 'Grimoire of the Dead')).toBe(true);
    expect((g.state.stack || []).length).toBe(1);
  });

  it('Pursuit of Knowledge: removes three study counters and sacrifices itself', async () => {
    const g = seed({ name: 'Pursuit of Knowledge', type_line: 'Enchantment', counters: { study: 3 },
      oracle_text: 'Remove three study counters from this enchantment, Sacrifice this enchantment: Draw seven cards.' });
    await handlers['activateBattlefieldAbility']({ gameId, permanentId: 'src', abilityId: 'src_card-ability-0' });
    expect(errors(), JSON.stringify(errors())).toEqual([]);
    expect(onBattlefield(g, 'src')).toBe(false);
    expect((g.state.stack || []).length).toBe(1);
  });
});
