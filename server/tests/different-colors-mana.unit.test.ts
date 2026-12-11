import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { PlayerID } from '../../shared/src/index.js';
import { createGameIfNotExists, deleteGame, getEvents, initDb } from '../src/db/index.js';
import { parseManaSpendRestrictionFromOracle } from '../src/state/modules/mana-abilities.js';
import { buildDifferentColorsManaChoiceFields } from '../src/state/modules/differentColorsMana.js';
import { createInitialGameState } from '../src/state/gameState.js';
import { ResolutionQueueManager, ResolutionStepType } from '../src/state/resolution/index.js';
import { tryHandleActivateGenericMana } from '../src/socket/interaction-handlers/interactionActivateGenericMana.js';
import { handleManaColorSelectionResponse } from '../src/socket/resolution-handlers/manaColorSelectionResponseHandlers.js';
import { canUseRestrictedMana } from '../src/socket/util.js';
import { exactManaSpendRestrictionAllowsPurpose } from '../src/state/modules/mana-check-handlers/manaCheckExactSources.js';

const BEACON_LINE = 'Add two mana of different colors. Spend this mana only to cast planeswalker spells.';
const VESSEL_LINE = '{T}: Add two mana of different colors.';

const io = { to: () => ({ emit: () => undefined }), emit: () => undefined, sockets: { sockets: new Map() } } as any;

describe('two mana of different colors', () => {
  beforeAll(async () => {
    await initDb();
  });

  afterAll(() => {
    deleteGame('different_colors_beacon');
    deleteGame('different_colors_beacon_replay');
  });

  it('asks for two different colors and keeps a planeswalker-only restriction on that ability', () => {
    expect(parseManaSpendRestrictionFromOracle(BEACON_LINE)).toEqual({ restriction: 'planeswalker_spells' });
    expect(parseManaSpendRestrictionFromOracle('{T}: Add {C}.')).toBeNull();

    const beacon = buildDifferentColorsManaChoiceFields(BEACON_LINE, 'Interplanar Beacon');
    expect(beacon).toMatchObject({
      selectionKind: 'distribution',
      totalAmount: 2,
      requireDistinctColors: true,
      allowedColors: ['W', 'U', 'B', 'R', 'G'],
      manaRestriction: 'planeswalker_spells',
    });
    expect(buildDifferentColorsManaChoiceFields(VESSEL_LINE, 'Firemind Vessel')).toMatchObject({
      totalAmount: 2,
      requireDistinctColors: true,
    });
    expect(buildDifferentColorsManaChoiceFields(VESSEL_LINE, 'Firemind Vessel')?.manaRestriction).toBeUndefined();

    const entry = { type: 'white' as const, amount: 1, restriction: 'planeswalker_spells' as const };
    expect(canUseRestrictedMana(entry, { isPlaneswalker: true })).toBe(true);
    expect(canUseRestrictedMana(entry, { isCreature: true })).toBe(false);
    expect(exactManaSpendRestrictionAllowsPurpose(
      { restriction: 'planeswalker_spells' },
      { isPlaneswalker: true },
    )).toBe(true);
    expect(exactManaSpendRestrictionAllowsPurpose(
      { restriction: 'planeswalker_spells' },
      { isCreature: true },
    )).toBe(false);
  });

  it('queues the color distribution from the mana ability that has no generic cost', async () => {
    const gameId = 'different_colors_vessel';
    ResolutionQueueManager.removeQueue(gameId);
    const permanent = {
      id: 'vessel_1',
      controller: 'p1',
      tapped: false,
      card: {
        name: 'Firemind Vessel',
        type_line: 'Artifact',
        oracle_text: 'This artifact enters tapped.\n{T}: Add two mana of different colors.',
      },
    };
    const game: any = {
      gameId,
      seq: 0,
      state: {
        battlefield: [permanent],
        manaPool: { p1: { white: 0, blue: 0, black: 0, red: 0, green: 0, colorless: 0 } },
        players: [{ id: 'p1', name: 'P1', life: 40 }],
      },
      bumpSeq: () => {},
    };
    const handled = await tryHandleActivateGenericMana({
      io,
      socket: { emit: () => undefined, data: { playerId: 'p1' } },
      game,
      gameId,
      pid: 'p1',
      permanentId: 'vessel_1',
      abilityId: 'vessel-ability-1',
      selectedXValue: undefined,
      permanent,
      card: permanent.card,
      cardName: 'Firemind Vessel',
      typeLine: 'Artifact',
    } as any, {
      pendingLifePaymentForCost: 0,
      pendingManaLifeLossAmount: 0,
      pendingManaLifeLossIsDamage: false,
      manaGrantsCreatureSpellHasteUntilEndOfTurn: false,
      persistedStackItemId: undefined,
      tappedPermanentsForCost: [],
      sacrificedPermanentsForCost: [],
      recordedAddedMana: {},
      removedCountersForCost: [],
      pendingCounterRemovals: [],
      pendingEnergyPaymentForCost: 0,
      energyPaidForCost: 0,
    } as any, {
      abilityText: 'Add two mana of different colors.',
      requiresTap: true,
      requiresUntap: false,
      manaCost: '{T}',
      requiresSelfExert: false,
      sacrificeType: null,
      isPowerUpActivation: false,
      powerUpAbilityIndex: 0,
      selectedAbilityIndex: 1,
      selectedAbilityFullText: VESSEL_LINE,
      selectedAbilityOracleLine: '{T}: Add two mana of different colors.',
      isExhaustActivation: false,
      isBoastAbility: false,
      oncePerTurnActivatedEffect: '',
      resolvedAbilityText: 'Add two mana of different colors.',
      resolvedActivatedAbilityText: '{T}: Add two mana of different colors.',
    } as any, () => {});
    expect(handled).toBe(true);
    expect(game.state.manaPool.p1.colorless).toBe(0);
    const step = ResolutionQueueManager.getStepsForPlayer(gameId, 'p1' as PlayerID)
      .find((entry) => entry.type === ResolutionStepType.MANA_COLOR_SELECTION) as any;
    expect(step?.requireDistinctColors).toBe(true);
    expect(step?.totalAmount).toBe(2);
    expect(step?.manaRestriction).toBeUndefined();
    ResolutionQueueManager.removeQueue(gameId);
  });

  it('rejects one color twice, adds two restricted colors once, and replays that mana once', async () => {
    const gameId = 'different_colors_beacon';
    createGameIfNotExists(gameId, 'commander', 40);
    const game = createInitialGameState(gameId);
    const p1 = 'p1' as PlayerID;
    game.applyEvent!({ type: 'join', playerId: p1, name: 'P1' } as any);
    const state = game.state as any;
    state.manaPool = { [p1]: { white: 0, blue: 0, black: 0, red: 0, green: 0, colorless: 0 } };
    state.battlefield = [{
      id: 'beacon_1',
      controller: p1,
      tapped: true,
      card: { name: 'Interplanar Beacon', type_line: 'Land', oracle_text: BEACON_LINE },
    }];
    const step: any = {
      id: 'beacon_colors',
      type: ResolutionStepType.MANA_COLOR_SELECTION,
      playerId: p1,
      sourceId: 'beacon_1',
      permanentId: 'beacon_1',
      cardName: 'Interplanar Beacon',
      abilityId: 'beacon-ability-1',
      selectionKind: 'distribution',
      totalAmount: 2,
      amount: 2,
      allowedColors: ['W', 'U', 'B', 'R', 'G'],
      availableColors: ['W', 'U', 'B', 'R', 'G'],
      requireDistinctColors: true,
      manaRestriction: 'planeswalker_spells',
    };

    await handleManaColorSelectionResponse(io, game, gameId, step, {
      stepId: step.id,
      playerId: p1,
      selections: { W: 2 },
      cancelled: false,
      timestamp: Date.now(),
    });
    expect(state.manaPool[p1].white).toBe(0);
    expect(state.manaPool[p1].restricted || []).toEqual([]);

    await handleManaColorSelectionResponse(io, game, gameId, step, {
      stepId: step.id,
      playerId: p1,
      selections: { W: 1, U: 1 },
      cancelled: false,
      timestamp: Date.now(),
    });
    expect(state.manaPool[p1].white).toBe(0);
    expect(state.manaPool[p1].blue).toBe(0);
    const restricted = state.manaPool[p1].restricted as Array<{ type: string; amount: number; restriction: string }>;
    expect(restricted.map((entry) => `${entry.type}:${entry.amount}:${entry.restriction}`).sort()).toEqual([
      'blue:1:planeswalker_spells',
      'white:1:planeswalker_spells',
    ]);

    const saved = getEvents(gameId).filter((event: any) => event.type === 'activateManaAbility');
    expect(saved.length).toBe(1);
    const replay = createInitialGameState('different_colors_beacon_replay');
    replay.applyEvent!({ type: 'join', playerId: p1, name: 'P1' } as any);
    const replayState = replay.state as any;
    replayState.battlefield = [{
      id: 'beacon_1',
      controller: p1,
      tapped: true,
      card: { name: 'Interplanar Beacon', type_line: 'Land', oracle_text: '' },
    }];
    replayState.manaPool = { [p1]: { white: 0, blue: 0, black: 0, red: 0, green: 0, colorless: 0 } };
    replay.replay!(saved.map((event: any) => ({ type: event.type, ...(event.payload || {}) })) as any);
    expect(replayState.manaPool[p1].white).toBe(0);
    expect(replayState.manaPool[p1].blue).toBe(0);
    const replayed = replayState.manaPool[p1].restricted as Array<{ type: string; amount: number; restriction: string }>;
    expect(replayed.map((entry) => `${entry.type}:${entry.amount}:${entry.restriction}`).sort()).toEqual([
      'blue:1:planeswalker_spells',
      'white:1:planeswalker_spells',
    ]);
  });
});
