import { afterEach, describe, expect, it } from 'vitest';
import { parseOracleTextToIR } from '../../rules-engine/src/oracleIRParser.js';
import { buildOracleIRExecutionContext } from '../../rules-engine/src/oracleIRExecutor.js';
import { applyOracleIRStepsOnServer } from '../src/state/modules/oracleIrServerZoneSync-handlers/oracleIrServerApplyOnServer.js';
import { clearAnsweredPromptKindGaps } from '../src/state/modules/oracleIrServerZoneSync-handlers/oracleIrAnsweredChoiceGaps.js';
import { ResolutionQueueManager, ResolutionStepType } from '../src/state/resolution/index.js';

function makeIo() {
  const emitted: any[] = [];
  const io: any = { to: () => ({ emit: (...args: any[]) => emitted.push(args) }) };
  return { io, emitted };
}

function makePlayerZones(opts: { hand?: any[]; library?: any[]; exile?: any[] } = {}) {
  const hand = (opts.hand || []).map((c) => ({ ...c }));
  const library = (opts.library || []).map((c) => ({ ...c }));
  const exile = (opts.exile || []).map((c) => ({ ...c }));
  return {
    hand,
    handCount: hand.length,
    graveyard: [],
    graveyardCount: 0,
    exile,
    exileCount: exile.length,
    library,
    libraryCount: library.length,
  };
}

function makeBaseGame(gameId: string, p1Opts: { hand?: any[]; library?: any[]; exile?: any[] } = {}) {
  const p1Zones = makePlayerZones(p1Opts);
  const p2Zones = makePlayerZones();
  const state: any = {
    turnPlayer: 'p1',
    activePlayer: 'p1',
    turnNumber: 3,
    players: [
      { id: 'p1', name: 'P1', life: 40, library: p1Zones.library.map((c: any) => ({ ...c })), hand: p1Zones.hand.map((c: any) => ({ ...c })), graveyard: [], exile: p1Zones.exile.map((c: any) => ({ ...c })) },
      { id: 'p2', name: 'P2', life: 40, library: [], hand: [], graveyard: [], exile: [] },
    ],
    zones: { p1: p1Zones, p2: p2Zones },
    battlefield: [],
    stack: [],
  };
  const libraries = new Map<string, any[]>([
    ['p1', p1Zones.library.map((c: any) => ({ ...c }))],
    ['p2', []],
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

describe('full_1227 server bridges wave 3: during-resolution cast prompts & dynamic discard', () => {
  it('Treasure Keeper (reveal_top + grant_exile_permission) stamps oracleIrAnsweredGapRaws so answering clears the gap', () => {
    const gameId = 'am67_w3_treasure_keeper';
    createdGames.push(gameId);
    ResolutionQueueManager.removeQueue(gameId);

    const { game, state } = makeBaseGame(gameId, {
      library: [
        { id: 'card_bolt', name: 'Lightning Bolt', type_line: 'Instant', cmc: 1, mana_cost: '{R}' },
      ],
    });

    const steps: any[] = [
      { kind: 'reveal_top', who: { kind: 'you' }, amount: { kind: 'number', value: 1 }, raw: 'Reveal the top card of your library' },
      { kind: 'grant_exile_permission', who: { kind: 'you' }, what: { kind: 'raw', text: 'that card' }, permission: 'cast', duration: 'during_resolution', optional: true, raw: 'you may cast that card without paying its mana cost' },
    ];
    const irCtx = buildOracleIRExecutionContext({
      controllerId: 'p1' as any,
      sourceId: 'perm_tk',
      sourceName: 'Treasure Keeper',
      sourceObjectType: 'ability',
    });

    applyOracleIRStepsOnServer(game, state, steps, irCtx, {}, { controller: 'p1' as any });
    const step = ResolutionQueueManager.getNextStep(gameId) as any;
    expect(step?.type).toBe(ResolutionStepType.OPTION_CHOICE);
    expect(step?.castRevealedFromLibraryChoice).toBe(true);
    expect(Array.isArray(step?.oracleIrAnsweredGapRaws) && step.oracleIrAnsweredGapRaws.length > 0).toBe(true);
    clearAnsweredPromptKindGaps(state, step);
    expect((state.oracleAutomationGaps || []).some((g: any) => g.stepKind === 'grant_exile_permission')).toBe(false);
  });

  it('Planetarium of Wan Shi Tong (look_top + grant_exile_permission) queues castRevealedFromLibraryChoice with oracleIrAnsweredGapRaws', () => {
    const gameId = 'am67_w3_planetarium';
    createdGames.push(gameId);
    ResolutionQueueManager.removeQueue(gameId);

    const { game, state } = makeBaseGame(gameId, {
      library: [
        { id: 'card_opt', name: 'Opt', type_line: 'Instant', cmc: 1, mana_cost: '{U}' },
      ],
    });

    const steps: any[] = [
      { kind: 'look_top', who: { kind: 'you' }, amount: { kind: 'number', value: 1 }, raw: 'Look at the top card of your library' },
      { kind: 'grant_exile_permission', who: { kind: 'you' }, what: { kind: 'raw', text: 'that card' }, permission: 'cast', duration: 'during_resolution', optional: true, raw: 'you may cast that card without paying its mana cost' },
    ];
    const irCtx = buildOracleIRExecutionContext({
      controllerId: 'p1' as any,
      sourceId: 'perm_plan',
      sourceName: 'Planetarium of Wan Shi Tong',
      sourceObjectType: 'ability',
    });

    applyOracleIRStepsOnServer(game, state, steps, irCtx, {}, { controller: 'p1' as any });
    const step = ResolutionQueueManager.getNextStep(gameId) as any;
    expect(step?.type).toBe(ResolutionStepType.OPTION_CHOICE);
    expect(step?.castRevealedFromLibraryChoice).toBe(true);
    expect(step?.castRevealedFromLibraryCard?.id).toBe('card_opt');
    expect(Array.isArray(step?.oracleIrAnsweredGapRaws) && step.oracleIrAnsweredGapRaws.length > 0).toBe(true);
  });

  it('Beseech the Mirror (grant_exile_permission after search exiled card) queues castFromExileCardId prompt with MV filter', () => {
    const gameId = 'am67_w3_beseech';
    createdGames.push(gameId);
    ResolutionQueueManager.removeQueue(gameId);

    const { game, state } = makeBaseGame(gameId, {
      exile: [
        { id: 'card_sheoldred', name: 'Sheoldred', type_line: 'Creature — Phyrexian Praetor', cmc: 4, mana_cost: '{2}{B}{B}', exiledBy: 'stack_beseech' },
      ],
    });

    const steps: any[] = [
      {
        kind: 'grant_exile_permission',
        who: { kind: 'you' },
        what: { kind: 'raw', text: 'the exiled card' },
        permission: 'cast',
        duration: 'during_resolution',
        optional: true,
        raw: "you may cast the exiled card without paying its mana cost if that spell's mana value is 4 or less",
      },
    ];
    const irCtx = buildOracleIRExecutionContext({
      controllerId: 'p1' as any,
      sourceId: 'stack_beseech',
      sourceName: 'Beseech the Mirror',
      sourceObjectType: 'spell',
    });

    applyOracleIRStepsOnServer(game, state, steps, irCtx, {}, { controller: 'p1' as any });
    const step = ResolutionQueueManager.getNextStep(gameId) as any;
    expect(step?.type).toBe(ResolutionStepType.OPTION_CHOICE);
    expect(step?.castFromExileCardId).toBe('card_sheoldred');
    expect(step?.castFromExileCastWithoutPayingManaCost).toBe(true);
    expect(Array.isArray(step?.oracleIrAnsweredGapRaws) && step.oracleIrAnsweredGapRaws.length > 0).toBe(true);
  });

  it("Laquatus's Creativity / Last Stand ('draw N cards, then discard that many cards') forwards lastReferenceAmount to DISCARD_SELECTION", () => {
    const gameId = 'am67_w3_discard_that_many';
    createdGames.push(gameId);
    ResolutionQueueManager.removeQueue(gameId);

    const { game, state } = makeBaseGame(gameId, {
      hand: [
        { id: 'h1', name: 'Island', type_line: 'Basic Land — Island' },
        { id: 'h2', name: 'Plains', type_line: 'Basic Land — Plains' },
      ],
      library: [
        { id: 'l1', name: 'Opt', type_line: 'Instant' },
        { id: 'l2', name: 'Shock', type_line: 'Instant' },
        { id: 'l3', name: 'Forest', type_line: 'Basic Land — Forest' },
      ],
    });

    const ir = parseOracleTextToIR('Draw two cards, then discard that many cards.', 'Last Stand');
    const steps = ir.abilities.flatMap((a) => a.steps);
    const irCtx = buildOracleIRExecutionContext({
      controllerId: 'p1' as any,
      sourceId: 'stack_ls',
      sourceName: 'Last Stand',
      sourceObjectType: 'spell',
    });

    applyOracleIRStepsOnServer(game, state, steps, irCtx, {}, { controller: 'p1' as any });
    const step = ResolutionQueueManager.getNextStep(gameId) as any;
    expect(step?.type).toBe(ResolutionStepType.DISCARD_SELECTION);
    expect(step?.discardCount).toBe(2);
  });
});
