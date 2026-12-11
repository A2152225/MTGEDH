import { describe, expect, it } from 'vitest';

import type { GameState, PlayerID } from '../../shared/src';
import { applyOracleIRStepsToGameState, buildOracleIRExecutionContext } from '../src/oracleIRExecutor.js';
import { parseOracleTextToIR } from '../src/oracleIRParser.js';

const TEXT = "Choose a card name. Target player reveals cards from the top of their library until a card with that name is revealed. If it is, that player puts the rest of the revealed cards into their graveyard and puts the card with the chosen name on top of their library. Otherwise, the player shuffles.";

function spellSteps() {
  const ir = parseOracleTextToIR(TEXT, 'Tunnel Vision');
  return (ir.abilities || []).filter((ability) => ability.type === 'spell').flatMap((ability) => ability.steps || []);
}

function card(id: string, name: string, typeLine: string) {
  return { id, name, type_line: typeLine };
}

describe('Tunnel Vision reveal until the chosen name', () => {
  it('parses the reveal, the graveyard split, and the shuffle', () => {
    const steps = spellSteps();
    expect(steps.map((step) => step.kind)).toEqual(['choose_card_name', 'reveal_top', 'conditional']);
    const conditional = steps[2] as any;
    expect(conditional.condition.raw).toBe('a card with the chosen name was revealed');
    expect(conditional.steps.map((step: any) => step.what?.text)).toEqual([
      'the other revealed cards',
      'the card with the chosen name',
    ]);
    expect(conditional.elseSteps.map((step: any) => step.kind)).toEqual(['shuffle_library']);
  });

  it('puts the other revealed cards in the graveyard and the named card on top', () => {
    const library = [
      card('bolt', 'Lightning Bolt', 'Instant'),
      card('bears', 'Grizzly Bears', 'Creature — Bear'),
      card('giant', 'Hill Giant', 'Creature — Giant'),
      card('forest', 'Forest', 'Basic Land — Forest'),
    ];
    const graveyard: any[] = [];
    const state = {
      players: [
        { id: 'p1', library: [], graveyard: [], hand: [] },
        { id: 'p2', library, graveyard, hand: [] },
      ],
      battlefield: [],
      zones: { p2: { library, graveyard, hand: [] } },
    } as unknown as GameState;

    const result = applyOracleIRStepsToGameState(
      state,
      spellSteps().filter((step) => step.kind !== 'choose_card_name'),
      buildOracleIRExecutionContext(
        { controllerId: 'p1' as PlayerID, sourceName: 'Tunnel Vision' },
        { targetPlayerId: 'p2' as PlayerID, chosenCardName: 'Hill Giant' },
      ),
    );
    const player = (result.state as any).players.find((entry: any) => entry.id === 'p2');
    expect((result.automationGaps || []).map((gap) => gap.reasonCode)).toEqual([]);
    expect((player.graveyard || []).map((entry: any) => entry.id)).toEqual(['bolt', 'bears']);
    expect((player.library || []).map((entry: any) => entry.id)).toEqual(['giant', 'forest']);
  });

  it('shuffles when no card has the chosen name', () => {
    const library = [
      card('bolt', 'Lightning Bolt', 'Instant'),
      card('bears', 'Grizzly Bears', 'Creature — Bear'),
      card('forest', 'Forest', 'Basic Land — Forest'),
    ];
    const state = {
      players: [
        { id: 'p1', library: [], graveyard: [], hand: [] },
        { id: 'p2', library, graveyard: [], hand: [] },
      ],
      battlefield: [],
      zones: { p2: { library, graveyard: [], hand: [] } },
    } as unknown as GameState;

    const result = applyOracleIRStepsToGameState(
      state,
      spellSteps().filter((step) => step.kind !== 'choose_card_name'),
      buildOracleIRExecutionContext(
        { controllerId: 'p1' as PlayerID, sourceName: 'Tunnel Vision' },
        { targetPlayerId: 'p2' as PlayerID, chosenCardName: 'Opt' },
      ),
    );
    const player = (result.state as any).players.find((entry: any) => entry.id === 'p2');
    expect((result.automationGaps || []).map((gap) => gap.reasonCode)).toEqual([]);
    expect((player.graveyard || []).map((entry: any) => entry.id)).toEqual([]);
    expect((player.library || []).map((entry: any) => entry.id).sort()).toEqual(['bears', 'bolt', 'forest']);
    expect((result.appliedSteps || []).map((step) => step.kind)).toContain('shuffle_library');
  });
});
