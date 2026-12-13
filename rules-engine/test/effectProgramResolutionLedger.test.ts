import { describe, expect, it } from 'vitest';
import { bindEffectProgramChoiceResponse, buildEffectProgramFromOracleIR, createEffectProgramRuntime } from '../src/effectProgram';
import { runOracleEffectProgram } from '../src/effectProgramOracleRunner';
import type { OracleEffectStep } from '../src/oracleIR';
import { applyOracleIRStepsToGameState } from '../src/oracleIRExecutor';
import { parseOracleTextToIR } from '../src/oracleIRParser';
import { flattenOracleResolutionSteps } from '../src/oracleIRThisWayBinding';
import { asGameState } from './helpers/gameStateFixture';

const ctx = { controllerId: 'p1', sourceName: 'Test' };
const parse = (text: string) => flattenOracleResolutionSteps(parseOracleTextToIR(text, 'Test').abilities);
const board = (...types: string[]) => asGameState({
  players: ['p1', 'p2', 'p3'].map(id => ({
    id, life: 20, graveyard: [], library: id === 'p1' ? types.map((type_line, i) => ({ id: `c${i}`, type_line })) : [],
  })),
  battlefield: [],
});
function start(steps: readonly OracleEffectStep[], state = board()) {
  const program = buildEffectProgramFromOracleIR({ ...ctx, id: 'test', steps });
  return runOracleEffectProgram(createEffectProgramRuntime({ program, state }), ctx);
}
function answer(pause: ReturnType<typeof start>, player = 'p2') {
  expect(pause.status).toBe('waiting_for_choice');
  const runtime = { ...pause.runtime, bindings: JSON.parse(JSON.stringify(pause.runtime.bindings)) };
  return runOracleEffectProgram(bindEffectProgramChoiceResponse(runtime, {
    eventId: pause.pendingChoice!.choiceEvent.id, playerId: 'p1', selections: [player], cancelled: false, timestamp: 1,
  }), ctx);
}

describe('resolution results across Effect Program commands', () => {
  it('keeps the explicitly bound loss across a choice and a later producer of the same kind', () => {
    const steps = parse('Each opponent loses 3 life. Choose target opponent. You lose 1 life. You gain life equal to the life lost this way.');
    const gain = { ...steps[3], thisWayAntecedentStepIndex: 0 };
    const paused = start([...steps.slice(0, 3), gain]);
    const done = answer(paused);
    expect(done.status).toBe('completed');
    expect(done.state.players.map(p => p.life)).toEqual([25, 17, 17]);
    expect(paused.state.players[0].life).toBe(20);
  });

  it.each([['Creature', 25], ['Land', 20], ['Artifact', 20]] as const)(
    'uses actual milled type %s in both engines', (type, life) => {
      const clause = 'If a creature card was milled this way, you gain 5 life.';
      const direct = applyOracleIRStepsToGameState(board(type), parse(`Mill two cards. ${clause}`), ctx);
      expect(direct.state.players[0].life).toBe(life);
      const paused = start(parse(`Mill two cards. Choose target opponent. ${clause}`), board(type));
      const result = answer(paused);
      expect(result.status).toBe('completed');
      expect(result.state.players[0].life).toBe(life);
    });

  it('distinguishes empty and missing results without falling back to a previous game-state ledger', () => {
    const steps = parse('Mill two cards. Choose target opponent. You gain 2 life for each creature card milled this way.');
    const a = start(steps, board('Creature', 'Creature'));
    const b = start(steps, board());
    const c = start(steps, board('Creature'));
    expect(answer(b).state.players[0].life).toBe(20);
    expect(answer(c).state.players[0].life).toBe(22);
    expect(answer(a).state.players[0].life).toBe(24);
    const missing = start([{ ...steps[2], thisWayAntecedentStepIndex: 0 } as any], a.state);
    expect(missing.state.players[0].life).toBe(20);
    expect(missing.events[0]).toMatchObject({ skippedStepKinds: ['gain_life'] });
  });

  it('keeps nested producers local even when a branch pauses', () => {
    const [mill, wrapper] = parse('Mill a card. If a creature card was milled this way, you gain 1 life.');
    if (wrapper.kind !== 'conditional') throw new Error('expected a condition');
    const branch = parse('Each opponent loses 2 life. Choose target opponent. You gain life equal to the life lost this way.');
    const [loss] = parse('Each opponent loses 3 life.');
    // No explicit index: the nearest visible loss is outside, not in the completed branch.
    const [gain] = parse('You gain life equal to the life lost this way.');
    const result = answer(start([loss, mill, { ...wrapper, steps: branch, thisWayAntecedentStepIndex: 1 } as any, gain], board('Creature')));
    expect(result.status).toBe('completed');
    expect(result.state.players.map(p => p.life)).toEqual([30, 15, 15]);
  });

  it('checks the indexed mill, not a later nonempty mill, and blocks an absent producer', () => {
    const [mill, , condition] = parse('Mill a card. Mill a card. If no creature cards were milled this way, you gain 5 life.');
    const first = { ...condition, thisWayAntecedentStepIndex: 0 };
    const done = start([mill, mill, first], board('Land', 'Creature'));
    expect(done.status).toBe('completed');
    expect(done.state.players[0].life).toBe(25);
    const missing = start([first], done.state);
    expect(missing.status).toBe('blocked');
    expect(missing.state.players[0].life).toBe(25);
  });

  it.each([0, 3])('checks actual damage with %i prevention after an unrelated amount', prevention => {
    const steps = parse('Test deals 3 damage to each opponent. You gain 1 life. If no damage was dealt this way, you gain 5 life.');
    expect(steps[2]).toMatchObject({ kind: 'conditional', thisWayAntecedentStepIndex: 0 });
    const state = () => asGameState({ ...board(), damagePreventionEffects: ['p2', 'p3'].map(targetPlayerId => ({
      id: `shield-${targetPlayerId}`, targetSourceId: '*', targetPlayerId, remainingAmount: prevention,
    })) });
    const life = prevention ? 26 : 21;
    expect(applyOracleIRStepsToGameState(state(), steps, ctx).state.players[0].life).toBe(life);
    expect(start(steps, state()).state.players[0].life).toBe(life);
  });

  it('binds a predicate and its consequence independently', () => {
    const steps = parse('Each opponent loses 3 life. Mill a card. If a creature card was milled this way, you gain life equal to the life lost this way.');
    expect(steps[2]).toMatchObject({ kind: 'conditional', thisWayAntecedentStepIndex: 1 });
    expect(applyOracleIRStepsToGameState(board('Creature'), steps, ctx).state.players[0].life).toBe(26);
    expect(start(steps, board('Creature')).state.players[0].life).toBe(26);
    expect(start(steps, board('Land')).state.players[0].life).toBe(20);
  });

  it('uses pre-move controller and includes tokens in destroy predicates', () => {
    const steps = parse('Destroy all creatures. You lose 1 life. If a creature you controlled was destroyed this way, you gain 3 life.');
    for (const controller of ['p1', 'p2']) {
      const make = () => asGameState({ ...board(), battlefield: [{
        id: 'token', owner: 'p2', controller, isToken: true, card: { name: 'Test', type_line: 'Creature', toughness: '2' },
      }] });
      const life = controller === 'p1' ? 22 : 19;
      expect(applyOracleIRStepsToGameState(make(), steps, ctx).state.players[0].life).toBe(life);
      expect(start(steps, make()).state.players[0].life).toBe(life);
    }
  });
});
