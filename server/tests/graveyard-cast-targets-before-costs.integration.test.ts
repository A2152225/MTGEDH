/**
 * Casting from the graveyard (flashback) picks and locks the spell's targets before its additional
 * costs (CR 601.2c then 601.2h), like a cast from hand: the sacrifice cost is asked after the target,
 * may use the target (CR 601.2h; the spell then has no legal target, CR 608.2b), and a reload in
 * between restores the sacrifice prompt with the target.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createGameIfNotExists, deleteGame, getEvents, initDb } from '../src/db/index.js';
import { registerInteractionHandlers } from '../src/socket/interaction.js';
import { registerResolutionHandlers } from '../src/socket/resolution.js';
import { games } from '../src/socket/socket.js';
import { ensureGame } from '../src/socket/util.js';
import { createInitialGameState } from '../src/state/gameState.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';

const gameId = 'test_graveyard_cast_targets_first';
const replayGameId = gameId + '_replay';
const GRAVE_THUD = {
  id: 'gthud', name: 'Grave Thud', type_line: 'Sorcery', mana_cost: '{R}',
  oracle_text: 'As an additional cost to cast this spell, sacrifice a creature.\nGrave Thud deals 3 damage to any target.\nFlashback {R}',
};
const bear = (id: string) => ({ id, controller: 'p1', owner: 'p1', tapped: false, counters: {}, card: { id: id + '_c', name: 'Bear ' + id, type_line: 'Creature \u2014 Bear', power: '2', toughness: '2', oracle_text: '' } });

function seedState(s: any) {
  s.players = [{ id: 'p1', name: 'P1', spectator: false, life: 40 }, { id: 'p2', name: 'P2', spectator: false, life: 40 }];
  s.life = { p1: 40, p2: 40 };
  const zone = (graveyard: any[]) => ({ hand: [], handCount: 0, library: [], libraryCount: 0, graveyard, graveyardCount: graveyard.length, exile: [], exileCount: 0 });
  s.zones = { p1: zone([{ ...GRAVE_THUD, zone: 'graveyard' }]), p2: zone([]) };
  s.manaPool = { p1: { white: 0, blue: 0, black: 0, red: 1, green: 0, colorless: 0 }, p2: { white: 0, blue: 0, black: 0, red: 0, green: 0, colorless: 0 } };
  s.battlefield = [bear('s1'), bear('s2')];
  s.turnPlayer = 'p1'; s.activePlayer = 'p1'; s.priority = 'p1'; s.phase = 'precombatMain'; s.step = 'MAIN1'; s.stack = [];
}

function setup() {
  createGameIfNotExists(gameId, 'commander', 40);
  const game = ensureGame(gameId)!;
  const s: any = game.state;
  seedState(s);
  const emitted: Array<{ event: string; payload: any }> = [];
  const push = (event: string, payload: any) => emitted.push({ event, payload });
  const io = { to: () => ({ emit: push }), emit: push, sockets: { sockets: new Map() } } as any;
  const handlers: Record<string, Function> = {};
  const socket = { data: { playerId: 'p1', spectator: false, gameId }, rooms: new Set([gameId]), on: (e: string, h: Function) => { handlers[e] = h; }, emit: push } as any;
  registerInteractionHandlers(io, socket);
  registerResolutionHandlers(io, socket);
  return { game, s, emitted, handlers, eventStart: getEvents(gameId).length };
}

const steps = (id = gameId) => (ResolutionQueueManager.getQueue(id).steps as any[]).filter((st) => st.status === 'pending');
const ids = (targets: any[]) => (targets || []).map((t: any) => String(t?.id ?? t)).sort();
const errors = (emitted: any[]) => emitted.filter((e) => e.event === 'error').map((e) => e.payload);

async function reset() {
  for (const id of [gameId, replayGameId]) { games.delete(id as any); ResolutionQueueManager.removeQueue(id); }
  await deleteGame(gameId);
}

async function activateAndTarget(handlers: any, emitted: any[]) {
  await handlers['activateGraveyardAbility']({ gameId, cardId: 'gthud', abilityId: 'flashback' });
  expect(errors(emitted)).toEqual([]);
  expect(steps().some((st) => st.graveyardCastSacrificeAsCost === true)).toBe(false);
  const targetStep = steps().find((st) => st.graveyardSpellCastTargetSelection === true);
  expect(targetStep).toBeTruthy();
  expect(ids(targetStep.validTargets)).toEqual(expect.arrayContaining(['s1', 's2']));
  await handlers['submitResolutionResponse']({ gameId, stepId: String(targetStep.id), selections: ['s1'] });
  expect(errors(emitted)).toEqual([]);
  const sacrificeStep = steps().find((st) => st.graveyardCastSacrificeAsCost === true);
  expect(sacrificeStep).toBeTruthy();
  return sacrificeStep;
}

describe('graveyard casts choose targets before additional costs', () => {
  beforeAll(async () => { await initDb(); });
  beforeEach(reset);
  afterEach(reset);

  it('flashback: target first, then the sacrifice (another creature), then the cast commits', async () => {
    const { s, emitted, handlers } = setup();
    const sacrificeStep = await activateAndTarget(handlers, emitted);
    expect(sacrificeStep.targetsForCast).toEqual(['s1']);
    // CR 601.2h: the spell's target is still a legal choice for its cost.
    expect(ids(sacrificeStep.validTargets)).toEqual(['s1', 's2']);
    expect(s.battlefield.map((p: any) => p.id).sort()).toEqual(['s1', 's2']);
    expect(getEvents(gameId).some((e: any) => e.type === 'sacrificeSelectionResolve')).toBe(false);

    await handlers['submitResolutionResponse']({ gameId, stepId: String(sacrificeStep.id), selections: ['s2'] });
    expect(errors(emitted)).toEqual([]);
    expect(s.stack).toHaveLength(1);
    expect(s.stack[0]?.card?.id).toBe('gthud');
    expect(s.stack[0]?.targets).toEqual(['s1']);
    expect(s.battlefield.map((p: any) => p.id)).toEqual(['s1']);
    expect(s.zones.p1.graveyard.map((c: any) => c.id)).toEqual(['s2_c']);
  });

  it("flashback: sacrificing the spell's own target is a legal cost (CR 601.2h)", async () => {
    const { s, emitted, handlers } = setup();
    const sacrificeStep = await activateAndTarget(handlers, emitted);
    await handlers['submitResolutionResponse']({ gameId, stepId: String(sacrificeStep.id), selections: ['s1'] });
    expect(errors(emitted)).toEqual([]);
    expect(s.stack).toHaveLength(1);
    expect(s.stack[0]?.card?.id).toBe('gthud');
    expect([...(s.stack[0]?.targets || [])]).toEqual(['s1']);
    expect(s.battlefield.map((p: any) => p.id)).toEqual(['s2']);
    expect(s.zones.p1.graveyard.map((c: any) => c.id)).toEqual(['s1_c']);
  });

  it('a reload between the target and the sacrifice restores the sacrifice prompt with the target', async () => {
    const { emitted, handlers, eventStart } = setup();
    await activateAndTarget(handlers, emitted);
    const events = getEvents(gameId).slice(eventStart).map((event: any) => ({ type: event.type, ...((event?.payload as any) || {}) }));
    ResolutionQueueManager.removeQueue(replayGameId);
    const replayGame = createInitialGameState(replayGameId) as any;
    seedState(replayGame.state);
    replayGame.replay(events);
    const replayed = steps(replayGameId).filter((st) => st.graveyardCastSacrificeAsCost === true);
    expect(replayed).toHaveLength(1);
    expect(replayed[0].targetsForCast).toEqual(['s1']);
    expect(ids(replayed[0].validTargets)).toEqual(['s1', 's2']);
    expect(steps(replayGameId).some((st) => st.graveyardSpellCastTargetSelection === true)).toBe(false);
    expect(replayGame.state.stack).toHaveLength(0);
    expect(replayGame.state.zones.p1.graveyard.map((c: any) => c.id)).toEqual(['gthud']);
  });
});
