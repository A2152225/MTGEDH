import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import type { PlayerID } from '../../shared/src/index.js';
import { GamePhase } from '../../shared/src/index.js';
import { closeSweepTable, initOutcomeSweepHarness, installSweepConsoleCapture, openSweepTable, pendingSweepSteps, sweepTick } from '../scripts/outcome-sweep/sweepHarness.js';
import { answerSweepStep } from '../scripts/outcome-sweep/sweepResponder.js';
import { createInitialGameState } from '../src/state/gameState.js';
import { executeTriggerEffect } from '../src/state/modules/stackExecuteTriggerEffectUtils.js';
import { ResolutionQueueManager, ResolutionStepType } from '../src/state/resolution/index.js';

// Blight with two eligible creatures is a real choice on every resolution route. With exactly one
// eligible creature the counters go on it directly, unless the blight itself is optional.
const ENV_KEYS = ['ORACLE_IR_SPELL_PRIMARY', 'ORACLE_IR_TRIGGER_PRIMARY'] as const;
const savedEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
const games: string[] = [];
const tables: string[] = [];
let index = 0;

beforeAll(async () => {
  process.env.SQLITE_FILE = ':memory:';
  installSweepConsoleCapture(false);
  await initOutcomeSweepHarness();
});

afterEach(() => {
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
  while (games.length) ResolutionQueueManager.removeQueue(games.pop()!);
  while (tables.length) closeSweepTable(tables.pop()!);
});

const p1 = 'p1' as PlayerID;
const p2 = 'p2' as PlayerID;

function newGame() {
  const gameId = 'blight_choice_routes_' + (++index);
  games.push(gameId);
  const g: any = createInitialGameState(gameId);
  for (const pid of [p1, p2]) {
    g.applyEvent({ type: 'join', playerId: pid, name: pid });
    g.state.zones = g.state.zones || {};
    g.state.zones[pid] = g.state.zones[pid] || { hand: [], handCount: 0, library: [], libraryCount: 0, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 };
  }
  g.gameId = gameId;
  ResolutionQueueManager.removeQueue(gameId);
  return { g, gameId };
}

function addCreatures(g: any, pid: PlayerID) {
  g.createToken(pid, 'First Creature', 1, 3, 3);
  g.createToken(pid, 'Second Creature', 1, 3, 3);
}

function castAndResolve(g: any, oracle: string, targets: string[], chooser: PlayerID) {
  g.importDeckResolved(p1, [{ id: 'blight_route_card', name: 'Test Blight Route', type_line: 'Sorcery', oracle_text: oracle, mana_cost: '{1}{B}' }]);
  g.drawCards(p1, 1);
  addCreatures(g, chooser);
  g.state.phase = GamePhase.PRECOMBAT_MAIN;
  g.state.turnPlayer = p1;
  g.state.priority = p1;
  g.applyEvent({ type: 'castSpell', playerId: p1, cardId: 'blight_route_card', targets });
  expect(g.state.stack?.length || 0).toBe(1);
  g.resolveTopOfStack();
}

function expectBlightPrompt(g: any, gameId: string, chooser: PlayerID, n: number) {
  const steps = (ResolutionQueueManager.getQueue(gameId).steps as any[]).filter((step) => step?.keywordBlight === true);
  expect(steps).toHaveLength(1);
  expect(steps[0].type).toBe(ResolutionStepType.TARGET_SELECTION);
  expect(steps[0].playerId).toBe(chooser);
  expect(steps[0].keywordBlightController).toBe(chooser);
  expect(steps[0].keywordBlightN).toBe(n);
  expect(steps[0].validTargets).toHaveLength(2);
  expect(g.state.battlefield.some((perm: any) => perm.counters?.['-1/-1'])).toBe(false);
}

// Live optional blight is covered on the production (IR primary) path.
async function playLive(oracle: string, answer: 'yes' | 'no') {
  for (const key of ENV_KEYS) process.env[key] = '1';
  const gameId = 'blight_choice_live_' + (++index);
  tables.push(gameId);
  const card = { name: 'Test Optional Blight', mana_cost: '{B}', cmc: 1, type_line: 'Sorcery', oracle_text: oracle, colors: ['B'], color_identity: ['B'], keywords: [], layout: 'normal', set: 'tst' };
  const t: any = openSweepTable(gameId, card, { placeOnBattlefield: false });
  const s = t.game.state;
  s.stack = [];
  s.battlefield = s.battlefield.filter((perm: any) => !/Creature/.test(perm.card?.type_line || ''));
  s.battlefield.push({
    id: 'solo', controller: 'p1', owner: 'p1', tapped: false, counters: {}, summoningSickness: false, basePower: 3, baseToughness: 3,
    card: { id: 'solo_card', name: 'Solo Creature', mana_cost: '{2}', cmc: 2, type_line: 'Creature', oracle_text: '', power: '3', toughness: '3', colors: [], color_identity: [], keywords: [], zone: 'battlefield' },
  });
  const lifeBefore = Number(s.life.p1);
  const asked: string[] = [];
  await t.handlers.p1.requestCastSpell({ gameId, cardId: 'sweep_source' });
  for (let i = 0; i < 40; i++) {
    await sweepTick();
    const step: any = pendingSweepSteps(gameId)[0];
    if (step) {
      if (step.type === ResolutionStepType.OPTION_CHOICE) {
        asked.push(String(step.description));
        await t.handlers.p1.submitResolutionResponse({ gameId, stepId: String(step.id), selections: [answer], cancelled: false });
      } else {
        if (step.keywordBlight) asked.push('blight target');
        await answerSweepStep(t, step, 1);
      }
      continue;
    }
    const state = t.game.state;
    if (!(state.stack || []).length) break;
    await (t.handlers[String(state.priority || 'p1')] || t.handlers.p1).passPriority({ gameId });
  }
  const state = t.game.state;
  const solo = state.battlefield.find((perm: any) => perm.id === 'solo');
  return { asked, counters: Number(solo?.counters?.['-1/-1'] || 0), gained: Number(state.life.p1) - lifeBefore };
}

describe('blight creature choice across resolution routes', () => {
  for (const primary of ['1', '0']) {
    it.each([
      ['Each opponent blights 1.', p2, 1, []],
      ['Blight 2.', p1, 2, []],
      ['Target opponent blights 2.', p2, 2, [p2]],
    ] as [string, PlayerID, number, string[]][])('"' + '%s" asks which of two creatures (ORACLE_IR_SPELL_PRIMARY=' + primary + ')', (oracle, chooser, n, targets) => {
      process.env.ORACLE_IR_SPELL_PRIMARY = primary;
      const { g, gameId } = newGame();
      castAndResolve(g, oracle, targets, chooser);
      expectBlightPrompt(g, gameId, chooser, n);
    });

    it('a trigger asks which of two creatures (ORACLE_IR_TRIGGER_PRIMARY=' + primary + ')', () => {
      process.env.ORACLE_IR_TRIGGER_PRIMARY = primary;
      const { g, gameId } = newGame();
      addCreatures(g, p2);
      executeTriggerEffect(g, p1, 'Test Blight Route', 'Each opponent blights 1.', { id: 'blight-route-trigger', source: 'blight-1' } as any);
      expectBlightPrompt(g, gameId, p2, 1);
    });
  }

  it('optional blight with one creature still asks, and declining does nothing', async () => {
    const result = await playLive('You may blight 1. If you do, you gain 5 life.', 'no');
    expect(result.asked).toHaveLength(1);
    expect(result.counters).toBe(0);
    expect(result.gained).toBe(0);
  });

  it('optional blight with one creature applies the counter and the follow-up once accepted', async () => {
    const result = await playLive('You may blight 1. If you do, you gain 5 life.', 'yes');
    expect(result.asked).toHaveLength(1);
    expect(result.counters).toBe(1);
    expect(result.gained).toBe(5);
  });
});
