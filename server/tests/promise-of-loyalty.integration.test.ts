import { afterEach, describe, expect, it } from 'vitest';

import type { PlayerID } from '../../shared/src/index.js';
import { parseOracleTextToIR } from '../../rules-engine/src/oracleIRParser.js';
import { createInitialGameState } from '../src/state/gameState.js';
import { tryResolveSpellViaOracleIR } from '../src/state/modules/oracleIrSpellExecution.js';
import { collectAttackYouProhibitionForAttacker } from '../src/state/modules/staticEffectSpecAttackYouTax.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';
import { handleChooseThenSacrificeRestTargetSelection } from '../src/socket/resolution-handlers/chooseThenSacrificeRestTargetSelection.js';

/** Oracle (Promise of Loyalty). */
const ORACLE =
  "Each player puts a vow counter on a creature they control and sacrifices the rest. Each of those creatures can't attack you or planeswalkers you control for as long as it has a vow counter on it.";

const p1 = 'p1' as PlayerID;
const p2 = 'p2' as PlayerID;

function creature(id: string, controller: string, name: string) {
  return {
    id,
    controller,
    owner: controller,
    card: { id: `${id}-card`, name, type_line: 'Creature — Bear', oracle_text: '' },
  };
}

describe('Promise of Loyalty (#123)', () => {
  const previousPrimary = process.env.ORACLE_IR_SPELL_PRIMARY;

  afterEach(() => {
    if (previousPrimary === undefined) delete process.env.ORACLE_IR_SPELL_PRIMARY;
    else process.env.ORACLE_IR_SPELL_PRIMARY = previousPrimary;
  });

  it('parses as choose-then-sacrifice-rest with vow counters', () => {
    const ir = parseOracleTextToIR(ORACLE, 'Promise of Loyalty');
    const steps = ir.abilities.flatMap((a) => a.steps || []);
    expect(steps.map((s: any) => s.kind)).toEqual(['each_player_choose_then_sacrifice_rest']);
    expect((steps[0] as any).putCounterOnKept).toBe('vow');
    expect((steps[0] as any).keepCount).toBe(1);
  });

  it('puts vow counters, sacrifices the rest, and blocks attacking the caster', async () => {
    process.env.ORACLE_IR_SPELL_PRIMARY = '1';
    const gameId = 'promise_of_loyalty_live';
    const game = createInitialGameState(gameId);
    game.applyEvent!({ type: 'join', playerId: p1, name: 'P1' } as any);
    game.applyEvent!({ type: 'join', playerId: p2, name: 'P2' } as any);
    const ctx = game as any;
    ctx.gameId = gameId;
    ctx.state.turnPlayer = p1;
    ctx.state.priority = p1;
    ctx.state._suppressBroadcastCount = 1;
    ResolutionQueueManager.removeQueue(gameId);

    ctx.state.battlefield = [
      creature('a1', p1, 'Bear A'),
      creature('a2', p1, 'Bear B'),
      creature('b1', p2, 'Bear C'),
      creature('b2', p2, 'Bear D'),
    ];

    const outcome = tryResolveSpellViaOracleIR(ctx, {
      controller: p1,
      spellName: 'Promise of Loyalty',
      oracleText: ORACLE,
      sourceId: 'promise_1',
      targets: [],
    } as any);
    expect(outcome.handled).toBe(true);

    const choiceSteps = [
      ...ResolutionQueueManager.getStepsForPlayer(gameId, p1),
      ...ResolutionQueueManager.getStepsForPlayer(gameId, p2),
    ].filter((s: any) => s.chooseThenSacrificeRestChoice === true);
    expect(choiceSteps.length).toBe(2);

    const io = { to: () => ({ emit: () => undefined }), emit: () => undefined } as any;
    for (const step of choiceSteps) {
      const playerId = String(step.playerId);
      const keepId = playerId === p1 ? 'a1' : 'b1';
      await handleChooseThenSacrificeRestTargetSelection(io, game, gameId, step, {
        stepId: String(step.id),
        playerId,
        selections: [keepId],
        cancelled: false,
        timestamp: Date.now(),
      } as any);
    }

    const remaining = (ctx.state.battlefield || []).map((p: any) => p.id).sort();
    expect(remaining).toEqual(['a1', 'b1']);
    expect(ctx.state.battlefield.find((p: any) => p.id === 'a1')?.counters?.vow).toBe(1);
    expect(ctx.state.battlefield.find((p: any) => p.id === 'b1')?.counters?.vow).toBe(1);
    expect(ctx.state.battlefield.find((p: any) => p.id === 'b1')?.vowPromisedTo).toBe(p1);

    const attacker = ctx.state.battlefield.find((p: any) => p.id === 'b1');
    expect(collectAttackYouProhibitionForAttacker(ctx.state, p1, attacker)).toBe('a vow counter');
  });
});
