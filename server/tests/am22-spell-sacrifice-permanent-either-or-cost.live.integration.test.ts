import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createGameIfNotExists, deleteGame, initDb } from '../src/db/index.js';
import { registerGameActions } from '../src/socket/game-actions.js';
import { registerResolutionHandlers } from '../src/socket/resolution.js';
import { games } from '../src/socket/socket.js';
import { ensureGame } from '../src/socket/util.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';
import '../src/state/modules/priority.js';

// "Sacrifice a permanent" (Angelic Purge, Foundry Helix) matched nothing because the bare word
// "permanent" was left in the filter, and "sacrifice a creature or sacrifice a modified creature"
// (Lethal Throwdown) was read as the second option only. Both were refused with CANNOT_PAY_COST
// after the targets were chosen. Titan's Presence pays by revealing a colorless creature card.

const P1 = 'p1';
const P2 = 'p2';
type Emitted = { room?: string; event: string; payload: any };

async function resetGame(gameId: string) {
  ResolutionQueueManager.removeQueue(gameId);
  games.delete(gameId as any);
  await deleteGame(gameId);
}

function perm(id: string, controller: string, name: string, typeLine: string, extra: Record<string, any> = {}) {
  return {
    id, controller, owner: controller, tapped: false, summoningSickness: false, counters: {},
    card: { id: id + '_card', name, type_line: typeLine, oracle_text: '', colors: [], ...extra },
  };
}

function seat(gameId: string, spellCard: any, battlefield: any[], extraHand: any[] = []) {
  createGameIfNotExists(gameId, 'commander', 40, undefined, P1);
  const game = ensureGame(gameId) as any;
  const st = game.state as any;
  st.players = [{ id: P1, name: 'P1', spectator: false, life: 40 }, { id: P2, name: 'P2', spectator: false, life: 40 }];
  st.startingLife = 40;
  st.life = { [P1]: 40, [P2]: 40 };
  st.phase = 'precombatMain';
  st.step = 'MAIN1';
  st.turnPlayer = P1;
  st.priority = P1;
  st.stack = [];
  st.manaPool = { [P1]: { white: 0, blue: 0, black: 0, red: 0, green: 0, colorless: 0 } };
  st.battlefield = battlefield;
  const hand = [{ ...spellCard, zone: 'hand' }, ...extraHand.map((c) => ({ ...c, zone: 'hand' }))];
  const empty = () => ({ hand: [], handCount: 0, exile: [], exileCount: 0, graveyard: [], graveyardCount: 0, library: [], libraryCount: 0 });
  st.zones = { [P1]: { ...empty(), hand, handCount: hand.length }, [P2]: empty() };
  const emitted: Emitted[] = [];
  const handlers: Record<string, Function> = {};
  const socket = {
    id: 'sock_p1', data: { playerId: P1, spectator: false, gameId }, rooms: new Set<string>([gameId]),
    on: (event: string, handler: Function) => { handlers[event] = handler; },
    emit: (event: string, payload: any) => { emitted.push({ event, payload }); },
  } as any;
  const io = {
    to: (room: string) => ({ emit: (event: string, payload: any) => emitted.push({ room, event, payload }) }),
    emit: (event: string, payload: any) => emitted.push({ event, payload }),
    sockets: { sockets: new Map([[socket.id, socket]]) },
  } as any;
  registerGameActions(io, socket);
  registerResolutionHandlers(io, socket);
  return { game, st, emitted, handlers };
}

const pending = (gameId: string, type: string) => ResolutionQueueManager.getQueue(gameId).steps
  .find((s: any) => s.type === type && s.status !== 'completed') as any;
const errors = (emitted: Emitted[]) => emitted.filter((e) => e.event === 'error').map((e) => e.payload?.code + ':' + e.payload?.message);

async function castTargetPayCost(t: ReturnType<typeof seat>, gameId: string, cardId: string, targetId: string, costPick: string) {
  await t.handlers.requestCastSpell({ gameId, cardId });
  const ts = pending(gameId, 'target_selection');
  expect(ts).toBeDefined();
  await t.handlers.submitResolutionResponse({ gameId, stepId: String(ts.id), selections: [targetId] });
  expect(errors(t.emitted)).toEqual([]);
  const cost = pending(gameId, 'additional_cost_payment');
  expect(cost).toBeDefined();
  await t.handlers.submitResolutionResponse({ gameId, stepId: String(cost.id), selections: [costPick] });
  expect(errors(t.emitted)).toEqual([]);
  const pay = pending(gameId, 'mana_payment_choice');
  if (pay) await t.handlers.submitResolutionResponse({ gameId, stepId: String(pay.id), selections: { payment: [] } });
  expect(errors(t.emitted)).toEqual([]);
  return cost;
}

describe.each(['0', '1'])('sacrifice-a-permanent and either-or sacrifice spell costs (IR primary=%s)', (mode) => {
  const gameId = 'am22_spell_sac_permanent_' + mode;
  const saved = { s: process.env.ORACLE_IR_SPELL_PRIMARY, t: process.env.ORACLE_IR_TRIGGER_PRIMARY };
  beforeAll(async () => { await initDb(); });
  beforeEach(async () => {
    process.env.ORACLE_IR_SPELL_PRIMARY = mode;
    process.env.ORACLE_IR_TRIGGER_PRIMARY = mode;
    await resetGame(gameId);
  });
  afterEach(async () => {
    process.env.ORACLE_IR_SPELL_PRIMARY = saved.s;
    process.env.ORACLE_IR_TRIGGER_PRIMARY = saved.t;
    await resetGame(gameId);
  });

  it('Angelic Purge can sacrifice a land and exiles its target', async () => {
    const t = seat(gameId, {
      id: 'purge', name: 'Angelic Purge', mana_cost: '{0}', manaCost: '{0}', type_line: 'Sorcery', colors: ['W'],
      oracle_text: 'As an additional cost to cast this spell, sacrifice a permanent.\nExile target artifact, creature, or enchantment.',
    }, [perm('my_plains', P1, 'Plains', 'Basic Land — Plains'), perm('opp_bear', P2, 'Grizzly Bears', 'Creature — Bear', { power: '2', toughness: '2' })]);
    const cost = await castTargetPayCost(t, gameId, 'purge', 'opp_bear', 'my_plains');
    expect(cost.costType).toBe('sacrifice');
    expect(t.st.battlefield.map((p: any) => p.id)).not.toContain('my_plains');
    expect(t.st.zones[P1].graveyard.map((c: any) => c.id)).toContain('my_plains_card');
    expect(t.st.stack.some((s: any) => String(s?.card?.id) === 'purge')).toBe(true);
    t.game.resolveTopOfStack();
    expect(t.st.battlefield.map((p: any) => p.id)).not.toContain('opp_bear');
    expect(t.st.zones[P2].exile.map((c: any) => c.id)).toContain('opp_bear_card');
  });

  it('Lethal Throwdown can sacrifice an unmodified creature', async () => {
    const t = seat(gameId, {
      id: 'throwdown', name: 'Lethal Throwdown', mana_cost: '{0}', manaCost: '{0}', type_line: 'Sorcery', colors: ['B'],
      oracle_text: 'As an additional cost to cast this spell, sacrifice a creature or sacrifice a modified creature. (Equipment, Auras you control, and counters are modifications.)\nDestroy target creature or planeswalker. If the modified creature was sacrificed, draw a card.',
    }, [perm('my_bear', P1, 'Runeclaw Bear', 'Creature — Bear', { power: '2', toughness: '2' }), perm('opp_bear', P2, 'Grizzly Bears', 'Creature — Bear', { power: '2', toughness: '2' })]);
    await castTargetPayCost(t, gameId, 'throwdown', 'opp_bear', 'my_bear');
    expect(t.st.battlefield.map((p: any) => p.id)).not.toContain('my_bear');
    expect(t.st.stack.some((s: any) => String(s?.card?.id) === 'throwdown')).toBe(true);
    t.game.resolveTopOfStack();
    expect(t.st.battlefield.map((p: any) => p.id)).not.toContain('opp_bear');
  });

  it('Titan\'s Presence reveals a colorless creature card from hand', async () => {
    const t = seat(gameId, {
      id: 'presence', name: "Titan's Presence", mana_cost: '{0}', manaCost: '{0}', type_line: 'Instant', colors: [],
      oracle_text: "As an additional cost to cast this spell, reveal a colorless creature card from your hand.\nExile target creature if its power is less than or equal to the revealed card's power.",
    }, [perm('opp_bear', P2, 'Grizzly Bears', 'Creature — Bear', { power: '2', toughness: '2' })],
    [{ id: 'golem', name: 'Sweep Golem', type_line: 'Artifact Creature — Golem', colors: [], power: '4', toughness: '4', mana_cost: '{4}' }]);
    const cost = await castTargetPayCost(t, gameId, 'presence', 'opp_bear', 'golem');
    expect(cost.costType).toBe('reveal');
    expect(t.st.stack.some((s: any) => String(s?.card?.id) === 'presence')).toBe(true);
    t.game.resolveTopOfStack();
    expect(t.st.battlefield.map((p: any) => p.id)).not.toContain('opp_bear');
  });
});
