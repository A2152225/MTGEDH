import { describe, expect, it } from 'vitest';

import { applyOracleIRStepsToGameState, buildOracleIRExecutionContext } from '../src/oracleIRExecutor.js';
import { parseOracleTextToIR } from '../src/oracleIRParser.js';

const TEXT = "Trample\nWhen this creature enters, any player may sacrifice a land of their choice. If a player does, put this creature on top of its owner's library.";

function triggerSteps() {
  const ir = parseOracleTextToIR(TEXT, 'Shivan Wumpus');
  return (ir.abilities || []).filter((ability) => ability.type === 'triggered').flatMap((ability) => ability.steps || []);
}

function perm(id: string, name: string, typeLine: string, controller: string) {
  return {
    id,
    name,
    controller,
    owner: controller,
    type_line: typeLine,
    card: { id, name, type_line: typeLine },
  };
}

function table() {
  const wumpus = perm('wumpus', 'Shivan Wumpus', 'Creature — Beast', 'p1');
  const plains = perm('plains', 'Plains', 'Basic Land — Plains', 'p2');
  const bear = perm('bear', 'Grizzly Bears', 'Creature — Bear', 'p2');
  const players = [
    { id: 'p1', life: 40, hand: [], library: [{ id: 'top', name: 'Forest' }], graveyard: [] },
    { id: 'p2', life: 40, hand: [], library: [], graveyard: [] },
  ];
  return {
    players,
    battlefield: [wumpus, plains, bear],
    zones: {
      p1: { hand: [], library: [{ id: 'top', name: 'Forest' }], graveyard: [] },
      p2: { hand: [], library: [], graveyard: [] },
    },
  } as any;
}

describe('Shivan Wumpus land sacrifice', () => {
  it('parses the offer and the library return as one any-player payment', () => {
    const steps = triggerSteps();
    expect(steps.map((step) => step.kind)).toEqual(['any_player_may']);
    const offer = steps[0] as any;
    expect(offer.payment).toEqual({ kind: 'sacrifice', what: 'a land of their choice' });
    expect(offer.steps.map((step: any) => step.kind)).toEqual(['move_zone']);
    expect(offer.steps[0].to).toBe('library');
  });

  it('leaves the creature on the battlefield when every player declines', () => {
    const state = table();
    const result = applyOracleIRStepsToGameState(state, triggerSteps(), buildOracleIRExecutionContext({
      controllerId: 'p1',
      sourceId: 'wumpus',
      sourceName: 'Shivan Wumpus',
      selectorContext: { anyPlayerMayDeclinedPlayerIds: ['p1', 'p2'] },
    }));
    expect(result.automationGaps || []).toEqual([]);
    expect((result.state as any).battlefield.map((p: any) => p.id).sort()).toEqual(['bear', 'plains', 'wumpus']);
    expect((result.state as any).players[0].library.map((c: any) => c.name)).toEqual(['Forest']);
  });

  it('sacrifices the chosen land and puts the creature on top of its owner library', () => {
    const state = table();
    const result = applyOracleIRStepsToGameState(state, triggerSteps(), buildOracleIRExecutionContext({
      controllerId: 'p1',
      sourceId: 'wumpus',
      sourceName: 'Shivan Wumpus',
      selectorContext: {
        anyPlayerMayChoice: 'pay',
        anyPlayerMayPayerId: 'p2',
        anyPlayerMaySacrificePermanentId: 'plains',
      },
    }));
    expect(result.automationGaps || []).toEqual([]);
    const battlefield = (result.state as any).battlefield.map((p: any) => p.id).sort();
    expect(battlefield).toEqual(['bear']);
    expect((result.state as any).players[1].graveyard.map((c: any) => c.name || c.id)).toEqual(['Plains']);
    expect((result.state as any).players[0].library[0].name).toBe('Shivan Wumpus');
  });

  it('does not accept a creature in place of the land', () => {
    const state = table();
    const result = applyOracleIRStepsToGameState(state, triggerSteps(), buildOracleIRExecutionContext({
      controllerId: 'p1',
      sourceId: 'wumpus',
      sourceName: 'Shivan Wumpus',
      selectorContext: {
        anyPlayerMayChoice: 'pay',
        anyPlayerMayPayerId: 'p2',
        anyPlayerMaySacrificePermanentId: 'bear',
      },
    }));
    expect((result.automationGaps || []).map((gap: any) => gap.reasonCode || gap.reason)).toContain('player_choice_required');
    expect((result.state as any).battlefield.map((p: any) => p.id).sort()).toEqual(['bear', 'plains', 'wumpus']);
  });
});
