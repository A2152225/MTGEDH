import { describe, expect, it } from 'vitest';

import type { GameState, PlayerID } from '../../shared/src';
import { applyOracleIRStepsToGameState } from '../src/oracleIRExecutor.js';
import { parseOracleTextToIR } from '../src/oracleIRParser.js';
import { collectOracleEffectSteps } from '../../server/src/state/modules/trigger-runtime-wiring.js';
import { asGameState } from './helpers/gameStateFixture';

const p1 = 'p1' as PlayerID;
const p2 = 'p2' as PlayerID;

describe('Oracle IR shuffle_zones_into_library', () => {
  it('empties state.zones hand and graveyard before Echo of Eons draws seven', () => {
    const ir = parseOracleTextToIR(
      'Each player shuffles their hand and graveyard into their library, then draws seven cards.',
      'Echo of Eons',
    );
    const steps = ir.abilities?.[0]?.steps || [];
    const p1Hand = [{ id: 'p1_hand_1', name: 'Opt', type_line: 'Instant' }];
    const p1Graveyard = [{ id: 'p1_gy_1', name: 'Shock', type_line: 'Instant' }];
    const p1Library = Array.from({ length: 10 }, (_, index) => ({
      id: `p1_lib_${index}`,
      name: `P1 Library ${index}`,
      type_line: 'Instant',
    }));
    const p2Hand = [{ id: 'p2_hand_1', name: 'Bolt', type_line: 'Instant' }];
    const p2Graveyard = [{ id: 'p2_gy_1', name: 'Counterspell', type_line: 'Instant' }];
    const p2Library = Array.from({ length: 10 }, (_, index) => ({
      id: `p2_lib_${index}`,
      name: `P2 Library ${index}`,
      type_line: 'Instant',
    }));

    const state = asGameState({
      players: [
        { id: p1, hand: [...p1Hand], graveyard: [...p1Graveyard], library: [...p1Library] },
        { id: p2, hand: [...p2Hand], graveyard: [...p2Graveyard], library: [...p2Library] },
      ],
      zones: {
        [p1]: {
          hand: [...p1Hand],
          graveyard: [...p1Graveyard],
          library: [...p1Library],
        },
        [p2]: {
          hand: [...p2Hand],
          graveyard: [...p2Graveyard],
          library: [...p2Library],
        },
      },
      battlefield: [],
    });

    const result = applyOracleIRStepsToGameState(state, steps, {
      controllerId: p1,
      sourceId: 'echo_1',
      sourceName: 'Echo of Eons',
    });

    expect(result.appliedSteps?.map((step) => step.kind)).toEqual([
      'shuffle_zones_into_library',
      'draw',
    ]);
    expect((result.state as any).zones?.[p1]?.hand).toHaveLength(7);
    expect((result.state as any).zones?.[p2]?.hand).toHaveLength(7);
    expect((result.state as any).zones?.[p1]?.graveyard).toHaveLength(0);
    expect((result.state as any).zones?.[p2]?.graveyard).toHaveLength(0);
    expect((result.state as any).players.find((entry: any) => entry.id === p1)?.hand).toHaveLength(7);
  });

  it('mills the number of cards shuffled from the graveyard', () => {
    const steps = collectOracleEffectSteps(
      'Shuffle all cards from your graveyard into your library. Target player mills that many cards.',
      'Psychic Spiral',
    );
    const graveyard = [
      { id: 'gy1', name: 'Grizzly Bears', type_line: 'Creature — Bear' },
      { id: 'gy2', name: 'Lightning Bolt', type_line: 'Instant' },
      { id: 'gy3', name: 'Forest', type_line: 'Basic Land — Forest' },
      { id: 'gy4', name: 'Memnite', type_line: 'Artifact Creature — Myr' },
    ];
    const p1Library = [{ id: 'p1lib', name: 'Island', type_line: 'Basic Land — Island' }];
    const p2Library = Array.from({ length: 6 }, (_, index) => ({
      id: `p2lib${index}`,
      name: `Card ${index}`,
      type_line: 'Instant',
    }));
    const state = asGameState({
      players: [
        { id: p1, hand: [], graveyard: [...graveyard], library: [...p1Library] },
        { id: p2, hand: [], graveyard: [], library: [...p2Library] },
      ],
      zones: {
        [p1]: { hand: [], graveyard: [...graveyard], library: [...p1Library] },
        [p2]: { hand: [], graveyard: [], library: [...p2Library] },
      },
      battlefield: [],
    });

    const result = applyOracleIRStepsToGameState(state, steps, {
      controllerId: p1,
      sourceId: 'spiral',
      sourceName: 'Psychic Spiral',
      selectorContext: { targetPlayerId: p2 },
    });

    expect(result.appliedSteps?.map((step) => step.kind)).toEqual([
      'move_zone',
      'mill',
    ]);
    expect((result.automationGaps || []).map((gap) => gap.reasonCode)).toEqual([]);
    const you = (result.state as any).players.find((entry: any) => entry.id === p1);
    expect(you.graveyard).toEqual([]);
    expect(you.library).toHaveLength(5);
    expect((result.state as any).zones?.[p2]?.graveyard).toHaveLength(4);
    expect((result.state as any).zones?.[p2]?.library).toHaveLength(2);
  });

  it('mills zero when the graveyard was empty and does not leave an unknown amount', () => {
    const steps = collectOracleEffectSteps(
      'Shuffle all cards from your graveyard into your library. Target player mills that many cards.',
      'Psychic Spiral',
    );
    const p2Library = [{ id: 'stay', name: 'Island', type_line: 'Basic Land — Island' }];
    const state = asGameState({
      players: [
        { id: p1, hand: [], graveyard: [], library: [] },
        { id: p2, hand: [], graveyard: [], library: [...p2Library] },
      ],
      zones: {
        [p1]: { hand: [], graveyard: [], library: [] },
        [p2]: { hand: [], graveyard: [], library: [...p2Library] },
      },
      battlefield: [],
    });
    const result = applyOracleIRStepsToGameState(state, steps, {
      controllerId: p1,
      sourceId: 'spiral',
      sourceName: 'Psychic Spiral',
      selectorContext: { targetPlayerId: p2 },
    });
    expect(result.appliedSteps?.map((step) => step.kind)).toContain('mill');
    expect((result.automationGaps || []).some((gap) => gap.reasonCode === 'unknown_amount')).toBe(false);
    expect((result.state as any).zones?.[p2]?.library).toHaveLength(1);
    expect((result.state as any).zones?.[p2]?.graveyard).toEqual([]);
  });
});
