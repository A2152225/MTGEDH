import { afterEach, describe, expect, it } from 'vitest';
import { parseOracleTextToIR } from '../../rules-engine/src/oracleIRParser.js';
import { buildOracleIRExecutionContext } from '../../rules-engine/src/oracleIRExecutor.js';
import { applyOracleIRStepsOnServer } from '../src/state/modules/oracleIrServerZoneSync-handlers/oracleIrServerApplyOnServer.js';
import { ResolutionQueueManager, ResolutionStepType } from '../src/state/resolution/index.js';
import { handleStepResponse } from '../src/socket/resolution-handlers/stepResponseHandlers.js';
import { validateExtractedStepTypesBeforeComplete } from '../src/socket/resolutionRegisterPreCompleteValidationForExtractedSteps.js';

function makeIo() {
  const emitted: any[] = [];
  const io: any = { to: () => ({ emit: (...args: any[]) => emitted.push(args) }) };
  return { io, emitted };
}

function makePlayerZones(library: any[] = []) {
  return {
    hand: [],
    handCount: 0,
    graveyard: [],
    graveyardCount: 0,
    exile: [],
    exileCount: 0,
    library: library.map((c) => ({ ...c })),
    libraryCount: library.length,
  };
}

function makeBaseGame(gameId: string, p1Lib: any[], p2Lib: any[] = [], battlefield: any[] = []) {
  const state: any = {
    turnPlayer: 'p1',
    activePlayer: 'p1',
    players: [
      { id: 'p1', name: 'P1', life: 40, library: p1Lib.map((c) => ({ ...c })), hand: [], graveyard: [], exile: [] },
      { id: 'p2', name: 'P2', life: 40, library: p2Lib.map((c) => ({ ...c })), hand: [], graveyard: [], exile: [] },
    ],
    zones: {
      p1: makePlayerZones(p1Lib),
      p2: makePlayerZones(p2Lib),
    },
    battlefield: battlefield.map((p) => ({ ...p })),
    stack: [],
  };
  const libraries = new Map<string, any[]>([
    ['p1', p1Lib.map((c) => ({ ...c }))],
    ['p2', p2Lib.map((c) => ({ ...c }))],
  ]);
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

describe('full_1227 stuck & Demonic Consultation regressions', () => {
  it("Arcanist's Owl: answering 0-match look_choose_from_top LIBRARY_SEARCH with [] completes without re-queuing", async () => {
    const gameId = 'am63_arcanists_owl_0match';
    createdGames.push(gameId);
    ResolutionQueueManager.removeQueue(gameId);

    const plains = Array.from({ length: 6 }, (_, i) => ({
      id: `p1_lib_${i}`,
      name: 'Plains',
      type_line: 'Basic Land — Plains',
      oracle_text: '({T}: Add {W}.)',
      cmc: 0,
    }));
    const { game, state, io } = makeBaseGame(gameId, plains);

    const ir = parseOracleTextToIR(
      'When this creature enters, look at the top four cards of your library. You may reveal an artifact or enchantment card from among them and put it into your hand. Put the rest on the bottom of your library in a random order.',
      "Arcanist's Owl",
    );
    const steps = ir.abilities[0].steps;
    const irCtx = buildOracleIRExecutionContext({
      controllerId: 'p1' as any,
      sourceId: 'stack_owl_1',
      sourceName: "Arcanist's Owl",
    });

    applyOracleIRStepsOnServer(game, state, steps, irCtx, {}, { controller: 'p1' as any });

    const queueBefore = ResolutionQueueManager.getQueue(gameId).steps.filter((s: any) => s.status !== 'completed');
    expect(queueBefore.length).toBe(1);
    const prompt = queueBefore[0] as any;
    expect(prompt.type).toBe(ResolutionStepType.LIBRARY_SEARCH);
    expect(prompt.maxSelections).toBe(0);
    expect(prompt.minSelections).toBe(0);
    expect(prompt.availableCards.length).toBe(4);

    ResolutionQueueManager.completeStep(gameId, prompt.id, {
      stepId: prompt.id,
      playerId: 'p1' as any,
      selections: [],
      cancelled: false,
      timestamp: Date.now(),
    });
    await handleStepResponse(io, game, gameId, prompt, {
      stepId: prompt.id,
      playerId: 'p1' as any,
      selections: [],
      cancelled: false,
      timestamp: Date.now(),
    });

    const queueAfter = ResolutionQueueManager.getQueue(gameId).steps.filter((s: any) => s.status !== 'completed');
    expect(queueAfter.length).toBe(0);
    expect(state.zones.p1.hand.length).toBe(0);
    expect(game.libraries.get('p1').length).toBe(6);
  });

  it("Arcanist's Owl: explicitly declining optional look_choose_from_top with [] when a match exists does not loop or auto-pick", async () => {
    const gameId = 'am63_arcanists_owl_decline';
    createdGames.push(gameId);
    ResolutionQueueManager.removeQueue(gameId);

    const lib = [
      { id: 'p1_sol_ring', name: 'Sol Ring', type_line: 'Artifact', oracle_text: '{T}: Add {C}{C}.', cmc: 1 },
      ...Array.from({ length: 5 }, (_, i) => ({
        id: `p1_lib_${i}`,
        name: 'Plains',
        type_line: 'Basic Land — Plains',
        oracle_text: '({T}: Add {W}.)',
        cmc: 0,
      })),
    ];
    const { game, state, io } = makeBaseGame(gameId, lib);

    const ir = parseOracleTextToIR(
      'When this creature enters, look at the top four cards of your library. You may reveal an artifact or enchantment card from among them and put it into your hand. Put the rest on the bottom of your library in a random order.',
      "Arcanist's Owl",
    );
    const irCtx = buildOracleIRExecutionContext({
      controllerId: 'p1' as any,
      sourceId: 'stack_owl_2',
      sourceName: "Arcanist's Owl",
    });

    applyOracleIRStepsOnServer(game, state, ir.abilities[0].steps, irCtx, {}, { controller: 'p1' as any });

    const prompt = ResolutionQueueManager.getQueue(gameId).steps.find((s: any) => s.status !== 'completed') as any;
    expect(prompt?.type).toBe(ResolutionStepType.LIBRARY_SEARCH);
    expect(prompt.maxSelections).toBe(1);
    expect(prompt.minSelections).toBe(0);

    const resp = {
      stepId: prompt.id,
      playerId: 'p1' as any,
      selections: [],
      cancelled: false,
      timestamp: Date.now(),
    };
    ResolutionQueueManager.completeStep(gameId, prompt.id, resp);
    await handleStepResponse(io, game, gameId, prompt, resp);

    const queueAfter = ResolutionQueueManager.getQueue(gameId).steps.filter((s: any) => s.status !== 'completed');
    expect(queueAfter.length).toBe(0);
    expect(state.zones.p1.hand.length).toBe(0);
    expect(game.libraries.get('p1').length).toBe(6);
  });

  it('Demonic Consultation: spell CARD_NAME_CHOICE does not emit PERMANENT_NOT_FOUND and 0-match LIBRARY_SEARCH clamps minSelections to 0', async () => {
    const gameId = 'am63_demonic_consultation';
    createdGames.push(gameId);
    ResolutionQueueManager.removeQueue(gameId);

    const lib = Array.from({ length: 12 }, (_, i) => ({
      id: `p1_lib_${i}`,
      name: 'Plains',
      type_line: 'Basic Land — Plains',
      oracle_text: '({T}: Add {W}.)',
      cmc: 0,
    }));
    const { game, state, io } = makeBaseGame(gameId, lib);

    const ir = parseOracleTextToIR(
      'Choose a card name. Exile the top six cards of your library, then reveal cards from the top of your library until you reveal a card with the chosen name. Put that card into your hand and exile all other cards revealed this way.',
      'Demonic Consultation',
    );
    const irCtx = buildOracleIRExecutionContext({
      controllerId: 'p1' as any,
      sourceId: 'stack_demonic_1',
      sourceName: 'Demonic Consultation',
    });

    applyOracleIRStepsOnServer(game, state, ir.abilities[0].steps, irCtx, {}, { controller: 'p1' as any });

    const nameStep = ResolutionQueueManager.getQueue(gameId).steps.find((s: any) => s.status !== 'completed') as any;
    expect(nameStep?.type).toBe(ResolutionStepType.CARD_NAME_CHOICE);
    // Resolving spell is not on the battlefield, so permanentId must not be set to the stack id.
    expect(nameStep.permanentId).toBeUndefined();

    const socketErrors: any[] = [];
    const fakeSocket: any = { emit: (ev: string, payload: any) => { if (ev === 'error') socketErrors.push(payload); } };
    const nameResp: any = {
      stepId: nameStep.id,
      playerId: 'p1',
      selections: ['Plains'],
      cancelled: false,
      timestamp: Date.now(),
    };
    const valid = validateExtractedStepTypesBeforeComplete({
      socket: fakeSocket,
      game,
      step: nameStep,
      response: nameResp,
      cancelled: false,
      pid: 'p1',
    });
    expect(valid).toBe(true);
    expect(socketErrors).toEqual([]);

    ResolutionQueueManager.completeStep(gameId, nameStep.id, nameResp);
    await handleStepResponse(io, game, gameId, nameStep, nameResp);

    expect(state.zones.p1.exile.length).toBeGreaterThanOrEqual(6);

    const followUp = ResolutionQueueManager.getQueue(gameId).steps.find((s: any) => s.status !== 'completed') as any;
    if (followUp && followUp.type === ResolutionStepType.LIBRARY_SEARCH) {
      const selectableCount = (followUp.availableCards?.length || 0) - (followUp.nonSelectableCards?.length || 0);
      expect(followUp.minSelections).toBeLessThanOrEqual(Math.max(0, selectableCount));
      const searchResp = {
        stepId: followUp.id,
        playerId: 'p1' as any,
        selections: [],
        cancelled: false,
        timestamp: Date.now(),
      };
      ResolutionQueueManager.completeStep(gameId, followUp.id, searchResp);
      await handleStepResponse(io, game, gameId, followUp, searchResp);
      const remaining = ResolutionQueueManager.getQueue(gameId).steps.filter((s: any) => s.status !== 'completed');
      expect(remaining.length).toBe(0);
    }
  });

  it('Goblin Assassin: multi-player sacrifice queues each player in turn with only their creatures and resolves without looping', async () => {
    const gameId = 'am63_goblin_assassin';
    createdGames.push(gameId);
    ResolutionQueueManager.removeQueue(gameId);

    const bf = [
      { id: 'p1_c1', controller: 'p1', owner: 'p1', card: { id: 'c1', name: 'Memnite', type_line: 'Artifact Creature — Construct', power: '1', toughness: '1' } },
      { id: 'p1_c2', controller: 'p1', owner: 'p1', card: { id: 'c2', name: 'Grizzly Bears', type_line: 'Creature — Bear', power: '2', toughness: '2' } },
      { id: 'p2_c1', controller: 'p2', owner: 'p2', card: { id: 'c3', name: 'Runeclaw Bear', type_line: 'Creature — Bear', power: '2', toughness: '2' } },
      { id: 'p2_c2', controller: 'p2', owner: 'p2', card: { id: 'c4', name: 'Silvercoat Lion', type_line: 'Creature — Cat', power: '2', toughness: '2' } },
    ];
    const { game, state, io } = makeBaseGame(gameId, [], [], bf);
    state.lastCoinFlipByPlayer = { p1: 'tails', p2: 'tails' };
    state.lastCoinFlipsByPlayer = { p1: ['tails'], p2: ['tails'] };

    const ir = parseOracleTextToIR(
      'Each player whose coin comes up tails sacrifices a creature of their choice.',
      'Goblin Assassin',
    );
    const irCtx = buildOracleIRExecutionContext({
      controllerId: 'p1' as any,
      sourceId: 'stack_goblin_1',
      sourceName: 'Goblin Assassin',
    });

    applyOracleIRStepsOnServer(game, state, ir.abilities[0].steps, irCtx, {}, { controller: 'p1' as any });

    const p1Step = ResolutionQueueManager.getQueue(gameId).steps.find((s: any) => s.status !== 'completed') as any;
    expect(p1Step?.type).toBe(ResolutionStepType.TARGET_SELECTION);
    expect(p1Step.playerId).toBe('p1');
    expect(p1Step.validTargets.map((t: any) => t.id).sort()).toEqual(['p1_c1', 'p1_c2']);

    const p1Resp = {
      stepId: p1Step.id,
      playerId: 'p1' as any,
      selections: ['p1_c1'],
      cancelled: false,
      timestamp: Date.now(),
    };
    ResolutionQueueManager.completeStep(gameId, p1Step.id, p1Resp);
    await handleStepResponse(io, game, gameId, p1Step, p1Resp);

    const p2Step = ResolutionQueueManager.getQueue(gameId).steps.find((s: any) => s.status !== 'completed') as any;
    expect(p2Step?.type).toBe(ResolutionStepType.TARGET_SELECTION);
    expect(p2Step.playerId).toBe('p2');
    expect(p2Step.validTargets.map((t: any) => t.id).sort()).toEqual(['p2_c1', 'p2_c2']);

    const p2Resp = {
      stepId: p2Step.id,
      playerId: 'p2' as any,
      selections: ['p2_c1'],
      cancelled: false,
      timestamp: Date.now(),
    };
    ResolutionQueueManager.completeStep(gameId, p2Step.id, p2Resp);
    await handleStepResponse(io, game, gameId, p2Step, p2Resp);

    const remaining = ResolutionQueueManager.getQueue(gameId).steps.filter((s: any) => s.status !== 'completed');
    expect(remaining.length).toBe(0);
    expect(state.battlefield.map((p: any) => p.id).sort()).toEqual(['p1_c2', 'p2_c2']);
  });
});
