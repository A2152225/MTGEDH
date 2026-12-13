import { describe, expect, it } from 'vitest';

import { createInitialGameState } from '../src/state/gameState.js';
import { ResolutionQueueManager, ResolutionStepType } from '../src/state/resolution/index.js';
import type { PlayerID } from '../../shared/src';

// Replay of 'unlessActionCostResolve' ("sacrifice it unless you <action cost>"): the persisted ids pay the
// cost (or the source is sacrificed) and the replayed pay-vs-sacrifice prompt is cleared.

const p1 = 'p1' as PlayerID;
const land = (id: string, name: string, typeLine: string) => ({
  id, controller: p1, owner: p1, tapped: false, counters: {},
  card: { id, name, type_line: typeLine, oracle_text: '' },
});

function setup(gameId: string) {
  const game = createInitialGameState(gameId);
  game.applyEvent({ type: 'join', playerId: p1, name: 'P1' } as any);
  (game.state as any).battlefield = [
    land('karoo_1', 'Karoo Land', 'Land'),
    land('pl1', 'Plains', 'Basic Land \u2014 Plains'),
  ];
  (game.state as any).zones = {
    [p1]: {
      hand: [{ id: 'h1', name: 'Hand A', type_line: 'Instant' }, { id: 'h2', name: 'Hand B', type_line: 'Sorcery' }],
      handCount: 2, libraryCount: 0, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0,
    },
  };
  ResolutionQueueManager.removeQueue(gameId);
  ResolutionQueueManager.addStep(gameId, {
    id: 'unless_step_1',
    type: ResolutionStepType.OPTION_CHOICE,
    playerId: p1,
    description: 'Karoo Land: sacrifice it unless you return an untapped plains you control to its owner\'s hand.',
    mandatory: true,
    permanentId: 'karoo_1',
    sourceId: 'karoo_1',
    options: [{ id: 'pay_cost', label: 'Return' }, { id: 'sacrifice', label: 'Sacrifice' }],
    unlessActionCostChoice: true,
  } as any);
  return game;
}

const returnPlains = { verb: 'return', count: 1, zone: 'battlefield', filter: 'plains', untapped: true, random: false, raw: "you return an untapped plains you control to its owner's hand" };
const discardOne = { verb: 'discard', count: 1, zone: 'hand', filter: 'card', untapped: false, random: true, raw: 'you discard a card at random' };
const stepCleared = (gameId: string) => !ResolutionQueueManager.getQueue(gameId).steps.some((s: any) => String(s?.id || '') === 'unless_step_1');

describe('sacrifice unless <action cost> replay', () => {
  it('replays a paid return cost and keeps the source', () => {
    const gameId = 't_unless_action_cost_replay_pay';
    const game = setup(gameId);
    game.applyEvent({ type: 'unlessActionCostResolve', playerId: p1, permanentId: 'karoo_1', resolvedStepId: 'unless_step_1', cost: returnPlains, paid: true, ids: ['pl1'] } as any);
    expect(((game.state as any).battlefield || []).map((p: any) => p.id)).toEqual(['karoo_1']);
    expect(((game.state as any).zones[p1].hand || []).map((c: any) => c.id)).toContain('pl1');
    expect(stepCleared(gameId)).toBe(true);
    ResolutionQueueManager.removeQueue(gameId);
  });

  it('replays a declined cost by sacrificing the source', () => {
    const gameId = 't_unless_action_cost_replay_decline';
    const game = setup(gameId);
    game.applyEvent({ type: 'unlessActionCostResolve', playerId: p1, permanentId: 'karoo_1', resolvedStepId: 'unless_step_1', cost: returnPlains, paid: false, ids: [] } as any);
    expect(((game.state as any).battlefield || []).map((p: any) => p.id)).toEqual(['pl1']);
    expect(((game.state as any).zones[p1].graveyard || []).map((c: any) => c.id)).toEqual(['karoo_1']);
    expect(stepCleared(gameId)).toBe(true);
    ResolutionQueueManager.removeQueue(gameId);
  });

  it('replays a random discard with the persisted card', () => {
    const gameId = 't_unless_action_cost_replay_discard';
    const game = setup(gameId);
    game.applyEvent({ type: 'unlessActionCostResolve', playerId: p1, permanentId: 'karoo_1', resolvedStepId: 'unless_step_1', cost: discardOne, paid: true, ids: ['h2'] } as any);
    expect(((game.state as any).zones[p1].hand || []).map((c: any) => c.id)).toEqual(['h1']);
    expect(((game.state as any).zones[p1].graveyard || []).map((c: any) => c.id)).toEqual(['h2']);
    expect(((game.state as any).battlefield || []).map((p: any) => p.id).sort()).toEqual(['karoo_1', 'pl1']);
    expect(stepCleared(gameId)).toBe(true);
    ResolutionQueueManager.removeQueue(gameId);
  });
});
