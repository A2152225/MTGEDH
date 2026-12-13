import { describe, expect, it } from 'vitest';
import { applyOracleIRStepsToGameState } from '../src/oracleIRExecutor';
import { parseOracleTextToIR } from '../src/oracleIRParser';
import { asGameState } from './helpers/gameStateFixture';

/**
 * A modal spell resolves its chosen mode through a nested run. The nested run knew what to save for a reload, but
 * choose_mode dropped it, so a reloaded game kept the permanent the spell had destroyed.
 */
describe('choose_mode replay mutations', () => {
  it('reports the nested destroy so it can be saved', () => {
    const program = parseOracleTextToIR(
      'Choose one —\n• Destroy target artifact.\n• You gain 2 life.',
      'Test Charm',
    ).abilities.flatMap(ability => ability.steps ?? []);
    const chooseMode = program.find(step => step.kind === 'choose_mode') as any;
    expect(chooseMode?.modes?.length).toBe(2);

    const state = asGameState({
      players: [{ id: 'p1', life: 20, graveyard: [], library: [] }],
      battlefield: [{
        id: 'perm_rock', controller: 'p1', owner: 'p1',
        card: { id: 'rock', name: 'Test Rock', type_line: 'Artifact' },
      }],
      turnNumber: 1,
    });
    const result = applyOracleIRStepsToGameState(
      state,
      program,
      { controllerId: 'p1', sourceName: 'Test Charm', targetPermanentId: 'perm_rock' } as any,
      { selectedModeIds: [chooseMode.modes[0].label] },
    );

    expect(result.state.battlefield.map((perm: any) => perm.id)).toEqual([]);
    const moves = (result.replayMutations || []).filter(mutation => mutation.kind === 'effectProgramZoneMove') as any[];
    expect(moves.map(move => ({ from: move.fromZone, to: move.toZone }))).toEqual([{ from: 'battlefield', to: 'graveyard' }]);
  });
});
