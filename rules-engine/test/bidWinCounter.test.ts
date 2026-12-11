import { describe, expect, it } from 'vitest';
import { applyOracleIRStepsToGameState } from '../src/oracleIRExecutor';
import { parseOracleTextToIR } from '../src/oracleIRParser';

const ORACLE = "You and target spell's controller bid life. You start the bidding with a bid of 1. In turn order, each player may top the high bid. The bidding ends if the high bid stands. The high bidder loses life equal to the high bid. If you win the bidding, counter that spell.";

function contest(extra: Record<string, unknown> = {}) {
  const ir = parseOracleTextToIR(ORACLE, "Mages' Contest");
  const steps = ir.abilities.flatMap((ability) => ability.steps || []);
  return applyOracleIRStepsToGameState({
    players: [
      { id: 'p1', life: 40, library: [], hand: [], graveyard: [], exile: [] },
      { id: 'p2', life: 40, library: [], hand: [], graveyard: [], exile: [] },
    ],
    battlefield: [],
    stack: [{
      id: 'stack-spell-1',
      type: 'spell',
      controller: 'p2',
      owner: 'p2',
      card: { id: 'cub-1', name: 'Sweep Cub', type_line: 'Creature — Cub' },
    }],
  } as any, steps, {
    controllerId: 'p1',
    sourceId: 'contest',
    sourceName: "Mages' Contest",
    targetSpellId: 'stack-spell-1',
    ...extra,
  } as any);
}

describe('if you win the bidding, counter that spell', () => {
  it('counters the spell when the controller is the high bidder', () => {
    const result = contest();
    expect(result.automationGaps || []).toEqual([]);
    expect((result.state.stack || []).map((item: any) => item.id)).toEqual([]);
    expect(result.state.players.find((player: any) => player.id === 'p2').graveyard.map((card: any) => card.name)).toEqual(['Sweep Cub']);
    expect(result.state.players.find((player: any) => player.id === 'p1').life).toBe(38);
  });

  it('leaves the spell when the opponent won the bid', () => {
    const result = contest({ wonBidding: false, highBidderPlayerId: 'p2' });
    expect((result.automationGaps || []).map((gap: any) => gap.reasonCode)).not.toContain('unsupported_condition_clause');
    expect((result.state.stack || []).map((item: any) => item.id)).toEqual(['stack-spell-1']);
    expect(result.state.players.find((player: any) => player.id === 'p2').life).toBe(38);
  });
});
