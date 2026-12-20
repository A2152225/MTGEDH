import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createGameIfNotExists, deleteGame, getEvents, initDb } from '../src/db/index.js';
import { createInitialGameState } from '../src/state/index.js';
import { ensureGame } from '../src/socket/util.js';
import '../src/state/modules/priority.js';
import { registerInteractionHandlers } from '../src/socket/interaction.js';
import { initializePriorityResolutionHandler, registerResolutionHandlers } from '../src/socket/resolution.js';
import { ResolutionQueueManager, ResolutionStepType } from '../src/state/resolution/index.js';
import { games } from '../src/socket/socket.js';
import { persistAndResolveTopOfStack } from '../src/socket/util-handlers/appendGameEvent.js';
import { advanceStepPersistingEvent } from '../src/socket/step-advance.js';

/**
 * Chandra, Acolyte of Flame [0]: Create two 1/1 red Elemental creature tokens.
 * They gain haste. Sacrifice them at the beginning of the next end step.
 *
 * Sundial / Obeka ruling: if that delayed trigger has already been put on the
 * stack and the turn is then ended, the trigger is exiled and does not trigger
 * again. If the turn ends before the end step, the delayed trigger still fires
 * at the next end step that actually happens.
 */

const CHANDRA_ORACLE =
  '[0]: Put a loyalty counter on each red planeswalker you control.\n[0]: Create two 1/1 red Elemental creature tokens. They gain haste. Sacrifice them at the beginning of the next end step.\n[\u22122]: You may cast target instant or sorcery card with mana value 3 or less from your graveyard. If that spell would be put into your graveyard, exile it instead.';
const SUNDIAL_ORACLE =
  '{1}, {T}: End the turn. Activate only during your turn. (Exile all spells and abilities from the stack. Discard down to your maximum hand size. Damage wears off, and "this turn" and "until end of turn" effects end.)';

type GameKey = Parameters<typeof games.delete>[0];
const io: any = { to: () => ({ emit: () => {} }), emit: () => {}, sockets: { sockets: new Map() } };

function mockSocket(playerId: string, gameId: string, emitted: Array<{ event: string; payload: any }>) {
  const handlers: Record<string, Function> = {};
  const socket = {
    data: { playerId, spectator: false, gameId },
    rooms: new Set<string>([gameId]),
    on: (ev: string, fn: Function) => { handlers[ev] = fn; },
    emit: (event: string, payload: any) => { emitted.push({ event, payload }); },
  } as any;
  return { socket, handlers };
}

function elementalTokens(state: any): any[] {
  return (state.battlefield || []).filter((perm: any) => {
    const name = String(perm?.card?.name || '').toLowerCase();
    const typeLine = String(perm?.card?.type_line || '').toLowerCase();
    return Boolean(perm?.isToken) && (name.includes('elemental') || typeLine.includes('elemental'));
  });
}

function delayedSacrificeOnStack(state: any): any[] {
  return (state.stack || []).filter((item: any) => {
    const action = String(item?.delayedAction || '').toLowerCase();
    const text = `${item?.description || ''} ${item?.effect || ''} ${item?.activatedAbilityText || ''}`.toLowerCase();
    return action === 'sacrifice' || /\bsacrifice\b/.test(text);
  });
}

describe('Chandra Acolyte tokens vs end-the-turn (live IR + replay)', () => {
  const gameId = 'test_chandra_acolyte_sundial_end_turn';
  const savedSpellPrimary = process.env.ORACLE_IR_SPELL_PRIMARY;
  const savedTriggerPrimary = process.env.ORACLE_IR_TRIGGER_PRIMARY;

  async function reset() {
    ResolutionQueueManager.removeQueue(gameId);
    games.delete(gameId as GameKey);
    await deleteGame(gameId);
  }

  beforeAll(async () => {
    await initDb();
    initializePriorityResolutionHandler(io);
  });

  beforeEach(async () => {
    process.env.ORACLE_IR_SPELL_PRIMARY = '1';
    process.env.ORACLE_IR_TRIGGER_PRIMARY = '1';
    await reset();
  });

  afterEach(async () => {
    process.env.ORACLE_IR_SPELL_PRIMARY = savedSpellPrimary;
    process.env.ORACLE_IR_TRIGGER_PRIMARY = savedTriggerPrimary;
    await reset();
  });

  function seed() {
    createGameIfNotExists(gameId, 'commander', 40, undefined, 'p1');
    const g: any = ensureGame(gameId);
    g.gameId = gameId;
    games.set(gameId as GameKey, g);
    g.state.players = [
      { id: 'p1', name: 'P1', spectator: false, life: 40, hand: [], library: [], graveyard: [], exile: [] },
      { id: 'p2', name: 'P2', spectator: false, life: 40, hand: [], library: [], graveyard: [], exile: [] },
    ];
    g.state.life = { p1: 40, p2: 40 };
    g.state.turnPlayer = 'p1';
    g.state.priority = 'p1';
    g.state.activePlayer = 'p1';
    g.state.phase = 'precombatMain';
    g.state.step = 'MAIN1';
    g.state.turnNumber = 1;
    g.state.stack = [];
    g.state.manaPool = { p1: { white: 0, blue: 0, black: 0, red: 0, green: 0, colorless: 2 } };
    g.state.battlefield = [
      {
        id: 'chandra',
        controller: 'p1',
        owner: 'p1',
        tapped: false,
        summoningSickness: false,
        counters: { loyalty: 4 },
        loyalty: 4,
        card: {
          id: 'chandra_card',
          name: 'Chandra, Acolyte of Flame',
          type_line: 'Legendary Planeswalker \u2014 Chandra',
          oracle_text: CHANDRA_ORACLE,
          loyalty: '4',
        },
      },
      {
        id: 'sundial',
        controller: 'p1',
        owner: 'p1',
        tapped: false,
        card: {
          id: 'sundial_card',
          name: 'Sundial of the Infinite',
          type_line: 'Artifact',
          oracle_text: SUNDIAL_ORACLE,
          mana_cost: '{2}',
        },
      },
    ];
    g.state.zones = {
      p1: { hand: [], handCount: 0, library: [{ id: 'p1lib1' }, { id: 'p1lib2' }], libraryCount: 2, graveyard: [], graveyardCount: 0, exile: [] },
      p2: { hand: [], handCount: 0, library: [{ id: 'p2lib1' }, { id: 'p2lib2' }], libraryCount: 2, graveyard: [], graveyardCount: 0, exile: [] },
    };
    g.libraries?.set?.('p1', [...g.state.zones.p1.library]);
    g.libraries?.set?.('p2', [...g.state.zones.p2.library]);
    return g;
  }

  function bindHandlers(gameIdLocal: string) {
    const emitted: Array<{ event: string; payload: any }> = [];
    const { socket, handlers } = mockSocket('p1', gameIdLocal, emitted);
    registerInteractionHandlers(io, socket);
    registerResolutionHandlers(io, socket);
    return { handlers, emitted };
  }

  async function activate(handlers: Record<string, Function>, emitted: Array<{ event: string; payload: any }>, permanentId: string, abilityId: string) {
    await handlers.activateBattlefieldAbility({ gameId, permanentId, abilityId });
    const errors = emitted.filter((e) => e.event === 'error').map((e) => e.payload);
    expect(errors, JSON.stringify(errors)).toEqual([]);
  }

  async function answerTriggerOrderIfNeeded(handlers: Record<string, Function>) {
    const queue = ResolutionQueueManager.getQueue(gameId);
    const step = (queue.steps || []).find((entry: any) =>
      entry?.type === ResolutionStepType.TRIGGER_ORDER
      && String(entry?.status || '').toLowerCase() !== 'completed'
      && String(entry?.status || '').toLowerCase() !== 'cancelled',
    );
    if (!step) return;
    const selections = Array.isArray((step as any).triggers)
      ? (step as any).triggers.map((trigger: any) => String(trigger?.id || '')).filter(Boolean)
      : [];
    await handlers.submitResolutionResponse({ gameId, stepId: String(step.id), selections });
  }

  async function resolveStack(g: any, handlers: Record<string, Function>) {
    let guard = 0;
    while (guard < 12) {
      await answerTriggerOrderIfNeeded(handlers);
      if ((g.state.stack || []).length === 0) break;
      persistAndResolveTopOfStack(g, gameId);
      guard += 1;
    }
  }

  function declareNoAttackersIfNeeded(g: any) {
    if (String(g.state.step || '').toUpperCase() === 'DECLARE_ATTACKERS') {
      const turnPlayer = String(g.state.turnPlayer || '');
      g.state.attackersDeclaredBy = turnPlayer ? [turnPlayer] : [];
    }
  }

  async function advanceUntil(g: any, handlers: Record<string, Function>, step: string) {
    let guard = 0;
    while (String(g.state.step || '').toUpperCase() !== step && guard < 24) {
      if ((g.state.stack || []).length > 0 || ResolutionQueueManager.getQueue(gameId).steps.length > 0) {
        await resolveStack(g, handlers);
      }
      declareNoAttackersIfNeeded(g);
      advanceStepPersistingEvent(io, g, gameId);
      guard += 1;
    }
    expect(String(g.state.step || '').toUpperCase(), `expected ${step}, got ${g.state.step}`).toBe(step);
  }

  async function finishTurn(g: any, handlers: Record<string, Function>) {
    let guard = 0;
    const startTurn = g.state.turnPlayer;
    while (g.state.turnPlayer === startTurn && guard < 16) {
      if ((g.state.stack || []).length > 0 || ResolutionQueueManager.getQueue(gameId).steps.length > 0) {
        await resolveStack(g, handlers);
      }
      declareNoAttackersIfNeeded(g);
      advanceStepPersistingEvent(io, g, gameId);
      guard += 1;
    }
  }

  async function makeTokens(g: any, handlers: Record<string, Function>, emitted: Array<{ event: string; payload: any }>) {
    await activate(handlers, emitted, 'chandra', 'pw-ability-1');
    await resolveStack(g, handlers);
    expect(elementalTokens(g.state), JSON.stringify(g.state.battlefield)).toHaveLength(2);
  }

  it('lets the delayed sacrifice resolve and removes the tokens at the end step', async () => {
    const g = seed();
    const { handlers, emitted } = bindHandlers(gameId);
    await makeTokens(g, handlers, emitted);
    await advanceUntil(g, handlers, 'END');
    expect(delayedSacrificeOnStack(g.state).length).toBeGreaterThan(0);
    await resolveStack(g, handlers);
    expect(elementalTokens(g.state)).toHaveLength(0);
  });

  it('keeps the tokens after the end-step sacrifice trigger is exiled by Sundial', async () => {
    const g = seed();
    const startBattlefield = JSON.parse(JSON.stringify(g.state.battlefield));
    const startZones = JSON.parse(JSON.stringify(g.state.zones));
    const eventStart = getEvents(gameId).length;
    const { handlers, emitted } = bindHandlers(gameId);

    await makeTokens(g, handlers, emitted);
    await advanceUntil(g, handlers, 'END');
    expect(delayedSacrificeOnStack(g.state).length, JSON.stringify(g.state.stack)).toBeGreaterThan(0);
    await answerTriggerOrderIfNeeded(handlers);

    g.state.priority = 'p1';
    g.state.manaPool = { p1: { white: 0, blue: 0, black: 0, red: 0, green: 0, colorless: 2 } };
    await activate(handlers, emitted, 'sundial', 'sundial-ability-0');
    expect((g.state.stack || []).some((item: any) => /end the turn/i.test(String(item?.activatedAbilityText || item?.description || '')))).toBe(true);
    persistAndResolveTopOfStack(g, gameId);

    expect((g.state.stack || []).length, JSON.stringify(g.state.stack)).toBe(0);
    expect(elementalTokens(g.state)).toHaveLength(2);
    expect(
      (ResolutionQueueManager.getQueue(gameId).steps || []).some((step: any) => step?.type === ResolutionStepType.TRIGGER_ORDER),
    ).toBe(false);

    await finishTurn(g, handlers);
    await advanceUntil(g, handlers, 'END');
    await resolveStack(g, handlers);
    await finishTurn(g, handlers);
    expect(elementalTokens(g.state), JSON.stringify({
      battlefield: g.state.battlefield,
      pending: g.state.pendingSacrificeAtNextEndStep,
      delayed: g.state.delayedTriggerRegistry,
      turn: g.state.turnNumber,
      step: g.state.step,
    })).toHaveLength(2);

    const saved = getEvents(gameId).slice(eventStart);
    expect(saved.some((event: any) => event.type === 'activateBattlefieldAbility' || event.type === 'activatePlaneswalkerAbility')).toBe(true);
    expect(saved.some((event: any) => event.type === 'effectProgramZoneMove' && String(event?.payload?.fromZone || event?.fromZone || '') === 'stack')).toBe(true);

    const replayGame = createInitialGameState(`${gameId}_replay`);
    const rs = replayGame.state as any;
    rs.players = JSON.parse(JSON.stringify(g.state.players)).map((player: any) => ({
      ...player,
      hand: [],
      library: [],
      graveyard: [],
      exile: [],
    }));
    rs.life = { p1: 40, p2: 40 };
    rs.turnPlayer = 'p1';
    rs.priority = 'p1';
    rs.phase = 'precombatMain';
    rs.step = 'MAIN1';
    rs.turnNumber = 1;
    rs.stack = [];
    rs.battlefield = startBattlefield;
    rs.zones = startZones;
    replayGame.replay!(saved.map((event: any) => (
      event?.payload && typeof event.payload === 'object'
        ? { type: event.type, ...(event.payload as Record<string, unknown>) }
        : { type: event.type }
    )) as any);

    expect(elementalTokens(rs), JSON.stringify({
      battlefield: rs.battlefield,
      pending: rs.pendingSacrificeAtNextEndStep,
      stack: rs.stack,
    })).toHaveLength(2);
  });

  it('keeps the tokens if Sundial resolves while the end-step trigger order prompt is still open', async () => {
    const g = seed();
    const { handlers, emitted } = bindHandlers(gameId);
    await makeTokens(g, handlers, emitted);
    await advanceUntil(g, handlers, 'END');
    expect(delayedSacrificeOnStack(g.state).length).toBeGreaterThan(0);
    expect(
      (ResolutionQueueManager.getQueue(gameId).steps || []).some((step: any) => step?.type === ResolutionStepType.TRIGGER_ORDER),
    ).toBe(true);

    g.state.priority = 'p1';
    g.state.manaPool = { p1: { white: 0, blue: 0, black: 0, red: 0, green: 0, colorless: 2 } };
    await activate(handlers, emitted, 'sundial', 'sundial-ability-0');
    g.resolveTopOfStack();

    expect((g.state.stack || []).length).toBe(0);
    expect(elementalTokens(g.state)).toHaveLength(2);
    expect(
      (ResolutionQueueManager.getQueue(gameId).steps || []).some((step: any) => step?.type === ResolutionStepType.TRIGGER_ORDER),
    ).toBe(false);

    await finishTurn(g, handlers);
    await advanceUntil(g, handlers, 'END');
    await resolveStack(g, handlers);
    await finishTurn(g, handlers);
    expect(elementalTokens(g.state)).toHaveLength(2);
  });

  it('still sacrifices the tokens at the next end step if Sundial ends the turn in main phase', async () => {
    const g = seed();
    const { handlers, emitted } = bindHandlers(gameId);
    await makeTokens(g, handlers, emitted);

    g.state.priority = 'p1';
    g.state.manaPool = { p1: { white: 0, blue: 0, black: 0, red: 0, green: 0, colorless: 2 } };
    await activate(handlers, emitted, 'sundial', 'sundial-ability-0');
    persistAndResolveTopOfStack(g, gameId);
    expect(elementalTokens(g.state)).toHaveLength(2);

    await finishTurn(g, handlers);
    await advanceUntil(g, handlers, 'END');
    expect(delayedSacrificeOnStack(g.state).length, JSON.stringify({
      stack: g.state.stack,
      pending: g.state.pendingSacrificeAtNextEndStep,
      turn: g.state.turnNumber,
    })).toBeGreaterThan(0);
    await resolveStack(g, handlers);
    expect(elementalTokens(g.state)).toHaveLength(0);
  });
});
