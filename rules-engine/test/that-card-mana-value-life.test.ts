import { describe, expect, it } from 'vitest';

import type { GameState, PlayerID } from '../../shared/src';
import { applyOracleIRStepsToGameState, buildOracleIRExecutionContext } from '../src/oracleIRExecutor.js';
import { collectOracleEffectSteps } from '../../server/src/state/modules/trigger-runtime-wiring.js';

describe("gain life equal to that card's mana value", () => {
  it("loses that much life when Sheoldred's Restoration is not kicked", () => {
    const steps = collectOracleEffectSteps(
      "Return target creature card from your graveyard to the battlefield. If this spell was kicked, you gain life equal to that card's mana value. Otherwise, you lose that much life.",
      "Sheoldred's Restoration",
    );
    const board = state();
    const result = applyOracleIRStepsToGameState(
      board,
      steps,
      buildOracleIRExecutionContext({
        controllerId: p1,
        sourceId: 'sheoldred',
        sourceName: "Sheoldred's Restoration",
        sourceObjectType: 'spell',
        selectorContext: { chosenObjectIds: ['p1-bears'] },
      }),
      { allowOptional: true },
    );
    const you = (result.state as GameState).players?.find((player) => player.id === p1) as any;
    expect(you.life).toBe(38);
    expect((result.automationGaps || []).some((gap) => gap.reasonCode === 'unknown_amount')).toBe(false);
  });

  const p1 = 'p1' as PlayerID;
  const p2 = 'p2' as PlayerID;
  const effect = "Return target card from your graveyard to your hand. You gain life equal to that card's mana value.";

  function state(): GameState {
    return {
      players: [
        {
          id: p1,
          life: 40,
          hand: [],
          graveyard: [
            { id: 'p1-bears', name: 'Grizzly Bears', type_line: 'Creature — Bear', mana_cost: '{1}{G}', cmc: 2 },
            { id: 'p1-bolt', name: 'Lightning Bolt', type_line: 'Instant', mana_cost: '{R}', cmc: 1 },
          ],
          exile: [],
        },
        {
          id: p2,
          life: 40,
          hand: [],
          graveyard: [
            { id: 'p2-giant', name: 'Hill Giant', type_line: 'Creature — Giant', mana_cost: '{3}{R}', cmc: 4 },
          ],
          exile: [],
        },
      ],
      life: { p1: 40, p2: 40 },
    } as unknown as GameState;
  }

  it('returns the chosen card and gains its mana value', () => {
    const steps = collectOracleEffectSteps(effect, 'Healing Technique');
    const result = applyOracleIRStepsToGameState(
      state(),
      steps,
      buildOracleIRExecutionContext({
        controllerId: p1,
        sourceId: 'heal',
        sourceName: 'Healing Technique',
        sourceObjectType: 'spell',
        selectorContext: { chosenObjectIds: ['p1-bears'] },
      }),
      { allowOptional: true },
    );
    const you = (result.state as GameState).players?.find((player) => player.id === p1) as any;
    expect(you.hand.map((card: any) => card.id)).toEqual(['p1-bears']);
    expect(you.graveyard.map((card: any) => card.id)).toEqual(['p1-bolt']);
    expect(you.life).toBe(42);
    expect((result.automationGaps || []).map((gap) => `${gap.stepKind}|${gap.reasonCode}`)).toEqual([]);
  });

  it('does not ask again when the copied target is not in the new controller graveyard', () => {
    const steps = collectOracleEffectSteps(effect, 'Healing Technique');
    const board = state();
    const you = board.players?.find((player) => player.id === p1) as any;
    you.hand = [you.graveyard[0]];
    you.graveyard = [you.graveyard[1]];
    const result = applyOracleIRStepsToGameState(
      board,
      steps,
      buildOracleIRExecutionContext({
        controllerId: p2,
        sourceId: 'heal-copy',
        sourceName: 'Healing Technique',
        sourceObjectType: 'spell',
        selectorContext: { chosenObjectIds: ['p1-bears'] },
      }),
      { allowOptional: true },
    );
    const opp = (result.state as GameState).players?.find((player) => player.id === p2) as any;
    expect(opp.graveyard.map((card: any) => card.id)).toEqual(['p2-giant']);
    expect(opp.hand).toHaveLength(0);
    expect(opp.life).toBe(40);
    expect((result.automationGaps || []).some((gap) => gap.reasonCode === 'player_choice_required')).toBe(false);
    expect((result.automationGaps || []).some((gap) => gap.reasonCode === 'unknown_amount')).toBe(false);
  });

  it('leaves the original graveyard card when the copy controller does not own it', () => {
    const steps = collectOracleEffectSteps(effect, 'Healing Technique');
    const result = applyOracleIRStepsToGameState(
      state(),
      steps,
      buildOracleIRExecutionContext({
        controllerId: p2,
        sourceId: 'heal-copy',
        sourceName: 'Healing Technique',
        sourceObjectType: 'spell',
        selectorContext: { chosenObjectIds: ['p1-bears'] },
      }),
      { allowOptional: true },
    );
    const you = (result.state as GameState).players?.find((player) => player.id === p1) as any;
    const opp = (result.state as GameState).players?.find((player) => player.id === p2) as any;
    expect(you.graveyard.map((card: any) => card.id)).toEqual(['p1-bears', 'p1-bolt']);
    expect(opp.graveyard.map((card: any) => card.id)).toEqual(['p2-giant']);
    expect(opp.life).toBe(40);
    expect((result.automationGaps || []).map((gap) => gap.reasonCode)).toEqual([]);
  });
});
