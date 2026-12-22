import { describe, expect, it } from 'vitest';
import { parseOracleTextToIR } from '../../rules-engine/src/oracleIRParser.js';
import { applyOracleIRStepsToGameState } from '../../rules-engine/src/oracleIRExecutor.js';
import type { GameState, PlayerID } from '../../shared/src/index.js';

function makeBaseState(): GameState {
  const p1 = { id: 'p1' as PlayerID, name: 'P1', life: 40, hand: [], graveyard: [], library: [], exile: [], battlefield: [] };
  const p2 = { id: 'p2' as PlayerID, name: 'P2', life: 40, hand: [], graveyard: [], library: [], exile: [], battlefield: [] };
  return {
    id: 'test-am55-w4',
    format: 'commander',
    players: [p1, p2],
    zones: {
      p1: { hand: p1.hand, graveyard: p1.graveyard, library: p1.library, exile: p1.exile },
      p2: { hand: p2.hand, graveyard: p2.graveyard, library: p2.library, exile: p2.exile },
    },
    battlefield: [],
    stack: [],
    turnPlayer: 'p1',
    activePlayerIndex: 0,
    phase: 'precombatMain',
    step: 'main1',
    turnNumber: 1,
    startingLife: 40,
    life: { p1: 40, p2: 40 },
  } as unknown as GameState;
}

describe('AM-55 Wave 4: conditional, exile-card fallback, and each-player graveyard ops', () => {
  it('applies Alaundo time counters to controller most recently exiled card when resumed without lastMovedCards', () => {
    const ir = parseOracleTextToIR(
      '{T}: Draw a card, then exile a card from your hand and put a number of time counters on it equal to its mana value.',
      'Alaundo the Seer',
    );
    const addStep = ir.abilities[0].steps.find((s) => s.kind === 'add_counter')!;
    const state = makeBaseState();
    const exiledCard: any = { id: 'ex-2', name: 'Cancel', cmc: 3, mana_cost: '{1}{U}{U}', type_line: 'Instant', counters: {} };
    (state.players[0] as any).exile.push(exiledCard);
    const res = applyOracleIRStepsToGameState(state, [addStep], {
      controllerId: 'p1' as PlayerID,
      sourceId: 'alaundo-1',
      sourceName: 'Alaundo the Seer',
    });
    expect(res.automationGaps).toEqual([]);
    const afterExiled = ((res.state.players[0] as any).exile || []).find((c: any) => c.id === 'ex-2');
    expect(afterExiled?.counters?.time).toBe(3);
  });

  it('evaluates "If no player does" condition (Distant Memories)', () => {
    const ir = parseOracleTextToIR(
      'Search your library for a card, exile it, then shuffle. Any opponent may have you put that card into your hand. If no player does, you draw three cards.',
      'Distant Memories',
    );
    const condStep = ir.abilities.flatMap((a) => a.steps).find((s) => s.kind === 'conditional')!;
    const state = makeBaseState();
    (state.players[0] as any).library.push(
      { id: 'c1', name: 'Island', type_line: 'Basic Land' },
      { id: 'c2', name: 'Island', type_line: 'Basic Land' },
      { id: 'c3', name: 'Island', type_line: 'Basic Land' },
    );
    const res = applyOracleIRStepsToGameState(state, [condStep], {
      controllerId: 'p1' as PlayerID,
      sourceId: 'dm-1',
      sourceName: 'Distant Memories',
    });
    expect(res.automationGaps).toEqual([]);
    expect((res.state.players[0] as any).hand.length).toBe(3);
  });

  it('evaluates "If X is N" / "If X is N or more" conditions (Multiple Choice)', () => {
    const ir = parseOracleTextToIR(
      "If X is 1, scry 1, then draw a card. If X is 2, you may choose a player. They return a creature they control to its owner's hand. If X is 3, create a 4/4 blue and red Elemental creature token. If X is 4 or more, do all of the above.",
      'Multiple Choice',
    );
    const x2Step = ir.abilities.flatMap((a) => a.steps).find((s) => s.kind === 'conditional' && /x is 2/i.test(String((s as any).condition?.raw || '')))!;
    const state = makeBaseState();
    const res = applyOracleIRStepsToGameState(state, [x2Step], {
      controllerId: 'p1' as PlayerID,
      sourceId: 'mc-1',
      sourceName: 'Multiple Choice',
      xValue: 1,
    });
    expect(res.automationGaps).toEqual([]);
  });

  it('handles "Each player may exile any number of cards from their graveyard" without unsupported_target (Grave Consequences)', () => {
    const ir = parseOracleTextToIR(
      'Each player may exile any number of cards from their graveyard. Then each player loses 1 life for each card in their graveyard. Draw a card.',
      'Grave Consequences',
    );
    const exileStep = ir.abilities.flatMap((a) => a.steps).find((s) => s.kind === 'exile')!;
    const state = makeBaseState();
    (state.players[0] as any).graveyard.push({ id: 'g1', name: 'Swamp', type_line: 'Basic Land' });
    const res = applyOracleIRStepsToGameState(state, [exileStep], {
      controllerId: 'p1' as PlayerID,
      sourceId: 'gc-1',
      sourceName: 'Grave Consequences',
    }, { allowOptional: true });
    expect(res.automationGaps).toEqual([]);
  });

  it('handles "each player returns up to two cards from their graveyard to their hand" (Sail into the West)', () => {
    const ir = parseOracleTextToIR(
      'Will of the council - Starting with you, each player votes for return or embark. If return gets more votes, each player returns up to two cards from their graveyard to their hand, then you exile Sail into the West.',
      'Sail into the West',
    );
    const cond = ir.abilities.flatMap((a) => a.steps).find((s) => s.kind === 'conditional') as any;
    const moveStep = cond.steps.find((s: any) => s.kind === 'move_zone');
    expect(moveStep).toBeTruthy();
    const state = makeBaseState();
    (state.players[0] as any).graveyard.push({ id: 'g1', name: 'Opt', type_line: 'Instant' });
    (state.players[1] as any).graveyard.push({ id: 'g2', name: 'Shock', type_line: 'Instant' }, { id: 'g3', name: 'Bolt', type_line: 'Instant' });
    const res = applyOracleIRStepsToGameState(state, [moveStep], {
      controllerId: 'p1' as PlayerID,
      sourceId: 'sail-1',
      sourceName: 'Sail into the West',
    });
    expect(res.automationGaps).toEqual([]);
    expect((res.state.players[0] as any).hand.length).toBe(1);
    expect((res.state.players[1] as any).hand.length).toBe(2);
  });
});
