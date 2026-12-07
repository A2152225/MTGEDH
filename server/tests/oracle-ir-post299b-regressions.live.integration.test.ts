import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createGameIfNotExists, deleteGame, initDb, truncateEventsForUndo } from '../src/db/index.js';
import { initializePriorityResolutionHandler, registerResolutionHandlers } from '../src/socket/resolution.js';
import { games } from '../src/socket/socket.js';
import { ensureGame } from '../src/socket/util.js';
import '../src/state/modules/priority.js';
import { resolveTopOfStack } from '../src/state/modules/stackResolveTopOfStackUtils.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';
import { resolveCastSpellParsedTargeting } from '../src/socket/game-actions-handlers/gameActionsCastSpellParsedTargeting.js';
import { buildSpellTargetListFromRequirements } from '../src/socket/game-actions-handlers/gameActionsSpellTargetSelection.js';
import GameManager from '../src/GameManager.js';

// Regressions found by full_1206_post299b vs full_1130b. Oracle text quoted
// from oracle-cards (Scryfall), 2026-12-06.
const GHASTLY_DEMISE_TEXT =
  'Destroy target nonblack creature if its toughness is less than or equal to the number of cards in your graveyard.';
const FINALE_OF_ETERNITY_TEXT =
  'Destroy up to three target creatures with toughness X or less. If X is 10 or more, return all creature cards from your graveyard to the battlefield.';
const MOGG_ASSASSIN_EFFECT =
  'You choose target creature an opponent controls, and that opponent chooses target creature. Flip a coin. If you win the flip, destroy the creature you chose. If you lose the flip, destroy the creature your opponent chose.';
const SCRAPSHOOTER_TEXT =
  'Gift a card (You may promise an opponent a gift as you cast this spell. If you do, when it enters, they draw a card.)\nReach\nWhen this creature enters, if the gift was promised, destroy target artifact or enchantment an opponent controls.';
// Real ETB trigger stack items carry only the effect text (the "When this
// creature enters," trigger condition is stripped when the trigger is put on
// the stack), as in the official sweep's resolveTopOfStack log.
const SCRAPSHOOTER_TRIGGER =
  'if the gift was promised, destroy target artifact or enchantment an opponent controls.';

type GameKey = Parameters<typeof games.delete>[0];
const io: any = { to: () => ({ emit: () => {} }), emit: () => {}, sockets: { sockets: new Map() } };

function permanent(id: string, name: string, typeLine: string, controller: string, extra: Record<string, unknown> = {}) {
  const { card: cardExtra, ...rest } = extra as any;
  return {
    id,
    name,
    type_line: typeLine,
    zone: 'battlefield',
    controller,
    owner: controller,
    ...rest,
    card: { id, name, type_line: typeLine, ...(cardExtra || {}) },
  };
}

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
  return (ResolutionQueueManager.getQueue(gameId)?.steps || []) as any[];
}

async function answerTargetSelection(
  gameId: string,
  handlers: Record<string, (...args: any[]) => any>,
  targetIds: string[],
): Promise<boolean> {
  const step = pendingSteps(gameId).find((entry) => {
    if (String(entry?.type || '') !== 'target_selection') return false;
    return !(entry.completed === true || entry.resolved === true || String(entry.status || '') === 'completed');
  });
  if (!step) return false;
  const fn = handlers.submitResolutionResponse;
  if (!fn) throw new Error('missing submitResolutionResponse');
  await fn({ gameId, stepId: String(step.id), playerId: 'p1', selections: targetIds, cancelled: false });
  return true;
}

function gyCard(id: string, name: string, typeLine: string) {
  return { id, name, type_line: typeLine, zone: 'graveyard' };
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

async function setup(gameId: string, battlefield: any[], p1Graveyard: any[], stack: any[]) {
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
  g.state.battlefield = battlefield;
  g.state.zones = {
    p1: { hand: [], handCount: 0, library: [], libraryCount: 0, graveyard: p1Graveyard, graveyardCount: p1Graveyard.length, exile: [], exileCount: 0 },
    p2: { hand: [], handCount: 0, library: [], libraryCount: 0, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
  };
  g.state.turnPlayer = 'p1';
  g.state.priority = 'p1';
  g.state.activePlayer = 'p1';
  g.state.phase = 'precombatMain';
  g.state.step = 'MAIN1';
  g.state.oracleAutomationGaps = [];
  g.state.stack = stack;
  return g;
}

function onBattlefield(g: any, id: string): boolean {
  return (g.state.battlefield || []).some((entry: any) => String(entry?.id || '') === id);
}

function gaps(g: any): string {
  return JSON.stringify(g.state.oracleAutomationGaps || []);
}

function threeGraveyardCards() {
  return [
    gyCard('p1_gy_0', 'Grizzly Bears', 'Creature — Bear'),
    gyCard('p1_gy_1', 'Lightning Bolt', 'Instant'),
    gyCard('p1_gy_2', 'Forest', 'Basic Land — Forest'),
  ];
}

describe('graveyard-count / graveyard-return riders are not graveyard-card targets', () => {
  beforeAll(async () => {
    await initDb();
  });

  it('Ghastly Demise targets a nonblack creature on the battlefield, not cards in your graveyard', async () => {
    const targeting = resolveCastSpellParsedTargeting({ cardName: 'Ghastly Demise', oracleText: GHASTLY_DEMISE_TEXT });
    const types = (targeting.targetReqs?.targetTypes || []).map(String);
    expect(types.some((type) => type.startsWith('graveyard')), JSON.stringify(targeting.targetReqs)).toBe(false);

    const gameId = 'test_post299b_ghastly_targets';
    const g = await setup(gameId, [
      permanent('bf_giant', 'Hill Giant', 'Creature — Giant', 'p2', { power: 3, toughness: 3, card: { power: '3', toughness: '3' } }),
    ], threeGraveyardCards(), []);
    const ids = buildSpellTargetListFromRequirements(g, 'p1' as any, targeting.targetReqs).map((target: any) => String(target.id));
    expect(ids).toContain('bf_giant');
    expect(ids.some((id) => id.startsWith('p1_gy_'))).toBe(false);
    await resetGame(gameId);
  });

  it('Finale of Eternity targets up to three battlefield creatures, not creature cards in your graveyard', async () => {
    const targeting = resolveCastSpellParsedTargeting({ cardName: 'Finale of Eternity', oracleText: FINALE_OF_ETERNITY_TEXT });
    const types = (targeting.targetReqs?.targetTypes || []).map(String);
    expect(types.some((type) => type.startsWith('graveyard')), JSON.stringify(targeting.targetReqs)).toBe(false);
    expect(targeting.targetReqs).toMatchObject({ needsTargets: true, minTargets: 0, maxTargets: 3 });

    const gameId = 'test_post299b_finale_targets';
    const g = await setup(gameId, [
      permanent('bf_bear', 'Grizzly Bears', 'Creature — Bear', 'p2', { power: 2, toughness: 2, card: { power: '2', toughness: '2' } }),
    ], threeGraveyardCards(), []);
    const ids = buildSpellTargetListFromRequirements(g, 'p1' as any, targeting.targetReqs).map((target: any) => String(target.id));
    expect(ids).toContain('bf_bear');
    expect(ids.some((id) => id.startsWith('p1_gy_'))).toBe(false);
    await resetGame(gameId);
  });
});

describe.each([
  ['legacy', '0'],
  ['IR primary', '1'],
] as const)('post-p299b regressions (live, %s)', (_mode, primary) => {
  beforeAll(async () => {
    await initDb();
    initializePriorityResolutionHandler(io);
  });
  beforeEach(() => {
    process.env.ORACLE_IR_SPELL_PRIMARY = primary;
    process.env.ORACLE_IR_TRIGGER_PRIMARY = primary;
  });

  it('Ghastly Demise destroys the targeted creature when its toughness <= cards in your graveyard', async () => {
    const gameId = `test_post299b_ghastly_${primary}`;
    const g = await setup(gameId, [
      permanent('bf_giant', 'Hill Giant', 'Creature — Giant', 'p2', { power: 3, toughness: 3, card: { power: '3', toughness: '3' } }),
    ], threeGraveyardCards(), [{
      id: 'st_ghastly',
      type: 'spell',
      controller: 'p1',
      card: { id: 'ghastly', name: 'Ghastly Demise', type_line: 'Instant', mana_cost: '{B}', cmc: 1, oracle_text: GHASTLY_DEMISE_TEXT },
      targets: ['bf_giant'],
    }]);
    resolveTopOfStack(g);
    expect(onBattlefield(g, 'bf_giant'), `gaps=${gaps(g)}`).toBe(false);
    expect(g.state.oracleAutomationGaps || []).toEqual([]);
    await resetGame(gameId);
  });

  it('Ghastly Demise does not destroy a creature with toughness greater than your graveyard size', async () => {
    const gameId = `test_post299b_ghastly_big_${primary}`;
    const g = await setup(gameId, [
      permanent('bf_wurm', 'Craw Wurm', 'Creature — Wurm', 'p2', { power: 6, toughness: 4, card: { power: '6', toughness: '4' } }),
    ], threeGraveyardCards(), [{
      id: 'st_ghastly',
      type: 'spell',
      controller: 'p1',
      card: { id: 'ghastly', name: 'Ghastly Demise', type_line: 'Instant', mana_cost: '{B}', cmc: 1, oracle_text: GHASTLY_DEMISE_TEXT },
      targets: ['bf_wurm'],
    }]);
    resolveTopOfStack(g);
    expect(onBattlefield(g, 'bf_wurm'), `gaps=${gaps(g)}`).toBe(true);
    await resetGame(gameId);
  });

  it('Mogg Assassin destroys the creature you chose (an opponent creature) or the one your opponent chose', async () => {
    const gameId = `test_post299b_mogg_${primary}`;
    const g = await setup(gameId, [
      permanent('mogg', 'Mogg Assassin', 'Creature — Goblin Assassin', 'p1', { power: 1, toughness: 1, card: { power: '1', toughness: '1' } }),
      permanent('p2_giant', 'Hill Giant', 'Creature — Giant', 'p2', { power: 3, toughness: 3, card: { power: '3', toughness: '3' } }),
      permanent('p1_bear', 'Grizzly Bears', 'Creature — Bear', 'p1', { power: 2, toughness: 2, card: { power: '2', toughness: '2' } }),
    ], [], [{
      id: 'st_mogg',
      type: 'ability',
      controller: 'p1',
      source: 'mogg',
      sourceName: 'Mogg Assassin',
      description: MOGG_ASSASSIN_EFFECT,
      activatedAbilityText: `{T}: ${MOGG_ASSASSIN_EFFECT}`,
      targets: ['p2_giant', 'p1_bear'],
    }]);
    resolveTopOfStack(g);
    const giantGone = !onBattlefield(g, 'p2_giant');
    const bearGone = !onBattlefield(g, 'p1_bear');
    // Exactly one of the two chosen creatures is destroyed by the coin flip.
    expect(giantGone !== bearGone, `giantGone=${giantGone} bearGone=${bearGone} gaps=${gaps(g)}`).toBe(true);
    expect(onBattlefield(g, 'mogg')).toBe(true);
    expect((g.state.oracleAutomationGaps || []).filter((gap: any) => String(gap?.stepKind || '') === 'destroy')).toEqual([]);
    await resetGame(gameId);
  });

  for (const promised of [true, false]) {
    it(`Scrapshooter ETB ${promised ? 'destroys' : 'does not destroy'} the target when the gift ${promised ? 'was' : "wasn't"} promised`, async () => {
      const gameId = `test_post299b_scrapshooter_${promised ? 'gift' : 'nogift'}_${primary}`;
      const g = await setup(gameId, [
        permanent('scrap', 'Scrapshooter', 'Creature — Raccoon Archer', 'p1', {
          power: 4,
          toughness: 4,
          ...(promised ? { giftPromised: true } : {}),
          card: { power: '4', toughness: '4', oracle_text: SCRAPSHOOTER_TEXT, ...(promised ? { giftPromised: true } : {}) },
        }),
        permanent('p2_relic', 'Sol Ring', 'Artifact', 'p2'),
      ], [], [{
        id: 'st_scrap_etb',
        type: 'triggered_ability',
        controller: 'p1',
        source: 'scrap',
        sourceId: 'scrap',
        permanentId: 'scrap',
        sourceName: 'Scrapshooter',
        name: 'Scrapshooter',
        triggerType: 'etb',
        effect: SCRAPSHOOTER_TRIGGER,
        description: SCRAPSHOOTER_TRIGGER,
        requiresTarget: true,
        targets: [],
      }]);
      // Same flow as a real ETB: the target is chosen through the queued
      // target_selection step, not pre-stamped on the stack item.
      const { socket, handlers } = createSocket('p1', gameId);
      registerResolutionHandlers(io, socket as any);
      resolveTopOfStack(g);
      const answered = await answerTargetSelection(gameId, handlers, ['p2_relic']);
      if (promised) {
        expect(answered, `expected target_selection; steps=${JSON.stringify(pendingSteps(gameId).map((s: any) => s.type))}`).toBe(true);
      }
      expect(pendingSteps(gameId).filter((s: any) => s.type === 'target_selection' && !s.completed), 'no unanswered target prompt left').toEqual([]);
      expect(onBattlefield(g, 'p2_relic'), `gaps=${gaps(g)}`).toBe(!promised);
      expect((g.state.oracleAutomationGaps || []).filter((gap: any) => String(gap?.stepKind || '') === 'conditional')).toEqual([]);
      await resetGame(gameId);
    });
  }
});
