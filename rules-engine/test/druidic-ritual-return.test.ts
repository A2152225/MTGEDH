import { describe, expect, it } from 'vitest';

import type { GameState, PlayerID } from '../../shared/src';
import { buildEffectProgramFromOracleIR } from '../src/effectProgram.js';
import { applyOracleIRStepsToGameState, buildOracleIRExecutionContext } from '../src/oracleIRExecutor.js';
import { parseOracleTextToIR } from '../src/oracleIRParser.js';

const TEXT = "You may mill three cards. Then return up to one creature card and up to one land card from your graveyard to your hand. (To mill a card, put the top card of your library into your graveyard.)";

function spellSteps() {
  const ir = parseOracleTextToIR(TEXT, 'Druidic Ritual');
  return (ir.abilities || []).filter((ability) => ability.type === 'spell').flatMap((ability) => ability.steps || []);
}

describe('Druidic Ritual graveyard return', () => {
  it('asks for the graveyard returns after the optional mill', () => {
    const ir = parseOracleTextToIR(TEXT, 'Druidic Ritual');
    const spell = (ir.abilities || []).find((ability) => ability.type === 'spell');
    const program = buildEffectProgramFromOracleIR({
      id: 'druidic',
      controllerId: 'p1',
      sourceName: 'Druidic Ritual',
      steps: spell?.steps || [],
    });
    const choiceTypes = program.steps
      .filter((step) => step.kind === 'choice')
      .map((step) => String((step as { choiceRequest?: { type?: string } }).choiceRequest?.type || ''));
    expect(choiceTypes).toEqual(['option_choice', 'graveyard_selection', 'graveyard_selection']);
  });

  it('returns up to one creature card and up to one land card as separate choices', () => {
    const steps = spellSteps();
    expect(steps.map((step) => step.kind)).toEqual(['mill', 'move_zone', 'move_zone']);
    expect(steps.filter((step) => step.kind === 'move_zone').map((step) => (step as any).what?.text)).toEqual([
      'up to one creature card from your graveyard',
      'up to one land card from your graveyard',
    ]);
  });

  it('mills three, then returns the only creature and the only land', () => {
    const graveyard = [
      { id: 'bear', name: 'Grizzly Bears', type_line: 'Creature — Bear' },
      { id: 'bolt', name: 'Lightning Bolt', type_line: 'Instant' },
      { id: 'forest', name: 'Forest', type_line: 'Basic Land — Forest' },
    ];
    const library = [
      { id: 'lib1', name: 'Shock', type_line: 'Instant' },
      { id: 'lib2', name: 'Opt', type_line: 'Instant' },
      { id: 'lib3', name: 'Divination', type_line: 'Sorcery' },
    ];
    const hand: any[] = [];
    const state = {
      players: [{ id: 'p1', graveyard, hand, library }],
      battlefield: [],
      zones: { p1: { graveyard, hand, library } },
    } as unknown as GameState;

    const result = applyOracleIRStepsToGameState(
      state,
      spellSteps(),
      buildOracleIRExecutionContext({ controllerId: 'p1' as PlayerID, sourceName: 'Druidic Ritual' }),
      { allowOptional: true },
    );
    const player = (result.state as any).players[0];
    const handIds = (player.hand || []).map((card: any) => card.id).sort();
    const graveyardIds = (player.graveyard || []).map((card: any) => card.id).sort();
    expect((result.automationGaps || []).map((gap) => gap.reasonCode)).toEqual([]);
    expect(handIds).toEqual(['bear', 'forest']);
    expect(graveyardIds).toEqual(['bolt', 'lib1', 'lib2', 'lib3']);
    expect((player.library || []).length).toBe(0);
  });
});
