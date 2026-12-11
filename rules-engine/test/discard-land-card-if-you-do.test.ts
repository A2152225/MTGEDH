import { describe, expect, it } from 'vitest';

import type { PlayerID } from '../../shared/src';
import { applyOracleIRStepsToGameState } from '../src/oracleIRExecutor.js';
import { parseOracleTextToIR } from '../src/oracleIRParser.js';
import { asGameState } from './helpers/gameStateFixture';

const p1 = 'p1' as PlayerID;
const EFFECT = 'you may discard a land card. If you do, create a 2/2 green Wolf creature token.';

function steps() {
  return parseOracleTextToIR(EFFECT, 'Pack Guardian').abilities.flatMap((ability) => ability.steps || []);
}

function state() {
  return asGameState({
    players: [{
      id: p1,
      hand: [
        { id: 'island', name: 'Island', type_line: 'Basic Land — Island' },
        { id: 'bear', name: 'Grizzly Bears', type_line: 'Creature — Bear' },
      ],
    }],
    battlefield: [],
  });
}

describe('you may discard a land card, and if you do, create a Wolf', () => {
  it('parses the discard as one land card', () => {
    const discard = steps().find((step) => step.kind === 'discard') as any;
    expect(discard.amount).toEqual({ kind: 'number', value: 1 });
    expect(discard.target).toMatchObject({ text: 'land card' });
    expect(discard.optional).toBe(true);
  });

  it('discards the chosen land and creates the Wolf', () => {
    const result = applyOracleIRStepsToGameState(state(), steps(), {
      controllerId: p1,
      sourceId: 'pack',
      sourceName: 'Pack Guardian',
      selectorContext: { chosenObjectIds: ['island'] },
      interactivePlayerChoices: false,
    }, { allowOptional: true });

    expect((result.automationGaps || []).map((gap) => gap.reasonCode)).toEqual([]);
    const hand = ((result.state as any).players[0].hand as any[]).map((card) => card.name);
    expect(hand).toEqual(['Grizzly Bears']);
    const names = ((result.state as any).battlefield as any[]).map((permanent) => permanent.card?.name || permanent.name);
    expect(names).toContain('Wolf');
  });

  it('does not discard a nonland that was offered by mistake', () => {
    const result = applyOracleIRStepsToGameState(state(), steps(), {
      controllerId: p1,
      sourceId: 'pack',
      sourceName: 'Pack Guardian',
      selectorContext: { chosenObjectIds: ['bear'] },
      interactivePlayerChoices: true,
    }, { allowOptional: true, haltOnPlayerChoiceRequired: true });

    const hand = ((result.state as any).players[0].hand as any[]).map((card) => card.name);
    expect(hand).toEqual(['Island', 'Grizzly Bears']);
    expect((result.state as any).battlefield).toEqual([]);
    expect((result.pendingContinuationSteps || []).map((step) => step.kind)).toEqual(['conditional']);
  });

  it('creates the Wolf when the answered discard resumes If you do', () => {
    const conditional = steps().find((step) => step.kind === 'conditional');
    const result = applyOracleIRStepsToGameState(state(), conditional ? [conditional] : [], {
      controllerId: p1,
      sourceId: 'pack',
      sourceName: 'Pack Guardian',
      referenceAmount: 1,
      selectorContext: { discardSelectionAnswered: true } as any,
      interactivePlayerChoices: false,
    }, { allowOptional: true });

    const names = ((result.state as any).battlefield as any[]).map((permanent) => permanent.card?.name || permanent.name);
    expect(names).toContain('Wolf');
  });
});
