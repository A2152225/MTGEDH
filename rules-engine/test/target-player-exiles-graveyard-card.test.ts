import { describe, expect, it } from 'vitest';

import type { GameState, PlayerID } from '../../shared/src';
import { applyOracleIRStepsToGameState, buildOracleIRExecutionContext } from '../src/oracleIRExecutor.js';
import { buildMoveZoneSelectionOptions } from '../src/oracleIRExecutorPlayerSelectionOptions.js';
import { collectOracleEffectSteps } from '../../server/src/state/modules/trigger-runtime-wiring.js';

describe('target player exiles a card from their graveyard', () => {
  const p1 = 'p1' as PlayerID;
  const p2 = 'p2' as PlayerID;
  const effect = 'Target player exiles a card from their graveyard.';

  function state(): GameState {
    return {
      players: [
        {
          id: p1,
          graveyard: [
            { id: 'p1-bears', name: 'Grizzly Bears', type_line: 'Creature — Bear' },
            { id: 'p1-bolt', name: 'Lightning Bolt', type_line: 'Instant' },
          ],
          exile: [],
        },
        {
          id: p2,
          graveyard: [
            { id: 'p2-giant', name: 'Hill Giant', type_line: 'Creature — Giant' },
            { id: 'p2-forest', name: 'Forest', type_line: 'Basic Land — Forest' },
          ],
          exile: [],
        },
      ],
    } as GameState;
  }

  function ctx(chosen?: string) {
    return buildOracleIRExecutionContext({
      controllerId: p1,
      sourceId: 'claws',
      sourceName: 'Scrabbling Claws',
      sourceObjectType: 'ability',
      targetPlayerId: p2,
      selectorContext: {
        targetPlayerId: p2,
        ...(chosen ? { chosenObjectIds: [chosen] } : {}),
      },
    });
  }

  it('asks the target player for one card from that graveyard', () => {
    const steps = collectOracleEffectSteps(effect, 'Scrabbling Claws');
    const move = steps.find((step) => step.kind === 'move_zone');
    expect(move).toBeTruthy();
    const built = buildMoveZoneSelectionOptions(state(), move as any, ctx());
    expect(built?.searchZone).toBe('graveyard');
    expect(built?.playerId).toBe(p2);
    expect(built?.destination).toBe('exile');
    expect(built?.minSelections).toBe(1);
    expect(built?.maxSelections).toBe(1);
    expect(built?.selectableCardIds).toEqual(['p2-giant', 'p2-forest']);
  });

  it('exiles the card the target player chose', () => {
    const steps = collectOracleEffectSteps(effect, 'Scrabbling Claws');
    const waiting = applyOracleIRStepsToGameState(state(), steps, ctx(), { allowOptional: true });
    expect((waiting.automationGaps || []).some((gap) => gap.reasonCode === 'player_choice_required')).toBe(true);

    const result = applyOracleIRStepsToGameState(state(), steps, ctx('p2-forest'), { allowOptional: true });
    const next = result.state as GameState;
    const owner = next.players?.find((player) => player.id === p2) as any;
    expect(owner.graveyard.map((card: any) => card.id)).toEqual(['p2-giant']);
    expect(owner.exile.map((card: any) => card.id)).toEqual(['p2-forest']);
    expect((result.automationGaps || []).some((gap) => gap.reasonCode === 'player_choice_required')).toBe(false);
    const yours = next.players?.find((player) => player.id === p1) as any;
    expect(yours.graveyard).toHaveLength(2);
  });

  it('exiles from the targeted opponent graveyard', () => {
    const steps = collectOracleEffectSteps('Target opponent exiles a card from their graveyard.', 'Grave Birthing');
    const move = steps.find((step) => step.kind === 'move_zone');
    const opponentCtx = buildOracleIRExecutionContext({
      controllerId: p1,
      sourceId: 'birthing',
      sourceName: 'Grave Birthing',
      sourceObjectType: 'spell',
      targetPlayerId: p2,
      selectorContext: { targetPlayerId: p2, targetOpponentId: p2, chosenObjectIds: ['p2-forest'] },
    });
    const built = buildMoveZoneSelectionOptions(state(), move as any, buildOracleIRExecutionContext({
      controllerId: p1,
      sourceId: 'birthing',
      sourceName: 'Grave Birthing',
      sourceObjectType: 'spell',
      targetPlayerId: p2,
      selectorContext: { targetOpponentId: p2 },
    }));
    expect(built?.playerId).toBe(p2);
    expect(built?.searchZone).toBe('graveyard');

    const result = applyOracleIRStepsToGameState(state(), steps, opponentCtx, { allowOptional: true });
    const owner = (result.state as GameState).players?.find((player) => player.id === p2) as any;
    expect(owner.exile.map((card: any) => card.id)).toEqual(['p2-forest']);
    expect((result.automationGaps || []).some((gap) => gap.reasonCode === 'player_choice_required')).toBe(false);
  });

  it('exiles one card from each player, and only from opponents when the text says each opponent', () => {
    const eachPlayer = collectOracleEffectSteps('Each player exiles a card from their graveyard.', 'Augusta, Order Returned');
    const eachResult = applyOracleIRStepsToGameState(state(), eachPlayer, ctx(), { allowOptional: true });
    const afterEach = eachResult.state as GameState;
    for (const id of [p1, p2]) {
      const player = afterEach.players?.find((entry) => entry.id === id) as any;
      expect(player.graveyard).toHaveLength(1);
      expect(player.exile).toHaveLength(1);
    }
    expect((eachResult.automationGaps || []).some((gap) => gap.reasonCode === 'unsupported_selector')).toBe(false);

    const eachOpponent = collectOracleEffectSteps('Each opponent exiles a card from their graveyard.', 'S.S. Botany Bay');
    const opponentResult = applyOracleIRStepsToGameState(state(), eachOpponent, ctx(), { allowOptional: true });
    const afterOpponent = opponentResult.state as GameState;
    const you = afterOpponent.players?.find((entry) => entry.id === p1) as any;
    const opp = afterOpponent.players?.find((entry) => entry.id === p2) as any;
    expect(you.graveyard).toHaveLength(2);
    expect(you.exile).toHaveLength(0);
    expect(opp.graveyard).toHaveLength(1);
    expect(opp.exile).toHaveLength(1);
    expect((opponentResult.automationGaps || []).some((gap) => gap.reasonCode === 'unsupported_selector')).toBe(false);
  });
});
