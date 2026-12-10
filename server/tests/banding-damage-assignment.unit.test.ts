/**
 * Banding divides the other creature's combat damage. The controller of the
 * creature with banding chooses, once there is more than one legal recipient.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';
import {
  bandingOutgoingDamage,
  bandingShareForBlocker,
  maybeQueueBandingDamageAssignments,
  storeBandingDamageShares,
} from '../src/state/modules/turn-handlers/combatBandingDamageAssignment.js';

const gameId = 'banding-damage-assignment';

function creature(id: string, controller: string, oracle = '', extra: Record<string, unknown> = {}) {
  return {
    id,
    controller,
    card: { name: id, type_line: 'Creature', oracle_text: oracle },
    ...extra,
  };
}

afterEach(() => {
  ResolutionQueueManager.removeQueue(gameId);
});

describe('banding combat damage division', () => {
  it('asks the banding blocker to divide the attacker among multiple blockers', () => {
    const attacker = creature('atk', 'p1', '', { blockedBy: ['b1', 'b2'], attacking: 'p2' });
    const banding = creature('b1', 'p2', 'Banding');
    const other = creature('b2', 'p2');
    const ctx = { gameId, state: { battlefield: [attacker, banding, other] }, isReplaying: false };
    expect(maybeQueueBandingDamageAssignments(ctx as any, [attacker], ctx.state.battlefield)).toBe(true);
    const step = ResolutionQueueManager.getQueue(gameId).steps[0] as any;
    expect(step.playerId).toBe('p2');
    expect(step.specialCombatDamageMode).toBe('banding-blockers');
    expect(step.blockerIds).toEqual(['b1', 'b2']);
    storeBandingDamageShares(attacker, 'banding-blockers', [
      { target: 'b1', amount: 1 },
      { target: 'b2', amount: 4 },
    ]);
    expect(bandingShareForBlocker(attacker, 'b1')).toBe(1);
    expect(bandingShareForBlocker(attacker, 'b2')).toBe(4);
  });

  it('asks the banding attacker to divide a blocker that is blocking several creatures', () => {
    const lead = creature('a1', 'p1', 'Banding', { blockedBy: ['blk'] });
    const partner = creature('a2', 'p1', '', { blockedBy: ['blk'] });
    const blocker = creature('blk', 'p2', '', { blocking: ['a1', 'a2'] });
    const ctx = { gameId, state: { battlefield: [lead, partner, blocker] }, isReplaying: false };
    expect(maybeQueueBandingDamageAssignments(ctx as any, [lead, partner], ctx.state.battlefield)).toBe(true);
    const step = ResolutionQueueManager.getQueue(gameId).steps[0] as any;
    expect(step.playerId).toBe('p1');
    expect(step.specialCombatDamageMode).toBe('banding-blocked');
    expect(step.attackerId).toBe('blk');
    storeBandingDamageShares(blocker, 'banding-blocked', [
      { target: 'a1', amount: 2 },
      { target: 'a2', amount: 0 },
    ]);
    expect(bandingOutgoingDamage(blocker, 'a1')).toBe(2);
    expect(bandingOutgoingDamage(blocker, 'a2')).toBe(0);
  });

  it('leaves a single recipient on the automatic assignment', () => {
    const attacker = creature('atk', 'p1', 'Banding', { blockedBy: ['b1'], attacking: 'p2' });
    const blocker = creature('b1', 'p2', '', { blocking: ['atk'] });
    const ctx = { gameId, state: { battlefield: [attacker, blocker] }, isReplaying: false };
    expect(maybeQueueBandingDamageAssignments(ctx as any, [attacker], ctx.state.battlefield)).toBe(false);
  });
});
