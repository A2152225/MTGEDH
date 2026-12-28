import { afterEach, describe, expect, it } from 'vitest';
import { parseOracleTextToIR } from '../../rules-engine/src/oracleIRParser.js';
import { buildOracleIRExecutionContext } from '../../rules-engine/src/oracleIRExecutor.js';
import { applyOracleIRStepsOnServer } from '../src/state/modules/oracleIrServerZoneSync-handlers/oracleIrServerApplyOnServer.js';
import { maybeApplyOracleIrChoiceStepFromResolution } from '../src/state/modules/oracleIrServerZoneSync-handlers/oracleIrServerMaybeApplyChoiceStep.js';
import { clearAnsweredPromptKindGaps } from '../src/state/modules/oracleIrServerZoneSync-handlers/oracleIrAnsweredChoiceGaps.js';
import { ResolutionQueueManager, ResolutionStepType } from '../src/state/resolution/index.js';

function makeIo() {
  const emitted: any[] = [];
  const io: any = { to: () => ({ emit: (...args: any[]) => emitted.push(args) }) };
  return { io, emitted };
}

function makePlayerZones() {
  return {
    hand: [],
    handCount: 0,
    graveyard: [],
    graveyardCount: 0,
    exile: [],
    exileCount: 0,
    library: [],
    libraryCount: 0,
  };
}

function makeBaseGame(gameId: string, battlefield: any[] = []) {
  const state: any = {
    turnPlayer: 'p1',
    activePlayer: 'p1',
    turnNumber: 3,
    players: [
      { id: 'p1', name: 'P1', life: 40, library: [], hand: [], graveyard: [], exile: [] },
      { id: 'p2', name: 'P2', life: 40, library: [], hand: [], graveyard: [], exile: [] },
    ],
    zones: {
      p1: makePlayerZones(),
      p2: makePlayerZones(),
    },
    battlefield: battlefield.map((p) => ({ ...p })),
    stack: [],
  };
  const libraries = new Map<string, any[]>([['p1', []], ['p2', []]]);
  const { io } = makeIo();
  const game: any = {
    gameId,
    state,
    libraries,
    io,
    seq: { value: 1 },
    bumpSeq: () => { game.seq.value += 1; },
  };
  game.ctx = game;
  return { game, state, io };
}

const createdGames: string[] = [];
afterEach(() => {
  while (createdGames.length > 0) {
    const id = createdGames.pop()!;
    ResolutionQueueManager.removeQueue(id);
  }
});

describe('full_1227 server bridges wave 2: blight answeredGapRaws, choose_basic_land_type, put_sticker', () => {
  it('blight prompt stamps oracleIrAnsweredGapRaws so High Perfect Morcant / Dose of Dawnglow drop the deferral gap', () => {
    const gameId = 'am67_w2_blight_gap';
    createdGames.push(gameId);
    ResolutionQueueManager.removeQueue(gameId);

    const { game, state } = makeBaseGame(gameId, [
      { id: 'perm_morcant', controller: 'p1', owner: 'p1', card: { id: 'c_m', name: 'High Perfect Morcant', type_line: 'Legendary Creature — Elf Noble' } },
      { id: 'perm_bear_p2', controller: 'p2', owner: 'p2', counters: {}, card: { id: 'c_b', name: 'Grizzly Bears', type_line: 'Creature — Bear', power: '2', toughness: '2' } },
      { id: 'perm_mem_p2', controller: 'p2', owner: 'p2', counters: {}, card: { id: 'c_mem', name: 'Memnite', type_line: 'Artifact Creature — Construct', power: '1', toughness: '1' } },
    ]);

    const ir = parseOracleTextToIR('Each opponent blights 1.', 'High Perfect Morcant');
    const steps = ir.abilities.flatMap((a) => a.steps);
    const irCtx = buildOracleIRExecutionContext({
      controllerId: 'p1' as any,
      sourceId: 'perm_morcant',
      sourceName: 'High Perfect Morcant',
      sourceObjectType: 'ability',
    });

    applyOracleIRStepsOnServer(game, state, steps, irCtx, {}, { controller: 'p1' as any });
    const step = ResolutionQueueManager.getNextStep(gameId) as any;
    expect(step?.type).toBe(ResolutionStepType.TARGET_SELECTION);
    expect(step?.keywordBlight).toBe(true);
    expect(Array.isArray(step?.oracleIrAnsweredGapRaws) && step.oracleIrAnsweredGapRaws.length > 0).toBe(true);
    clearAnsweredPromptKindGaps(state, step);
    expect((state.oracleAutomationGaps || []).some((g: any) => g.stepKind === 'blight')).toBe(false);
  });

  it('choose_basic_land_type (Elsewhere Flask / Terraformer) queues OPTION_CHOICE and transforms lands you control', () => {
    const gameId = 'am67_w2_choose_basic_land_type';
    createdGames.push(gameId);
    ResolutionQueueManager.removeQueue(gameId);

    const { game, state } = makeBaseGame(gameId, [
      { id: 'perm_plains', controller: 'p1', owner: 'p1', card: { id: 'c_pl', name: 'Plains', type_line: 'Basic Land — Plains' } },
      { id: 'perm_flask', controller: 'p1', owner: 'p1', card: { id: 'c_fl', name: 'Elsewhere Flask', type_line: 'Artifact' } },
    ]);

    const ir = parseOracleTextToIR('Choose a basic land type. Each land you control becomes that type until end of turn.', 'Elsewhere Flask');
    const steps = ir.abilities.flatMap((a) => a.steps);
    const irCtx = buildOracleIRExecutionContext({
      controllerId: 'p1' as any,
      sourceId: 'perm_flask',
      sourceName: 'Elsewhere Flask',
      sourceObjectType: 'ability',
    });

    applyOracleIRStepsOnServer(game, state, steps, irCtx, {}, { controller: 'p1' as any });

    const allSteps = ResolutionQueueManager.getQueue(gameId).steps as any[];
    expect(allSteps.length).toBe(1);
    const step = allSteps[0];
    expect(step?.type).toBe(ResolutionStepType.OPTION_CHOICE);
    expect(step?.options?.map((o: any) => o.id)).toEqual(['plains', 'island', 'swamp', 'mountain', 'forest']);

    const resumed = maybeApplyOracleIrChoiceStepFromResolution(game, step, { stepId: step.id, playerId: 'p1' as any, selections: ['island'], cancelled: false });
    expect(resumed).not.toBeNull();
    expect((resumed?.appliedSteps || []).map((s: any) => s.kind)).toContain('choose_basic_land_type');
    expect((state.oracleAutomationGaps || []).some((g: any) => g.stepKind === 'choose_basic_land_type')).toBe(false);
    const plains = state.battlefield.find((p: any) => p.id === 'perm_plains');
    expect(Array.isArray(plains?.temporaryEffects) && plains.temporaryEffects.length > 0).toBe(true);
  });

  it('put_sticker (Prize Wall) queues TARGET_SELECTION for owned nonland permanents and applies sticker on response', () => {
    const gameId = 'am67_w2_put_sticker_prize_wall';
    createdGames.push(gameId);
    ResolutionQueueManager.removeQueue(gameId);

    const { game, state } = makeBaseGame(gameId, [
      { id: 'perm_plains', controller: 'p1', owner: 'p1', card: { id: 'c_pl', name: 'Plains', type_line: 'Basic Land — Plains' } },
      { id: 'perm_wall', controller: 'p1', owner: 'p1', card: { id: 'c_w', name: 'Prize Wall', type_line: 'Artifact Creature — Wall' } },
      { id: 'perm_opp', controller: 'p2', owner: 'p2', card: { id: 'c_o', name: 'Grizzly Bears', type_line: 'Creature — Bear' } },
    ]);

    const ir = parseOracleTextToIR('Put a sticker on a nonland permanent you own.', 'Prize Wall');
    const steps = ir.abilities.flatMap((a) => a.steps);
    const irCtx = buildOracleIRExecutionContext({
      controllerId: 'p1' as any,
      sourceId: 'perm_wall',
      sourceName: 'Prize Wall',
      sourceObjectType: 'ability',
    });

    applyOracleIRStepsOnServer(game, state, steps, irCtx, {}, { controller: 'p1' as any });
    const step = ResolutionQueueManager.getNextStep(gameId) as any;
    expect(step?.type).toBe(ResolutionStepType.TARGET_SELECTION);
    expect(step?.validTargets?.map((t: any) => t.id)).toEqual(['perm_wall']);
    expect(Array.isArray(step?.oracleIrAnsweredGapRaws) && step.oracleIrAnsweredGapRaws.length > 0).toBe(true);

    const resumed = maybeApplyOracleIrChoiceStepFromResolution(game, step, { stepId: step.id, playerId: 'p1' as any, selections: ['perm_wall'], cancelled: false });
    expect(resumed).not.toBeNull();
    const wall = state.battlefield.find((p: any) => p.id === 'perm_wall');
    expect(Array.isArray(wall?.stickers) && wall.stickers.length).toBe(1);
  });

  it('put_sticker (Park Bleater) filters to creatures you own that entered this turn', () => {
    const gameId = 'am67_w2_put_sticker_park_bleater';
    createdGames.push(gameId);
    ResolutionQueueManager.removeQueue(gameId);

    const { game, state } = makeBaseGame(gameId, [
      { id: 'perm_old', controller: 'p1', owner: 'p1', enteredTurn: 1, summoningSickness: false, card: { id: 'c_old', name: 'Old Bear', type_line: 'Creature — Bear' } },
      { id: 'perm_new', controller: 'p1', owner: 'p1', enteredTurn: 3, enteredThisTurn: true, summoningSickness: true, card: { id: 'c_new', name: 'New Goat', type_line: 'Creature — Goat' } },
    ]);

    const ir = parseOracleTextToIR('Put a sticker on a creature you own that entered this turn.', 'Park Bleater');
    const steps = ir.abilities.flatMap((a) => a.steps);
    const irCtx = buildOracleIRExecutionContext({
      controllerId: 'p1' as any,
      sourceId: 'perm_old',
      sourceName: 'Park Bleater',
      sourceObjectType: 'ability',
    });

    applyOracleIRStepsOnServer(game, state, steps, irCtx, {}, { controller: 'p1' as any });
    const step = ResolutionQueueManager.getNextStep(gameId) as any;
    expect(step?.type).toBe(ResolutionStepType.TARGET_SELECTION);
    expect(step?.validTargets?.map((t: any) => t.id)).toEqual(['perm_new']);
    expect(Array.isArray(step?.oracleIrAnsweredGapRaws) && step.oracleIrAnsweredGapRaws.length > 0).toBe(true);

    const resumed = maybeApplyOracleIrChoiceStepFromResolution(game, step, { stepId: step.id, playerId: 'p1' as any, selections: ['perm_new'], cancelled: false });
    expect(resumed).not.toBeNull();
    const goat = state.battlefield.find((p: any) => p.id === 'perm_new');
    expect(Array.isArray(goat?.stickers) && goat.stickers.length).toBe(1);
  });
});
