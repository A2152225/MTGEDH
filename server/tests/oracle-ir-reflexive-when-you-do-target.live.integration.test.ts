import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createGameIfNotExists, deleteGame, initDb, truncateEventsForUndo } from '../src/db/index.js';
import { initializePriorityResolutionHandler, registerResolutionHandlers } from '../src/socket/resolution.js';
import { games } from '../src/socket/socket.js';
import { ensureGame } from '../src/socket/util.js';
import '../src/state/modules/priority.js';
import { resolveTopOfStack } from '../src/state/modules/stackResolveTopOfStackUtils.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';
import GameManager from '../src/GameManager.js';

// CR 603.12: a reflexive "When you do, ... target ..." ability triggers only
// if the antecedent action happened, and its target is chosen then (after the
// action), not when the original ability was put on the stack.
// Oracle text quoted from oracle-cards (Scryfall), 2026-12-06.
const NIHILOOR_TEXT =
  "When Nihiloor enters, for each opponent, tap up to one untapped creature you control. When you do, gain control of target creature that player controls with power less than or equal to the tapped creature's power for as long as you control Nihiloor.\nWhenever you attack with a creature an opponent owns, you gain 2 life and that player loses 2 life.";
const NIHILOOR_EFFECT =
  "for each opponent, tap up to one untapped creature you control. When you do, gain control of target creature that player controls with power less than or equal to the tapped creature's power for as long as you control Nihiloor.";

type GameKey = Parameters<typeof games.delete>[0];
const io: any = { to: () => ({ emit: () => {} }), emit: () => {}, sockets: { sockets: new Map() } };

function createSocket(playerId: string, gameId: string) {
  const handlers: Record<string, (...args: any[]) => any> = {};
  const socket = {
    data: { spectator: false, playerId, gameId },
    rooms: new Set<string>([gameId]),
    on: (ev: string, fn: (...args: any[]) => any) => {
      handlers[ev] = fn;
    },
    emit: () => undefined,
  };
  return { socket, handlers };
}

function pendingSteps(gameId: string): any[] {
  return ((ResolutionQueueManager.getQueue(gameId)?.steps || []) as any[])
    .filter((step) => !(step.completed === true || step.resolved === true || String(step.status || '') === 'completed'));
}

function optionIds(step: any): string[] {
  const raw = [...(step.options || []), ...(step.validTargets || []), ...(step.validChoices || [])];
  return raw.map((entry: any) => String(entry?.id ?? entry?.value ?? entry ?? ''));
}

function permanent(id: string, name: string, typeLine: string, controller: string, power: number, toughness: number, extra: Record<string, unknown> = {}) {
  return {
    id,
    name,
    type_line: typeLine,
    zone: 'battlefield',
    controller,
    owner: controller,
    tapped: false,
    power,
    toughness,
    ...extra,
    card: { id, name, type_line: typeLine, power: String(power), toughness: String(toughness), ...((extra as any).card || {}) },
  };
}

async function resetGame(gameId: string) {
  ResolutionQueueManager.removeQueue(gameId);
  GameManager.deleteGame(gameId);
  games.delete(gameId as GameKey);
  try {
    truncateEventsForUndo(gameId, 0);
  } catch {
    // fresh game
  }
  await deleteGame(gameId);
}

async function setupNihiloor(gameId: string) {
  await resetGame(gameId);
  createGameIfNotExists(gameId, 'commander', 40, undefined, 'p1');
  const g: any = ensureGame(gameId);
  g.gameId = gameId;
  games.set(gameId as GameKey, g);
  g.state.players = [
    { id: 'p1', name: 'P1', life: 40, library: [], hand: [], graveyard: [], seat: 0 },
    { id: 'p2', name: 'P2', life: 40, library: [], hand: [], graveyard: [], seat: 1 },
  ];
  g.state.life = { p1: 40, p2: 40 };
  g.state.battlefield = [
    permanent('nihiloor', 'Nihiloor', 'Legendary Creature — Horror', 'p1', 4, 6, { card: { oracle_text: NIHILOOR_TEXT } }),
    permanent('p1_bear', 'Grizzly Bears', 'Creature — Bear', 'p1', 2, 2),
    permanent('p2_giant', 'Hill Giant', 'Creature — Giant', 'p2', 3, 3),
    permanent('p2_memnite', 'Memnite', 'Artifact Creature — Construct', 'p2', 1, 1),
  ];
  g.state.zones = {
    p1: { hand: [], handCount: 0, library: [], libraryCount: 0, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
    p2: { hand: [], handCount: 0, library: [], libraryCount: 0, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
  };
  g.state.turnPlayer = 'p1';
  g.state.priority = 'p1';
  g.state.activePlayer = 'p1';
  g.state.phase = 'precombatMain';
  g.state.step = 'MAIN1';
  g.state.oracleAutomationGaps = [];
  // Real ETB stack item: effect text only, no targets yet (p286b/c: the
  // reflexive target is not a target of the ETB itself).
  g.state.stack = [{
    id: 'st_nihiloor_etb',
    type: 'triggered_ability',
    controller: 'p1',
    source: 'nihiloor',
    sourceId: 'nihiloor',
    permanentId: 'nihiloor',
    sourceName: 'Nihiloor',
    name: 'Nihiloor',
    triggerType: 'etb',
    effect: NIHILOOR_EFFECT,
    description: NIHILOOR_EFFECT,
    targets: [],
  }];
  return g;
}

function perm(g: any, id: string): any {
  return (g.state.battlefield || []).find((entry: any) => String(entry?.id || '') === id);
}

describe.each([
  ['legacy', '0'],
  ['IR primary', '1'],
] as const)('reflexive "When you do, ... target ..." follow-up (live, %s)', (_mode, primary) => {
  beforeAll(async () => {
    await initDb();
    initializePriorityResolutionHandler(io);
  });
  beforeEach(() => {
    process.env.ORACLE_IR_SPELL_PRIMARY = primary;
    process.env.ORACLE_IR_TRIGGER_PRIMARY = primary;
  });

  it('Nihiloor: tap a creature, then target an opponent creature with power <= the tapped power and gain control of it', async () => {
    const gameId = `test_reflexive_nihiloor_${primary}`;
    const g = await setupNihiloor(gameId);
    const { socket, handlers } = createSocket('p1', gameId);
    registerResolutionHandlers(io, socket as any);
    resolveTopOfStack(g);

    const seen: string[] = [];
    let targetValid: string[] | null = null;
    for (let guard = 0; guard < 8; guard += 1) {
      if ((g.state.stack || []).length > 0 && pendingSteps(gameId).length === 0) resolveTopOfStack(g);
      const step = pendingSteps(gameId)[0];
      if (!step) break;
      const type = String(step.type || '');
      seen.push(type);
      const ids = optionIds(step);
      let selections: string[];
      if (type === 'target_selection') {
        targetValid = ids;
        selections = ['p2_memnite'];
      } else if (ids.includes('p1_bear')) {
        selections = ['p1_bear'];
      } else if (ids.includes('yes')) {
        selections = ['yes'];
      } else {
        throw new Error(`unexpected prompt ${type} options=${JSON.stringify(ids)}`);
      }
      await handlers.submitResolutionResponse({ gameId, stepId: String(step.id), playerId: String(step.playerId || 'p1'), selections, cancelled: false });
    }

    const debug = `prompts=${JSON.stringify(seen)} gaps=${JSON.stringify(g.state.oracleAutomationGaps || [])}`;
    expect(perm(g, 'p1_bear')?.tapped, debug).toBe(true);
    expect(targetValid, `expected a reflexive target_selection; ${debug}`).not.toBeNull();
    expect(targetValid).toContain('p2_memnite');
    // Hill Giant's power (3) is greater than the tapped Grizzly Bears' power (2).
    expect(targetValid).not.toContain('p2_giant');
    expect(targetValid).not.toContain('p1_bear');
    expect(perm(g, 'p2_memnite')?.controller, debug).toBe('p1');
    expect(perm(g, 'p2_giant')?.controller).toBe('p2');
    expect(g.state.oracleAutomationGaps || []).toEqual([]);
    await resetGame(gameId);
  });

  it('Nihiloor: tapping no creature means the reflexive ability never triggers (no target prompt, no control change)', async () => {
    const gameId = `test_reflexive_nihiloor_none_${primary}`;
    const g = await setupNihiloor(gameId);
    const { socket, handlers } = createSocket('p1', gameId);
    registerResolutionHandlers(io, socket as any);
    resolveTopOfStack(g);

    const seen: string[] = [];
    for (let guard = 0; guard < 8; guard += 1) {
      if ((g.state.stack || []).length > 0 && pendingSteps(gameId).length === 0) resolveTopOfStack(g);
      const step = pendingSteps(gameId)[0];
      if (!step) break;
      const type = String(step.type || '');
      seen.push(type);
      expect(type, `no reflexive target prompt after declining; prompts=${JSON.stringify(seen)}`).not.toBe('target_selection');
      const ids = optionIds(step);
      const selections = ids.includes('no') ? ['no'] : [];
      await handlers.submitResolutionResponse({ gameId, stepId: String(step.id), playerId: String(step.playerId || 'p1'), selections, cancelled: false });
    }
    expect(perm(g, 'p1_bear')?.tapped).toBe(false);
    expect(perm(g, 'p2_memnite')?.controller).toBe('p2');
    expect(perm(g, 'p2_giant')?.controller).toBe('p2');
    await resetGame(gameId);
  });
});
