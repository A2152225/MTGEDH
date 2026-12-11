import { describe, expect, it } from 'vitest';

import type { PlayerID } from '../../shared/src';
import { applyOracleIRStepsToGameState } from '../src/oracleIRExecutor.js';
import { parseOracleTextToIR } from '../src/oracleIRParser.js';
import { asGameState } from './helpers/gameStateFixture';

const p1 = 'p1' as PlayerID;
const ORACLE = 'Choose five permanents you control. For each of those permanents, you may search your library for a card with the same name as that permanent. Put those cards onto the battlefield tapped, then shuffle.';

function land(id: string, name: string) {
  return {
    id,
    name,
    controller: p1,
    tapped: false,
    card: { id, name, type_line: `Basic Land — ${name}` },
  };
}

function card(id: string, name: string) {
  return { id, name, type_line: name === 'Lightning Bolt' ? 'Instant' : `Basic Land — ${name}` };
}

describe('search for a card with the same name as each chosen permanent', () => {
  it('parses Clarion Ultimatum as one battlefield search', () => {
    const ir = parseOracleTextToIR(ORACLE, 'Clarion Ultimatum');
    const steps = ir.abilities[0]?.steps || [];
    expect(steps.map((step) => step.kind)).toEqual(['search_library']);
    expect((steps[0] as any).destination).toBe('battlefield');
    expect((steps[0] as any).entersTapped).toBe(true);
    expect((steps[0] as any).maxResults).toBe(5);
  });

  it('puts one tapped copy onto the battlefield for each chosen permanent that has a match', () => {
    const ir = parseOracleTextToIR(ORACLE, 'Clarion Ultimatum');
    const steps = ir.abilities[0]?.steps || [];
    const library = ['Plains', 'Island', 'Swamp', 'Mountain', 'Forest', 'Lightning Bolt'].map((name, index) =>
      card(`lib-${index}`, name),
    );
    const state = asGameState({
      players: [
        { id: p1, hand: [], graveyard: [], library: [...library] },
      ],
      zones: { [p1]: { hand: [], graveyard: [], library: [...library] } },
      battlefield: ['Plains', 'Island', 'Swamp', 'Mountain', 'Forest'].map((name, index) => land(`bf-${index}`, name)),
    });

    const result = applyOracleIRStepsToGameState(state, steps, {
      controllerId: p1,
      sourceId: 'clarion',
      sourceName: 'Clarion Ultimatum',
      interactivePlayerChoices: false,
    }, { allowOptional: true });

    expect((result.automationGaps || []).map((gap) => gap.reasonCode)).toEqual([]);
    const tapped = ((result.state as any).battlefield as any[]).filter((permanent) => permanent.tapped);
    expect(tapped.map((permanent) => permanent.card?.name || permanent.name).sort()).toEqual([
      'Forest',
      'Island',
      'Mountain',
      'Plains',
      'Swamp',
    ]);
    const you = (result.state as any).players.find((entry: any) => entry.id === p1);
    expect(you.library.map((entry: any) => entry.name)).toEqual(['Lightning Bolt']);
  });

  it('finds only the names that are actually in the library', () => {
    const ir = parseOracleTextToIR(ORACLE, 'Clarion Ultimatum');
    const steps = ir.abilities[0]?.steps || [];
    const library = [card('lib-plains', 'Plains'), card('lib-island', 'Island')];
    const state = asGameState({
      players: [{ id: p1, hand: [], graveyard: [], library: [...library] }],
      battlefield: ['Plains', 'Island', 'Swamp', 'Mountain', 'Forest'].map((name, index) => land(`bf-${index}`, name)),
    });
    const result = applyOracleIRStepsToGameState(state, steps, {
      controllerId: p1,
      sourceId: 'clarion',
      sourceName: 'Clarion Ultimatum',
      interactivePlayerChoices: false,
    }, { allowOptional: true });
    expect((result.automationGaps || []).some((gap) => gap.reasonCode === 'unsupported_selector')).toBe(false);
    const tapped = ((result.state as any).battlefield as any[]).filter((permanent) => permanent.tapped);
    expect(tapped.map((permanent) => permanent.card?.name || permanent.name).sort()).toEqual(['Island', 'Plains']);
  });
});
