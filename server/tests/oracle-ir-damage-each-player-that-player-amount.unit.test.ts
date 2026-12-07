/**
 * "Each player" damage whose amount reads "that player" (p332): Heartless Hidetsugu, Wing Storm.
 */
import { describe, expect, it } from 'vitest';
import { parseOracleTextToIR } from '../../rules-engine/src/oracleIRParser';
import { applyOracleIRStepsToGameState } from '../../rules-engine/src/oracleIRExecutor';

function flyer(id: string, controller: string, flying: boolean) {
  return {
    id, controller, owner: controller, power: 1, toughness: 1, damage: 0,
    ...(flying ? { keywords: ['Flying'] } : {}),
    card: { id: `${id}_card`, name: id, type_line: 'Creature — Bird', oracle_text: flying ? 'Flying' : '', power: '1', toughness: '1' },
  };
}

function stepsOf(text: string, name: string) {
  const ir = parseOracleTextToIR(text, name);
  const ability = ir.abilities.find((a: any) => a.steps.some((s: any) => s.kind === 'deal_damage'));
  expect(ability).toBeTruthy();
  return (ability as any).steps;
}

describe('per-player "that player" damage amounts (p332)', () => {
  it("Heartless Hidetsugu deals half each player's life total, rounded down", () => {
    const steps = stepsOf("{T}: This creature deals damage to each player equal to half that player's life total, rounded down.", 'Heartless Hidetsugu');
    const state: any = { id: 'g', players: [{ id: 'p1', life: 21 }, { id: 'p2', life: 8 }, { id: 'p3', life: 1 }], battlefield: [], stack: [] };
    const r: any = applyOracleIRStepsToGameState(state, steps, { controllerId: 'p1', sourceId: 'hid', sourceName: 'Heartless Hidetsugu' } as any);
    expect(r.state.players.map((p: any) => p.life)).toEqual([11, 4, 1]);
  });

  it('Wing Storm deals twice the number of flyers each player controls', () => {
    const steps = stepsOf('Wing Storm deals damage to each player equal to twice the number of creatures that player controls with flying.', 'Wing Storm');
    const state: any = {
      id: 'g',
      players: [{ id: 'p1', life: 40 }, { id: 'p2', life: 40 }],
      battlefield: [flyer('a', 'p1', true), flyer('b', 'p2', true), flyer('c', 'p2', true), flyer('d', 'p2', false)],
      stack: [],
    };
    const r: any = applyOracleIRStepsToGameState(state, steps, { controllerId: 'p1', sourceId: 'spell', sourceName: 'Wing Storm' } as any);
    expect(r.state.players.map((p: any) => p.life)).toEqual([38, 36]);
  });
});
