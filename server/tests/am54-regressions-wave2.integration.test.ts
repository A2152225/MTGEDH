import { describe, expect, it } from 'vitest';
import { parseOracleTextToIR } from '../../rules-engine/src/oracleIRParser.js';
import { applyOracleIRStepsToGameState } from '../../rules-engine/src/oracleIRExecutor.js';
import { parseMoveZoneUpToTargetCountFromYourGraveyard } from '../../rules-engine/src/oracleIRExecutorZoneOpsUpToCountWhatParsers.js';

describe('AM-54 Wave 2 regressions (Sibylline Soothsayer & Reap)', () => {
  it('Sibylline Soothsayer: reveals until nonland MV>=3, exiles it with 3 time counters + suspend, bottoms rest without touching p2 hand', () => {
    const ir = parseOracleTextToIR(
      "When this creature enters, reveal cards from the top of your library until you reveal a nonland card with mana value 3 or greater. Exile that card with three time counters on it. If it doesn't have suspend, it gains suspend. Put the rest of the revealed cards on the bottom of your library in a random order.",
      'Sibylline Soothsayer'
    );
    const state: any = {
      players: [
        {
          id: 'p1',
          life: 40,
          hand: [],
          graveyard: [],
          exile: [],
          library: [
            { id: 'l1', name: 'Forest', type_line: 'Basic Land — Forest', cmc: 0 },
            { id: 'l2', name: 'Grizzly Bears', type_line: 'Creature — Bear', cmc: 2 },
            { id: 'l3', name: 'Hill Giant', type_line: 'Creature — Giant', cmc: 4 },
            { id: 'l4', name: 'Island', type_line: 'Basic Land — Island', cmc: 0 },
          ],
        },
        {
          id: 'p2',
          life: 40,
          hand: [{ id: 'p2_h1', name: 'Lightning Bolt', type_line: 'Instant', cmc: 1 }],
          graveyard: [],
          exile: [],
          library: [],
        },
      ],
      battlefield: [],
      stack: [],
    };
    const res = applyOracleIRStepsToGameState(state, ir.abilities[0].steps, {
      controllerId: 'p1',
      sourceName: 'Sibylline Soothsayer',
    });
    expect(res.skippedSteps).toEqual([]);
    expect(res.automationGaps).toEqual([]);
    const p1 = res.state.players[0] as any;
    const p2 = res.state.players[1] as any;
    expect(p1.exile.map((c: any) => c.name)).toEqual(['Hill Giant']);
    expect(p1.exile[0].counters?.time).toBe(3);
    expect(p1.library.length).toBe(3);
    expect(p1.library[0].name).toBe('Island');
    expect(p2.hand.map((c: any) => c.name)).toEqual(['Lightning Bolt']);
    expect(p2.exile).toEqual([]);
  });

  it('Reap: up to X target cards from your graveyard parses as any card type and returns up to X cards to hand', () => {
    const parsed = parseMoveZoneUpToTargetCountFromYourGraveyard({ kind: 'raw', text: 'up to X target cards from your graveyard' });
    expect(parsed).toEqual({ maxCount: 0, criteria: { cardType: 'any' }, useXValue: true });

    const ir = parseOracleTextToIR(
      'Return up to X target cards from your graveyard to your hand, where X is the number of black permanents target opponent controls as you cast this spell.',
      'Reap'
    );
    const state: any = {
      players: [
        {
          id: 'p1',
          life: 40,
          hand: [],
          graveyard: [
            { id: 'g1', name: 'Grizzly Bears', type_line: 'Creature — Bear' },
            { id: 'g2', name: 'Forest', type_line: 'Basic Land — Forest' },
          ],
          library: [],
          exile: [],
        },
        { id: 'p2', life: 40, hand: [], graveyard: [], library: [], exile: [] },
      ],
      battlefield: [
        { id: 'b1', controller: 'p2', card: { name: 'Black Knight', type_line: 'Creature — Human Knight', colors: ['B'] } },
        { id: 'b2', controller: 'p2', card: { name: 'Dark Confidant', type_line: 'Creature — Human Wizard', colors: ['B'] } },
      ],
      stack: [],
    };
    const res = applyOracleIRStepsToGameState(state, ir.abilities[0].steps, {
      controllerId: 'p1',
      sourceName: 'Reap',
      targetPlayerId: 'p2',
      xValue: 2,
      selectorContext: { targetPlayerId: 'p2', chosenObjectIds: ['g1', 'g2'] } as any,
    });
    expect(res.skippedSteps).toEqual([]);
    expect((res.state.players[0] as any).hand.map((c: any) => c.name)).toEqual(['Grizzly Bears', 'Forest']);
  });
});
