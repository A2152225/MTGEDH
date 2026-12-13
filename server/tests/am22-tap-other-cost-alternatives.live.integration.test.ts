import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createGameIfNotExists, deleteGame, initDb } from '../src/db/index.js';
import { registerInteractionHandlers } from '../src/socket/interaction.js';
import { registerResolutionHandlers } from '../src/socket/resolution.js';
import { games } from '../src/socket/socket.js';
import { ensureGame } from '../src/socket/util.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';
import '../src/state/modules/priority.js';

// "Tap an untapped artifact or creature you control" (Citanul Stalwart, Moonsnare Prototype) and
// "Tap an untapped legendary permanent you control" (Honor-Worn Shaku) found no permanent to tap:
// "or" and "permanent" were read as subtypes and the supertype was dropped.

const P1 = 'p1';
const P2 = 'p2';
type Emitted = { room?: string; event: string; payload: any };

async function resetGame(gameId: string) {
  ResolutionQueueManager.removeQueue(gameId);
  games.delete(gameId as any);
  await deleteGame(gameId);
}

function perm(id: string, name: string, typeLine: string, extra: Record<string, any> = {}, tapped = false) {
  return {
    id, controller: P1, owner: P1, tapped, summoningSickness: false, counters: {},
    card: { id: id + '_card', name, type_line: typeLine, oracle_text: '', colors: [], ...extra },
  };
}

function seat(gameId: string, battlefield: any[]) {
  createGameIfNotExists(gameId, 'commander', 40, undefined, P1);
  const game = ensureGame(gameId) as any;
  const st = game.state as any;
  st.players = [{ id: P1, name: 'P1', spectator: false, life: 40 }, { id: P2, name: 'P2', spectator: false, life: 40 }];
  st.life = { [P1]: 40, [P2]: 40 };
  st.phase = 'precombatMain';
  st.step = 'MAIN1';
  st.turnPlayer = P1;
  st.priority = P1;
  st.stack = [];
  st.manaPool = { [P1]: { white: 0, blue: 0, black: 0, red: 0, green: 0, colorless: 0 } };
  st.battlefield = battlefield;
  const empty = () => ({ hand: [], handCount: 0, exile: [], exileCount: 0, graveyard: [], graveyardCount: 0, library: [], libraryCount: 0 });
  st.zones = { [P1]: empty(), [P2]: empty() };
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
  registerInteractionHandlers(io, socket);
  registerResolutionHandlers(io, socket);
  return { game, st, emitted, handlers };
}

const errors = (emitted: Emitted[]) => emitted.filter((e) => e.event === 'error').map((e) => e.payload?.code + ':' + e.payload?.message);
const tapStep = (gameId: string) => ResolutionQueueManager.getQueue(gameId).steps
  .find((s: any) => s.type === 'tap_untap_target' && s.status !== 'completed') as any;
const byId = (st: any, id: string) => st.battlefield.find((p: any) => p.id === id);

describe.each(['0', '1'])('tap-an-untapped-other costs with "or", supertypes and "permanent" (IR primary=%s)', (mode) => {
  const gameId = 'am22_tap_other_alternatives_' + mode;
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

  it('Citanul Stalwart can tap a noncreature artifact, not a land', async () => {
    const t = seat(gameId, [
      perm('stalwart', 'Citanul Stalwart', 'Creature — Elf Druid Soldier', { oracle_text: '{T}, Tap an untapped artifact or creature you control: Add one mana of any color.', colors: ['G'], power: '3', toughness: '2' }),
      perm('trinket', 'Sweep Trinket', 'Artifact'),
      perm('forest', 'Forest', 'Basic Land — Forest'),
    ]);
    await t.handlers.activateBattlefieldAbility({ gameId, permanentId: 'stalwart', abilityId: 'stalwart-ability-0' });
    expect(errors(t.emitted)).toEqual([]);
    const step = tapStep(gameId);
    expect(step).toBeDefined();
    await t.handlers.submitResolutionResponse({ gameId, stepId: step.id, selections: { targetIds: ['forest'], action: 'tap' } });
    expect(byId(t.st, 'forest').tapped).toBe(false);
    const again = tapStep(gameId) || step;
    t.emitted.length = 0;
    await t.handlers.submitResolutionResponse({ gameId, stepId: again.id, selections: { targetIds: ['trinket'], action: 'tap' } });
    expect(errors(t.emitted)).toEqual([]);
    expect(byId(t.st, 'trinket').tapped).toBe(true);
    expect(byId(t.st, 'stalwart').tapped).toBe(true);
  });

  it('Honor-Worn Shaku taps a legendary permanent to untap itself, and refuses a nonlegendary one', async () => {
    const t = seat(gameId, [
      perm('shaku', 'Honor-Worn Shaku', 'Artifact', { oracle_text: '{T}: Add {C}.\nTap an untapped legendary permanent you control: Untap Honor-Worn Shaku.' }, true),
      perm('walker', 'Sweep Strider', 'Legendary Planeswalker — Strider'),
      perm('bear', 'Grizzly Bears', 'Creature — Bear', { power: '2', toughness: '2' }),
    ]);
    await t.handlers.activateBattlefieldAbility({ gameId, permanentId: 'shaku', abilityId: 'shaku-ability-1' });
    expect(errors(t.emitted)).toEqual([]);
    const step = tapStep(gameId);
    expect(step).toBeDefined();
    await t.handlers.submitResolutionResponse({ gameId, stepId: step.id, selections: { targetIds: ['bear'], action: 'tap' } });
    expect(byId(t.st, 'bear').tapped).toBe(false);
    const again = tapStep(gameId) || step;
    t.emitted.length = 0;
    await t.handlers.submitResolutionResponse({ gameId, stepId: again.id, selections: { targetIds: ['walker'], action: 'tap' } });
    expect(errors(t.emitted)).toEqual([]);
    expect(byId(t.st, 'walker').tapped).toBe(true);
    while ((t.st.stack || []).length > 0) t.game.resolveTopOfStack();
    expect(byId(t.st, 'shaku').tapped).toBe(false);
  });
});
