import { describe, expect, it } from 'vitest';

import type { PlayerID } from '../../shared/src';
import { applyOracleIRStepsToGameState } from '../src/oracleIRExecutor.js';
import { parseOracleTextToIR } from '../src/oracleIRParser.js';
import { asGameState } from './helpers/gameStateFixture';

const p1 = 'p1' as PlayerID;
const ORACLE = "Strange new worlds — Whenever Commander Spock enters or attacks, reveal the top card of your library. You may cast that card without paying its mana cost if that spell's mana value is equal to or less than the number of differently named lands you control. If it's a land card, you may put it onto the battlefield tapped. If that card is still on top of your library, draw a card.";

function card(id: string, name: string, typeLine: string) {
  return { id, name, type_line: typeLine };
}

function run(library: any[]) {
  const ir = parseOracleTextToIR(ORACLE, 'Commander Spock');
  const steps = ir.abilities[0]?.steps || [];
  return applyOracleIRStepsToGameState(asGameState({
    players: [{ id: p1, hand: [], library: [...library], graveyard: [], exile: [] }],
    battlefield: [],
  }), steps, {
    controllerId: p1,
    sourceId: 'spock',
    sourceName: 'Commander Spock',
    interactivePlayerChoices: false,
  }, { allowOptional: true });
}

describe('if that card is still on top of your library', () => {
  it('does not draw when the revealed land was put onto the battlefield', () => {
    const result = run([
      card('top-plains', 'Plains', 'Basic Land — Plains'),
      card('under', 'Island', 'Basic Land — Island'),
    ]);
    expect((result.automationGaps || []).map((gap) => `${gap.reasonCode}|${gap.raw}`)).toEqual([]);
    const you = (result.state as any).players.find((entry: any) => entry.id === p1);
    const tapped = ((result.state as any).battlefield as any[]).filter((permanent) => permanent.tapped);
    expect(tapped.map((permanent) => permanent.card?.id || permanent.id)).toEqual(['top-plains']);
    expect(you.hand).toEqual([]);
    expect(you.library.map((entry: any) => entry.id)).toEqual(['under']);
  });

  it('draws the card when it is still on top', () => {
    const result = run([
      card('top-bolt', 'Lightning Bolt', 'Instant'),
      card('under', 'Island', 'Basic Land — Island'),
    ]);
    expect((result.automationGaps || []).some((gap) => gap.reasonCode === 'unsupported_condition_clause')).toBe(false);
    const you = (result.state as any).players.find((entry: any) => entry.id === p1);
    expect(you.hand.map((entry: any) => entry.id)).toEqual(['top-bolt']);
    expect(you.library.map((entry: any) => entry.id)).toEqual(['under']);
    expect((result.state as any).battlefield || []).toEqual([]);
  });
});
