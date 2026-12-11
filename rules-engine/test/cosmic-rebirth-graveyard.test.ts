import { describe, expect, it } from 'vitest';

import type { GameState, PlayerID } from '../../shared/src';
import { applyOracleIRStepsToGameState, buildOracleIRExecutionContext } from '../src/oracleIRExecutor.js';
import { parseOracleTextToIR } from '../src/oracleIRParser.js';

const TEXT = "Choose target permanent card in your graveyard. If it has mana value 3 or less, you may put it onto the battlefield. If you don't put it onto the battlefield, put it into your hand.\nYou gain 3 life.";

function steps() {
  const ir = parseOracleTextToIR(TEXT, 'Cosmic Rebirth');
  return (ir.abilities || []).filter((ability) => ability.type === 'spell').flatMap((ability) => ability.steps || []);
}

function state(): GameState {
  const graveyard = [
    { id: 'bears', name: 'Grizzly Bears', type_line: 'Creature — Bear', cmc: 2 },
    { id: 'bolt', name: 'Lightning Bolt', type_line: 'Instant', cmc: 1 },
    { id: 'forest', name: 'Forest', type_line: 'Basic Land — Forest', cmc: 0 },
    { id: 'giant', name: 'Hill Giant', type_line: 'Creature — Giant', cmc: 4 },
  ];
  const hand: any[] = [];
  return {
    players: [{ id: 'p1', life: 40, graveyard, hand }, { id: 'p2', life: 40, graveyard: [], hand: [] }],
    life: { p1: 40, p2: 40 },
    battlefield: [],
    zones: { p1: { graveyard, hand } },
  } as unknown as GameState;
}

describe('Cosmic Rebirth graveyard permanent card', () => {
  it('puts the chosen permanent of mana value 3 or less onto the battlefield and gains 3 life', () => {
    const result = applyOracleIRStepsToGameState(
      state(),
      steps(),
      buildOracleIRExecutionContext(
        { controllerId: 'p1' as PlayerID, sourceName: 'Cosmic Rebirth', sourceObjectType: 'spell' },
        { chosenObjectIds: ['bears'] },
      ),
      { allowOptional: true },
    );
    const next = result.state as GameState;
    const graveyard = (((next as any).players?.[0]?.graveyard) || []).map((card: any) => card.id);
    expect((result.automationGaps || []).map((gap) => gap.reasonCode)).toEqual([]);
    expect(next.battlefield?.map((perm) => perm.card?.name || (perm as any).name)).toEqual(['Grizzly Bears']);
    expect(graveyard).toEqual(['bolt', 'forest', 'giant']);
    expect((next as any).life?.p1).toBe(43);
  });

  it('puts a chosen permanent of mana value 4 or more into your hand', () => {
    const result = applyOracleIRStepsToGameState(
      state(),
      steps(),
      buildOracleIRExecutionContext(
        { controllerId: 'p1' as PlayerID, sourceName: 'Cosmic Rebirth', sourceObjectType: 'spell' },
        { chosenObjectIds: ['giant'] },
      ),
      { allowOptional: true },
    );
    const next = result.state as GameState;
    const graveyard = (((next as any).players?.[0]?.graveyard) || []).map((card: any) => card.id);
    const hand = (((next as any).players?.[0]?.hand) || []).map((card: any) => card.id);
    expect((result.automationGaps || []).map((gap) => gap.reasonCode)).toEqual([]);
    expect(next.battlefield || []).toHaveLength(0);
    expect(hand).toEqual(['giant']);
    expect(graveyard).toEqual(['bears', 'bolt', 'forest']);
    expect((next as any).life?.p1).toBe(43);
  });
});
