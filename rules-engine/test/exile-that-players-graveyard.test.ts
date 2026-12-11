import { describe, expect, it } from 'vitest';

import type { PlayerID } from '../../shared/src';
import { applyOracleIRStepsToGameState } from '../src/oracleIRExecutor.js';
import { parseOracleTextToIR } from '../src/oracleIRParser.js';
import { asGameState } from './helpers/gameStateFixture';

const p1 = 'p1' as PlayerID;
const p2 = 'p2' as PlayerID;
const ORACLE = "Target player discards two cards. Then exile that player's graveyard.";

function card(id: string, name: string) {
  return { id, name, type_line: 'Instant' };
}

describe("exile that player's graveyard after that player discards", () => {
  it('exiles the discarded cards and the cards already in that graveyard', () => {
    const ir = parseOracleTextToIR(ORACLE, 'Go Blank');
    const steps = ir.abilities[0]?.steps || [];
    const state = asGameState({
      players: [
        { id: p1, hand: [card('p1-hand', 'Shock')], graveyard: [card('p1-gy', 'Bolt')], exile: [] },
        {
          id: p2,
          hand: [card('p2-hand-1', 'Island'), card('p2-hand-2', 'Forest')],
          graveyard: [card('p2-gy', 'Memnite')],
          exile: [],
        },
      ],
    });

    const result = applyOracleIRStepsToGameState(state, steps, {
      controllerId: p1,
      sourceId: 'go-blank',
      sourceName: 'Go Blank',
      interactivePlayerChoices: false,
    });

    expect((result.automationGaps || []).map((gap) => gap.reasonCode)).toEqual([]);
    const opponent = (result.state as any).players.find((entry: any) => entry.id === p2);
    const you = (result.state as any).players.find((entry: any) => entry.id === p1);
    expect(opponent.hand).toEqual([]);
    expect(opponent.graveyard).toEqual([]);
    expect(opponent.exile.map((entry: any) => entry.id).sort()).toEqual(['p2-gy', 'p2-hand-1', 'p2-hand-2']);
    expect(you.graveyard.map((entry: any) => entry.id)).toEqual(['p1-gy']);
    expect(you.hand.map((entry: any) => entry.id)).toEqual(['p1-hand']);
  });
});
