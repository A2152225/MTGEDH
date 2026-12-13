import { afterEach, describe, expect, it } from 'vitest';
import { registerLifeGainAmountResolver } from '../src/lifeGainReplacementHook';
import type { OracleEffectStep } from '../src/oracleIR';
import { applyOracleIRStepsToGameState } from '../src/oracleIRExecutor';
import { parseOracleTextToIR } from '../src/oracleIRParser';
import { createEmptyStepLedger } from '../src/oracleIRStepLedger';
import { asGameState } from './helpers/gameStateFixture';

const ctx = { controllerId: 'p1', sourceName: 'Test' };
const you = { kind: 'you' } as const;
const opponents = { kind: 'each_opponent' } as const;
const life = (value: number): OracleEffectStep => ({
  kind: 'lose_life', who: you, amount: { kind: 'number', value }, raw: `You lose ${value} life`,
});
const steps = (text: string) => parseOracleTextToIR(text, 'Test').abilities.flatMap(a => a.steps ?? []);
const board = (extra = {}) => asGameState({
  players: ['p1', 'p2', 'p3'].map(id => ({ id, life: 20, graveyard: [], library: [] })),
  battlefield: [], turnNumber: 1, ...extra,
});

describe('bound damage and life quantities', () => {
  afterEach(() => registerLifeGainAmountResolver(null));

  it.each([0, 2, 4])('binds actual damage after %i prevention per opponent, across unrelated life loss', prevented => {
    const state = board({ damagePreventionEffects: ['p2', 'p3'].map(targetPlayerId => ({
      id: targetPlayerId, targetPlayerId, remainingAmount: prevented, expiresAtTurn: 1,
    })).filter(() => prevented > 0) });
    const program = steps('Test deals 4 damage to each opponent. You lose 1 life. You gain life equal to the damage dealt this way.');
    expect(program.map(s => s.kind)).toEqual(['deal_damage', 'lose_life', 'gain_life']);
    const result = applyOracleIRStepsToGameState(state, program, ctx);
    expect(result.skippedSteps).toEqual([]);
    expect(result.state.players.map(p => p.life)).toEqual([19 + 2 * (4 - prevented), 16 + prevented, 16 + prevented]);
    expect(program[2]).toMatchObject({ thisWayAntecedentStepIndex: 0, thisWayAntecedentStepKind: 'deal_damage' });
  });

  it.each([0, -4, 8])('uses only positive gain when a replacement changes four life to %i', delta => {
    registerLifeGainAmountResolver(() => delta);
    const result = applyOracleIRStepsToGameState(board(), [
      { kind: 'gain_life', who: you, amount: { kind: 'number', value: 4 }, raw: 'You gain 4 life' },
      life(1),
      { kind: 'lose_life', who: opponents, amount: { kind: 'reference_amount', raw: 'the life gained this way' },
        raw: 'Each opponent loses life equal to the life gained this way' },
    ], ctx);
    expect(result.skippedSteps).toEqual([]);
    const expected = 20 - Math.max(0, delta);
    expect(result.state.players.map(p => p.life)).toEqual([19 + delta, expected, expected]);
  });

  it('counts each opponent once and does not substitute the intervening gain', () => {
    const program = steps('Each opponent loses 3 life. You gain 1 life. You gain life equal to the life lost this way.');
    const result = applyOracleIRStepsToGameState(board(), program, ctx);
    expect(result.state.players.map(p => p.life)).toEqual([27, 17, 17]);
  });

  it('filters per player, even when the previous step has the same kind', () => {
    const bound = {
      kind: 'gain_life', who: you, thisWayAntecedentStepIndex: 0, thisWayAntecedentStepKind: 'lose_life',
      amount: { kind: 'reference_amount', raw: 'twice the life you lost this way' },
      raw: 'You gain life equal to twice the life you lost this way',
    } as const;
    const result = applyOracleIRStepsToGameState(board(), [
      { kind: 'lose_life', who: { kind: 'each_player' }, amount: { kind: 'number', value: 2 }, raw: 'Each player loses 2 life' },
      life(1), bound,
    ], ctx);
    expect(result.state.players.map(p => p.life)).toEqual([21, 18, 18]);
    expect(result.scalarOutcomes?.[0]).toMatchObject({ total: 6, byPlayer: { p1: 2, p2: 2, p3: 2 } });
  });

  it('rejects a stale scalar after a producer fails instead of reusing a previous amount', () => {
    const program = steps('Test deals 4 damage to each opponent. You gain life equal to the damage dealt this way.');
    const previous = applyOracleIRStepsToGameState(board(), program, ctx);
    const result = applyOracleIRStepsToGameState(board(), [
      { ...program[0], amount: { kind: 'unknown', raw: 'an unknown amount' } } as OracleEffectStep, program[1],
    ], { ...ctx, scalarOutcomes: previous.scalarOutcomes, appliedStepKinds: new Map([[0, 'deal_damage']]) });
    expect(result.skippedSteps.map(s => s.kind)).toEqual(['deal_damage', 'gain_life']);
    expect(result.state.players[0].life).toBe(20);
    expect(previous.scalarOutcomes?.[0].total).toBe(8);
  });
});

describe('bound zone outcomes', () => {
  it('counts destroyed tokens but excludes indestructible creatures and uses pre-move power', () => {
    const stepLedger = createEmptyStepLedger();
    const state = board({ battlefield: ['normal', 'token', 'protected'].map(id => ({
      id, owner: 'p1', controller: 'p2', isToken: id === 'token',
      card: { id: `card-${id}`, name: id, type_line: 'Creature', power: '3', toughness: '3',
        oracle_text: id === 'protected' ? 'Indestructible' : '' },
    })) });
    const result = applyOracleIRStepsToGameState(state, steps(
      'Destroy all creatures. You gain 2 life for each creature destroyed this way. You gain life equal to the total power of creatures destroyed this way.',
    ), { ...ctx, stepLedger });
    expect(result.state.battlefield.map(p => p.id)).toEqual(['protected']);
    expect(result.state.players[0].life).toBe(30);
    expect(stepLedger.get(0)?.map(s => s.outputRole)).toEqual(['destroyed', 'destroyed']);
  });

  it('records an empty destruction instead of counting old moved cards', () => {
    const stepLedger = createEmptyStepLedger();
    const result = applyOracleIRStepsToGameState(board(), steps(
      'Destroy all creatures. You gain 1 life for each creature destroyed this way.',
    ), { ...ctx, stepLedger, lastMovedCards: [{ id: 'old', type_line: 'Creature' }] });
    expect(result.skippedSteps).toEqual([]);
    expect(result.state.players[0].life).toBe(20);
    expect(stepLedger.get(0)).toEqual([]);
  });

  it('uses actual short-library mills with per-owner filters and multipliers', () => {
    const stepLedger = createEmptyStepLedger();
    const state = board({ players: ['p1', 'p2'].map(id => ({ id, life: 20, graveyard: [],
      library: [{ id: `c-${id}`, type_line: 'Creature' }, { id: `l-${id}`, type_line: 'Land' }] })) });
    const result = applyOracleIRStepsToGameState(state, steps(
      'Each player mills four cards. You gain 2 life for each creature card milled this way. You gain 1 life for each card you milled this way.',
    ), { ...ctx, stepLedger });
    expect(result.skippedSteps).toEqual([]);
    expect(result.state.players[0].life).toBe(26);
    expect(stepLedger.get(0)?.map(s => [s.outputRole, s.ownerId])).toEqual([
      ['milled', 'p1'], ['milled', 'p1'], ['milled', 'p2'], ['milled', 'p2'],
    ]);
  });
});
