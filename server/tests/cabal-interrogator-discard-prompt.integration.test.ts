import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { createGameIfNotExists, deleteGame, initDb } from '../src/db/index.js';
import { games } from '../src/socket/socket.js';
import { ensureGame } from '../src/socket/util.js';
import { registerInteractionHandlers } from '../src/socket/interaction.js';
import { initializePriorityResolutionHandler, registerResolutionHandlers } from '../src/socket/resolution.js';
import '../src/state/modules/priority.js';

import type { PlayerID } from '../../shared/src/index.js';
import { buildOracleIRExecutionContext } from '../../rules-engine/src/oracleIRExecutor.js';
import { createInitialGameState } from '../src/state/gameState.js';
import { collectActivatedAbilitySteps } from '../src/state/modules/oracleIrAbilityExecution.js';
import { requiresSpellEffectProgramOrchestration } from '../src/state/modules/oracleIrEffectProgramServer.js';
import { collectOracleEffectSteps } from '../src/state/modules/trigger-runtime-wiring.js';
import { isActivatedAbilityEffectFullyWired } from '../src/state/modules/oracleIrStepWiring.js';
import { applyOracleIRStepsOnServer } from '../src/state/modules/oracleIrServerZoneSync.js';
import { ResolutionQueueManager, ResolutionStepType } from '../src/state/resolution/index.js';

const EFFECT =
  'Target player reveals X cards from their hand and you choose one of them. That player discards that card.';

describe('Cabal Interrogator revealed-hand discard prompt', () => {
  it('parses the activated line as a wired direct-IR discard', () => {
    const full = '{X}{B}, {T}: Target player reveals X cards from their hand and you choose one of them. That player discards that card. Activate only as a sorcery.';
    const steps = collectActivatedAbilitySteps(full, 'Cabal Interrogator');
    expect({
      kinds: steps.map((step) => step.kind),
      wired: isActivatedAbilityEffectFullyWired(steps),
      ep: requiresSpellEffectProgramOrchestration(steps),
      discard: steps.filter((step) => step.kind === 'discard').map((step) => ({
        raw: (step as any).raw,
        revealed: (step as any).revealedHandChoice,
        target: (step as any).target,
        who: (step as any).who,
      })),
    }).toEqual({
      kinds: ['reveal_hand', 'discard'],
      wired: true,
      ep: false,
      discard: [{
        raw: 'That player discards that card',
        revealed: true,
        target: { kind: 'raw', text: 'card' },
        who: { kind: 'target_player' },
      }],
    });
  });

  it('parses a substituted X count as a revealed-hand discard', () => {
    const substituted = '{1}{b}, {t}: target player reveals 1 cards from their hand and you choose one of them. that player discards that card. activate only as a sorcery.';
    const steps = collectActivatedAbilitySteps(substituted, 'Cabal Interrogator');
    expect(steps.map((step) => step.kind)).toEqual(['reveal_hand', 'discard']);
    expect((steps[1] as any).revealedHandChoice).toBe(true);
    expect(isActivatedAbilityEffectFullyWired(steps)).toBe(true);
  });

  it('queues a discard of one card from the target hand stored in zones', () => {
    const gameId = 'cabal_interrogator_discard_prompt';
    const game = createInitialGameState(gameId);
    const p1 = 'p1' as PlayerID;
    const p2 = 'p2' as PlayerID;
    game.applyEvent!({ type: 'join', playerId: p1, name: 'P1' } as any);
    game.applyEvent!({ type: 'join', playerId: p2, name: 'P2' } as any);

    const hand = [
      { id: 'island', name: 'Island', type_line: 'Basic Land — Island' },
      { id: 'bears', name: 'Grizzly Bears', type_line: 'Creature — Bear' },
      { id: 'bolt', name: 'Lightning Bolt', type_line: 'Instant' },
    ];
    const state = game.state as any;
    state.zones[p2].hand = hand.map((card) => ({ ...card, zone: 'hand' }));
    state.zones[p2].handCount = hand.length;
    const owner = state.players.find((player: any) => player.id === p2);
    owner.hand = [];

    const ctx = game as any;
    ctx.gameId = gameId;
    ResolutionQueueManager.removeQueue(gameId);

    const steps = collectOracleEffectSteps(EFFECT, 'Cabal Interrogator');
    const irCtx = buildOracleIRExecutionContext({
      controllerId: p1,
      sourceId: 'cabal',
      sourceName: 'Cabal Interrogator',
      sourceObjectType: 'ability',
      xValue: 1,
      targetPlayerId: p2,
      selectorContext: { targetPlayerId: p2 },
    });

    const result = applyOracleIRStepsOnServer(ctx, state, steps, irCtx, { allowOptional: true }, {
      controller: p1,
      targetPlayerId: p2,
    });

    const discard = ResolutionQueueManager
      .getStepsForPlayer(gameId, p1)
      .find((step) => step.type === ResolutionStepType.DISCARD_SELECTION);

    expect({
      gaps: (result.automationGaps || []).map((gap) => `${gap.stepKind}|${gap.reasonCode}|${gap.raw}`),
      handMirror: owner.hand.map((card: any) => card.name),
      zoneHand: state.zones[p2].hand.map((card: any) => card.name),
      prompt: discard
        ? {
            count: (discard as any).discardCount,
            owner: (discard as any).handOwnerPlayerId,
            labels: ((discard as any).hand || []).map((card: any) => card.label || card.name),
          }
        : null,
    }).toEqual({
      gaps: ['discard|player_choice_required|That player discards that card'],
      handMirror: ['Island', 'Grizzly Bears', 'Lightning Bolt'],
      zoneHand: ['Island', 'Grizzly Bears', 'Lightning Bolt'],
      prompt: {
        count: 1,
        owner: p2,
        labels: ['Island', 'Grizzly Bears', 'Lightning Bolt'],
      },
    });
  });

  const liveGameId = 'cabal_interrogator_live_activation';

  beforeAll(async () => {
    await initDb();
    initializePriorityResolutionHandler({
      to: () => ({ emit: () => undefined }),
      emit: () => undefined,
      sockets: { sockets: new Map() },
    } as any);
  });

  afterEach(async () => {
    ResolutionQueueManager.removeQueue(liveGameId);
    games.delete(liveGameId as any);
    try { await deleteGame(liveGameId); } catch { /* fresh */ }
  });

  it('leaves a discard prompt after the activated ability resolves', async () => {
    createGameIfNotExists(liveGameId, 'commander', 40);
    const game = ensureGame(liveGameId);
    if (!game) throw new Error('ensureGame returned undefined');
    const hand = [
      { id: 'island', name: 'Island', type_line: 'Basic Land — Island', zone: 'hand' },
      { id: 'bears', name: 'Grizzly Bears', type_line: 'Creature — Bear', zone: 'hand' },
      { id: 'bolt', name: 'Lightning Bolt', type_line: 'Instant', zone: 'hand' },
    ];
    (game.state as any).players = [
      { id: 'p1', name: 'P1', spectator: false, life: 40, hand: [] },
      { id: 'p2', name: 'P2', spectator: false, life: 40, hand: [] },
    ];
    (game.state as any).life = { p1: 40, p2: 40 };
    (game.state as any).turnPlayer = 'p1';
    (game.state as any).priority = 'p1';
    (game.state as any).phase = 'main1';
    (game.state as any).step = 'MAIN1';
    (game.state as any).stack = [];
    (game.state as any).manaPool = {
      p1: { white: 0, blue: 0, black: 2, red: 0, green: 0, colorless: 0 },
      p2: { white: 0, blue: 0, black: 0, red: 0, green: 0, colorless: 0 },
    };
    const empty = () => ({ hand: [] as any[], handCount: 0, graveyard: [], graveyardCount: 0, library: [], libraryCount: 0, exile: [], exileCount: 0 });
    (game.state as any).zones = { p1: empty(), p2: { ...empty(), hand, handCount: hand.length } };
    (game as any).libraries = new Map([['p1', []], ['p2', []]]);
    (game.state as any).battlefield = [{
      id: 'cabal',
      controller: 'p1',
      owner: 'p1',
      tapped: false,
      summoningSickness: false,
      counters: {},
      card: {
        id: 'cabal_card',
        name: 'Cabal Interrogator',
        type_line: 'Creature — Human Wizard',
        oracle_text: '{X}{B}, {T}: Target player reveals X cards from their hand and you choose one of them. That player discards that card. Activate only as a sorcery.',
        zone: 'battlefield',
      },
    }];
    const emitted: Array<{ event: string; payload: any }> = [];
    const handlers: Record<string, Function> = {};
    const socket = {
      data: { playerId: 'p1', spectator: false },
      rooms: new Set<string>([liveGameId]),
      on: (event: string, handler: Function) => { handlers[event] = handler; },
      emit: (event: string, payload: any) => emitted.push({ event, payload }),
    } as any;
    const io = {
      to: () => ({ emit: (event: string, payload: any) => emitted.push({ event, payload }) }),
      emit: (event: string, payload: any) => emitted.push({ event, payload }),
      sockets: { sockets: new Map() },
    } as any;
    registerInteractionHandlers(io, socket);
    registerResolutionHandlers(io, socket);

    await handlers.activateBattlefieldAbility({
      gameId: liveGameId,
      permanentId: 'cabal',
      abilityId: 'cabal_card-ability-0',
      xValue: 1,
    });
    const target = ResolutionQueueManager.getQueue(liveGameId).steps.find((step) => step.type === ResolutionStepType.TARGET_SELECTION);
    expect(target, emitted.filter((entry) => entry.event === 'error').map((entry) => entry.payload?.code).join(',')).toBeTruthy();
    await handlers.submitResolutionResponse({ gameId: liveGameId, stepId: String(target!.id), selections: ['p2'] });
    if ((game.state.stack || []).length > 0) game.resolveTopOfStack();

    const discard = ResolutionQueueManager.getQueue(liveGameId).steps.find(
      (step) => step.type === ResolutionStepType.DISCARD_SELECTION && (step as any).status === 'pending',
    );
    expect(discard, emitted.filter((entry) => entry.event === 'error').map((entry) => entry.payload?.code).join(',')).toBeTruthy();
    expect((discard as any).handOwnerPlayerId).toBe('p2');
    expect((discard as any).discardCount).toBe(1);

    await handlers.submitResolutionResponse({
      gameId: liveGameId,
      stepId: String(discard!.id),
      selections: ['bears'],
    });

    const zone = (game.state as any).zones.p2;
    expect(zone.hand.map((card: any) => card.name).sort()).toEqual(['Island', 'Lightning Bolt']);
    expect(zone.graveyard.map((card: any) => card.name)).toEqual(['Grizzly Bears']);
    expect(emitted.filter((entry) => entry.event === 'error').map((entry) => entry.payload?.code)).toEqual([]);
  });
});
