import { describe, expect, it } from 'vitest';

import type { GameState, PlayerID } from '../../shared/src';
import { applyOracleIRStepsToGameState, buildOracleIRExecutionContext } from '../src/oracleIRExecutor.js';
import { collectOracleEffectSteps } from '../../server/src/state/modules/trigger-runtime-wiring.js';

describe("life from a creature chosen out of a revealed hand", () => {
  const p1 = 'p1' as PlayerID;
  const p2 = 'p2' as PlayerID;

  function state(): GameState {
    return {
      players: [
        { id: p1, life: 40, hand: [], graveyard: [], exile: [] },
        {
          id: p2,
          life: 40,
          hand: [
            { id: 'island', name: 'Island', type_line: 'Basic Land — Island' },
            { id: 'bears', name: 'Grizzly Bears', type_line: 'Creature — Bear', mana_cost: '{1}{G}', power: '2', toughness: '2' },
            { id: 'bolt', name: 'Lightning Bolt', type_line: 'Instant', mana_cost: '{R}' },
          ],
          graveyard: [],
          exile: [],
        },
      ],
      battlefield: [],
      stack: [],
    } as unknown as GameState;
  }

  it("gains life equal to the chosen creature's toughness, then that player discards it", () => {
    const steps = collectOracleEffectSteps(
      "Target opponent reveals their hand. You choose a green or white creature card from it. You gain life equal to that creature card's toughness, then that player discards that card.",
      "Talara's Bane",
    );
    const result = applyOracleIRStepsToGameState(
      state(),
      steps,
      buildOracleIRExecutionContext({
        controllerId: p1,
        sourceId: 'talara',
        sourceName: "Talara's Bane",
        sourceObjectType: 'spell',
        targetOpponentId: p2,
        selectorContext: { targetOpponentId: p2 },
      }),
      { allowOptional: true },
    );
    const you = result.state.players.find((player) => player.id === p1) as any;
    const opponent = result.state.players.find((player) => player.id === p2) as any;
    expect(you.life).toBe(42);
    expect(opponent.hand.map((card: any) => card.name).sort()).toEqual(['Island', 'Lightning Bolt']);
    expect(opponent.graveyard.map((card: any) => card.name)).toEqual(['Grizzly Bears']);
    expect(result.automationGaps || []).toEqual([]);
  });

  it('discards the chosen creature and does not also incubate', () => {
    const steps = collectOracleEffectSteps(
      'Target opponent reveals their hand. You may choose a creature or battle card from it. If you do, that player discards that card. If you don\'t, incubate 3. (Create an Incubator token with three +1/+1 counters on it and "{2}: Transform this token." It transforms into a 0/0 Phyrexian artifact creature.)',
      'Traumatic Revelation',
    );
    const result = applyOracleIRStepsToGameState(
      state(),
      steps,
      buildOracleIRExecutionContext({
        controllerId: p1,
        sourceId: 'trauma',
        sourceName: 'Traumatic Revelation',
        sourceObjectType: 'spell',
        targetOpponentId: p2,
        selectorContext: { targetOpponentId: p2 },
      }),
      { allowOptional: true },
    );
    const opponent = result.state.players.find((player) => player.id === p2) as any;
    const tokens = ((result.state as any).battlefield || []).filter((perm: any) => /incubator/i.test(String(perm?.card?.name || perm?.name || perm?.card?.type_line || '')));
    expect(opponent.hand.map((card: any) => card.name).sort()).toEqual(['Island', 'Lightning Bolt']);
    expect(opponent.graveyard.map((card: any) => card.name)).toEqual(['Grizzly Bears']);
    expect(tokens).toEqual([]);
  });

  it('incubates when the revealed hand has no creature or battle', () => {
    const board = state();
    const opponent = board.players.find((player) => player.id === p2) as any;
    opponent.hand = opponent.hand.filter((card: any) => card.id !== 'bears');
    const steps = collectOracleEffectSteps(
      "Target opponent reveals their hand. You may choose a creature or battle card from it. If you do, that player discards that card. If you don't, incubate 3.",
      'Traumatic Revelation',
    );
    const result = applyOracleIRStepsToGameState(
      board,
      steps,
      buildOracleIRExecutionContext({
        controllerId: p1,
        sourceId: 'trauma',
        sourceName: 'Traumatic Revelation',
        sourceObjectType: 'spell',
        targetOpponentId: p2,
        selectorContext: { targetOpponentId: p2 },
      }),
      { allowOptional: true },
    );
    const after = result.state.players.find((player) => player.id === p2) as any;
    const tokens = ((result.state as any).battlefield || []).filter((perm: any) => /incubator/i.test(String(perm?.card?.name || perm?.name || perm?.card?.type_line || '')));
    expect(after.hand.map((card: any) => card.name).sort()).toEqual(['Island', 'Lightning Bolt']);
    expect(after.graveyard).toEqual([]);
    expect(tokens.length).toBe(1);
  });
});
