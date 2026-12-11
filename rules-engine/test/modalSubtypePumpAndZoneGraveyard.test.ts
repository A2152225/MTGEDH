import { describe, expect, it } from 'vitest';

import { applyOracleIRStepsToGameState, buildOracleIRExecutionContext } from '../src/oracleIRExecutor';
import { parseOracleTextToIR } from '../src/oracleIRParser';

describe('modal spells whose modes name a subtype or a graveyard card', () => {
  it('parses a subtype pump and keyword as that mode', () => {
    const oracle = 'Choose one —\n• Target creature gets +1/+1 and gains first strike until end of turn.\n• Target Pirate gets +1/+1 and gains double strike until end of turn.';
    const choose = parseOracleTextToIR(oracle, "Buccaneer's Bravado").abilities[0]?.steps
      .find((step) => step.kind === 'choose_mode') as unknown as { modes?: Array<{ steps?: Array<{ kind?: string; target?: { text?: string } }> }> } | undefined;
    const pirate = choose?.modes?.[1];
    expect(pirate?.steps?.map((step) => step.kind)).toEqual(['modify_pt', 'grant_temporary_ability']);
    expect(pirate?.steps?.[0]?.target?.text).toMatch(/target pirate/i);
  });

  it('returns a chosen graveyard card that is stored on the zone list', () => {
    const oracle = 'Choose up to two. Return those cards from your graveyard to your hand.\n• Target artifact card.\n• Target creature card.\n• Target enchantment card.\n• Target land card.';
    const steps = parseOracleTextToIR(oracle, 'Call Damage Control').abilities[0]?.steps ?? [];
    const state: any = {
      players: [
        { id: 'p1', life: 40 },
        { id: 'p2', life: 40 },
      ],
      zones: {
        p1: {
          graveyard: [{ id: 'memnite', name: 'Memnite', type_line: 'Artifact Creature — Construct' }],
          hand: [],
        },
      },
      battlefield: [],
      stack: [],
    };
    const result = applyOracleIRStepsToGameState(
      state,
      steps,
      buildOracleIRExecutionContext({
        controllerId: 'p1',
        sourceName: 'Call Damage Control',
        selectorContext: { chosenObjectIds: ['memnite'] },
      }),
      { allowOptional: true, selectedModeIds: ['Mode 1'] },
    );
    const hand = result.state.zones?.p1?.hand || result.state.players.find((player: any) => player.id === 'p1')?.hand || [];
    const graveyard = result.state.zones?.p1?.graveyard || [];
    expect(hand.map((card: any) => card.id)).toEqual(['memnite']);
    expect(graveyard.map((card: any) => card.id)).toEqual([]);
    expect(result.automationGaps).toEqual([]);
  });
});
