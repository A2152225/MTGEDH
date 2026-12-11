import { describe, expect, it } from 'vitest';
import {
  collectActivatedAbilitySteps,
  tryApplyOracleIRToActivatedAbility,
} from '../src/state/modules/oracleIrAbilityExecution.js';
import { isActivatedAbilityEffectFullyWired } from '../src/state/modules/oracleIrStepWiring.js';

const ORACLE =
  "{3}{B}{B}: Monstrosity 3. (If this creature isn't monstrous, put three +1/+1 counters on it and it becomes monstrous.)\n" +
  "As long as this creature is monstrous, it has menace. (It can't be blocked except by two or more creatures.)";

function makeCtx() {
  return {
    state: {
      players: [{ id: 'p1', name: 'Player 1' }],
      battlefield: [
        {
          id: 'vermin',
          controller: 'p1',
          owner: 'p1',
          card: {
            name: 'Sinuous Vermin',
            type_line: 'Creature — Lizard Horror',
            oracle_text: ORACLE,
          },
        },
      ],
      life: { p1: 40 },
      turnNumber: 1,
      zones: { p1: { hand: [], library: [], graveyard: [], exile: [] } },
    },
    gameId: 'test_monstrosity_activated_ir',
    bumpSeq: () => {},
    libraries: new Map(),
  } as any;
}

describe('Monstrosity activated abilities', () => {
  it('parses Monstrosity 3 as a wired monstrosity step', () => {
    const steps = collectActivatedAbilitySteps(ORACLE, 'Sinuous Vermin');
    expect(steps).toEqual([
      expect.objectContaining({ kind: 'monstrosity', amount: { kind: 'number', value: 3 } }),
    ]);
    expect(isActivatedAbilityEffectFullyWired(steps)).toBe(true);
  });

  it('puts three +1/+1 counters on the creature and makes it monstrous once', () => {
    const ctx = makeCtx();
    const first = tryApplyOracleIRToActivatedAbility(ctx, {
      controller: 'p1',
      sourceName: 'Sinuous Vermin',
      oracleText: ORACLE,
      sourcePermanentId: 'vermin',
      allowOptional: true,
    });
    const vermin = () => (ctx.state.battlefield || []).find((perm: any) => perm.id === 'vermin');

    expect(first.handled).toBe(true);
    expect(first.applied).toBe(1);
    expect(vermin()?.counters?.['+1/+1']).toBe(3);
    expect(vermin()?.isMonstrous).toBe(true);

    const second = tryApplyOracleIRToActivatedAbility(ctx, {
      controller: 'p1',
      sourceName: 'Sinuous Vermin',
      oracleText: '{3}{B}{B}: Monstrosity 3.',
      sourcePermanentId: 'vermin',
      allowOptional: true,
    });
    expect(second.handled).toBe(true);
    expect(vermin()?.counters?.['+1/+1']).toBe(3);
  });
});
