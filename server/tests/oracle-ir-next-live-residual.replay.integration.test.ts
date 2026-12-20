import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { initDb, createGameIfNotExists, deleteGame, getEvents } from '../src/db/index.js';
import { createInitialGameState } from '../src/state/index.js';
import { ensureGame } from '../src/socket/util.js';
import { applyOracleIRStepsOnServer } from '../src/state/modules/oracleIrServerZoneSync.js';
import { parseOracleTextToIR } from '../../rules-engine/src/oracleIRParser.js';
import { applyDamagePreventionShieldsToPlayerDamage } from '../src/state/modules/preventionFollowUpQueue.js';
import '../src/state/modules/priority.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';
import { games } from '../src/socket/socket.js';

const usedGameIds = new Set<string>();

function setupLiveGame(gameId: string) {
  usedGameIds.add(gameId);
  createGameIfNotExists(gameId, 'commander', 40);
  const game = ensureGame(gameId)!;
  const state = game.state as any;
  state.players = [
    { id: 'p1', name: 'P1', spectator: false, life: 40, hand: [], library: [], graveyard: [], exile: [] },
    { id: 'p2', name: 'P2', spectator: false, life: 40, hand: [], library: [], graveyard: [], exile: [] },
  ];
  state.life = { p1: 40, p2: 40 };
  state.startingLife = 40;
  state.turnPlayer = 'p1';
  state.battlefield = [];
  state.stack = [];
  return game;
}

function flatten(steps: readonly any[]): any[] {
  const out: any[] = [];
  for (const step of steps || []) {
    out.push(step);
    if (Array.isArray(step.steps)) out.push(...flatten(step.steps));
  }
  return out;
}

describe('next live residual effects survive reload', () => {
  beforeAll(async () => {
    await initDb();
  });

  afterEach(async () => {
    for (const id of usedGameIds) {
      ResolutionQueueManager.removeQueue(id);
      games.delete(id as any);
      await deleteGame(id);
    }
    usedGameIds.clear();
  });

  it("saves Quarry Hauler counter add/remove", () => {
    process.env.ORACLE_IR_TRIGGER_PRIMARY = '1';
    const gameId = 'next_live_quarry_hauler_replay';
    const game = setupLiveGame(gameId);
    const state = game.state as any;
    state.battlefield = [{
      id: 'perm1',
      controller: 'p2',
      owner: 'p2',
      counters: { '+1/+1': 1 },
      card: { id: 'perm1c', name: 'Walking Ballista', type_line: 'Artifact Creature — Construct' },
    }];
    const fromIndex = getEvents(gameId).length;
    const steps = flatten(parseOracleTextToIR(
      'When this creature enters, for each kind of counter on target permanent, put another counter of that kind on it or remove one from it.',
      'Quarry Hauler',
    ).abilities.flatMap((ability) => ability.steps || [])).filter((step) => step.kind === 'targeted_player_action');
    applyOracleIRStepsOnServer(game as any, game.state as any, steps as any, {
      controllerId: 'p1',
      sourceName: 'Quarry Hauler',
      targetPermanentId: 'perm1',
      selectorContext: { chosenObjectIds: ['add:+1/+1'] },
    } as any, { allowOptional: false }, { controller: 'p1' as any });
    const live = ((game.state as any).battlefield || []).find((perm: any) => perm.id === 'perm1');
    expect(Number(live?.counters?.['+1/+1'] || 0)).toBe(2);
    const saved = getEvents(gameId).slice(fromIndex);
    expect(saved.some((event: any) => /counter/i.test(String(event.type || '')))).toBe(true);

    const replayGame = createInitialGameState(`${gameId}_replay`);
    const rs = replayGame.state as any;
    rs.players = [
      { id: 'p1', name: 'P1', spectator: false, life: 40 },
      { id: 'p2', name: 'P2', spectator: false, life: 40 },
    ];
    rs.battlefield = [{
      id: 'perm1',
      controller: 'p2',
      owner: 'p2',
      counters: { '+1/+1': 1 },
      card: { id: 'perm1c', name: 'Walking Ballista', type_line: 'Artifact Creature — Construct' },
    }];
    replayGame.replay!(saved.map((event: any) => ({ type: event.type, ...(event.payload || {}) })) as any);
    const replayed = (rs.battlefield || []).find((perm: any) => perm.id === 'perm1');
    expect(Number(replayed?.counters?.['+1/+1'] || 0)).toBe(2);
  });

  it('prevents 1 combat-or-spell damage to Guardian Seraph\'s controller', () => {
    const gameId = 'next_live_guardian_seraph_prevent';
    const game = setupLiveGame(gameId);
    const state = game.state as any;
    state.battlefield = [
      {
        id: 'seraph1',
        controller: 'p1',
        card: {
          name: 'Guardian Seraph',
          type_line: 'Creature — Angel',
          oracle_text: 'Flying\nIf a source an opponent controls would deal damage to you, prevent 1 of that damage.',
        },
      },
      {
        id: 'bear1',
        controller: 'p2',
        card: { name: 'Grizzly Bears', type_line: 'Creature — Bear', oracle_text: '' },
      },
    ];
    const remaining = applyDamagePreventionShieldsToPlayerDamage(game as any, state, 3, 'bear1', 'p1');
    expect(remaining).toBe(2);
  });
});
