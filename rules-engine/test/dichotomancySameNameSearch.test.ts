import { describe, expect, it } from 'vitest';

import type { PlayerID } from '../../shared/src';
import { applyOracleIRStepsToGameState } from '../src/oracleIRExecutor.js';
import { parseOracleTextToIR } from '../src/oracleIRParser.js';
import { asGameState } from './helpers/gameStateFixture';

const p1 = 'p1' as PlayerID;
const p2 = 'p2' as PlayerID;
const ORACLE = "For each tapped nonland permanent target opponent controls, search that player's library for a card with the same name as that permanent. Put those cards onto the battlefield under your control, then that player shuffles.";

function permanent(id: string, name: string, typeLine: string, tapped: boolean) {
  return {
    id,
    name,
    controller: p2,
    owner: p2,
    tapped,
    card: { id, name, type_line: typeLine },
  };
}

function card(id: string, name: string, typeLine: string) {
  return { id, name, type_line: typeLine };
}

function libraryOf(cards: ReturnType<typeof card>[]) {
  return {
    players: [
      { id: p1, hand: [], graveyard: [], library: [] },
      { id: p2, hand: [], graveyard: [], library: cards },
    ],
    zones: {
      [p2]: { hand: [], graveyard: [], library: cards },
    },
  };
}

describe('for each permanent, search for a card with the same name', () => {
  it('parses as one search of the opponent library onto the battlefield', () => {
    const steps = parseOracleTextToIR(ORACLE, 'Dichotomancy').abilities.flatMap((ability) => ability.steps || []);
    expect(steps.map((step) => step.kind)).toEqual(['search_library']);
    expect((steps[0] as { destination?: string }).destination).toBe('battlefield');
    expect((steps[0] as { who?: { kind?: string } }).who?.kind).toBe('target_opponent');
    expect(String((steps[0] as { criteria?: { text?: string } }).criteria?.text || '')).toBe(
      'one card with the same name as each tapped nonland permanent target opponent controls',
    );
  });

  it('puts one copy under your control for each tapped nonland the opponent controls', () => {
    const steps = parseOracleTextToIR(ORACLE, 'Dichotomancy').abilities.flatMap((ability) => ability.steps || []);
    const library = [
      card('lib-bear', 'Grizzly Bears', 'Creature — Bear'),
      card('lib-bear-2', 'Grizzly Bears', 'Creature — Bear'),
      card('lib-memnite', 'Memnite', 'Artifact Creature — Construct'),
      card('lib-forest', 'Forest', 'Basic Land — Forest'),
    ];
    const state = asGameState({
      ...libraryOf(library),
      battlefield: [
        permanent('bf-bear', 'Grizzly Bears', 'Creature — Bear', true),
        permanent('bf-bear-b', 'Grizzly Bears', 'Creature — Bear', true),
        permanent('bf-memnite', 'Memnite', 'Artifact Creature — Construct', false),
        permanent('bf-plains', 'Plains', 'Basic Land — Plains', true),
      ],
    });
    const result = applyOracleIRStepsToGameState(state, steps, {
      controllerId: p1,
      sourceId: 'dichotomancy',
      sourceName: 'Dichotomancy',
      targetOpponentId: p2,
      selectorContext: { targetOpponentId: p2 },
      interactivePlayerChoices: false,
    }, { allowOptional: true });

    expect((result.automationGaps || []).map((gap) => gap.reasonCode)).toEqual([]);
    const entered = ((result.state as any).battlefield as any[]).filter((entry) => entry.controller === p1);
    expect(entered.map((entry) => entry.card?.name || entry.name).sort()).toEqual(['Grizzly Bears', 'Grizzly Bears']);
    expect(entered.every((entry) => entry.owner === p2 || entry.card?.owner === p2 || entry.ownerId === p2)).toBe(true);
    const opponent = (result.state as any).players.find((entry: any) => entry.id === p2);
    expect(opponent.library.map((entry: any) => entry.name).sort()).toEqual(['Forest', 'Memnite']);
  });

  it('shuffles and does not fail when the library has no matching names', () => {
    const steps = parseOracleTextToIR(ORACLE, 'Dichotomancy').abilities.flatMap((ability) => ability.steps || []);
    const library = [card('lib-forest', 'Forest', 'Basic Land — Forest')];
    const state = asGameState({
      ...libraryOf(library),
      battlefield: [permanent('bf-bear', 'Grizzly Bears', 'Creature — Bear', true)],
    });
    const result = applyOracleIRStepsToGameState(state, steps, {
      controllerId: p1,
      sourceId: 'dichotomancy',
      sourceName: 'Dichotomancy',
      targetOpponentId: p2,
      selectorContext: { targetOpponentId: p2 },
      interactivePlayerChoices: false,
    }, { allowOptional: true });

    expect((result.skippedSteps || []).map((step) => step.kind)).toEqual([]);
    expect((result.automationGaps || []).map((gap) => gap.reasonCode)).toEqual([]);
    const entered = ((result.state as any).battlefield as any[]).filter((entry) => entry.controller === p1);
    expect(entered).toEqual([]);
    const opponent = (result.state as any).players.find((entry: any) => entry.id === p2);
    expect(opponent.library.map((entry: any) => entry.name)).toEqual(['Forest']);
  });
});
