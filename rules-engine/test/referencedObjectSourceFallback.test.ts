import { describe, expect, it } from 'vitest';

import { parseOracleTextToIR } from '../src/oracleIRParser.js';
import { applyOracleIRStepsToGameState } from '../src/oracleIRExecutor.js';

// "its owner/controller" with no chosen, targeted or moved object refers to the source (Oft-Nabbed Goat dies trigger).
function makeState(): any {
  const lib = (owner: string) => [1, 2, 3].map((n) => ({ id: owner + '_lib_' + n, name: 'Card ' + n, type_line: 'Instant', zone: 'library' }));
  return {
    players: [
      { id: 'p1', life: 40, hand: [], library: lib('p1'), graveyard: [{ id: 'goat_card', name: 'Oft-Nabbed Goat', type_line: 'Creature - Goat' }], exile: [] },
      { id: 'p2', life: 40, hand: [], library: lib('p2'), graveyard: [], exile: [] },
    ],
    battlefield: [],
    stack: [],
    turnPlayer: 'p2',
    activePlayer: 'p2',
  };
}

function drawSteps(text: string): any[] {
  const ir = parseOracleTextToIR(text, 'Test Source');
  return (ir.abilities[0]?.steps || []) as any[];
}

describe('referenced object source fallback', () => {
  it('a dies trigger reads its owner from the source last known permanent', () => {
    const steps = drawSteps('When this creature dies, its owner draws a card.');
    expect(steps.some((step) => step.kind === 'draw' && step.who?.kind === 'owner_of_referenced_object')).toBe(true);
    const result = applyOracleIRStepsToGameState(makeState(), steps, {
      controllerId: 'p2',
      sourceId: 'stack_trigger_1',
      sourceName: 'Oft-Nabbed Goat',
      sourceLastKnownPermanent: { id: 'goat_perm', owner: 'p1', controller: 'p2', card: { id: 'goat_card', name: 'Oft-Nabbed Goat' } },
    } as any);
    const players = (result.state as any).players;
    expect(players.find((p: any) => p.id === 'p1').hand).toHaveLength(1);
    expect(players.find((p: any) => p.id === 'p2').hand).toHaveLength(0);
  });

  it('its controller reads the last known controller', () => {
    const steps = drawSteps('When this creature dies, its controller draws a card.');
    const result = applyOracleIRStepsToGameState(makeState(), steps, {
      controllerId: 'p1',
      sourceId: 'stack_trigger_2',
      sourceLastKnownPermanent: { id: 'goat_perm', owner: 'p1', controller: 'p2' },
    } as any);
    const players = (result.state as any).players;
    expect(players.find((p: any) => p.id === 'p2').hand).toHaveLength(1);
    expect(players.find((p: any) => p.id === 'p1').hand).toHaveLength(0);
  });

  it('a source card in a graveyard answers its owner when no last known permanent is given', () => {
    const steps = drawSteps('When this creature dies, its owner draws a card.');
    const result = applyOracleIRStepsToGameState(makeState(), steps, { controllerId: 'p2', sourceId: 'goat_card' } as any);
    const players = (result.state as any).players;
    expect(players.find((p: any) => p.id === 'p1').hand).toHaveLength(1);
  });
});
