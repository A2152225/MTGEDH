import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createGameIfNotExists, getEvents, initDb } from '../src/db/index.js';
import { registerGameActions } from '../src/socket/game-actions.js';
import { registerInteractionHandlers } from '../src/socket/interaction.js';
import { registerResolutionHandlers } from '../src/socket/resolution.js';
import { ensureGame, transformDbEventsForReplay } from '../src/socket/util.js';
import { getCastableSpellCandidates } from '../src/state/modules/can-respond.js';
import { triggerETBEffectsForPermanent } from '../src/state/modules/triggerEtbPermanentEffects.js';
import { nextStep } from '../src/state/modules/turn.js';
import { ResolutionQueueManager, ResolutionStepType } from '../src/state/resolution/index.js';
import { getOracleIrGapTelemetrySnapshot, resetOracleIrGapTelemetry } from '../src/state/modules/oracleIrGapTelemetry.js';
import { resetIntegrationGame } from './helpers/integrationGameReset.js';

async function resetGame(gameId: string) {
  await resetIntegrationGame(gameId);
}

function createMockIo(emitted: Array<{ room?: string; event: string; payload: any }>) {
  return {
    to: (room: string) => ({ emit: (event: string, payload: any) => emitted.push({ room, event, payload }) }),
    emit: (event: string, payload: any) => emitted.push({ event, payload }),
    sockets: { sockets: new Map() },
  } as any;
}

function createMockSocket(playerId: string, gameId: string, emitted: Array<{ room?: string; event: string; payload: any }>) {
  const handlers: Record<string, Function> = {};
  const socket = {
    data: { playerId, spectator: false, gameId },
    rooms: new Set<string>([gameId]),
    on: (event: string, handler: Function) => {
      handlers[event] = handler;
    },
    emit: (event: string, payload: any) => {
      emitted.push({ event, payload });
    },
  } as any;
  return { socket, handlers };
}

function replayLiveOracleIrMutationsBeforeResolve(
  replayGame: { applyEvent: (event: any) => void },
  liveGameId: string,
): void {
  if (process.env.ORACLE_IR_SPELL_PRIMARY !== '1') return;
  const events = [...getEvents(liveGameId)];
  const resolveIdx = events.findIndex((event) => event.type === 'resolveTopOfStack');
  const slice = events.slice(0, resolveIdx >= 0 ? resolveIdx : events.length);
  for (const event of slice) {
    if ((event as any).payload?.oracleIrReplayMutation !== true) continue;
    replayGame.applyEvent({ type: event.type, ...((event as any).payload || {}) });
  }
}

/**
 * Flashback exile happens when the spell finishes resolving (CR 608.2m / 702.34a).
 * PRIMARY=0 still moves the card to exile as soon as resolveTopOfStack queues a
 * choice. PRIMARY=1 re-pushes `oracleIrDeferredFinalize` until the queue empties.
 */
function expectFlashbackCardExiledOrDeferredOnStack(state: any, playerId: string, cardId: string): void {
  const inExile = ((state?.zones?.[playerId]?.exile) || []).some((card: any) => String(card?.id || '') === cardId);
  if (inExile) return;
  const deferred = (Array.isArray(state?.stack) ? state.stack : []).some((item: any) => {
    if (item?.oracleIrDeferredFinalize !== true) return false;
    return String(item?.card?.id || '') === cardId
      || String(item?.card?.card?.id || '') === cardId
      || String(item?.id || '') === cardId;
  });
  expect(deferred).toBe(true);
}

async function seedGame(gameId: string, cardId: string, oracleText: string, options?: { manaCost?: string; manaPool?: any; life?: number; hand?: any[]; extraGraveyard?: any[]; name?: string; typeLine?: string }) {
  await resetGame(gameId);
  createGameIfNotExists(gameId, 'commander', 40);
  const game = ensureGame(gameId);
  if (!game) throw new Error('ensureGame returned undefined');

  const playerId = 'p1';
  (game.state as any).players = [{ id: playerId, name: 'P1', spectator: false, life: options?.life ?? 40 }];
  (game.state as any).life = { [playerId]: options?.life ?? 40 };
  // Jump-start / retrace / escape / flashback use the card's normal timing (CR 702.34a).
  // Older tests omitted this window and expected activations to ignore sorcery speed.
  (game.state as any).turnPlayer = playerId;
  (game.state as any).activePlayer = playerId;
  (game.state as any).priority = playerId;
  (game.state as any).phase = 'main';
  (game.state as any).step = 'MAIN1';
  (game.state as any).zones = {
    [playerId]: {
      hand: options?.hand || [],
      handCount: Array.isArray(options?.hand) ? options?.hand.length : 0,
      library: [],
      libraryCount: 0,
      graveyard: [
        {
          id: cardId,
          name: options?.name || 'Grave Spell',
          type_line: options?.typeLine || 'Sorcery',
          mana_cost: options?.manaCost,
          oracle_text: oracleText,
          zone: 'graveyard',
        },
        ...((options?.extraGraveyard || []).map((card: any) => ({ ...card, zone: 'graveyard' }))),
      ],
      graveyardCount: 1 + ((options?.extraGraveyard || []).length),
      exile: [],
      exileCount: 0,
    },
  };
  (game.state as any).stack = [];
  (game.state as any).manaPool = {
    [playerId]: options?.manaPool || { white: 0, blue: 0, black: 0, red: 0, green: 0, colorless: 0 },
  };

  return { game, playerId };
}

async function castWithTorrentialGearhulk(testGameId: string, spellId: string, drawCardId: string) {
  const { game, playerId } = await seedGame(
    testGameId,
    spellId,
    'Draw a card.',
    {
      manaCost: '{U}',
      name: 'Think Twice',
      typeLine: 'Instant',
      extraGraveyard: [
        {
          id: `${spellId}_noninstant_1`,
          name: 'Divination',
          type_line: 'Sorcery',
          mana_cost: '{2}{U}',
          oracle_text: 'Draw two cards.',
        },
      ],
    },
  );

  (game.state as any).phase = 'main';
  (game.state as any).step = 'MAIN1';
  (game.state as any).turnPlayer = playerId;
  (game.state as any).activePlayer = playerId;
  (game.state as any).priority = playerId;

  const drawCard = {
    id: drawCardId,
    name: 'Island',
    type_line: 'Basic Land - Island',
    oracle_text: '',
    zone: 'library',
  };
  (game.state as any).zones[playerId].library = [drawCard];
  (game.state as any).zones[playerId].libraryCount = 1;
  (game as any).libraries.set(playerId, [drawCard]);

  (game.state as any).stack = [
    {
      id: `stack_${testGameId}_gearhulk`,
      type: 'spell',
      controller: playerId,
      card: {
        id: `torrential_gearhulk_${testGameId}`,
        name: 'Torrential Gearhulk',
        mana_cost: '{4}{U}{U}',
        type_line: 'Artifact Creature - Construct',
        oracle_text: 'Flash\nWhen this creature enters, you may cast target instant card from your graveyard without paying its mana cost. If that spell would be put into your graveyard, exile it instead.',
        zone: 'stack',
        power: '5',
        toughness: '6',
      },
    },
  ];

  const emitted: Array<{ room?: string; event: string; payload: any }> = [];
  const io = createMockIo(emitted);
  const { socket, handlers } = createMockSocket(playerId, testGameId, emitted);

  registerInteractionHandlers(io as any, socket as any);
  registerResolutionHandlers(io as any, socket as any);
  registerGameActions(io as any, socket as any);

  game.resolveTopOfStack();

  const battlefield = (game.state as any).battlefield || [];
  expect(battlefield.some((permanent: any) => String(permanent?.card?.name || '') === 'Torrential Gearhulk')).toBe(true);

  const triggerStack = (game.state as any).stack || [];
  expect(triggerStack).toHaveLength(1);
  expect(triggerStack[0]).toMatchObject({
    type: 'triggered_ability',
    sourceName: 'Torrential Gearhulk',
    targetZone: 'graveyard',
    targetAction: 'cast',
    targetCastWithoutPayingManaCost: true,
    targetCastIsOptional: true,
  });

  game.resolveTopOfStack();

  let targetStep = ResolutionQueueManager.getQueue(testGameId).steps[0] as any;
  if (targetStep?.type === ResolutionStepType.OPTION_CHOICE) {
    await handlers['submitResolutionResponse']({
      gameId: testGameId,
      stepId: String(targetStep.id),
      selections: 'yes',
    });
    targetStep = ResolutionQueueManager.getQueue(testGameId).steps[0] as any;
  }

  expect(targetStep?.type).toBe(ResolutionStepType.GRAVEYARD_SELECTION);
  expect(targetStep?.destination).toBe('cast');
  expect((targetStep?.validTargets || []).map((target: any) => String(target.id))).toEqual([spellId]);

  await handlers['submitResolutionResponse']({
    gameId: testGameId,
    stepId: String(targetStep.id),
    selections: [spellId],
  });

  const castChoiceStep = ResolutionQueueManager.getQueue(testGameId).steps[0] as any;
  expect(castChoiceStep?.type).toBe(ResolutionStepType.OPTION_CHOICE);
  expect(String(castChoiceStep?.castFromGraveyardCardId || '')).toBe(spellId);
  expect(castChoiceStep?.castFromGraveyardWithoutPayingManaCost).toBe(true);

  await handlers['submitResolutionResponse']({
    gameId: testGameId,
    stepId: String(castChoiceStep.id),
    selections: 'cast',
  });

  const paymentStep = ResolutionQueueManager
    .getQueue(testGameId)
    .steps
    .find((entry: any) => entry.type === ResolutionStepType.MANA_PAYMENT_CHOICE && (entry as any).spellPaymentRequired === true) as any;
  if (paymentStep) {
    expect(String(paymentStep?.manaCost || '{0}')).toContain('0');

    await handlers['submitResolutionResponse']({
      gameId: testGameId,
      stepId: String(paymentStep.id),
      selections: { payment: [] },
    });
  }

  const spellStackItem = (((game.state as any).stack || []) as any[]).find((entry: any) => String(entry?.card?.id || '') === spellId);
  expect(spellStackItem).toBeDefined();
  expect(spellStackItem?.castFromGraveyard).toBe(true);
  expect(spellStackItem?.castWithoutPayingManaCost).toBe(true);

  return { game, playerId };
}

describe('cast-from-graveyard replay semantics (integration)', () => {
  const gameId = 'test_cast_from_graveyard_replay';
  const fixedGameIds = [
    gameId,
    `${gameId}_embrace_live`,
    `${gameId}_retrace_live`,
    `${gameId}_escape_live`,
    `${gameId}_uro_live`,
    `${gameId}_woe_strider_live`,
    `${gameId}_jump_start_madness`,
    `${gameId}_jump_start_madness_replay`,
    `${gameId}_jump_start_targeted_madness`,
    `${gameId}_jump_start_targeted_madness_replay`,
    `${gameId}_flashback`,
    `${gameId}_retrace`,
    `${gameId}_escape`,
    `${gameId}_flashback_stack_id`,
    `${gameId}_flashback_targets`,
    `${gameId}_jump_start_replay`,
    `${gameId}_retrace_prompt_replay`,
    `${gameId}_escape_prompt_replay`,
    `${gameId}_escape_replay`,
    `${gameId}_uro_replay`,
    `${gameId}_uro_value_live`,
    `${gameId}_woe_strider_replay`,
    `${gameId}_torrential_live`,
    `${gameId}_torrential_replay`,
    `${gameId}_granted_flashback_live`,
    `${gameId}_granted_escape_live`,
    `${gameId}_granted_escape_replay`,
    `${gameId}_granted_retrace_live`,
    `${gameId}_dread_return_live`,
    `${gameId}_dread_return_prompt_replay`,
    `${gameId}_sevinne_live`,
    `${gameId}_sevinne_replay`,
    `${gameId}_past_in_flames_live`,
    `${gameId}_past_in_flames_replay`,
    `${gameId}_momentary_blink_live`,
    `${gameId}_momentary_blink_replay`,
    `${gameId}_cackling_live`,
    `${gameId}_cackling_replay`,
    `${gameId}_croaking_live`,
    `${gameId}_croaking_replay`,
    `${gameId}_think_twice_live`,
    `${gameId}_think_twice_replay`,
    `${gameId}_moments_peace_live`,
    `${gameId}_moments_peace_replay`,
    `${gameId}_bulk_up_live`,
    `${gameId}_bulk_up_replay`,
    `${gameId}_strike_it_rich_live`,
    `${gameId}_strike_it_rich_replay`,
    `${gameId}_deep_analysis_live`,
    `${gameId}_deep_analysis_replay`,
    `${gameId}_army_live`,
    `${gameId}_army_replay`,
    `${gameId}_otherworldly_gaze_live`,
    `${gameId}_otherworldly_gaze_replay`,
    `${gameId}_angelfire_ignition_live`,
    `${gameId}_angelfire_ignition_replay`,
    `${gameId}_forbidden_alchemy_live`,
    `${gameId}_forbidden_alchemy_replay`,
    `${gameId}_memory_deluge_live`,
    `${gameId}_memory_deluge_replay`,
    `${gameId}_siphon_insight_live`,
    `${gameId}_siphon_insight_replay`,
    `${gameId}_nibelheim_aflame_live`,
    `${gameId}_nibelheim_aflame_replay`,
    `${gameId}_rite_of_harmony_live`,
    `${gameId}_rite_of_harmony_replay`,
    `${gameId}_divine_reckoning_live`,
    `${gameId}_divine_reckoning_replay`,
    `${gameId}_prisoners_dilemma_live`,
    `${gameId}_prisoners_dilemma_replay`,
    `${gameId}_electric_revelation_live`,
    `${gameId}_electric_revelation_replay`,
    `${gameId}_eviscerators_insight_live`,
    `${gameId}_eviscerators_insight_replay`,
    `${gameId}_rite_of_oblivion_live`,
    `${gameId}_rite_of_oblivion_replay`,
    `${gameId}_summons_of_saruman_live`,
    `${gameId}_summons_of_saruman_replay`,
    `${gameId}_faithless_looting_live`,
    `${gameId}_faithless_looting_replay`,
    `${gameId}_laughing_mad_live`,
    `${gameId}_laughing_mad_replay`,
    `${gameId}_seize_the_day_live`,
    `${gameId}_seize_the_day_replay`,
    `${gameId}_electroduplicate_live`,
    `${gameId}_electroduplicate_replay`,
    `${gameId}_echo_of_eons_live`,
    `${gameId}_echo_of_eons_replay`,
    `${gameId}_galvanic_iteration_live`,
    `${gameId}_galvanic_iteration_replay`,
  ];

  beforeAll(async () => {
    await initDb();
  });

  beforeEach(async () => {
    for (const fixedGameId of fixedGameIds) {
      await resetGame(fixedGameId);
    }
  });

  afterEach(async () => {
    for (const fixedGameId of fixedGameIds) {
      await resetGame(fixedGameId);
    }
  });

  it('live jump-start activation spends mana and moves the card from graveyard to stack', async () => {
    const { game, playerId } = await seedGame(gameId, 'jump_start_1', 'Draw a card.\nJump-start {1}{U}', {
      manaPool: { white: 0, blue: 1, black: 0, red: 0, green: 0, colorless: 1 },
      hand: [
        {
          id: 'jump_start_discard_1',
          name: 'Spare Idea',
          type_line: 'Instant',
          oracle_text: '',
          zone: 'hand',
        },
      ],
    });
    const emitted: Array<{ room?: string; event: string; payload: any }> = [];
    const io = createMockIo(emitted);
    const { socket, handlers } = createMockSocket(playerId, gameId, emitted);

    registerInteractionHandlers(io as any, socket as any);
    registerResolutionHandlers(io as any, socket as any);

    await handlers['activateGraveyardAbility']({
      gameId,
      cardId: 'jump_start_1',
      abilityId: 'jump-start',
    });

    const steps = ResolutionQueueManager.getStepsForPlayer(gameId, playerId);
    const discardStep = steps.find(step => step.type === ResolutionStepType.DISCARD_SELECTION) as any;
    expect(discardStep).toBeDefined();
    expect((discardStep.hand || []).map((card: any) => card.id)).toEqual(['jump_start_discard_1']);

    await handlers['submitResolutionResponse']({
      gameId,
      stepId: String(discardStep.id),
      selections: ['jump_start_discard_1'],
    });

    const zones = (game.state as any).zones?.[playerId];
    expect((zones?.graveyard || []).map((card: any) => card.id)).toEqual(['jump_start_discard_1']);
    const stack = (game.state as any).stack || [];
    expect(stack).toHaveLength(1);
    expect(stack[0]?.card?.id).toBe('jump_start_1');
    expect(stack[0]?.card?.castWithAbility).toBe('jump-start');
    expect((game.state as any).castFromGraveyardThisTurn?.[playerId]).toBe(true);
    expect((game.state as any).cardLeftGraveyardThisTurn?.[playerId]).toBe(true);
    expect((game.state as any).manaPool?.[playerId]).toEqual({ white: 0, blue: 0, black: 0, red: 0, green: 0, colorless: 0 });

    const activateEvent = [...getEvents(gameId)].reverse().find((event) => event.type === 'activateGraveyardAbility') as any;
    expect(activateEvent?.payload?.discardedCardIds).toEqual(['jump_start_discard_1']);
  });

  it('live granted flashback activation uses the granted mana-cost flashback cost', async () => {
    const grantedGameId = `${gameId}_granted_flashback_live`;
    const { game, playerId } = await seedGame(grantedGameId, 'granted_flashback_spell_1', 'Surveil 1, then draw a card.', {
      manaCost: '{U}',
      manaPool: { white: 0, blue: 1, black: 0, red: 0, green: 0, colorless: 0 },
    });
    (game.state as any).turnPlayer = playerId;
    (game.state as any).activePlayer = playerId;
    (game.state as any).priority = playerId;
    (game.state as any).step = 'MAIN1';
    (game.state as any).battlefield = [
      {
        id: 'return_the_past_1',
        controller: playerId,
        card: {
          name: 'Return the Past',
          type_line: 'Enchantment',
          oracle_text: 'During your turn, each instant and sorcery card in your graveyard has flashback. Its flashback cost is equal to its mana cost.',
        },
      },
    ];

    const emitted: Array<{ room?: string; event: string; payload: any }> = [];
    const io = createMockIo(emitted);
    const { socket, handlers } = createMockSocket(playerId, grantedGameId, emitted);

    registerInteractionHandlers(io as any, socket as any);
    registerResolutionHandlers(io as any, socket as any);

    await handlers['activateGraveyardAbility']({
      gameId: grantedGameId,
      cardId: 'granted_flashback_spell_1',
      abilityId: 'flashback',
    });

    const zones = (game.state as any).zones?.[playerId];
    expect((zones?.graveyard || []).map((card: any) => card.id)).toEqual([]);
    const stack = (game.state as any).stack || [];
    expect(stack).toHaveLength(1);
    expect(stack[0]?.card?.id).toBe('granted_flashback_spell_1');
    expect(stack[0]?.card?.castWithAbility).toBe('flashback');
    expect((game.state as any).manaPool?.[playerId]).toEqual({ white: 0, blue: 0, black: 0, red: 0, green: 0, colorless: 0 });

    const activateEvent = [...getEvents(grantedGameId)].reverse().find((event) => event.type === 'activateGraveyardAbility') as any;
    expect(activateEvent?.payload?.manaCost).toBe('{U}');
  });

  it('live Lier, Disciple of the Drowned grants flashback to an instant in your graveyard', async () => {
    const lierGameId = `${gameId}_lier_live`;
    const { game, playerId } = await seedGame(lierGameId, 'lier_opt_1', 'Surveil 1, then draw a card.', {
      name: 'Opt',
      typeLine: 'Instant',
      manaCost: '{U}',
      manaPool: { white: 0, blue: 1, black: 0, red: 0, green: 0, colorless: 0 },
    });
    (game.state as any).turnPlayer = playerId;
    (game.state as any).activePlayer = playerId;
    (game.state as any).priority = playerId;
    (game.state as any).step = 'MAIN1';
    (game.state as any).battlefield = [
      {
        id: 'lier_1',
        controller: playerId,
        card: {
          name: 'Lier, Disciple of the Drowned',
          type_line: 'Legendary Creature — Human Wizard',
          oracle_text: "Spells can't be countered.\nEach instant and sorcery card in your graveyard has flashback. The flashback cost is equal to that card's mana cost.",
        },
      },
    ];

    const emitted: Array<{ room?: string; event: string; payload: any }> = [];
    const io = createMockIo(emitted);
    const { socket, handlers } = createMockSocket(playerId, lierGameId, emitted);

    registerInteractionHandlers(io as any, socket as any);
    registerResolutionHandlers(io as any, socket as any);

    await handlers['activateGraveyardAbility']({
      gameId: lierGameId,
      cardId: 'lier_opt_1',
      abilityId: 'flashback',
    });

    const zones = (game.state as any).zones?.[playerId];
    expect((zones?.graveyard || []).map((card: any) => card.id)).toEqual([]);
    const stack = (game.state as any).stack || [];
    expect(stack).toHaveLength(1);
    expect(stack[0]?.card?.id).toBe('lier_opt_1');
    expect(stack[0]?.card?.castWithAbility).toBe('flashback');
    expect((game.state as any).manaPool?.[playerId]).toEqual({ white: 0, blue: 0, black: 0, red: 0, green: 0, colorless: 0 });

    const activateEvent = [...getEvents(lierGameId)].reverse().find((event) => event.type === 'activateGraveyardAbility') as any;
    expect(activateEvent?.payload?.manaCost).toBe('{U}');
  });

  it('live granted retrace activation queues the land discard cost and casts after payment', async () => {
    const retraceGameId = `${gameId}_granted_retrace_live`;
    const { game, playerId } = await seedGame(retraceGameId, 'granted_retrace_spell_1', 'Create a 1/1 blue Merfolk creature token.', {
      manaCost: '{1}{G}',
      manaPool: { white: 0, blue: 0, black: 0, red: 0, green: 1, colorless: 1 },
      hand: [
        {
          id: 'retrace_land_1',
          name: 'Forest',
          type_line: 'Basic Land - Forest',
          oracle_text: '{T}: Add {G}.',
          zone: 'hand',
        },
      ],
    });
    (game.state as any).turnPlayer = playerId;
    (game.state as any).activePlayer = playerId;
    (game.state as any).priority = playerId;
    (game.state as any).step = 'MAIN1';
    (game.state as any).battlefield = [
      {
        id: 'deeproot_historian_1',
        controller: playerId,
        card: {
          name: 'Deeproot Historian',
          type_line: 'Creature - Merfolk Druid',
          oracle_text: 'Merfolk and Druid cards in your graveyard have retrace.',
        },
      },
    ];
    const graveyardSpell = (game.state as any).zones[playerId].graveyard[0];
    graveyardSpell.type_line = 'Kindred Sorcery - Merfolk';

    const emitted: Array<{ room?: string; event: string; payload: any }> = [];
    const io = createMockIo(emitted);
    const { socket, handlers } = createMockSocket(playerId, retraceGameId, emitted);

    registerInteractionHandlers(io as any, socket as any);
    registerResolutionHandlers(io as any, socket as any);

    await handlers['activateGraveyardAbility']({
      gameId: retraceGameId,
      cardId: 'granted_retrace_spell_1',
      abilityId: 'retrace',
    });

    const discardStep = ResolutionQueueManager.getStepsForPlayer(retraceGameId, playerId)
      .find(step => step.type === ResolutionStepType.DISCARD_SELECTION) as any;
    expect(discardStep).toBeDefined();
    expect((discardStep.hand || []).map((card: any) => card.id)).toEqual(['retrace_land_1']);

    await handlers['submitResolutionResponse']({
      gameId: retraceGameId,
      stepId: String(discardStep.id),
      selections: ['retrace_land_1'],
    });

    const zones = (game.state as any).zones?.[playerId];
    expect((zones?.graveyard || []).map((card: any) => card.id)).toEqual(['retrace_land_1']);
    const stack = (game.state as any).stack || [];
    expect(stack).toHaveLength(1);
    expect(stack[0]?.card?.id).toBe('granted_retrace_spell_1');
    expect(stack[0]?.card?.castWithAbility).toBe('retrace');
    expect((game.state as any).manaPool?.[playerId]).toEqual({ white: 0, blue: 0, black: 0, red: 0, green: 0, colorless: 0 });

    const activateEvent = [...getEvents(retraceGameId)].reverse().find((event) => event.type === 'activateGraveyardAbility') as any;
    expect(activateEvent?.payload?.manaCost).toBe('{1}{G}');
    expect(activateEvent?.payload?.discardedCardIds).toEqual(['retrace_land_1']);
  });

  it('live granted escape activation uses Underworld Breach for nonland graveyard cards', async () => {
    const grantedEscapeGameId = `${gameId}_granted_escape_live`;
    const { game, playerId } = await seedGame(grantedEscapeGameId, 'granted_escape_spell_1', 'Draw two cards.', {
      manaCost: '{1}{R}',
      manaPool: { white: 0, blue: 0, black: 0, red: 1, green: 0, colorless: 1 },
      extraGraveyard: [
        { id: 'granted_escape_cost_1', name: 'Cost One', type_line: 'Instant', oracle_text: '' },
        { id: 'granted_escape_cost_2', name: 'Cost Two', type_line: 'Sorcery', oracle_text: '' },
        { id: 'granted_escape_cost_3', name: 'Cost Three', type_line: 'Creature - Human', oracle_text: '' },
      ],
    });
    (game.state as any).turnPlayer = playerId;
    (game.state as any).activePlayer = playerId;
    (game.state as any).priority = playerId;
    (game.state as any).step = 'MAIN1';
    (game.state as any).battlefield = [
      {
        id: 'underworld_breach_1',
        controller: playerId,
        card: {
          name: 'Underworld Breach',
          type_line: 'Enchantment',
          oracle_text: 'Each nonland card in your graveyard has escape. The escape cost is equal to the card\'s mana cost plus exile three other cards from your graveyard. At the beginning of the end step, sacrifice Underworld Breach.',
        },
      },
    ];

    const emitted: Array<{ room?: string; event: string; payload: any }> = [];
    const io = createMockIo(emitted);
    const { socket, handlers } = createMockSocket(playerId, grantedEscapeGameId, emitted);

    registerInteractionHandlers(io as any, socket as any);
    registerResolutionHandlers(io as any, socket as any);

    await handlers['activateGraveyardAbility']({
      gameId: grantedEscapeGameId,
      cardId: 'granted_escape_spell_1',
      abilityId: 'escape',
    });

    const exileStep = ResolutionQueueManager.getStepsForPlayer(grantedEscapeGameId, playerId)
      .find((step) => step.type === ResolutionStepType.GRAVEYARD_SELECTION) as any;
    expect(exileStep).toBeDefined();
    expect((exileStep.validTargets || []).map((card: any) => card.id).sort()).toEqual([
      'granted_escape_cost_1',
      'granted_escape_cost_2',
      'granted_escape_cost_3',
    ]);

    await handlers['submitResolutionResponse']({
      gameId: grantedEscapeGameId,
      stepId: String(exileStep.id),
      selections: ['granted_escape_cost_1', 'granted_escape_cost_2', 'granted_escape_cost_3'],
    });

    const zones = (game.state as any).zones?.[playerId];
    expect((zones?.graveyard || []).map((card: any) => card.id)).toEqual([]);
    expect((zones?.exile || []).map((card: any) => card.id).sort()).toEqual([
      'granted_escape_cost_1',
      'granted_escape_cost_2',
      'granted_escape_cost_3',
    ]);
    const stack = (game.state as any).stack || [];
    expect(stack).toHaveLength(1);
    expect(stack[0]?.card?.id).toBe('granted_escape_spell_1');
    expect(stack[0]?.card?.castWithAbility).toBe('escape');
    expect((game.state as any).manaPool?.[playerId]).toEqual({ white: 0, blue: 0, black: 0, red: 0, green: 0, colorless: 0 });

    const activateEvent = [...getEvents(grantedEscapeGameId)].reverse().find(
      (event) => event.type === 'activateGraveyardAbility' && Array.isArray((event as any)?.payload?.exiledCardIdsFromGraveyardForCost)
    ) as any;
    expect(activateEvent?.payload?.manaCost).toBe('{1}{R}');
    expect(activateEvent?.payload?.exiledCardIdsFromGraveyardForCost).toEqual([
      'granted_escape_cost_1',
      'granted_escape_cost_2',
      'granted_escape_cost_3',
    ]);
  });

  it('replays granted escape activation from Underworld Breach using persisted cost evidence', async () => {
    const replayGameId = `${gameId}_granted_escape_replay`;
    const { game, playerId } = await seedGame(replayGameId, 'granted_escape_replay_spell_1', 'Draw two cards.', {
      manaCost: '{1}{R}',
      extraGraveyard: [
        { id: 'granted_escape_replay_cost_1', name: 'Cost One', type_line: 'Instant', oracle_text: '' },
        { id: 'granted_escape_replay_cost_2', name: 'Cost Two', type_line: 'Sorcery', oracle_text: '' },
        { id: 'granted_escape_replay_cost_3', name: 'Cost Three', type_line: 'Creature - Human', oracle_text: '' },
      ],
    });
    (game.state as any).battlefield = [
      {
        id: 'underworld_breach_replay_1',
        controller: playerId,
        card: {
          name: 'Underworld Breach',
          type_line: 'Enchantment',
          oracle_text: 'Each nonland card in your graveyard has escape. The escape cost is equal to the card\'s mana cost plus exile three other cards from your graveyard. At the beginning of the end step, sacrifice Underworld Breach.',
        },
      },
    ];

    game.applyEvent({
      type: 'activateGraveyardAbility',
      playerId,
      cardId: 'granted_escape_replay_spell_1',
      abilityId: 'escape',
      manaCost: '{1}{R}',
      exiledCardIdsFromGraveyardForCost: [
        'granted_escape_replay_cost_1',
        'granted_escape_replay_cost_2',
        'granted_escape_replay_cost_3',
      ],
    } as any);

    const zones = (game.state as any).zones?.[playerId];
    expect((zones?.graveyard || []).map((card: any) => card.id)).toEqual([]);
    expect((zones?.exile || []).map((card: any) => card.id).sort()).toEqual([
      'granted_escape_replay_cost_1',
      'granted_escape_replay_cost_2',
      'granted_escape_replay_cost_3',
    ]);
    const stack = (game.state as any).stack || [];
    expect(stack).toHaveLength(1);
    expect(stack[0]?.card?.id).toBe('granted_escape_replay_spell_1');
    expect(stack[0]?.card?.castWithAbility).toBe('escape');
  });

  it('jump-start with a madness discard exiles the discarded card, persists split cost evidence, and replays the queued cast prompt', async () => {
    const madnessGameId = `${gameId}_jump_start_madness`;
    const replayGameId = `${gameId}_jump_start_madness_replay`;
    const madnessCard = {
      id: 'jump_start_madness_discard_1',
      name: 'Fiery Temper',
      type_line: 'Instant',
      mana_cost: '{1}{R}{R}',
      oracle_text: 'Madness {R}',
      zone: 'hand',
    };

    const { game, playerId } = await seedGame(madnessGameId, 'jump_start_madness_spell', 'Draw a card.\nJump-start {1}{U}', {
      manaPool: { white: 0, blue: 1, black: 0, red: 0, green: 0, colorless: 1 },
      hand: [madnessCard],
    });
    const emitted: Array<{ room?: string; event: string; payload: any }> = [];
    const io = createMockIo(emitted);
    const { socket, handlers } = createMockSocket(playerId, madnessGameId, emitted);

    registerInteractionHandlers(io as any, socket as any);
    registerResolutionHandlers(io as any, socket as any);

    await handlers['activateGraveyardAbility']({
      gameId: madnessGameId,
      cardId: 'jump_start_madness_spell',
      abilityId: 'jump-start',
    });

    const discardStep = ResolutionQueueManager.getStepsForPlayer(madnessGameId, playerId).find((step) => step.type === ResolutionStepType.DISCARD_SELECTION) as any;
    expect(discardStep).toBeDefined();

    await handlers['submitResolutionResponse']({
      gameId: madnessGameId,
      stepId: String(discardStep.id),
      selections: ['jump_start_madness_discard_1'],
    });

    const liveZones = (game.state as any).zones?.[playerId];
    expect((liveZones?.exile || []).map((card: any) => card.id)).toContain('jump_start_madness_discard_1');
    expect((liveZones?.graveyard || []).map((card: any) => card.id)).not.toContain('jump_start_madness_discard_1');
    expect(((game.state as any).stack || []).some((item: any) => String(item?.card?.id || '') === 'jump_start_madness_spell')).toBe(true);

    const liveQueue = ResolutionQueueManager.getQueue(madnessGameId);
    expect((liveQueue.steps || []).some((step: any) => String((step as any)?.castFromExileCardId || '') === 'jump_start_madness_discard_1')).toBe(true);

    const activateEvent = [...getEvents(madnessGameId)].reverse().find((event) => event.type === 'activateGraveyardAbility' && String((event as any)?.payload?.cardId || '') === 'jump_start_madness_spell') as any;
    const promptEvent = [...getEvents(madnessGameId)].reverse().find((event) => event.type === 'resolveTopOfStackPrompt' && Array.isArray((event as any)?.payload?.queuedResolutionSteps)) as any;

    expect(activateEvent?.payload?.discardedCardIds || []).not.toContain('jump_start_madness_discard_1');
    expect(activateEvent?.payload?.exiledCardIdsFromHandForCost || []).toContain('jump_start_madness_discard_1');
    expect((promptEvent?.payload?.queuedResolutionSteps || []).some((step: any) => String((step as any)?.castFromExileCardId || '') === 'jump_start_madness_discard_1')).toBe(true);

    const replay = await seedGame(replayGameId, 'jump_start_madness_spell', 'Draw a card.\nJump-start {1}{U}', {
      manaPool: { white: 0, blue: 1, black: 0, red: 0, green: 0, colorless: 1 },
      hand: [madnessCard],
    });

    replay.game.applyEvent({ type: 'activateGraveyardAbility', ...(activateEvent?.payload || {}) } as any);
    replay.game.applyEvent({ type: 'resolveTopOfStackPrompt', ...(promptEvent?.payload || {}) } as any);

    const replayedZones = (replay.game.state as any).zones?.[playerId];
    expect((replayedZones?.exile || []).map((card: any) => card.id)).toContain('jump_start_madness_discard_1');
    expect((replayedZones?.graveyard || []).map((card: any) => card.id)).not.toContain('jump_start_madness_discard_1');
    expect(((replay.game.state as any).stack || []).some((item: any) => String(item?.card?.id || '') === 'jump_start_madness_spell')).toBe(true);
    const replayQueue = ResolutionQueueManager.getQueue(replayGameId);
    expect((replayQueue.steps || []).some((step: any) => String((step as any)?.castFromExileCardId || '') === 'jump_start_madness_discard_1')).toBe(true);
  });

  it('jump-start with targets replays the queued target selection alongside the madness cast prompt', async () => {
    const targetedGameId = `${gameId}_jump_start_targeted_madness`;
    const replayGameId = `${gameId}_jump_start_targeted_madness_replay`;
    const madnessCard = {
      id: 'jump_start_targeted_madness_discard_1',
      name: 'Fiery Temper',
      type_line: 'Instant',
      mana_cost: '{1}{R}{R}',
      oracle_text: 'Madness {R}',
      zone: 'hand',
    };

    const { game, playerId } = await seedGame(targetedGameId, 'jump_start_targeted_spell', 'Destroy target creature.\nJump-start {1}{U}', {
      manaPool: { white: 0, blue: 1, black: 0, red: 0, green: 0, colorless: 1 },
      hand: [madnessCard],
    });
    (game.state as any).players = [
      { id: playerId, name: 'P1', spectator: false, life: 40 },
      { id: 'p2', name: 'P2', spectator: false, life: 40 },
    ];
    (game.state as any).life = { [playerId]: 40, p2: 40 };
    (game.state as any).battlefield = [
      {
        id: 'jump_start_target_creature_1',
        controller: 'p2',
        owner: 'p2',
        tapped: false,
        card: {
          name: 'Target Dummy',
          type_line: 'Creature - Construct',
          oracle_text: '',
        },
      },
    ];

    const emitted: Array<{ room?: string; event: string; payload: any }> = [];
    const io = createMockIo(emitted);
    const { socket, handlers } = createMockSocket(playerId, targetedGameId, emitted);

    registerInteractionHandlers(io as any, socket as any);
    registerResolutionHandlers(io as any, socket as any);

    await handlers['activateGraveyardAbility']({
      gameId: targetedGameId,
      cardId: 'jump_start_targeted_spell',
      abilityId: 'jump-start',
    });

    // B45: targets are chosen before the discard cost is picked (CR 601.2c then 601.2h).
    const eventStart = 0; // B46: replay the whole live log under the new cost order
    expect(ResolutionQueueManager.getStepsForPlayer(targetedGameId, playerId).some((step) => step.type === ResolutionStepType.DISCARD_SELECTION)).toBe(false);
    const targetStep = ResolutionQueueManager.getStepsForPlayer(targetedGameId, playerId).find((step: any) => (step as any)?.graveyardSpellCastTargetSelection === true) as any;
    expect(targetStep).toBeDefined();
    expect((targetStep.validTargets || []).some((target: any) => String(target.id || '') === 'jump_start_target_creature_1')).toBe(true);
    await handlers['submitResolutionResponse']({ gameId: targetedGameId, stepId: String(targetStep.id), selections: ['jump_start_target_creature_1'] });

    const discardStep = ResolutionQueueManager.getStepsForPlayer(targetedGameId, playerId).find((step) => step.type === ResolutionStepType.DISCARD_SELECTION) as any;
    expect(discardStep).toBeDefined();
    expect(discardStep.targetsForCast).toEqual(['jump_start_target_creature_1']);
    await handlers['submitResolutionResponse']({
      gameId: targetedGameId,
      stepId: String(discardStep.id),
      selections: ['jump_start_targeted_madness_discard_1'],
    });

    const liveZones = (game.state as any).zones?.[playerId];
    expect((liveZones?.exile || []).map((card: any) => card.id)).toContain('jump_start_targeted_madness_discard_1');
    expect((liveZones?.graveyard || []).map((card: any) => card.id)).not.toContain('jump_start_targeted_madness_discard_1');
    const liveSteps = ResolutionQueueManager.getStepsForPlayer(targetedGameId, playerId);
    expect(liveSteps.some((step: any) => String((step as any)?.castFromExileCardId || '') === 'jump_start_targeted_madness_discard_1')).toBe(true);
    const summarize = (st: any, gid: string) => {
      const z = st.zones?.[playerId] || {};
      const ids = (a: any) => (Array.isArray(a) ? a : []).map((c: any) => String(c?.id || '')).sort();
      return {
        hand: ids(z.hand), graveyard: ids(z.graveyard), exile: ids(z.exile),
        stack: (st.stack || []).map((it: any) => String(it?.card?.id || '')),
        madnessPrompt: ResolutionQueueManager.getStepsForPlayer(gid, playerId).some((step: any) => String((step as any)?.castFromExileCardId || '') === 'jump_start_targeted_madness_discard_1'),
        pendingTargetStep: ResolutionQueueManager.getStepsForPlayer(gid, playerId).some((step: any) => (step as any)?.graveyardSpellCastTargetSelection === true),
        pendingDiscardStep: ResolutionQueueManager.getStepsForPlayer(gid, playerId).some((step: any) => (step as any)?.graveyardCastDiscardAsCost === true),
      };
    };
    const liveSummary = summarize(game.state, targetedGameId);
    expect(liveSummary.pendingTargetStep).toBe(false);
    expect(liveSummary.pendingDiscardStep).toBe(false);

    // B46: record the live log under the new order and replay it into a fresh game.
    const replayEvents = getEvents(targetedGameId).slice(eventStart).map((event: any) =>
      event?.payload && typeof event.payload === 'object' ? { type: event.type, ...(event.payload as Record<string, unknown>) } : { type: event.type });
    const types = replayEvents.map((event: any) => event.type);
    expect(types).toContain('activateGraveyardAbility');
    const replay = await seedGame(replayGameId, 'jump_start_targeted_spell', 'Destroy target creature.\nJump-start {1}{U}', {
      manaPool: { white: 0, blue: 1, black: 0, red: 0, green: 0, colorless: 1 },
      hand: [madnessCard],
    });
    (replay.game.state as any).players = [
      { id: playerId, name: 'P1', spectator: false, life: 40 },
      { id: 'p2', name: 'P2', spectator: false, life: 40 },
    ];
    (replay.game.state as any).life = { [playerId]: 40, p2: 40 };
    (replay.game.state as any).battlefield = [
      { id: 'jump_start_target_creature_1', controller: 'p2', owner: 'p2', tapped: false, card: { name: 'Target Dummy', type_line: 'Creature - Construct', oracle_text: '' } },
    ];
    (replay.game as any).replay(replayEvents as any);
    expect(summarize(replay.game.state, replayGameId)).toEqual(liveSummary);
    expect((replay.game.state as any).stack?.[0]?.targets).toEqual(['jump_start_target_creature_1']);
  });

  it('live retrace activation requires discarding a land card from hand', async () => {
    const retraceGameId = `${gameId}_retrace_live`;
    const { game, playerId } = await seedGame(retraceGameId, 'retrace_1', 'Flame Jab deals 1 damage to any target.\nRetrace', {
      manaCost: '{R}',
      manaPool: { white: 0, blue: 0, black: 0, red: 1, green: 0, colorless: 0 },
      hand: [
        {
          id: 'retrace_land_1',
          name: 'Mountain',
          type_line: 'Basic Land - Mountain',
          oracle_text: '',
          zone: 'hand',
        },
        {
          id: 'retrace_spell_1',
          name: 'Shock',
          type_line: 'Instant',
          oracle_text: '',
          zone: 'hand',
        },
      ],
    });
    const emitted: Array<{ room?: string; event: string; payload: any }> = [];
    const io = createMockIo(emitted);
    const { socket, handlers } = createMockSocket(playerId, retraceGameId, emitted);

    registerInteractionHandlers(io as any, socket as any);
    registerResolutionHandlers(io as any, socket as any);

    await handlers['activateGraveyardAbility']({
      gameId: retraceGameId,
      cardId: 'retrace_1',
      abilityId: 'retrace',
    });

    // B45: target selection precedes the retrace discard cost.
    const retraceTargetStep = ResolutionQueueManager
      .getStepsForPlayer(retraceGameId, playerId)
      .find((queuedStep) => (queuedStep as any)?.graveyardSpellCastTargetSelection === true) as any;
    expect(retraceTargetStep).toBeDefined();
    const retraceTargetId = (retraceTargetStep.validTargets || []).map((target: any) => target.id).find(Boolean);
    expect(retraceTargetId).toBeDefined();
    await handlers['submitResolutionResponse']({ gameId: retraceGameId, stepId: String(retraceTargetStep.id), selections: [retraceTargetId] });

    const discardStep = ResolutionQueueManager.getStepsForPlayer(retraceGameId, playerId).find(step => step.type === ResolutionStepType.DISCARD_SELECTION) as any;
    expect(discardStep).toBeDefined();
    expect(discardStep.graveyardCastDiscardAsCost).toBe(true);
    expect((discardStep.hand || []).map((card: any) => card.id)).toEqual(['retrace_land_1']);
    await handlers['submitResolutionResponse']({ gameId: retraceGameId, stepId: String(discardStep.id), selections: ['retrace_land_1'] });

    const zones = (game.state as any).zones?.[playerId];
    expect((zones?.graveyard || []).map((card: any) => card.id)).toEqual(['retrace_land_1']);
    const stack = (game.state as any).stack || [];
    expect(stack).toHaveLength(1);
    expect(stack[0]?.card?.id).toBe('retrace_1');
    expect(stack[0]?.card?.castWithAbility).toBe('retrace');
    expect(stack[0]?.targets).toEqual([retraceTargetId]);
  });

  it('live retrace Embrace the Unknown exiles normally payable cards for the shared exile cast path', async () => {
    const embraceGameId = `${gameId}_embrace_live`;
    const { game, playerId } = await seedGame(
      embraceGameId,
      'embrace_unknown_1',
      'Exile the top two cards of your library. Until the end of your next turn, you may play those cards.\nRetrace (You may cast this card from your graveyard by discarding a land card in addition to paying its other costs.)',
      {
        manaCost: '{2}{R}',
        manaPool: { white: 0, blue: 0, black: 0, red: 2, green: 0, colorless: 3 },
        hand: [
          {
            id: 'embrace_land_1',
            name: 'Mountain',
            type_line: 'Basic Land - Mountain',
            oracle_text: '',
            zone: 'hand',
          },
        ],
        name: 'Embrace the Unknown',
      },
    );

    (game.state as any).turnPlayer = playerId;
    (game.state as any).activePlayer = playerId;
    (game.state as any).priority = playerId;
    (game.state as any).step = 'MAIN1';

    const exiledSpell = {
      id: 'embrace_piker_1',
      name: 'Goblin Piker',
      type_line: 'Creature - Goblin Warrior',
      mana_cost: '{1}{R}',
      oracle_text: '',
      zone: 'library',
      power: '2',
      toughness: '1',
    };
    const exiledLand = {
      id: 'embrace_mountain_1',
      name: 'Mountain',
      type_line: 'Basic Land - Mountain',
      oracle_text: '',
      zone: 'library',
    };

    (game.state as any).zones[playerId].library = [exiledSpell, exiledLand];
    (game.state as any).zones[playerId].libraryCount = 2;
    (game as any).libraries.set(playerId, [exiledSpell, exiledLand]);

    const emitted: Array<{ room?: string; event: string; payload: any }> = [];
    const io = createMockIo(emitted);
    const { socket, handlers } = createMockSocket(playerId, embraceGameId, emitted);

    registerInteractionHandlers(io as any, socket as any);
    registerResolutionHandlers(io as any, socket as any);
    registerGameActions(io as any, socket as any);

    await handlers['activateGraveyardAbility']({
      gameId: embraceGameId,
      cardId: 'embrace_unknown_1',
      abilityId: 'retrace',
    });

    const discardStep = ResolutionQueueManager.getStepsForPlayer(embraceGameId, playerId)
      .find((step) => step.type === ResolutionStepType.DISCARD_SELECTION) as any;
    expect(discardStep).toBeDefined();
    expect((discardStep.hand || []).map((card: any) => card.id)).toEqual(['embrace_land_1']);

    await handlers['submitResolutionResponse']({
      gameId: embraceGameId,
      stepId: String(discardStep.id),
      selections: ['embrace_land_1'],
    });

    const retraceStack = (game.state as any).stack || [];
    expect(retraceStack).toHaveLength(1);
    expect(retraceStack[0]?.card?.id).toBe('embrace_unknown_1');
    expect(retraceStack[0]?.card?.castWithAbility).toBe('retrace');

    (game as any).resolveTopOfStack();

    const exileZone = ((game.state as any).zones?.[playerId]?.exile || []) as any[];
    const exiledPiker = exileZone.find((card: any) => card?.id === 'embrace_piker_1');
    expect(exiledPiker).toBeDefined();
    expect(exiledPiker?.canBePlayedBy).toBe(playerId);
    expect(exiledPiker?.castWithoutPayingManaCost).not.toBe(true);

    const exileCandidate = getCastableSpellCandidates({ state: game.state, libraries: (game as any).libraries } as any, playerId as any, {
      mode: 'main',
      allowUnknownCostFallback: false,
    }).find((candidate: any) => candidate?.card?.id === 'embrace_piker_1');

    expect(exileCandidate).toEqual(expect.objectContaining({
      sourceZone: 'exile',
      castMethod: 'playable_from_exile',
      manaCost: '{1}{R}',
    }));
  });

  it('live escape activation requires exiling other cards from your graveyard', async () => {
    const escapeGameId = `${gameId}_escape_live`;
    const { game, playerId } = await seedGame(escapeGameId, 'escape_1', 'Return target creature card from your graveyard to your hand.\nEscape {2}{G}, Exile three other cards from your graveyard.', {
      manaPool: { white: 0, blue: 0, black: 0, red: 0, green: 1, colorless: 2 },
      extraGraveyard: [
        { id: 'escape_cost_1', name: 'Card One', type_line: 'Instant', oracle_text: '' },
        { id: 'escape_cost_2', name: 'Card Two', type_line: 'Sorcery', oracle_text: '' },
        { id: 'escape_cost_3', name: 'Card Three', type_line: 'Creature - Human', oracle_text: '' },
        { id: 'escape_target_1', name: 'Target Creature', type_line: 'Creature - Elf', oracle_text: '' },
      ],
    });
    const emitted: Array<{ room?: string; event: string; payload: any }> = [];
    const io = createMockIo(emitted);
    const { socket, handlers } = createMockSocket(playerId, escapeGameId, emitted);

    registerInteractionHandlers(io as any, socket as any);
    registerResolutionHandlers(io as any, socket as any);

    await handlers['activateGraveyardAbility']({
      gameId: escapeGameId,
      cardId: 'escape_1',
      abilityId: 'escape',
    });

    // B45: target selection precedes the escape exile cost; the chosen target is not offered for exile.
    const escapeTargetStep = ResolutionQueueManager
      .getStepsForPlayer(escapeGameId, playerId)
      .find((queuedStep) => (queuedStep as any)?.graveyardSpellCastTargetSelection === true) as any;
    expect(escapeTargetStep).toBeDefined();
    expect((escapeTargetStep.validTargets || []).map((target: any) => target.id)).toContain('escape_target_1');
    await handlers['submitResolutionResponse']({ gameId: escapeGameId, stepId: String(escapeTargetStep.id), selections: ['escape_target_1'] });

    const selectionStep = ResolutionQueueManager.getStepsForPlayer(escapeGameId, playerId).find(step => step.type === ResolutionStepType.GRAVEYARD_SELECTION) as any;
    expect(selectionStep).toBeDefined();
    expect(selectionStep.graveyardCastExileAsCost).toBe(true);
    expect((selectionStep.validTargets || []).map((card: any) => card.id).sort()).toEqual(['escape_cost_1', 'escape_cost_2', 'escape_cost_3']);
    await handlers['submitResolutionResponse']({ gameId: escapeGameId, stepId: String(selectionStep.id), selections: ['escape_cost_1', 'escape_cost_2', 'escape_cost_3'] });

    const zones = (game.state as any).zones?.[playerId];
    expect((zones?.graveyard || []).map((card: any) => card.id)).toEqual(['escape_target_1']);
    expect((zones?.exile || []).map((card: any) => card.id).sort()).toEqual(['escape_cost_1', 'escape_cost_2', 'escape_cost_3']);
    const stack = (game.state as any).stack || [];
    expect(stack).toHaveLength(1);
    expect(stack[0]?.card?.id).toBe('escape_1');
    expect(stack[0]?.card?.castWithAbility).toBe('escape');
    expect(stack[0]?.targets).toEqual(['escape_target_1']);
    expect((game.state as any).castFromGraveyardThisTurn?.[playerId]).toBe(true);
    expect((game.state as any).cardLeftGraveyardThisTurn?.[playerId]).toBe(true);
  });

  it('live escape creature casts keep escape entry counters through battlefield resolution', async () => {
    const woeStriderGameId = `${gameId}_woe_strider_live`;
    const { game, playerId } = await seedGame(
      woeStriderGameId,
      'woe_strider_1',
      'When this creature enters, create a 0/1 white Goat creature token.\nSacrifice another creature: Scry 1.\nEscape—{3}{B}{B}, Exile four other cards from your graveyard. (You may cast this card from your graveyard for its escape cost.)\nThis creature escapes with two +1/+1 counters on it.',
      {
        manaCost: '{2}{B}',
        manaPool: { white: 0, blue: 0, black: 2, red: 0, green: 0, colorless: 3 },
        extraGraveyard: [
          { id: 'woe_escape_cost_1', name: 'Cost One', type_line: 'Instant', oracle_text: '' },
          { id: 'woe_escape_cost_2', name: 'Cost Two', type_line: 'Sorcery', oracle_text: '' },
          { id: 'woe_escape_cost_3', name: 'Cost Three', type_line: 'Creature - Human', oracle_text: '' },
          { id: 'woe_escape_cost_4', name: 'Cost Four', type_line: 'Enchantment', oracle_text: '' },
        ],
      },
    );
    Object.assign((game.state as any).zones?.[playerId]?.graveyard?.[0] || {}, {
      name: 'Woe Strider',
      type_line: 'Creature — Horror',
      power: '3',
      toughness: '2',
    });

    const emitted: Array<{ room?: string; event: string; payload: any }> = [];
    const io = createMockIo(emitted);
    const { socket, handlers } = createMockSocket(playerId, woeStriderGameId, emitted);

    registerInteractionHandlers(io as any, socket as any);
    registerResolutionHandlers(io as any, socket as any);

    await handlers['activateGraveyardAbility']({
      gameId: woeStriderGameId,
      cardId: 'woe_strider_1',
      abilityId: 'escape',
    });

    const exileCostStep = ResolutionQueueManager
      .getStepsForPlayer(woeStriderGameId, playerId)
      .find((step) => step.type === ResolutionStepType.GRAVEYARD_SELECTION) as any;
    expect(exileCostStep).toBeDefined();

    await handlers['submitResolutionResponse']({
      gameId: woeStriderGameId,
      stepId: String(exileCostStep.id),
      selections: ['woe_escape_cost_1', 'woe_escape_cost_2', 'woe_escape_cost_3', 'woe_escape_cost_4'],
    });

    const stack = (game.state as any).stack || [];
    expect(stack).toHaveLength(1);
    expect(stack[0]?.card?.entersBattlefieldWithCounters).toEqual({ '+1/+1': 2 });

    game.resolveTopOfStack();

    const battlefield = (game.state as any).battlefield || [];
    const woeStrider = battlefield.find((permanent: any) => permanent?.card?.name === 'Woe Strider');
    expect(woeStrider).toBeDefined();
    expect(woeStrider?.counters?.['+1/+1']).toBe(2);

    game.resolveTopOfStack();
    const goatToken = ((game.state as any).battlefield || []).find((permanent: any) => permanent?.card?.name === 'Goat');
    expect(goatToken).toBeDefined();
  });

  it('live escaped Uro preserves the escape marker and queues its ETB value trigger', async () => {
    const uroGameId = `${gameId}_uro_live`;
    const { game, playerId } = await seedGame(
      uroGameId,
      'uro_1',
      "When Uro enters, sacrifice it unless it escaped.\nWhenever Uro enters or attacks, you gain 3 life and draw a card, then you may put a land card from your hand onto the battlefield.\nEscape—{G}{G}{U}{U}, Exile five other cards from your graveyard. (You may cast this card from your graveyard for its escape cost.)",
      {
        manaCost: '{1}{G}{U}',
        manaPool: { white: 0, blue: 2, black: 0, red: 0, green: 2, colorless: 0 },
        extraGraveyard: [
          { id: 'uro_cost_1', name: 'Cost One', type_line: 'Instant', oracle_text: '' },
          { id: 'uro_cost_2', name: 'Cost Two', type_line: 'Sorcery', oracle_text: '' },
          { id: 'uro_cost_3', name: 'Cost Three', type_line: 'Creature - Human', oracle_text: '' },
          { id: 'uro_cost_4', name: 'Cost Four', type_line: 'Enchantment', oracle_text: '' },
          { id: 'uro_cost_5', name: 'Cost Five', type_line: 'Artifact', oracle_text: '' },
        ],
      },
    );
    Object.assign((game.state as any).zones?.[playerId]?.graveyard?.[0] || {}, {
      name: "Uro, Titan of Nature's Wrath",
      type_line: 'Legendary Creature — Elder Giant',
      power: '6',
      toughness: '6',
    });

    const emitted: Array<{ room?: string; event: string; payload: any }> = [];
    const io = createMockIo(emitted);
    const { socket, handlers } = createMockSocket(playerId, uroGameId, emitted);

    registerInteractionHandlers(io as any, socket as any);
    registerResolutionHandlers(io as any, socket as any);

    await handlers['activateGraveyardAbility']({
      gameId: uroGameId,
      cardId: 'uro_1',
      abilityId: 'escape',
    });

    const exileCostStep = ResolutionQueueManager
      .getStepsForPlayer(uroGameId, playerId)
      .find((step) => step.type === ResolutionStepType.GRAVEYARD_SELECTION) as any;
    expect(exileCostStep).toBeDefined();

    await handlers['submitResolutionResponse']({
      gameId: uroGameId,
      stepId: String(exileCostStep.id),
      selections: ['uro_cost_1', 'uro_cost_2', 'uro_cost_3', 'uro_cost_4', 'uro_cost_5'],
    });

    game.resolveTopOfStack();

    const battlefield = (game.state as any).battlefield || [];
    const uro = battlefield.find((permanent: any) => permanent?.card?.name === "Uro, Titan of Nature's Wrath");
    expect(uro).toBeDefined();
    expect(uro?.escapedFrom).toBe('graveyard');

    const stack = (game.state as any).stack || [];
    expect(stack).toHaveLength(1);
    expect(String(stack[0]?.description || stack[0]?.effect || '')).toMatch(/gain 3 life and draw a card/i);
  });

  it('live escaped Uro resolves its value trigger and offers the land drop after drawing', async () => {
    const uroValueGameId = `${gameId}_uro_value_live`;
    const { game, playerId } = await seedGame(
      uroValueGameId,
      'uro_value_1',
      "When Uro enters, sacrifice it unless it escaped.\nWhenever Uro enters or attacks, you gain 3 life and draw a card, then you may put a land card from your hand onto the battlefield.\nEscape—{G}{G}{U}{U}, Exile five other cards from your graveyard. (You may cast this card from your graveyard for its escape cost.)",
      {
        manaCost: '{1}{G}{U}',
        manaPool: { white: 0, blue: 2, black: 0, red: 0, green: 2, colorless: 0 },
        extraGraveyard: [
          { id: 'uro_value_cost_1', name: 'Cost One', type_line: 'Instant', oracle_text: '' },
          { id: 'uro_value_cost_2', name: 'Cost Two', type_line: 'Sorcery', oracle_text: '' },
          { id: 'uro_value_cost_3', name: 'Cost Three', type_line: 'Creature - Human', oracle_text: '' },
          { id: 'uro_value_cost_4', name: 'Cost Four', type_line: 'Enchantment', oracle_text: '' },
          { id: 'uro_value_cost_5', name: 'Cost Five', type_line: 'Artifact', oracle_text: '' },
        ],
      },
    );
    Object.assign((game.state as any).zones?.[playerId]?.graveyard?.[0] || {}, {
      name: "Uro, Titan of Nature's Wrath",
      type_line: 'Legendary Creature — Elder Giant',
      power: '6',
      toughness: '6',
    });
    (game.state as any).zones[playerId].library = [
      {
        id: 'uro_value_drawn_forest',
        name: 'Forest',
        type_line: 'Basic Land — Forest',
        oracle_text: '',
        zone: 'library',
      },
    ];
    (game.state as any).zones[playerId].libraryCount = 1;
    (game as any).libraries.set(playerId, [
      {
        id: 'uro_value_drawn_forest',
        name: 'Forest',
        type_line: 'Basic Land — Forest',
        oracle_text: '',
        zone: 'library',
      },
    ] as any);

    const emitted: Array<{ room?: string; event: string; payload: any }> = [];
    const io = createMockIo(emitted);
    const { socket, handlers } = createMockSocket(playerId, uroValueGameId, emitted);

    registerInteractionHandlers(io as any, socket as any);
    registerResolutionHandlers(io as any, socket as any);

    await handlers['activateGraveyardAbility']({
      gameId: uroValueGameId,
      cardId: 'uro_value_1',
      abilityId: 'escape',
    });

    const exileCostStep = ResolutionQueueManager
      .getStepsForPlayer(uroValueGameId, playerId)
      .find((step) => step.type === ResolutionStepType.GRAVEYARD_SELECTION) as any;
    expect(exileCostStep).toBeDefined();

    await handlers['submitResolutionResponse']({
      gameId: uroValueGameId,
      stepId: String(exileCostStep.id),
      selections: ['uro_value_cost_1', 'uro_value_cost_2', 'uro_value_cost_3', 'uro_value_cost_4', 'uro_value_cost_5'],
    });

    game.resolveTopOfStack();
    game.resolveTopOfStack();

    expect((game.state as any).life?.[playerId]).toBe(43);
    expect(((game.state as any).zones?.[playerId]?.hand || []).map((card: any) => card?.id)).toEqual(['uro_value_drawn_forest']);

    const landStep = ResolutionQueueManager
      .getStepsForPlayer(uroValueGameId, playerId)
      .find((step) => step.type === ResolutionStepType.KYNAIOS_CHOICE) as any;
    expect(landStep).toBeDefined();
    expect(String(landStep?.description || '')).toMatch(/put a land card from your hand onto the battlefield/i);
    expect((landStep?.landPlayOrFallbackLandsInHand || []).map((card: any) => card.id)).toEqual(['uro_value_drawn_forest']);

    await handlers['submitResolutionResponse']({
      gameId: uroValueGameId,
      stepId: String(landStep.id),
      selections: { choice: 'play_land', landCardId: 'uro_value_drawn_forest' },
    });

    const battlefield = (game.state as any).battlefield || [];
    expect(battlefield.some((permanent: any) => permanent?.card?.name === 'Forest')).toBe(true);
    expect(((game.state as any).zones?.[playerId]?.hand || []).map((card: any) => card?.id)).toEqual([]);
  });

  it('live flashback activation queues the sacrifice cost and casts Dread Return after payment', async () => {
    const dreadReturnGameId = `${gameId}_dread_return_live`;
    const { game, playerId } = await seedGame(
      dreadReturnGameId,
      'dread_return_1',
      'Return target creature card from your graveyard to the battlefield.\nFlashback-Sacrifice three creatures.',
      {
        extraGraveyard: [
          { id: 'dread_return_target_1', name: 'Runeclaw Bear', type_line: 'Creature - Bear', oracle_text: '' },
        ],
      },
    );
    (game.state as any).battlefield = [
      {
        id: 'dread_return_sac_1',
        controller: playerId,
        owner: playerId,
        card: { id: 'dread_return_sac_1', name: 'Sacrifice One', type_line: 'Creature - Zombie', oracle_text: '' },
      },
      {
        id: 'dread_return_sac_2',
        controller: playerId,
        owner: playerId,
        card: { id: 'dread_return_sac_2', name: 'Sacrifice Two', type_line: 'Creature - Skeleton', oracle_text: '' },
      },
      {
        id: 'dread_return_sac_3',
        controller: playerId,
        owner: playerId,
        card: { id: 'dread_return_sac_3', name: 'Sacrifice Three', type_line: 'Creature - Spirit', oracle_text: '' },
      },
    ];

    const emitted: Array<{ room?: string; event: string; payload: any }> = [];
    const io = createMockIo(emitted);
    const { socket, handlers } = createMockSocket(playerId, dreadReturnGameId, emitted);

    registerInteractionHandlers(io as any, socket as any);
    registerResolutionHandlers(io as any, socket as any);

    await handlers['activateGraveyardAbility']({
      gameId: dreadReturnGameId,
      cardId: 'dread_return_1',
      abilityId: 'flashback',
    });

    // CR 601.2c then 601.2h: the target is chosen first; the sacrifice cost is asked afterwards.
    expect(ResolutionQueueManager.getStepsForPlayer(dreadReturnGameId, playerId)
      .some((step) => (step as any)?.graveyardCastSacrificeAsCost === true)).toBe(false);
    const targetStep = ResolutionQueueManager
      .getStepsForPlayer(dreadReturnGameId, playerId)
      .find((queuedStep) => (queuedStep as any)?.graveyardSpellCastTargetSelection === true) as any;
    expect(targetStep).toBeDefined();
    // The creatures to sacrifice are still on the battlefield, so they are not graveyard targets.
    expect((targetStep.validTargets || []).map((target: any) => target.id).sort()).toEqual([
      'dread_return_target_1',
    ]);

    await handlers['submitResolutionResponse']({
      gameId: dreadReturnGameId,
      stepId: String(targetStep.id),
      selections: ['dread_return_target_1'],
    });

    const steps = ResolutionQueueManager.getStepsForPlayer(dreadReturnGameId, playerId);
    const sacrificeStep = steps.find((step) => (step as any)?.graveyardCastSacrificeAsCost === true) as any;
    expect(sacrificeStep).toBeDefined();
    expect(sacrificeStep.targetsForCast).toEqual(['dread_return_target_1']);
    expect((sacrificeStep.validTargets || []).map((target: any) => target.id).sort()).toEqual([
      'dread_return_sac_1',
      'dread_return_sac_2',
      'dread_return_sac_3',
    ]);

    const queuedDreadReturnEvent = [...getEvents(dreadReturnGameId)].reverse().find((event) => event.type === 'activateGraveyardAbility') as any;
    expect(queuedDreadReturnEvent?.payload?.queuedResolutionStep?.type).toBe('target_selection');
    expect(queuedDreadReturnEvent?.payload?.queuedResolutionStep?.graveyardCastSacrificeAsCost).toBe(true);
    // B44: the sacrifice is deferred to cast commit, so nothing has been sacrificed yet.
    expect([...getEvents(dreadReturnGameId)].some((event) => event.type === 'sacrificeSelectionResolve')).toBe(false);

    await handlers['submitResolutionResponse']({
      gameId: dreadReturnGameId,
      stepId: String(sacrificeStep.id),
      selections: ['dread_return_sac_1', 'dread_return_sac_2', 'dread_return_sac_3'],
    });

    const sacrificeResolveEvent = [...getEvents(dreadReturnGameId)].reverse().find((event) => event.type === 'sacrificeSelectionResolve') as any;
    expect((sacrificeResolveEvent?.payload?.permanentIds || []).sort()).toEqual([
      'dread_return_sac_1',
      'dread_return_sac_2',
      'dread_return_sac_3',
    ]);

    const zones = (game.state as any).zones?.[playerId];
    expect((zones?.graveyard || []).map((card: any) => card.id).sort()).toEqual([
      'dread_return_sac_1',
      'dread_return_sac_2',
      'dread_return_sac_3',
      'dread_return_target_1',
    ]);
    const stack = (game.state as any).stack || [];
    expect(stack).toHaveLength(1);
    expect(stack[0]?.card?.id).toBe('dread_return_1');
    expect(stack[0]?.card?.castWithAbility).toBe('flashback');
    expect(stack[0]?.targets).toEqual(['dread_return_target_1']);
  });

  it('live and replay Electric Revelation flashback pays the discard additional cost and draws two cards', async () => {
    const electricGameId = `${gameId}_electric_revelation_live`;
    const replayGameId = `${gameId}_electric_revelation_replay`;
    const oracleText = 'As an additional cost to cast this spell, discard a card.\nDraw two cards.\nFlashback {3}{R}';
    const discardCard = {
      id: 'electric_revelation_discard_1',
      name: 'Spare Spark',
      type_line: 'Instant',
      oracle_text: '',
      zone: 'hand',
    };
    const libraryCards = [
      { id: 'electric_revelation_draw_1', name: 'Mountain', type_line: 'Basic Land - Mountain', oracle_text: '', zone: 'library' },
      { id: 'electric_revelation_draw_2', name: 'Lightning Bolt', type_line: 'Instant', oracle_text: 'Lightning Bolt deals 3 damage to any target.', zone: 'library' },
    ];

    const { game, playerId } = await seedGame(electricGameId, 'electric_revelation_1', oracleText, {
      name: 'Electric Revelation',
      manaPool: { white: 0, blue: 0, black: 0, red: 1, green: 0, colorless: 3 },
      hand: [discardCard],
    });
    (game.state as any).zones[playerId].library = libraryCards.map((card) => ({ ...card }));
    (game.state as any).zones[playerId].libraryCount = libraryCards.length;
    (game as any).libraries.set(playerId, libraryCards.map((card) => ({ ...card })) as any);

    const emitted: Array<{ room?: string; event: string; payload: any }> = [];
    const io = createMockIo(emitted);
    const { socket, handlers } = createMockSocket(playerId, electricGameId, emitted);

    registerInteractionHandlers(io as any, socket as any);
    registerResolutionHandlers(io as any, socket as any);

    await handlers['activateGraveyardAbility']({
      gameId: electricGameId,
      cardId: 'electric_revelation_1',
      abilityId: 'flashback',
    });

    const discardStep = ResolutionQueueManager
      .getStepsForPlayer(electricGameId, playerId)
      .find((step) => step.type === ResolutionStepType.DISCARD_SELECTION) as any;
    expect(discardStep).toBeDefined();
    expect(discardStep?.graveyardCastDiscardAsCost).toBe(true);
    expect((discardStep.hand || []).map((card: any) => card.id)).toEqual(['electric_revelation_discard_1']);

    await handlers['submitResolutionResponse']({
      gameId: electricGameId,
      stepId: String(discardStep.id),
      selections: ['electric_revelation_discard_1'],
    });

    expect(((game.state as any).stack || []).map((item: any) => item?.card?.id)).toEqual(['electric_revelation_1']);

    game.resolveTopOfStack();

    const zones = (game.state as any).zones?.[playerId];
    expect((zones?.graveyard || []).map((card: any) => card.id)).toContain('electric_revelation_discard_1');
    expect((zones?.hand || []).map((card: any) => card.id)).toEqual(['electric_revelation_draw_1', 'electric_revelation_draw_2']);
    expect((zones?.exile || []).map((card: any) => card.id)).toContain('electric_revelation_1');

    const activateEvent = [...getEvents(electricGameId)].reverse().find((event) =>
      event.type === 'activateGraveyardAbility'
      && String((event as any)?.payload?.cardId || '') === 'electric_revelation_1'
      && ((event as any)?.payload?.discardedCardIds || []).includes('electric_revelation_discard_1')
    ) as any;
    expect(activateEvent).toBeDefined();

    const replay = await seedGame(replayGameId, 'electric_revelation_1', oracleText, {
      name: 'Electric Revelation',
      manaPool: { white: 0, blue: 0, black: 0, red: 1, green: 0, colorless: 3 },
      hand: [discardCard],
    });
    (replay.game.state as any).zones[playerId].library = libraryCards.map((card) => ({ ...card }));
    (replay.game.state as any).zones[playerId].libraryCount = libraryCards.length;
    (replay.game as any).libraries.set(playerId, libraryCards.map((card) => ({ ...card })) as any);

    replay.game.applyEvent({ type: 'activateGraveyardAbility', ...(activateEvent?.payload || {}) } as any);
    replay.game.applyEvent({ type: 'resolveTopOfStack' } as any);

    const replayZones = (replay.game.state as any).zones?.[playerId];
    expect((replayZones?.graveyard || []).map((card: any) => card.id)).toContain('electric_revelation_discard_1');
    expect((replayZones?.hand || []).map((card: any) => card.id)).toEqual(['electric_revelation_draw_1', 'electric_revelation_draw_2']);
    expect((replayZones?.exile || []).map((card: any) => card.id)).toContain('electric_revelation_1');
  });

  it("live and replay Eviscerator's Insight flashback pays the artifact-or-creature sacrifice cost", async () => {
    const insightGameId = `${gameId}_eviscerators_insight_live`;
    const replayGameId = `${gameId}_eviscerators_insight_replay`;
    const oracleText = 'As an additional cost to cast this spell, sacrifice an artifact or creature.\nDraw two cards.\nFlashback {4}{B}';
    const libraryCards = [
      { id: 'eviscerators_insight_draw_1', name: 'Swamp', type_line: 'Basic Land - Swamp', oracle_text: '', zone: 'library' },
      { id: 'eviscerators_insight_draw_2', name: 'Village Rites', type_line: 'Instant', oracle_text: 'Draw two cards.', zone: 'library' },
    ];
    const battlefield = [
      {
        id: 'eviscerators_insight_sac_artifact_1',
        controller: 'p1',
        owner: 'p1',
        tapped: false,
        card: { id: 'eviscerators_insight_sac_artifact_card_1', name: 'Blood Token', type_line: 'Artifact - Blood', oracle_text: '' },
      },
      {
        id: 'eviscerators_insight_sac_land_1',
        controller: 'p1',
        owner: 'p1',
        tapped: false,
        card: { id: 'eviscerators_insight_sac_land_card_1', name: 'Swamp', type_line: 'Basic Land - Swamp', oracle_text: '' },
      },
    ];

    const { game, playerId } = await seedGame(insightGameId, 'eviscerators_insight_1', oracleText, {
      name: "Eviscerator's Insight",
      manaPool: { white: 0, blue: 0, black: 1, red: 0, green: 0, colorless: 4 },
    });
    (game.state as any).battlefield = battlefield.map((permanent) => ({ ...permanent, card: { ...permanent.card } }));
    (game.state as any).zones[playerId].library = libraryCards.map((card) => ({ ...card }));
    (game.state as any).zones[playerId].libraryCount = libraryCards.length;
    (game as any).libraries.set(playerId, libraryCards.map((card) => ({ ...card })) as any);

    const emitted: Array<{ room?: string; event: string; payload: any }> = [];
    const io = createMockIo(emitted);
    const { socket, handlers } = createMockSocket(playerId, insightGameId, emitted);

    registerInteractionHandlers(io as any, socket as any);
    registerResolutionHandlers(io as any, socket as any);

    await handlers['activateGraveyardAbility']({
      gameId: insightGameId,
      cardId: 'eviscerators_insight_1',
      abilityId: 'flashback',
    });

    const sacrificeStep = ResolutionQueueManager
      .getStepsForPlayer(insightGameId, playerId)
      .find((step) => (step as any)?.graveyardCastSacrificeAsCost === true) as any;
    expect(sacrificeStep).toBeDefined();
    expect((sacrificeStep.validTargets || []).map((target: any) => target.id)).toEqual(['eviscerators_insight_sac_artifact_1']);

    await handlers['submitResolutionResponse']({
      gameId: insightGameId,
      stepId: String(sacrificeStep.id),
      selections: ['eviscerators_insight_sac_artifact_1'],
    });

    expect(((game.state as any).stack || []).map((item: any) => item?.card?.id)).toEqual(['eviscerators_insight_1']);

    game.resolveTopOfStack();

    const zones = (game.state as any).zones?.[playerId];
    expect((zones?.graveyard || []).map((card: any) => card.id)).toContain('eviscerators_insight_sac_artifact_card_1');
    expect((zones?.hand || []).map((card: any) => card.id)).toEqual(['eviscerators_insight_draw_1', 'eviscerators_insight_draw_2']);
    expect((zones?.exile || []).map((card: any) => card.id)).toContain('eviscerators_insight_1');
    expect(((game.state as any).battlefield || []).map((permanent: any) => permanent.id)).toEqual(['eviscerators_insight_sac_land_1']);

    const sacrificeEvent = [...getEvents(insightGameId)].reverse().find((event) =>
      event.type === 'sacrificeSelectionResolve'
      && ((event as any)?.payload?.permanentIds || []).includes('eviscerators_insight_sac_artifact_1')
    ) as any;
    const activateEvent = [...getEvents(insightGameId)].reverse().find((event) =>
      event.type === 'activateGraveyardAbility'
      && String((event as any)?.payload?.cardId || '') === 'eviscerators_insight_1'
      && !(event as any)?.payload?.queuedResolutionStep
    ) as any;
    expect(sacrificeEvent).toBeDefined();
    expect(activateEvent).toBeDefined();

    const replay = await seedGame(replayGameId, 'eviscerators_insight_1', oracleText, {
      name: "Eviscerator's Insight",
      manaPool: { white: 0, blue: 0, black: 1, red: 0, green: 0, colorless: 4 },
    });
    (replay.game.state as any).battlefield = battlefield.map((permanent) => ({ ...permanent, card: { ...permanent.card } }));
    (replay.game.state as any).zones[playerId].library = libraryCards.map((card) => ({ ...card }));
    (replay.game.state as any).zones[playerId].libraryCount = libraryCards.length;
    (replay.game as any).libraries.set(playerId, libraryCards.map((card) => ({ ...card })) as any);

    replay.game.applyEvent({ type: 'sacrificeSelectionResolve', ...(sacrificeEvent?.payload || {}) } as any);
    replay.game.applyEvent({ type: 'activateGraveyardAbility', ...(activateEvent?.payload || {}) } as any);
    replay.game.applyEvent({ type: 'resolveTopOfStack' } as any);

    const replayZones = (replay.game.state as any).zones?.[playerId];
    expect((replayZones?.graveyard || []).map((card: any) => card.id)).toContain('eviscerators_insight_sac_artifact_card_1');
    expect((replayZones?.hand || []).map((card: any) => card.id)).toEqual(['eviscerators_insight_draw_1', 'eviscerators_insight_draw_2']);
    expect((replayZones?.exile || []).map((card: any) => card.id)).toContain('eviscerators_insight_1');
    expect(((replay.game.state as any).battlefield || []).map((permanent: any) => permanent.id)).toEqual(['eviscerators_insight_sac_land_1']);
  });

  it('live and replay Rite of Oblivion flashback sacrifices a nonland permanent and exiles target nonland permanent', async () => {
    const riteGameId = `${gameId}_rite_of_oblivion_live`;
    const replayGameId = `${gameId}_rite_of_oblivion_replay`;
    const oracleText = 'As an additional cost to cast this spell, sacrifice a nonland permanent.\nExile target nonland permanent.\nFlashback {2}{W}{B}';
    const battlefield = [
      {
        id: 'rite_of_oblivion_cost_artifact_1',
        controller: 'p1',
        owner: 'p1',
        tapped: false,
        card: { id: 'rite_of_oblivion_cost_artifact_card_1', name: 'Clue Token', type_line: 'Artifact - Clue', oracle_text: '' },
      },
      {
        id: 'rite_of_oblivion_cost_land_1',
        controller: 'p1',
        owner: 'p1',
        tapped: false,
        card: { id: 'rite_of_oblivion_cost_land_card_1', name: 'Plains', type_line: 'Basic Land - Plains', oracle_text: '' },
      },
      {
        id: 'rite_of_oblivion_target_creature_1',
        controller: 'p2',
        owner: 'p2',
        tapped: false,
        card: { id: 'rite_of_oblivion_target_creature_card_1', name: 'Hill Giant', type_line: 'Creature - Giant', oracle_text: '' },
      },
      {
        id: 'rite_of_oblivion_target_land_1',
        controller: 'p2',
        owner: 'p2',
        tapped: false,
        card: { id: 'rite_of_oblivion_target_land_card_1', name: 'Island', type_line: 'Basic Land - Island', oracle_text: '' },
      },
    ];
    const addSecondPlayer = (targetGame: any) => {
      (targetGame.state as any).players = [
        { id: 'p1', name: 'P1', spectator: false, life: 40 },
        { id: 'p2', name: 'P2', spectator: false, life: 40 },
      ];
      (targetGame.state as any).life = { p1: 40, p2: 40 };
      (targetGame.state as any).zones.p2 = {
        hand: [],
        handCount: 0,
        library: [],
        libraryCount: 0,
        graveyard: [],
        graveyardCount: 0,
        exile: [],
        exileCount: 0,
      };
      (targetGame.state as any).battlefield = battlefield.map((permanent) => ({ ...permanent, card: { ...permanent.card } }));
    };

    const { game, playerId } = await seedGame(riteGameId, 'rite_of_oblivion_1', oracleText, {
      name: 'Rite of Oblivion',
      manaPool: { white: 1, blue: 0, black: 1, red: 0, green: 0, colorless: 2 },
    });
    addSecondPlayer(game);

    const emitted: Array<{ room?: string; event: string; payload: any }> = [];
    const io = createMockIo(emitted);
    const { socket, handlers } = createMockSocket(playerId, riteGameId, emitted);

    registerInteractionHandlers(io as any, socket as any);
    registerResolutionHandlers(io as any, socket as any);

    await handlers['activateGraveyardAbility']({
      gameId: riteGameId,
      cardId: 'rite_of_oblivion_1',
      abilityId: 'flashback',
    });

    // CR 601.2c then 601.2h: the target comes first, so every nonland permanent (the Clue too) can be targeted.
    expect(ResolutionQueueManager.getStepsForPlayer(riteGameId, playerId)
      .some((step) => (step as any)?.graveyardCastSacrificeAsCost === true)).toBe(false);
    const targetStep = ResolutionQueueManager
      .getStepsForPlayer(riteGameId, playerId)
      .find((step) => (step as any)?.graveyardSpellCastTargetSelection === true) as any;
    expect(targetStep).toBeDefined();
    expect((targetStep.validTargets || []).map((target: any) => target.id).sort()).toEqual([
      'rite_of_oblivion_cost_artifact_1',
      'rite_of_oblivion_target_creature_1',
    ]);

    await handlers['submitResolutionResponse']({
      gameId: riteGameId,
      stepId: String(targetStep.id),
      selections: ['rite_of_oblivion_target_creature_1'],
    });

    const sacrificeStep = ResolutionQueueManager
      .getStepsForPlayer(riteGameId, playerId)
      .find((step) => (step as any)?.graveyardCastSacrificeAsCost === true) as any;
    expect(sacrificeStep).toBeDefined();
    expect(sacrificeStep.targetsForCast).toEqual(['rite_of_oblivion_target_creature_1']);
    expect((sacrificeStep.validTargets || []).map((target: any) => target.id)).toEqual(['rite_of_oblivion_cost_artifact_1']);

    await handlers['submitResolutionResponse']({
      gameId: riteGameId,
      stepId: String(sacrificeStep.id),
      selections: ['rite_of_oblivion_cost_artifact_1'],
    });

    expect(((game.state as any).stack || []).map((item: any) => item?.card?.id)).toEqual(['rite_of_oblivion_1']);

    game.resolveTopOfStack();

    const zones = (game.state as any).zones;
    expect((zones?.p1?.graveyard || []).map((card: any) => card.id)).toContain('rite_of_oblivion_cost_artifact_card_1');
    expect((zones?.p1?.exile || []).map((card: any) => card.id)).toContain('rite_of_oblivion_1');
    expect((zones?.p2?.exile || []).map((card: any) => card.id)).toContain('rite_of_oblivion_target_creature_card_1');
    expect(((game.state as any).battlefield || []).map((permanent: any) => permanent.id).sort()).toEqual([
      'rite_of_oblivion_cost_land_1',
      'rite_of_oblivion_target_land_1',
    ]);

    const sacrificeEvent = [...getEvents(riteGameId)].reverse().find((event) =>
      event.type === 'sacrificeSelectionResolve'
      && ((event as any)?.payload?.permanentIds || []).includes('rite_of_oblivion_cost_artifact_1')
    ) as any;
    const activateEvent = [...getEvents(riteGameId)].reverse().find((event) =>
      event.type === 'activateGraveyardAbility'
      && String((event as any)?.payload?.cardId || '') === 'rite_of_oblivion_1'
      && ((event as any)?.payload?.targets || []).includes('rite_of_oblivion_target_creature_1')
      && !(event as any)?.payload?.queuedResolutionStep
    ) as any;
    expect(sacrificeEvent).toBeDefined();
    expect(activateEvent).toBeDefined();

    const replay = await seedGame(replayGameId, 'rite_of_oblivion_1', oracleText, {
      name: 'Rite of Oblivion',
      manaPool: { white: 1, blue: 0, black: 1, red: 0, green: 0, colorless: 2 },
    });
    addSecondPlayer(replay.game);

    replay.game.applyEvent({ type: 'sacrificeSelectionResolve', ...(sacrificeEvent?.payload || {}) } as any);
    replay.game.applyEvent({ type: 'activateGraveyardAbility', ...(activateEvent?.payload || {}) } as any);
    replay.game.applyEvent({ type: 'resolveTopOfStack' } as any);

    const replayZones = (replay.game.state as any).zones;
    expect((replayZones?.p1?.graveyard || []).map((card: any) => card.id)).toContain('rite_of_oblivion_cost_artifact_card_1');
    expect((replayZones?.p1?.exile || []).map((card: any) => card.id)).toContain('rite_of_oblivion_1');
    expect((replayZones?.p2?.exile || []).map((card: any) => card.id)).toContain('rite_of_oblivion_target_creature_card_1');
    expect(((replay.game.state as any).battlefield || []).map((permanent: any) => permanent.id).sort()).toEqual([
      'rite_of_oblivion_cost_land_1',
      'rite_of_oblivion_target_land_1',
    ]);
  });

  it('live and replay Summons of Saruman flashback uses exiled cards as X, amasses, mills, and offers a free spell cast', async () => {
    const summonsGameId = `${gameId}_summons_of_saruman_live`;
    const replayGameId = `${gameId}_summons_of_saruman_replay`;
    const oracleText = 'Amass Orcs X, then mill X cards. You may cast an instant or sorcery spell with mana value X or less from among them without paying its mana cost.\nFlashback {3}{U}{R}, Exile X cards from your graveyard.';
    const extraGraveyard = [
      { id: 'summons_cost_card_1', name: 'Spare Land', type_line: 'Land', oracle_text: '', mana_value: 0, cmc: 0 },
      { id: 'summons_cost_card_2', name: 'Spent Familiar', type_line: 'Creature - Bird', oracle_text: '', mana_value: 1, cmc: 1 },
    ];
    const libraryCards = [
      { id: 'summons_milled_think_twice', name: 'Think Twice', type_line: 'Instant', mana_cost: '{1}{U}', oracle_text: 'Draw a card.', mana_value: 2, cmc: 2, zone: 'library' },
      { id: 'summons_milled_expensive_spell', name: 'Expensive Insight', type_line: 'Sorcery', mana_cost: '{2}{U}', oracle_text: 'Draw two cards.', mana_value: 3, cmc: 3, zone: 'library' },
    ];
    const seedSummonsGame = async (targetGameId: string) => {
      const seeded = await seedGame(targetGameId, 'summons_of_saruman_1', oracleText, {
        name: 'Summons of Saruman',
        manaCost: '{X}{U}{R}',
        manaPool: { white: 0, blue: 1, black: 0, red: 1, green: 0, colorless: 3 },
        extraGraveyard,
      });
      (seeded.game.state as any).zones[seeded.playerId].library = libraryCards.map((card) => ({ ...card }));
      (seeded.game.state as any).zones[seeded.playerId].libraryCount = libraryCards.length;
      (seeded.game as any).libraries.set(seeded.playerId, libraryCards.map((card) => ({ ...card })) as any);
      return seeded;
    };

    const { game, playerId } = await seedSummonsGame(summonsGameId);
    const emitted: Array<{ room?: string; event: string; payload: any }> = [];
    const io = createMockIo(emitted);
    const { socket, handlers } = createMockSocket(playerId, summonsGameId, emitted);

    registerInteractionHandlers(io as any, socket as any);
    registerResolutionHandlers(io as any, socket as any);

    await handlers['activateGraveyardAbility']({
      gameId: summonsGameId,
      cardId: 'summons_of_saruman_1',
      abilityId: 'flashback',
    });

    const exileCostStep = ResolutionQueueManager
      .getStepsForPlayer(summonsGameId, playerId)
      .find((step) => (step as any)?.graveyardCastExileAsCost === true) as any;
    expect(exileCostStep).toBeDefined();
    expect(exileCostStep?.exileCountIsX).toBe(true);
    expect(exileCostStep?.minTargets).toBe(0);
    expect(exileCostStep?.maxTargets).toBe(2);
    expect((exileCostStep.validTargets || []).map((target: any) => target.id).sort()).toEqual(['summons_cost_card_1', 'summons_cost_card_2']);

    await handlers['submitResolutionResponse']({
      gameId: summonsGameId,
      stepId: String(exileCostStep.id),
      selections: ['summons_cost_card_1', 'summons_cost_card_2'],
    });

    const stack = ((game.state as any).stack || []) as any[];
    expect(stack).toHaveLength(1);
    expect(stack[0]?.card?.id).toBe('summons_of_saruman_1');
    expect(stack[0]?.xValue).toBe(2);

    game.resolveTopOfStack();

    const zones = (game.state as any).zones?.[playerId];
    expect((zones?.exile || []).map((card: any) => card.id)).toEqual(
      expect.arrayContaining(['summons_cost_card_1', 'summons_cost_card_2']),
    );
    expectFlashbackCardExiledOrDeferredOnStack(game.state, playerId, 'summons_of_saruman_1');
    expect((zones?.graveyard || []).map((card: any) => card.id).sort()).toEqual(['summons_milled_expensive_spell', 'summons_milled_think_twice']);
    expect((zones?.library || [])).toHaveLength(0);

    const army = (((game.state as any).battlefield || []) as any[]).find((permanent: any) =>
      String(permanent?.card?.type_line || '').toLowerCase().includes('army')
    );
    expect(army).toBeDefined();
    expect(String(army?.card?.type_line || '').toLowerCase()).toContain('orc');
    expect(army?.counters?.['+1/+1']).toBe(2);

    const freeCastSelectionStep = ResolutionQueueManager
      .getStepsForPlayer(summonsGameId, playerId)
      .find((step) => (step as any)?.triggeredAbilityCastFromGraveyard === true) as any;
    expect(freeCastSelectionStep).toBeDefined();
    expect(freeCastSelectionStep?.triggeredAbilityCastWithoutPayingManaCost).toBe(true);
    expect((freeCastSelectionStep.validTargets || []).map((target: any) => target.id)).toEqual(['summons_milled_think_twice']);

    await handlers['submitResolutionResponse']({
      gameId: summonsGameId,
      stepId: String(freeCastSelectionStep.id),
      selections: ['summons_milled_think_twice'],
    });

    const castChoiceStep = ResolutionQueueManager
      .getStepsForPlayer(summonsGameId, playerId)
      .find((step) => (step as any)?.castFromGraveyardCardId === 'summons_milled_think_twice') as any;
    expect(castChoiceStep).toBeDefined();
    expect(castChoiceStep?.castFromGraveyardWithoutPayingManaCost).toBe(true);

    const confirmEvent = [...getEvents(summonsGameId)].find((event) =>
      event.type === 'confirmGraveyardTargets'
      && ((event as any)?.payload?.selectedCardIds || []).includes('summons_cost_card_1')
      && ((event as any)?.payload?.selectedCardIds || []).includes('summons_cost_card_2')
      && String((event as any)?.payload?.destination || '') === 'exile'
    ) as any;
    const activateEvent = [...getEvents(summonsGameId)].reverse().find((event) =>
      event.type === 'activateGraveyardAbility'
      && String((event as any)?.payload?.cardId || '') === 'summons_of_saruman_1'
      && Number((event as any)?.payload?.xValue) === 2
      && !(event as any)?.payload?.queuedResolutionStep
    ) as any;
    expect(confirmEvent).toBeDefined();
    expect(activateEvent).toBeDefined();

    const replay = await seedSummonsGame(replayGameId);
    replay.game.applyEvent({ type: 'confirmGraveyardTargets', ...(confirmEvent?.payload || {}) } as any);
    replay.game.applyEvent({ type: 'activateGraveyardAbility', ...(activateEvent?.payload || {}) } as any);
    replayLiveOracleIrMutationsBeforeResolve(replay.game, summonsGameId);
    replay.game.applyEvent({ type: 'resolveTopOfStack' } as any);

    const replayZones = (replay.game.state as any).zones?.[playerId];
    expect((replayZones?.exile || []).map((card: any) => card.id)).toEqual(
      expect.arrayContaining(['summons_cost_card_1', 'summons_cost_card_2']),
    );
    expectFlashbackCardExiledOrDeferredOnStack(replay.game.state, playerId, 'summons_of_saruman_1');
    expect((replayZones?.graveyard || []).map((card: any) => card.id).sort()).toEqual(['summons_milled_expensive_spell', 'summons_milled_think_twice']);
    expect((replayZones?.library || [])).toHaveLength(0);

    const replayArmy = (((replay.game.state as any).battlefield || []) as any[]).find((permanent: any) =>
      String(permanent?.card?.type_line || '').toLowerCase().includes('army')
    );
    expect(replayArmy).toBeDefined();
    expect(String(replayArmy?.card?.type_line || '').toLowerCase()).toContain('orc');
    expect(replayArmy?.counters?.['+1/+1']).toBe(2);
  });

  it("live flashback Sevinne's Reclamation queues a post-resolution copy choice and retargets the copy", async () => {
    const sevinneGameId = `${gameId}_sevinne_live`;
    const { game, playerId } = await seedGame(
      sevinneGameId,
      'sevinne_reclamation_1',
      "Return target permanent card with mana value 3 or less from your graveyard to the battlefield. If this spell was cast from a graveyard, you may copy this spell and may choose a new target for the copy.\nFlashback {4}{W}",
      {
        manaPool: { white: 1, blue: 0, black: 0, red: 0, green: 0, colorless: 4 },
        extraGraveyard: [
          { id: 'sevinne_target_1', name: 'Wayfarer\'s Bauble', type_line: 'Artifact', oracle_text: '', mana_value: 1, cmc: 1 },
          { id: 'sevinne_target_2', name: 'Mind Stone', type_line: 'Artifact', oracle_text: '', mana_value: 2, cmc: 2 },
          { id: 'sevinne_invalid_mv', name: 'Hedron Archive', type_line: 'Artifact', oracle_text: '', mana_value: 4, cmc: 4 },
          { id: 'sevinne_invalid_type', name: 'Opt', type_line: 'Instant', oracle_text: '', mana_value: 1, cmc: 1 },
        ],
      },
    );
    (game.state as any).zones[playerId].graveyard[0].name = "Sevinne's Reclamation";

    const emitted: Array<{ room?: string; event: string; payload: any }> = [];
    const io = createMockIo(emitted);
    const { socket, handlers } = createMockSocket(playerId, sevinneGameId, emitted);

    registerInteractionHandlers(io as any, socket as any);
    registerResolutionHandlers(io as any, socket as any);

    await handlers['activateGraveyardAbility']({
      gameId: sevinneGameId,
      cardId: 'sevinne_reclamation_1',
      abilityId: 'flashback',
    });

    const castTargetStep = ResolutionQueueManager
      .getStepsForPlayer(sevinneGameId, playerId)
      .find((step: any) => (step as any)?.graveyardSpellCastTargetSelection === true) as any;
    expect(castTargetStep).toBeDefined();
    expect((castTargetStep.validTargets || []).map((target: any) => target.id).sort()).toEqual([
      'sevinne_target_1',
      'sevinne_target_2',
    ]);

    await handlers['submitResolutionResponse']({
      gameId: sevinneGameId,
      stepId: String(castTargetStep.id),
      selections: ['sevinne_target_1'],
    });

    expect(((game.state as any).stack || []).map((item: any) => item?.card?.id)).toEqual(['sevinne_reclamation_1']);

    if (process.env.ORACLE_IR_SPELL_PRIMARY === '1') {
      resetOracleIrGapTelemetry();
    }

    game.resolveTopOfStack();

    expect(((game.state as any).battlefield || []).some((perm: any) => String(perm?.card?.id || '') === 'sevinne_target_1')).toBe(true);
    expect(((game.state as any).stack || [])).toHaveLength(0);

    if (process.env.ORACLE_IR_SPELL_PRIMARY === '1') {
      const sevinneFailures = getOracleIrGapTelemetrySnapshot().recentEvents.filter((event) =>
        event.kind === 'all_or_nothing_failure'
        && /sevinne/i.test(String(event.label || '')),
      );
      expect(sevinneFailures).toEqual([]);
    }

    const copyChoiceStep = ResolutionQueueManager
      .getStepsForPlayer(sevinneGameId, playerId)
      .find((step: any) => (step as any)?.resolvedSpellCopyChoice === true) as any;
    expect(copyChoiceStep).toBeDefined();
    expect((copyChoiceStep.resolvedSpellCopyRetargetValidTargets || []).map((target: any) => target.id)).toEqual(['sevinne_target_2']);

    const copyPromptEvent = [...getEvents(sevinneGameId)].reverse().find((event) =>
      event.type === 'resolveTopOfStackPrompt' && (event as any)?.payload?.queuedResolutionStep?.resolvedSpellCopyChoice === true,
    ) as any;
    expect(copyPromptEvent?.payload?.queuedResolutionStep?.resolvedSpellCopyChoice).toBe(true);

    await handlers['submitResolutionResponse']({
      gameId: sevinneGameId,
      stepId: String(copyChoiceStep.id),
      selections: ['yes'],
    });

    const copiedSpell = ((game.state as any).stack || []).find((item: any) => item?.copiedFromStackItemId) as any;
    expect(copiedSpell).toBeDefined();
    expect(copiedSpell?.isCopy).toBe(true);
    expect(copiedSpell?.targets).toEqual(['sevinne_target_1']);

    const retargetChoiceStep = ResolutionQueueManager
      .getStepsForPlayer(sevinneGameId, playerId)
      .find((step: any) => (step as any)?.retargetSpellCopy === true) as any;
    expect(retargetChoiceStep).toBeDefined();
    expect((retargetChoiceStep.retargetSpellCopyValidTargets || []).map((target: any) => target.id)).toEqual(['sevinne_target_2']);

    await handlers['submitResolutionResponse']({
      gameId: sevinneGameId,
      stepId: String(retargetChoiceStep.id),
      selections: ['retarget'],
    });

    const retargetSelectionStep = ResolutionQueueManager
      .getStepsForPlayer(sevinneGameId, playerId)
      .find((step: any) => (step as any)?.retargetSpellCopyTargetSelection === true) as any;
    expect(retargetSelectionStep).toBeDefined();
    expect((retargetSelectionStep.validTargets || []).map((target: any) => target.id)).toEqual(['sevinne_target_2']);

    await handlers['submitResolutionResponse']({
      gameId: sevinneGameId,
      stepId: String(retargetSelectionStep.id),
      selections: ['sevinne_target_2'],
    });

    expect((((game.state as any).stack || [])[0] as any)?.targets).toEqual(['sevinne_target_2']);

    game.resolveTopOfStack();

    const battlefieldCardIds = ((game.state as any).battlefield || []).map((perm: any) => String(perm?.card?.id || ''));
    expect(battlefieldCardIds).toEqual(expect.arrayContaining(['sevinne_target_1', 'sevinne_target_2']));
    expect((game.state as any).stack || []).toHaveLength(0);
    expect(ResolutionQueueManager.getStepsForPlayer(sevinneGameId, playerId)).toEqual([]);
  });

  it("replay resolveTopOfStack restores Sevinne's Reclamation copy choice after the original resolves", async () => {
    const replayGameId = `${gameId}_sevinne_replay`;
    const { game, playerId } = await seedGame(
      replayGameId,
      'sevinne_reclamation_replay_1',
      "Return target permanent card with mana value 3 or less from your graveyard to the battlefield. If this spell was cast from a graveyard, you may copy this spell and may choose a new target for the copy.\nFlashback {4}{W}",
      {
        manaPool: { white: 1, blue: 0, black: 0, red: 0, green: 0, colorless: 4 },
        extraGraveyard: [
          { id: 'sevinne_replay_target_1', name: 'Wayfarer\'s Bauble', type_line: 'Artifact', oracle_text: '', mana_value: 1, cmc: 1 },
          { id: 'sevinne_replay_target_2', name: 'Mind Stone', type_line: 'Artifact', oracle_text: '', mana_value: 2, cmc: 2 },
        ],
      },
    );
    (game.state as any).zones[playerId].graveyard[0].name = "Sevinne's Reclamation";

    game.applyEvent({
      type: 'activateGraveyardAbility',
      playerId,
      cardId: 'sevinne_reclamation_replay_1',
      abilityId: 'flashback',
      stackId: 'stack_sevinne_replay_1',
      manaCost: '{4}{W}',
      targets: ['sevinne_replay_target_1'],
    } as any);

    game.applyEvent({ type: 'resolveTopOfStack' } as any);

    expect((game.state as any).stack || []).toHaveLength(0);
    expect(((game.state as any).battlefield || []).some((perm: any) => String(perm?.card?.id || '') === 'sevinne_replay_target_1')).toBe(true);

    const copyChoiceStep = ResolutionQueueManager
      .getStepsForPlayer(replayGameId, playerId)
      .find((step: any) => (step as any)?.resolvedSpellCopyChoice === true) as any;
    expect(copyChoiceStep).toBeDefined();
    expect((copyChoiceStep.resolvedSpellCopyRetargetValidTargets || []).map((target: any) => target.id)).toEqual(['sevinne_replay_target_2']);
    expect(copyChoiceStep?.resolvedSpellCopySnapshot?.copiedFromStackItemId).toBe('stack_sevinne_replay_1');
  });

  it('live flashback Increasing Vengeance copies the targeted spell twice', async () => {
    const increasingVengeanceGameId = `${gameId}_increasing_vengeance_live`;
    const { game, playerId } = await seedGame(
      increasingVengeanceGameId,
      'increasing_vengeance_1',
      'Copy target instant or sorcery spell you control. If this spell was cast from a graveyard, copy that spell twice instead. You may choose new targets for the copies.\nFlashback {3}{R}{R}',
      {
        manaPool: { white: 0, blue: 0, black: 0, red: 2, green: 0, colorless: 3 },
        name: 'Increasing Vengeance',
        typeLine: 'Instant',
      },
    );
    (game.state as any).stack = [
      {
        id: 'stack_increasing_vengeance_target_1',
        type: 'spell',
        controller: playerId,
        card: {
          id: 'increasing_vengeance_target_1',
          name: 'Opt',
          type_line: 'Instant',
          oracle_text: 'Draw a card.',
          zone: 'stack',
        },
        targets: [],
      },
    ];

    const emitted: Array<{ room?: string; event: string; payload: any }> = [];
    const io = createMockIo(emitted);
    const { socket, handlers } = createMockSocket(playerId, increasingVengeanceGameId, emitted);

    registerInteractionHandlers(io as any, socket as any);

    await handlers['activateGraveyardAbility']({
      gameId: increasingVengeanceGameId,
      cardId: 'increasing_vengeance_1',
      abilityId: 'flashback',
      targets: ['stack_increasing_vengeance_target_1'],
    });

    game.resolveTopOfStack();

    const stack = (game.state as any).stack || [];
    const copiedSpells = stack.filter((item: any) => item?.copiedFromStackItemId === 'stack_increasing_vengeance_target_1');
    const zones = (game.state as any).zones?.[playerId];

    expect(stack.some((item: any) => item?.id === 'stack_increasing_vengeance_target_1')).toBe(true);
    expect(copiedSpells).toHaveLength(2);
    expect(copiedSpells.every((item: any) => item?.isCopy === true && item?.copiedBySourceName === 'Increasing Vengeance')).toBe(true);
    expect(copiedSpells.map((item: any) => item?.card?.id)).toEqual(['increasing_vengeance_target_1', 'increasing_vengeance_target_1']);
    expect((zones?.exile || []).map((card: any) => card.id)).toContain('increasing_vengeance_1');
  });

  it('replay resolveTopOfStack restores Increasing Vengeance flashback double copies', async () => {
    const replayGameId = `${gameId}_increasing_vengeance_replay`;
    const { game, playerId } = await seedGame(
      replayGameId,
      'increasing_vengeance_replay_1',
      'Copy target instant or sorcery spell you control. If this spell was cast from a graveyard, copy that spell twice instead. You may choose new targets for the copies.\nFlashback {3}{R}{R}',
      {
        manaPool: { white: 0, blue: 0, black: 0, red: 2, green: 0, colorless: 3 },
        name: 'Increasing Vengeance',
        typeLine: 'Instant',
      },
    );
    (game.state as any).stack = [
      {
        id: 'stack_increasing_vengeance_replay_target_1',
        type: 'spell',
        controller: playerId,
        card: {
          id: 'increasing_vengeance_replay_target_1',
          name: 'Opt',
          type_line: 'Instant',
          oracle_text: 'Draw a card.',
          zone: 'stack',
        },
        targets: [],
      },
    ];

    game.applyEvent({
      type: 'activateGraveyardAbility',
      playerId,
      cardId: 'increasing_vengeance_replay_1',
      abilityId: 'flashback',
      stackId: 'stack_increasing_vengeance_replay_1',
      manaCost: '{3}{R}{R}',
      targets: ['stack_increasing_vengeance_replay_target_1'],
    } as any);

    game.applyEvent({ type: 'resolveTopOfStack' } as any);

    const stack = (game.state as any).stack || [];
    const copiedSpells = stack.filter((item: any) => item?.copiedFromStackItemId === 'stack_increasing_vengeance_replay_target_1');
    const zones = (game.state as any).zones?.[playerId];

    expect(stack.some((item: any) => item?.id === 'stack_increasing_vengeance_replay_target_1')).toBe(true);
    expect(copiedSpells).toHaveLength(2);
    expect(copiedSpells.every((item: any) => item?.isCopy === true && item?.copiedBySourceName === 'Increasing Vengeance')).toBe(true);
    expect(copiedSpells.map((item: any) => item?.card?.id)).toEqual(['increasing_vengeance_replay_target_1', 'increasing_vengeance_replay_target_1']);
    expect((zones?.exile || []).map((card: any) => card.id)).toContain('increasing_vengeance_replay_1');
  });

  it('live flashback Past in Flames grants flashback to other instants and sorceries in your graveyard', async () => {
    const pastInFlamesGameId = `${gameId}_past_in_flames_live`;
    const { game, playerId } = await seedGame(
      pastInFlamesGameId,
      'past_in_flames_1',
      'Each instant and sorcery card in your graveyard gains flashback until end of turn. The flashback cost is equal to its mana cost.\nFlashback {4}{R}',
      {
        manaPool: { white: 0, blue: 1, black: 0, red: 1, green: 0, colorless: 4 },
        extraGraveyard: [
          { id: 'past_in_flames_opt_1', name: 'Opt', type_line: 'Instant', mana_cost: '{U}', oracle_text: 'Scry 1, then draw a card.' },
          { id: 'past_in_flames_divination_1', name: 'Divination', type_line: 'Sorcery', mana_cost: '{2}{U}', oracle_text: 'Draw two cards.' },
          { id: 'past_in_flames_bear_1', name: 'Runeclaw Bear', type_line: 'Creature - Bear', mana_cost: '{1}{G}', oracle_text: '' },
        ],
      },
    );
    (game.state as any).zones[playerId].graveyard[0].name = 'Past in Flames';

    const emitted: Array<{ room?: string; event: string; payload: any }> = [];
    const io = createMockIo(emitted);
    const { socket, handlers } = createMockSocket(playerId, pastInFlamesGameId, emitted);

    registerInteractionHandlers(io as any, socket as any);
    registerResolutionHandlers(io as any, socket as any);

    await handlers['activateGraveyardAbility']({
      gameId: pastInFlamesGameId,
      cardId: 'past_in_flames_1',
      abilityId: 'flashback',
    });

    expect(((game.state as any).stack || []).map((item: any) => item?.card?.id)).toEqual(['past_in_flames_1']);

    game.resolveTopOfStack();

    const temporaryGrants = Array.isArray((game.state as any).temporaryGraveyardKeywordGrants)
      ? (game.state as any).temporaryGraveyardKeywordGrants
      : [];
    expect(temporaryGrants).toEqual(expect.arrayContaining([
      expect.objectContaining({ cardId: 'past_in_flames_opt_1', keyword: 'flashback', cost: '{U}' }),
      expect.objectContaining({ cardId: 'past_in_flames_divination_1', keyword: 'flashback', cost: '{2}{U}' }),
    ]));
    expect(temporaryGrants.some((grant: any) => String(grant?.cardId || '') === 'past_in_flames_bear_1')).toBe(false);

    await handlers['activateGraveyardAbility']({
      gameId: pastInFlamesGameId,
      cardId: 'past_in_flames_opt_1',
      abilityId: 'flashback',
    });

    expect(((game.state as any).stack || []).some((item: any) => String(item?.card?.id || '') === 'past_in_flames_opt_1')).toBe(true);
  });

  it('live Will of the Jeskai second mode grants flashback until end of turn', async () => {
    const willGameId = `${gameId}_will_of_the_jeskai_live`;
    const willOracleText = 'Choose one. If you control a commander as you cast this spell, you may choose both instead.\n• Each player may discard their hand and draw five cards.\n• Each instant and sorcery card in your graveyard gains flashback until end of turn. The flashback cost is equal to its mana cost.';
    const { game, playerId } = await seedGame(
      willGameId,
      'will_opt_1',
      'Surveil 1, then draw a card.',
      {
        name: 'Opt',
        typeLine: 'Instant',
        manaCost: '{U}',
        manaPool: { white: 0, blue: 0, black: 0, red: 4, green: 0, colorless: 0 },
        hand: [
          {
            id: 'will_of_the_jeskai_1',
            name: 'Will of the Jeskai',
            mana_cost: '{3}{R}',
            manaCost: '{3}{R}',
            type_line: 'Sorcery',
            oracle_text: willOracleText,
            zone: 'hand',
          },
        ],
        extraGraveyard: [
          {
            id: 'will_bear_1',
            name: 'Runeclaw Bear',
            type_line: 'Creature - Bear',
            mana_cost: '{1}{G}',
            oracle_text: '',
          },
        ],
      },
    );
    (game.state as any).phase = 'main';
    (game.state as any).step = 'MAIN1';
    (game.state as any).turnPlayer = playerId;
    (game.state as any).activePlayer = playerId;
    (game.state as any).priority = playerId;

    const emitted: Array<{ room?: string; event: string; payload: any }> = [];
    const io = createMockIo(emitted);
    const { socket, handlers } = createMockSocket(playerId, willGameId, emitted);

    registerGameActions(io as any, socket as any);
    registerInteractionHandlers(io as any, socket as any);
    registerResolutionHandlers(io as any, socket as any);

    await handlers['castSpellFromHand']({ gameId: willGameId, cardId: 'will_of_the_jeskai_1' });

    const modeStep = ResolutionQueueManager
      .getQueue(willGameId)
      .steps
      .find((step: any) => step.type === ResolutionStepType.MODE_SELECTION && String((step as any).sourceId || '') === 'will_of_the_jeskai_1') as any;
    expect(modeStep).toBeDefined();

    await handlers['submitResolutionResponse']({
      gameId: willGameId,
      stepId: String(modeStep.id),
      selections: 'mode_2',
      cancelled: false,
    });

    const errorCodes = emitted.filter((event) => event.event === 'error').map((event) => event.payload?.code);
    expect(emitted.some((event) => event.event === 'castSpellFromHandContinue')).toBe(false);
    expect(errorCodes).toEqual([]);
    expect(((game.state as any).stack || []).some((item: any) => String(item?.card?.id || '') === 'will_of_the_jeskai_1')).toBe(true);
    expect((game.state as any).manaPool?.[playerId]).toEqual({ white: 0, blue: 0, black: 0, red: 0, green: 0, colorless: 0 });

    game.resolveTopOfStack();

    const temporaryGrants = Array.isArray((game.state as any).temporaryGraveyardKeywordGrants)
      ? (game.state as any).temporaryGraveyardKeywordGrants
      : [];
    expect(temporaryGrants).toEqual(expect.arrayContaining([
      expect.objectContaining({ cardId: 'will_opt_1', keyword: 'flashback', cost: '{U}' }),
    ]));
    expect(temporaryGrants.some((grant: any) => String(grant?.cardId || '') === 'will_bear_1')).toBe(false);

    (game.state as any).manaPool[playerId] = { white: 0, blue: 1, black: 0, red: 0, green: 0, colorless: 0 };

    await handlers['activateGraveyardAbility']({
      gameId: willGameId,
      cardId: 'will_opt_1',
      abilityId: 'flashback',
    });

    expect(((game.state as any).stack || []).some((item: any) => String(item?.card?.id || '') === 'will_opt_1')).toBe(true);
  });

  it('live Will of the Jeskai allows choosing both modes while you control a commander', async () => {
    const willGameId = `${gameId}_will_of_the_jeskai_commander_live`;
    const willOracleText = 'Choose one. If you control a commander as you cast this spell, you may choose both instead.\n• Each player may discard their hand and draw five cards.\n• Each instant and sorcery card in your graveyard gains flashback until end of turn. The flashback cost is equal to its mana cost.';
    const { game, playerId } = await seedGame(
      willGameId,
      'will_commander_opt_1',
      'Surveil 1, then draw a card.',
      {
        name: 'Opt',
        typeLine: 'Instant',
        manaCost: '{U}',
        manaPool: { white: 0, blue: 0, black: 0, red: 4, green: 0, colorless: 0 },
        hand: [
          {
            id: 'will_of_the_jeskai_commander_1',
            name: 'Will of the Jeskai',
            mana_cost: '{3}{R}',
            manaCost: '{3}{R}',
            type_line: 'Sorcery',
            oracle_text: willOracleText,
            zone: 'hand',
          },
        ],
      },
    );
    (game.state as any).phase = 'main';
    (game.state as any).step = 'MAIN1';
    (game.state as any).turnPlayer = playerId;
    (game.state as any).activePlayer = playerId;
    (game.state as any).priority = playerId;
    (game.state as any).commandZone = {
      [playerId]: {
        commanderIds: ['will_test_commander_1'],
        inCommandZone: [],
      },
    };
    (game.state as any).battlefield = [
      {
        id: 'battlefield_will_test_commander_1',
        controller: playerId,
        isCommander: true,
        card: {
          id: 'will_test_commander_1',
          name: 'Test Commander',
          type_line: 'Legendary Creature - Advisor',
          oracle_text: '',
          isCommander: true,
        },
      },
    ];

    const emitted: Array<{ room?: string; event: string; payload: any }> = [];
    const io = createMockIo(emitted);
    const { socket, handlers } = createMockSocket(playerId, willGameId, emitted);

    registerGameActions(io as any, socket as any);
    registerInteractionHandlers(io as any, socket as any);
    registerResolutionHandlers(io as any, socket as any);

    await handlers['castSpellFromHand']({ gameId: willGameId, cardId: 'will_of_the_jeskai_commander_1' });

    const modeStep = ResolutionQueueManager
      .getQueue(willGameId)
      .steps
      .find((step: any) => step.type === ResolutionStepType.MODE_SELECTION && String((step as any).sourceId || '') === 'will_of_the_jeskai_commander_1') as any;
    expect(modeStep).toBeDefined();
    expect(modeStep.maxModes).toBe(2);
    expect(modeStep.normalMaxModes).toBe(1);

    await handlers['submitResolutionResponse']({
      gameId: willGameId,
      stepId: String(modeStep.id),
      selections: ['mode_1', 'mode_2'],
      cancelled: false,
    });

    const errorCodes = emitted.filter((event) => event.event === 'error').map((event) => event.payload?.code);
    expect(errorCodes).toEqual([]);

    const willStackItem = (((game.state as any).stack || []) as any[])
      .find((item: any) => String(item?.card?.id || '') === 'will_of_the_jeskai_commander_1');
    expect(willStackItem).toBeDefined();
    expect(willStackItem?.selectedModes).toEqual(['mode_1', 'mode_2']);
    expect(willStackItem?.selectedModeDescriptions).toEqual(expect.arrayContaining([
      'Each player may discard their hand and draw five cards.',
      'Each instant and sorcery card in your graveyard gains flashback until end of turn. The flashback cost is equal to its mana cost.',
    ]));
  });

  it('replay resolveTopOfStack restores Past in Flames temporary flashback grants', async () => {
    const replayGameId = `${gameId}_past_in_flames_replay`;
    const { game, playerId } = await seedGame(
      replayGameId,
      'past_in_flames_replay_1',
      'Each instant and sorcery card in your graveyard gains flashback until end of turn. The flashback cost is equal to its mana cost.\nFlashback {4}{R}',
      {
        manaPool: { white: 0, blue: 1, black: 0, red: 1, green: 0, colorless: 4 },
        extraGraveyard: [
          { id: 'past_in_flames_replay_opt_1', name: 'Opt', type_line: 'Instant', mana_cost: '{U}', oracle_text: 'Scry 1, then draw a card.' },
          { id: 'past_in_flames_replay_divination_1', name: 'Divination', type_line: 'Sorcery', mana_cost: '{2}{U}', oracle_text: 'Draw two cards.' },
          { id: 'past_in_flames_replay_bear_1', name: 'Runeclaw Bear', type_line: 'Creature - Bear', mana_cost: '{1}{G}', oracle_text: '' },
        ],
      },
    );
    (game.state as any).zones[playerId].graveyard[0].name = 'Past in Flames';

    game.applyEvent({
      type: 'activateGraveyardAbility',
      playerId,
      cardId: 'past_in_flames_replay_1',
      abilityId: 'flashback',
      stackId: 'stack_past_in_flames_replay_1',
      manaCost: '{4}{R}',
    } as any);

    game.applyEvent({ type: 'resolveTopOfStack' } as any);

    const temporaryGrants = Array.isArray((game.state as any).temporaryGraveyardKeywordGrants)
      ? (game.state as any).temporaryGraveyardKeywordGrants
      : [];
    expect(temporaryGrants).toEqual(expect.arrayContaining([
      expect.objectContaining({ cardId: 'past_in_flames_replay_opt_1', keyword: 'flashback', cost: '{U}' }),
      expect.objectContaining({ cardId: 'past_in_flames_replay_divination_1', keyword: 'flashback', cost: '{2}{U}' }),
    ]));
    expect(temporaryGrants.some((grant: any) => String(grant?.cardId || '') === 'past_in_flames_replay_bear_1')).toBe(false);
  });

  it('live printed self graveyard-cast activation casts Squee for its mana cost without exile replacement', async () => {
    const squeeGameId = `${gameId}_squee_live`;
    const { game, playerId } = await seedGame(
      squeeGameId,
      'squee_1',
      'You may cast this card from your graveyard or from exile.',
      {
        name: 'Squee, the Immortal',
        typeLine: 'Legendary Creature - Goblin',
        manaCost: '{1}{R}{R}',
        manaPool: { white: 0, blue: 0, black: 0, red: 2, green: 0, colorless: 1 },
      },
    );

    const emitted: Array<{ room?: string; event: string; payload: any }> = [];
    const io = createMockIo(emitted);
    const { socket, handlers } = createMockSocket(playerId, squeeGameId, emitted);

    registerInteractionHandlers(io as any, socket as any);

    await handlers['activateGraveyardAbility']({
      gameId: squeeGameId,
      cardId: 'squee_1',
      abilityId: 'graveyard-cast',
    });

    const liveZones = (game.state as any).zones?.[playerId];
    expect((liveZones?.graveyard || []).map((card: any) => card.id)).not.toContain('squee_1');
    expect((game.state as any).stack || []).toHaveLength(1);
    expect((game.state as any).stack[0]?.card?.castWithAbility).toBe('graveyard-cast');

    const activateEvent = [...getEvents(squeeGameId)].reverse().find((event) =>
      event.type === 'activateGraveyardAbility' && String((event as any)?.payload?.cardId || '') === 'squee_1'
    ) as any;
    expect(activateEvent?.payload?.abilityId).toBe('graveyard-cast');
    expect(activateEvent?.payload?.manaCost).toBe('{1}{R}{R}');

    game.resolveTopOfStack();

    expect(((game.state as any).battlefield || []).some((permanent: any) => String(permanent?.card?.name || '') === 'Squee, the Immortal')).toBe(true);
    expect((liveZones?.exile || []).map((card: any) => card.id)).not.toContain('squee_1');
  });

  it('replays printed self graveyard-cast activations for Squee', async () => {
    const replayGameId = `${gameId}_squee_replay`;
    const { game, playerId } = await seedGame(
      replayGameId,
      'squee_1',
      'You may cast this card from your graveyard or from exile.',
      {
        name: 'Squee, the Immortal',
        typeLine: 'Legendary Creature - Goblin',
        manaCost: '{1}{R}{R}',
        manaPool: { white: 0, blue: 0, black: 0, red: 2, green: 0, colorless: 1 },
      },
    );

    game.applyEvent({
      type: 'activateGraveyardAbility',
      playerId,
      cardId: 'squee_1',
      abilityId: 'graveyard-cast',
      stackId: 'stack_squee_replay_1',
      manaCost: '{1}{R}{R}',
    } as any);

    const replayZones = (game.state as any).zones?.[playerId];
    expect((replayZones?.graveyard || []).map((card: any) => card.id)).not.toContain('squee_1');
    expect((game.state as any).stack || []).toHaveLength(1);
    expect((game.state as any).stack[0]?.card?.castWithAbility).toBe('graveyard-cast');

    game.resolveTopOfStack();

    expect(((game.state as any).battlefield || []).some((permanent: any) => String(permanent?.card?.name || '') === 'Squee, the Immortal')).toBe(true);
    expect((replayZones?.exile || []).map((card: any) => card.id)).not.toContain('squee_1');
  });

  it('replays printed self graveyard-cast permission metadata onto the stack item', async () => {
    const replayGameId = `${gameId}_squee_permission_metadata_replay`;
    const { game, playerId } = await seedGame(
      replayGameId,
      'squee_permission_1',
      'You may cast this card from your graveyard or from exile.',
      {
        name: 'Squee, the Immortal',
        typeLine: 'Legendary Creature - Goblin',
        manaCost: '{1}{R}{R}',
        manaPool: { white: 0, blue: 0, black: 0, red: 2, green: 0, colorless: 1 },
      },
    );

    game.applyEvent({
      type: 'activateGraveyardAbility',
      playerId,
      cardId: 'squee_permission_1',
      abilityId: 'graveyard-cast',
      stackId: 'stack_squee_permission_metadata_1',
      manaCost: '{1}{R}{R}',
      fromZone: 'graveyard',
      graveyardPermissionId: 'perm-squee-self',
      graveyardPermissionSourceName: 'Squee, the Immortal',
      graveyardPermissionCostMode: 'normal',
    } as any);

    const stackItem = (((game.state as any).stack || []) as any[])[0];
    expect(stackItem?.fromZone).toBe('graveyard');
    expect(stackItem?.graveyardPermissionId).toBe('perm-squee-self');
    expect(stackItem?.graveyardPermissionSourceName).toBe('Squee, the Immortal');
    expect(stackItem?.graveyardPermissionCostMode).toBe('normal');
    expect(stackItem?.card?.graveyardPermissionId).toBe('perm-squee-self');
    expect(stackItem?.card?.graveyardPermissionSourceName).toBe('Squee, the Immortal');
    expect(stackItem?.card?.graveyardPermissionCostMode).toBe('normal');
  });

  it('replays castSpell graveyard permission metadata and exile replacement from persisted events', async () => {
    const replayGameId = `${gameId}_cast_spell_permission_metadata_replay`;
    const { game, playerId } = await seedGame(
      replayGameId,
      'kess_consider_1',
      'Draw a card.',
      {
        name: 'Consider',
        typeLine: 'Instant',
        manaCost: '{U}',
      },
    );

    game.applyEvent({
      type: 'castSpell',
      playerId,
      cardId: 'kess_consider_1',
      stackItemId: 'stack_kess_permission_1',
      card: {
        id: 'kess_consider_1',
        name: 'Consider',
        type_line: 'Instant',
        mana_cost: '{U}',
        oracle_text: 'Draw a card.',
        zone: 'stack',
      },
      fromZone: 'graveyard',
      alternateCostId: 'free',
      castWithoutPayingManaCost: true,
      graveyardPermissionId: 'perm-kess-free',
      graveyardPermissionSourceName: 'Kess, Dissident Mage',
      graveyardPermissionCostMode: 'without_paying_mana_cost',
      exileAfterResolution: true,
    } as any);

    const replayZones = (game.state as any).zones?.[playerId];
    const stackItem = (((game.state as any).stack || []) as any[])[0];
    expect((replayZones?.graveyard || []).map((card: any) => card.id)).not.toContain('kess_consider_1');
    expect(stackItem?.fromZone).toBe('graveyard');
    expect(stackItem?.alternateCostId).toBe('free');
    expect(stackItem?.castWithoutPayingManaCost).toBe(true);
    expect(stackItem?.graveyardPermissionId).toBe('perm-kess-free');
    expect(stackItem?.graveyardPermissionSourceName).toBe('Kess, Dissident Mage');
    expect(stackItem?.graveyardPermissionCostMode).toBe('without_paying_mana_cost');
    expect(stackItem?.exileAfterResolution).toBe(true);
    expect(stackItem?.card?.graveyardPermissionId).toBe('perm-kess-free');
    expect(stackItem?.card?.graveyardPermissionSourceName).toBe('Kess, Dissident Mage');
    expect(stackItem?.card?.graveyardPermissionCostMode).toBe('without_paying_mana_cost');
    expect(stackItem?.card?.exileAfterResolution).toBe(true);
  });

  it('live printed self graveyard-cast activation casts Gravecrawler only while you control a Zombie', async () => {
    const gravecrawlerGameId = `${gameId}_gravecrawler_live`;
    const { game, playerId } = await seedGame(
      gravecrawlerGameId,
      'gravecrawler_1',
      "This creature can't block.\nYou may cast this card from your graveyard as long as you control a Zombie.",
      {
        name: 'Gravecrawler',
        typeLine: 'Creature - Zombie',
        manaCost: '{B}',
        manaPool: { white: 0, blue: 0, black: 1, red: 0, green: 0, colorless: 0 },
      },
    );
    (game.state as any).battlefield = [
      {
        id: 'support_zombie_1',
        controller: playerId,
        owner: playerId,
        tapped: false,
        card: {
          id: 'support_zombie_card_1',
          name: 'Diregraf Ghoul',
          type_line: 'Creature - Zombie',
          oracle_text: '',
        },
      },
    ];

    const emitted: Array<{ room?: string; event: string; payload: any }> = [];
    const io = createMockIo(emitted);
    const { socket, handlers } = createMockSocket(playerId, gravecrawlerGameId, emitted);

    registerInteractionHandlers(io as any, socket as any);

    await handlers['activateGraveyardAbility']({
      gameId: gravecrawlerGameId,
      cardId: 'gravecrawler_1',
      abilityId: 'graveyard-cast',
    });

    const zones = (game.state as any).zones?.[playerId];
    expect((zones?.graveyard || []).map((card: any) => card.id)).not.toContain('gravecrawler_1');
    expect((game.state as any).stack || []).toHaveLength(1);
    expect((game.state as any).stack[0]?.card?.castWithAbility).toBe('graveyard-cast');

    game.resolveTopOfStack();

    expect(((game.state as any).battlefield || []).some((permanent: any) => String(permanent?.card?.name || '') === 'Gravecrawler')).toBe(true);
    expect((zones?.exile || []).map((card: any) => card.id)).not.toContain('gravecrawler_1');
  });

  it('live printed self graveyard-cast activation casts The Indomitable when you control three tapped Pirates and/or Vehicles', async () => {
    const indomitableGameId = `${gameId}_indomitable_live`;
    const { game, playerId } = await seedGame(
      indomitableGameId,
      'indomitable_1',
      'Trample\nWhenever a creature you control deals combat damage to a player, draw a card.\nCrew 3\nYou may cast this card from your graveyard as long as you control three or more tapped Pirates and/or Vehicles.',
      {
        name: 'The Indomitable',
        typeLine: 'Legendary Artifact - Vehicle',
        manaCost: '{2}{U}{U}',
        manaPool: { white: 0, blue: 2, black: 0, red: 0, green: 0, colorless: 2 },
      },
    );
    (game.state as any).battlefield = [
      {
        id: 'support_pirate_1',
        controller: playerId,
        owner: playerId,
        tapped: true,
        card: {
          id: 'support_pirate_card_1',
          name: 'Captain Lannery Storm',
          type_line: 'Legendary Creature - Human Pirate',
          oracle_text: '',
        },
      },
      {
        id: 'support_vehicle_1',
        controller: playerId,
        owner: playerId,
        tapped: true,
        card: {
          id: 'support_vehicle_card_1',
          name: 'Smuggler\'s Copter',
          type_line: 'Artifact - Vehicle',
          oracle_text: '',
        },
      },
      {
        id: 'support_pirate_2',
        controller: playerId,
        owner: playerId,
        tapped: true,
        card: {
          id: 'support_pirate_card_2',
          name: 'Sailor of Means',
          type_line: 'Creature - Human Pirate',
          oracle_text: '',
        },
      },
    ];

    const emitted: Array<{ room?: string; event: string; payload: any }> = [];
    const io = createMockIo(emitted);
    const { socket, handlers } = createMockSocket(playerId, indomitableGameId, emitted);

    registerInteractionHandlers(io as any, socket as any);

    await handlers['activateGraveyardAbility']({
      gameId: indomitableGameId,
      cardId: 'indomitable_1',
      abilityId: 'graveyard-cast',
    });

    const zones = (game.state as any).zones?.[playerId];
    expect((zones?.graveyard || []).map((card: any) => card.id)).not.toContain('indomitable_1');
    expect((game.state as any).stack || []).toHaveLength(1);
    expect((game.state as any).stack[0]?.card?.castWithAbility).toBe('graveyard-cast');

    game.resolveTopOfStack();

    expect(((game.state as any).battlefield || []).some((permanent: any) => String(permanent?.card?.name || '') === 'The Indomitable')).toBe(true);
    expect((zones?.exile || []).map((card: any) => card.id)).not.toContain('indomitable_1');
  });

  it('live flashback Momentary Blink flickers the targeted creature you control', async () => {
    const blinkGameId = `${gameId}_momentary_blink_live`;
    const { game, playerId } = await seedGame(
      blinkGameId,
      'momentary_blink_1',
      "Exile target creature you control, then return it to the battlefield under its owner's control.\nFlashback {3}{U}",
      {
        manaPool: { white: 0, blue: 1, black: 0, red: 0, green: 0, colorless: 3 },
      },
    );
    (game.state as any).zones[playerId].graveyard[0].name = 'Momentary Blink';
    (game.state as any).battlefield = [
      {
        id: 'momentary_blink_target_1',
        controller: playerId,
        owner: playerId,
        tapped: true,
        card: {
          id: 'momentary_blink_target_card_1',
          name: 'Wall of Omens',
          type_line: 'Creature - Wall',
          oracle_text: '',
        },
      },
    ];

    const emitted: Array<{ room?: string; event: string; payload: any }> = [];
    const io = createMockIo(emitted);
    const { socket, handlers } = createMockSocket(playerId, blinkGameId, emitted);

    registerInteractionHandlers(io as any, socket as any);
    registerResolutionHandlers(io as any, socket as any);

    await handlers['activateGraveyardAbility']({
      gameId: blinkGameId,
      cardId: 'momentary_blink_1',
      abilityId: 'flashback',
    });

    const targetStep = ResolutionQueueManager
      .getStepsForPlayer(blinkGameId, playerId)
      .find((step: any) => (step as any)?.graveyardSpellCastTargetSelection === true) as any;
    expect(targetStep).toBeDefined();
    expect((targetStep.validTargets || []).map((target: any) => target.id)).toEqual(['momentary_blink_target_1']);

    await handlers['submitResolutionResponse']({
      gameId: blinkGameId,
      stepId: String(targetStep.id),
      selections: ['momentary_blink_target_1'],
    });

    game.resolveTopOfStack();

    const battlefield = (game.state as any).battlefield || [];
    expect(battlefield).toHaveLength(1);
    expect(String(battlefield[0]?.id || '')).not.toBe('momentary_blink_target_1');
    expect(String(battlefield[0]?.card?.name || '')).toBe('Wall of Omens');
    expect(String(battlefield[0]?.controller || '')).toBe(playerId);
    expect(Boolean(battlefield[0]?.tapped)).toBe(false);
  });

  it('replay resolveTopOfStack restores Momentary Blink flicker results', async () => {
    const replayGameId = `${gameId}_momentary_blink_replay`;
    const { game, playerId } = await seedGame(
      replayGameId,
      'momentary_blink_replay_1',
      "Exile target creature you control, then return it to the battlefield under its owner's control.\nFlashback {3}{U}",
      {
        manaPool: { white: 0, blue: 1, black: 0, red: 0, green: 0, colorless: 3 },
      },
    );
    (game.state as any).zones[playerId].graveyard[0].name = 'Momentary Blink';
    (game.state as any).battlefield = [
      {
        id: 'momentary_blink_replay_target_1',
        controller: playerId,
        owner: playerId,
        tapped: true,
        card: {
          id: 'momentary_blink_replay_target_card_1',
          name: 'Wall of Omens',
          type_line: 'Creature - Wall',
          oracle_text: '',
        },
      },
    ];

    game.applyEvent({
      type: 'activateGraveyardAbility',
      playerId,
      cardId: 'momentary_blink_replay_1',
      abilityId: 'flashback',
      stackId: 'stack_momentary_blink_replay_1',
      manaCost: '{3}{U}',
      targets: ['momentary_blink_replay_target_1'],
    } as any);

    game.applyEvent({ type: 'resolveTopOfStack' } as any);

    const battlefield = (game.state as any).battlefield || [];
    expect(battlefield).toHaveLength(1);
    expect(String(battlefield[0]?.id || '')).not.toBe('momentary_blink_replay_target_1');
    expect(String(battlefield[0]?.card?.name || '')).toBe('Wall of Omens');
    expect(String(battlefield[0]?.controller || '')).toBe(playerId);
    expect(Boolean(battlefield[0]?.tapped)).toBe(false);
  });

  it('live flashback Cackling Counterpart creates a token copy of the targeted creature you control', async () => {
    const counterpartGameId = `${gameId}_cackling_live`;
    const { game, playerId } = await seedGame(
      counterpartGameId,
      'cackling_counterpart_1',
      "Create a token that's a copy of target creature you control.\nFlashback {5}{U}{U}",
      {
        manaPool: { white: 0, blue: 2, black: 0, red: 0, green: 0, colorless: 5 },
      },
    );
    (game.state as any).zones[playerId].graveyard[0].name = 'Cackling Counterpart';
    (game.state as any).battlefield = [
      {
        id: 'cackling_target_1',
        controller: playerId,
        owner: playerId,
        tapped: false,
        basePower: 2,
        baseToughness: 2,
        counters: {},
        card: {
          id: 'cackling_target_card_1',
          name: 'Bear Cub',
          type_line: 'Creature - Bear',
          power: '2',
          toughness: '2',
          oracle_text: '',
        },
      },
    ];

    const emitted: Array<{ room?: string; event: string; payload: any }> = [];
    const io = createMockIo(emitted);
    const { socket, handlers } = createMockSocket(playerId, counterpartGameId, emitted);

    registerInteractionHandlers(io as any, socket as any);
    registerResolutionHandlers(io as any, socket as any);

    await handlers['activateGraveyardAbility']({
      gameId: counterpartGameId,
      cardId: 'cackling_counterpart_1',
      abilityId: 'flashback',
    });

    const targetStep = ResolutionQueueManager
      .getStepsForPlayer(counterpartGameId, playerId)
      .find((step: any) => (step as any)?.graveyardSpellCastTargetSelection === true) as any;
    expect(targetStep).toBeDefined();
    expect((targetStep.validTargets || []).map((target: any) => target.id)).toEqual(['cackling_target_1']);

    await handlers['submitResolutionResponse']({
      gameId: counterpartGameId,
      stepId: String(targetStep.id),
      selections: ['cackling_target_1'],
    });

    game.resolveTopOfStack();

    const battlefield = (game.state as any).battlefield || [];
    const bearCopies = battlefield.filter((perm: any) => String(perm?.card?.name || '') === 'Bear Cub');
    expect(bearCopies).toHaveLength(2);
    const tokenCopy = bearCopies.find((perm: any) => perm?.isToken === true);
    expect(tokenCopy).toBeDefined();
    expect(String(tokenCopy?.controller || '')).toBe(playerId);
    expect(Number(tokenCopy?.basePower || 0)).toBe(2);
    expect(Number(tokenCopy?.baseToughness || 0)).toBe(2);
  });

  it('replay resolveTopOfStack restores Cackling Counterpart token-copy results', async () => {
    const replayGameId = `${gameId}_cackling_replay`;
    const { game, playerId } = await seedGame(
      replayGameId,
      'cackling_counterpart_replay_1',
      "Create a token that's a copy of target creature you control.\nFlashback {5}{U}{U}",
      {
        manaPool: { white: 0, blue: 2, black: 0, red: 0, green: 0, colorless: 5 },
      },
    );
    (game.state as any).zones[playerId].graveyard[0].name = 'Cackling Counterpart';
    (game.state as any).battlefield = [
      {
        id: 'cackling_replay_target_1',
        controller: playerId,
        owner: playerId,
        tapped: false,
        basePower: 2,
        baseToughness: 2,
        counters: {},
        card: {
          id: 'cackling_replay_target_card_1',
          name: 'Bear Cub',
          type_line: 'Creature - Bear',
          power: '2',
          toughness: '2',
          oracle_text: '',
        },
      },
    ];

    game.applyEvent({
      type: 'activateGraveyardAbility',
      playerId,
      cardId: 'cackling_counterpart_replay_1',
      abilityId: 'flashback',
      stackId: 'stack_cackling_counterpart_replay_1',
      manaCost: '{5}{U}{U}',
      targets: ['cackling_replay_target_1'],
    } as any);

    game.applyEvent({ type: 'resolveTopOfStack' } as any);

    const battlefield = (game.state as any).battlefield || [];
    const bearCopies = battlefield.filter((perm: any) => String(perm?.card?.name || '') === 'Bear Cub');
    expect(bearCopies).toHaveLength(2);
    const tokenCopy = bearCopies.find((perm: any) => perm?.isToken === true);
    expect(tokenCopy).toBeDefined();
    expect(String(tokenCopy?.controller || '')).toBe(playerId);
    expect(Number(tokenCopy?.basePower || 0)).toBe(2);
    expect(Number(tokenCopy?.baseToughness || 0)).toBe(2);
  });

  it('live flashback Croaking Counterpart targets only non-Frogs and creates a 1/1 green Frog copy', async () => {
    const counterpartGameId = `${gameId}_croaking_live`;
    const { game, playerId } = await seedGame(
      counterpartGameId,
      'croaking_counterpart_1',
      "Create a token that's a copy of target non-Frog creature, except it's a 1/1 green Frog.\nFlashback {3}{G}{U}",
      {
        manaPool: { white: 0, blue: 1, black: 0, red: 0, green: 1, colorless: 3 },
        name: 'Croaking Counterpart',
        typeLine: 'Sorcery',
      },
    );
    (game.state as any).battlefield = [
      {
        id: 'croaking_target_1',
        controller: 'p2',
        owner: 'p2',
        tapped: false,
        basePower: 2,
        baseToughness: 1,
        counters: {},
        card: {
          id: 'croaking_target_card_1',
          name: 'Goblin Piker',
          type_line: 'Creature - Goblin Warrior',
          power: '2',
          toughness: '1',
          colors: ['R'],
          color_identity: ['R'],
          oracle_text: '',
        },
      },
      {
        id: 'croaking_frog_1',
        controller: playerId,
        owner: playerId,
        tapped: false,
        basePower: 1,
        baseToughness: 1,
        counters: {},
        card: {
          id: 'croaking_frog_card_1',
          name: 'Frog Token',
          type_line: 'Creature - Frog',
          power: '1',
          toughness: '1',
          colors: ['G'],
          color_identity: ['G'],
          oracle_text: '',
        },
      },
    ];

    const emitted: Array<{ room?: string; event: string; payload: any }> = [];
    const io = createMockIo(emitted);
    const { socket, handlers } = createMockSocket(playerId, counterpartGameId, emitted);

    registerInteractionHandlers(io as any, socket as any);
    registerResolutionHandlers(io as any, socket as any);

    await handlers['activateGraveyardAbility']({
      gameId: counterpartGameId,
      cardId: 'croaking_counterpart_1',
      abilityId: 'flashback',
    });

    const targetStep = ResolutionQueueManager
      .getStepsForPlayer(counterpartGameId, playerId)
      .find((step: any) => (step as any)?.graveyardSpellCastTargetSelection === true) as any;
    expect(targetStep).toBeDefined();
    expect((targetStep.validTargets || []).map((target: any) => target.id)).toEqual(['croaking_target_1']);

    await handlers['submitResolutionResponse']({
      gameId: counterpartGameId,
      stepId: String(targetStep.id),
      selections: ['croaking_target_1'],
    });

    game.resolveTopOfStack();

    const battlefield = (game.state as any).battlefield || [];
    const tokenCopy = battlefield.find((perm: any) => perm?.isToken === true && String(perm?.copiedFromPermanentId || '') === 'croaking_target_1');
    const tokenTypeLine = String(tokenCopy?.card?.type_line || '').toLowerCase();
    expect(tokenCopy).toBeDefined();
    expect(String(tokenCopy?.controller || '')).toBe(playerId);
    expect(Number(tokenCopy?.basePower || 0)).toBe(1);
    expect(Number(tokenCopy?.baseToughness || 0)).toBe(1);
    expect(tokenCopy?.card?.colors || []).toEqual(['G']);
    expect(tokenTypeLine).toContain('frog');
    expect(tokenTypeLine).not.toContain('goblin');

    const zones = (game.state as any).zones?.[playerId];
    expect((zones?.exile || []).map((card: any) => card.id)).toContain('croaking_counterpart_1');
  });

  it('replay resolveTopOfStack restores Croaking Counterpart as a 1/1 green Frog copy', async () => {
    const replayGameId = `${gameId}_croaking_replay`;
    const { game, playerId } = await seedGame(
      replayGameId,
      'croaking_counterpart_replay_1',
      "Create a token that's a copy of target non-Frog creature, except it's a 1/1 green Frog.\nFlashback {3}{G}{U}",
      {
        manaPool: { white: 0, blue: 1, black: 0, red: 0, green: 1, colorless: 3 },
        name: 'Croaking Counterpart',
        typeLine: 'Sorcery',
      },
    );
    (game.state as any).battlefield = [
      {
        id: 'croaking_replay_target_1',
        controller: 'p2',
        owner: 'p2',
        tapped: false,
        basePower: 2,
        baseToughness: 1,
        counters: {},
        card: {
          id: 'croaking_replay_target_card_1',
          name: 'Goblin Piker',
          type_line: 'Creature - Goblin Warrior',
          power: '2',
          toughness: '1',
          colors: ['R'],
          color_identity: ['R'],
          oracle_text: '',
        },
      },
    ];

    game.applyEvent({
      type: 'activateGraveyardAbility',
      playerId,
      cardId: 'croaking_counterpart_replay_1',
      abilityId: 'flashback',
      stackId: 'stack_croaking_counterpart_replay_1',
      manaCost: '{3}{G}{U}',
      targets: ['croaking_replay_target_1'],
    } as any);

    game.applyEvent({ type: 'resolveTopOfStack' } as any);

    const battlefield = (game.state as any).battlefield || [];
    const tokenCopy = battlefield.find((perm: any) => perm?.isToken === true && String(perm?.copiedFromPermanentId || '') === 'croaking_replay_target_1');
    const tokenTypeLine = String(tokenCopy?.card?.type_line || '').toLowerCase();
    expect(tokenCopy).toBeDefined();
    expect(String(tokenCopy?.controller || '')).toBe(playerId);
    expect(Number(tokenCopy?.basePower || 0)).toBe(1);
    expect(Number(tokenCopy?.baseToughness || 0)).toBe(1);
    expect(tokenCopy?.card?.colors || []).toEqual(['G']);
    expect(tokenTypeLine).toContain('frog');
    expect(tokenTypeLine).not.toContain('goblin');

    const zones = (game.state as any).zones?.[playerId];
    expect((zones?.exile || []).map((card: any) => card.id)).toContain('croaking_counterpart_replay_1');
  });

  it('live flashback Think Twice draws a card and exiles itself on resolution', async () => {
    const thinkTwiceGameId = `${gameId}_think_twice_live`;
    const { game, playerId } = await seedGame(
      thinkTwiceGameId,
      'think_twice_1',
      'Draw a card.\nFlashback {2}{U}',
      {
        manaPool: { white: 0, blue: 1, black: 0, red: 0, green: 0, colorless: 2 },
      },
    );
    (game.state as any).zones[playerId].graveyard[0].name = 'Think Twice';
    (game.state as any).zones[playerId].graveyard[0].type_line = 'Instant';
    (game.state as any).zones[playerId].library = [
      {
        id: 'think_twice_draw_1',
        name: 'Island',
        type_line: 'Basic Land - Island',
        oracle_text: '',
        zone: 'library',
      },
    ];
    (game.state as any).zones[playerId].libraryCount = 1;
    (game as any).libraries.set(playerId, [
      {
        id: 'think_twice_draw_1',
        name: 'Island',
        type_line: 'Basic Land - Island',
        oracle_text: '',
        zone: 'library',
      },
    ]);

    const emitted: Array<{ room?: string; event: string; payload: any }> = [];
    const io = createMockIo(emitted);
    const { socket, handlers } = createMockSocket(playerId, thinkTwiceGameId, emitted);

    registerInteractionHandlers(io as any, socket as any);
    registerResolutionHandlers(io as any, socket as any);

    await handlers['activateGraveyardAbility']({
      gameId: thinkTwiceGameId,
      cardId: 'think_twice_1',
      abilityId: 'flashback',
    });

    game.resolveTopOfStack();

    const zones = (game.state as any).zones?.[playerId];
    expect((zones?.hand || []).map((card: any) => card.id)).toEqual(['think_twice_draw_1']);
    expect((zones?.exile || []).map((card: any) => card.id)).toContain('think_twice_1');
    expect((((game as any).libraries.get(playerId) || []) as any[]).map((card: any) => card.id)).toEqual([]);
  });

  it('replay resolveTopOfStack restores Think Twice draw-and-exile results', async () => {
    const replayGameId = `${gameId}_think_twice_replay`;
    const { game, playerId } = await seedGame(
      replayGameId,
      'think_twice_replay_1',
      'Draw a card.\nFlashback {2}{U}',
      {
        manaPool: { white: 0, blue: 1, black: 0, red: 0, green: 0, colorless: 2 },
      },
    );
    (game.state as any).zones[playerId].graveyard[0].name = 'Think Twice';
    (game.state as any).zones[playerId].graveyard[0].type_line = 'Instant';
    (game.state as any).zones[playerId].library = [
      {
        id: 'think_twice_replay_draw_1',
        name: 'Island',
        type_line: 'Basic Land - Island',
        oracle_text: '',
        zone: 'library',
      },
    ];
    (game.state as any).zones[playerId].libraryCount = 1;
    (game as any).libraries.set(playerId, [
      {
        id: 'think_twice_replay_draw_1',
        name: 'Island',
        type_line: 'Basic Land - Island',
        oracle_text: '',
        zone: 'library',
      },
    ]);

    game.applyEvent({
      type: 'activateGraveyardAbility',
      playerId,
      cardId: 'think_twice_replay_1',
      abilityId: 'flashback',
      stackId: 'stack_think_twice_replay_1',
      manaCost: '{2}{U}',
    } as any);

    game.applyEvent({ type: 'resolveTopOfStack' } as any);

    const zones = (game.state as any).zones?.[playerId];
    expect((zones?.hand || []).map((card: any) => card.id)).toEqual(['think_twice_replay_draw_1']);
    expect((zones?.exile || []).map((card: any) => card.id)).toContain('think_twice_replay_1');
    expect((((game as any).libraries.get(playerId) || []) as any[]).map((card: any) => card.id)).toEqual([]);
  });

  it("live flashback Moment's Peace prevents combat damage and exiles itself", async () => {
    const momentsPeaceGameId = `${gameId}_moments_peace_live`;
    const { game, playerId } = await seedGame(
      momentsPeaceGameId,
      'moments_peace_1',
      'Prevent all combat damage that would be dealt this turn.\nFlashback {2}{G} (You may cast this card from your graveyard for its flashback cost. Then exile it.)',
      {
        manaPool: { white: 0, blue: 0, black: 0, red: 0, green: 1, colorless: 2 },
        name: "Moment's Peace",
        typeLine: 'Instant',
      },
    );
    const attackingPlayerId = 'p2';
    (game.state as any).players = [
      { id: playerId, name: 'P1', spectator: false, life: 40 },
      { id: attackingPlayerId, name: 'P2', spectator: false, life: 40 },
    ];
    (game.state as any).life = { [playerId]: 40, [attackingPlayerId]: 40 };
    (game.state as any).zones[attackingPlayerId] = { hand: [], handCount: 0, library: [], libraryCount: 0, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 };
    (game.state as any).manaPool[attackingPlayerId] = { white: 0, blue: 0, black: 0, red: 0, green: 0, colorless: 0 };
    (game.state as any).turnPlayer = attackingPlayerId;
    (game.state as any).activePlayer = attackingPlayerId;
    (game.state as any).priority = playerId;
    (game.state as any).phase = 'combat';
    (game.state as any).step = 'DECLARE_BLOCKERS';
    (game.state as any).turn = 1;
    (game.state as any).turnNumber = 1;
    (game.state as any).blockersDeclaredBy = [playerId];
    (game.state as any).battlefield = [
      {
        id: 'moments_peace_attacker_1',
        owner: attackingPlayerId,
        controller: attackingPlayerId,
        tapped: true,
        attacking: playerId,
        blockedBy: [],
        basePower: 4,
        baseToughness: 4,
        card: {
          id: 'moments_peace_attacker_card_1',
          name: 'Hill Giant',
          type_line: 'Creature - Giant',
          power: '4',
          toughness: '4',
          oracle_text: '',
        },
      },
    ];

    const emitted: Array<{ room?: string; event: string; payload: any }> = [];
    const io = createMockIo(emitted);
    const { socket, handlers } = createMockSocket(playerId, momentsPeaceGameId, emitted);

    registerInteractionHandlers(io as any, socket as any);
    registerResolutionHandlers(io as any, socket as any);

    await handlers['activateGraveyardAbility']({
      gameId: momentsPeaceGameId,
      cardId: 'moments_peace_1',
      abilityId: 'flashback',
    });

    game.resolveTopOfStack();

    const zones = (game.state as any).zones?.[playerId];
    expect((zones?.exile || []).map((card: any) => card.id)).toContain('moments_peace_1');
    const preventionEffect = ((game.state as any).damagePreventionEffects || [])
      .find((effect: any) => effect?.combatOnly === true && effect?.targetSourceId === '*') as any;
    expect(preventionEffect).toMatchObject({
      description: 'Prevent all combat damage that would be dealt this turn',
      sourceName: "Moment's Peace",
      controllerId: playerId,
      targetSourceId: '*',
      combatOnly: true,
      expiresAtTurn: 1,
    });
    expect(String(preventionEffect?.id || '')).toContain(':prevent:combat:1');
    expect(String(preventionEffect?.sourceId || '')).not.toBe('');

    (game as any).nextStep();

    expect((game.state as any).step).toBe('DAMAGE');
    expect((game.state as any).life[playerId]).toBe(40);
    expect(((game.state as any).damageTakenThisTurnByPlayer || {})[playerId] || 0).toBe(0);
  });

  it("replay resolveTopOfStack restores Moment's Peace prevention-and-exile results", async () => {
    const replayGameId = `${gameId}_moments_peace_replay`;
    const { game, playerId } = await seedGame(
      replayGameId,
      'moments_peace_replay_1',
      'Prevent all combat damage that would be dealt this turn.\nFlashback {2}{G} (You may cast this card from your graveyard for its flashback cost. Then exile it.)',
      {
        manaPool: { white: 0, blue: 0, black: 0, red: 0, green: 1, colorless: 2 },
        name: "Moment's Peace",
        typeLine: 'Instant',
      },
    );
    const attackingPlayerId = 'p2';
    (game.state as any).players = [
      { id: playerId, name: 'P1', spectator: false, life: 40 },
      { id: attackingPlayerId, name: 'P2', spectator: false, life: 40 },
    ];
    (game.state as any).life = { [playerId]: 40, [attackingPlayerId]: 40 };
    (game.state as any).zones[attackingPlayerId] = { hand: [], handCount: 0, library: [], libraryCount: 0, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 };
    (game.state as any).manaPool[attackingPlayerId] = { white: 0, blue: 0, black: 0, red: 0, green: 0, colorless: 0 };
    (game.state as any).turnPlayer = attackingPlayerId;
    (game.state as any).activePlayer = attackingPlayerId;
    (game.state as any).priority = playerId;
    (game.state as any).phase = 'combat';
    (game.state as any).step = 'DECLARE_BLOCKERS';
    (game.state as any).turn = 1;
    (game.state as any).turnNumber = 1;
    (game.state as any).blockersDeclaredBy = [playerId];
    (game.state as any).battlefield = [
      {
        id: 'moments_peace_replay_attacker_1',
        owner: attackingPlayerId,
        controller: attackingPlayerId,
        tapped: true,
        attacking: playerId,
        blockedBy: [],
        basePower: 4,
        baseToughness: 4,
        card: {
          id: 'moments_peace_replay_attacker_card_1',
          name: 'Hill Giant',
          type_line: 'Creature - Giant',
          power: '4',
          toughness: '4',
          oracle_text: '',
        },
      },
    ];

    game.applyEvent({
      type: 'activateGraveyardAbility',
      playerId,
      cardId: 'moments_peace_replay_1',
      abilityId: 'flashback',
      stackId: 'stack_moments_peace_replay_1',
      manaCost: '{2}{G}',
    } as any);

    game.applyEvent({ type: 'resolveTopOfStack' } as any);

    const zones = (game.state as any).zones?.[playerId];
    expect((zones?.exile || []).map((card: any) => card.id)).toContain('moments_peace_replay_1');
    const preventionEffect = ((game.state as any).damagePreventionEffects || [])
      .find((effect: any) => effect?.combatOnly === true && effect?.targetSourceId === '*') as any;
    expect(preventionEffect).toMatchObject({
      description: 'Prevent all combat damage that would be dealt this turn',
      sourceName: "Moment's Peace",
      controllerId: playerId,
      targetSourceId: '*',
      combatOnly: true,
      expiresAtTurn: 1,
    });
    expect(String(preventionEffect?.id || '')).toContain(':prevent:combat:1');
    expect(String(preventionEffect?.sourceId || '')).not.toBe('');

    (game as any).nextStep();

    expect((game.state as any).step).toBe('DAMAGE');
    expect((game.state as any).life[playerId]).toBe(40);
    expect(((game.state as any).damageTakenThisTurnByPlayer || {})[playerId] || 0).toBe(0);
  });

  it('live flashback Bulk Up doubles the target creature\'s power and exiles itself on resolution', async () => {
    const bulkUpGameId = `${gameId}_bulk_up_live`;
    const { game, playerId } = await seedGame(
      bulkUpGameId,
      'bulk_up_1',
      "Double target creature's power until end of turn.\nFlashback {4}{R}{R} (You may cast this card from your graveyard for its flashback cost. Then exile it.)",
      {
        manaPool: { white: 0, blue: 0, black: 0, red: 2, green: 0, colorless: 4 },
        name: 'Bulk Up',
        typeLine: 'Instant',
      },
    );
    (game.state as any).battlefield = [
      {
        id: 'bulk_up_target_1',
        controller: playerId,
        owner: playerId,
        tapped: false,
        counters: {},
        temporaryPTMods: [],
        temporaryAbilities: [],
        card: {
          id: 'bulk_up_target_card_1',
          name: 'Runeclaw Bear',
          type_line: 'Creature - Bear',
          oracle_text: '',
          power: '3',
          toughness: '3',
        },
      },
    ];

    const emitted: Array<{ room?: string; event: string; payload: any }> = [];
    const io = createMockIo(emitted);
    const { socket, handlers } = createMockSocket(playerId, bulkUpGameId, emitted);

    registerInteractionHandlers(io as any, socket as any);
    registerResolutionHandlers(io as any, socket as any);

    await handlers['activateGraveyardAbility']({
      gameId: bulkUpGameId,
      cardId: 'bulk_up_1',
      abilityId: 'flashback',
      targets: ['bulk_up_target_1'],
    });

    game.resolveTopOfStack();

    const creature = ((game.state as any).battlefield || []).find((entry: any) => entry.id === 'bulk_up_target_1');
    const temporaryPTMods = Array.isArray(creature?.temporaryPTMods) ? creature.temporaryPTMods : [];
    const zones = (game.state as any).zones?.[playerId];

    expect(temporaryPTMods).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          power: 3,
          toughness: 0,
        }),
      ]),
    );
    expect((zones?.exile || []).map((card: any) => card.id)).toContain('bulk_up_1');
  });

  it('replay resolveTopOfStack restores Bulk Up\'s doubled-power modifier and exile result', async () => {
    const replayGameId = `${gameId}_bulk_up_replay`;
    const { game, playerId } = await seedGame(
      replayGameId,
      'bulk_up_replay_1',
      "Double target creature's power until end of turn.\nFlashback {4}{R}{R} (You may cast this card from your graveyard for its flashback cost. Then exile it.)",
      {
        manaPool: { white: 0, blue: 0, black: 0, red: 2, green: 0, colorless: 4 },
        name: 'Bulk Up',
        typeLine: 'Instant',
      },
    );
    (game.state as any).battlefield = [
      {
        id: 'bulk_up_replay_target_1',
        controller: playerId,
        owner: playerId,
        tapped: false,
        counters: {},
        temporaryPTMods: [],
        temporaryAbilities: [],
        card: {
          id: 'bulk_up_replay_target_card_1',
          name: 'Runeclaw Bear',
          type_line: 'Creature - Bear',
          oracle_text: '',
          power: '3',
          toughness: '3',
        },
      },
    ];

    game.applyEvent({
      type: 'activateGraveyardAbility',
      playerId,
      cardId: 'bulk_up_replay_1',
      abilityId: 'flashback',
      stackId: 'stack_bulk_up_replay_1',
      manaCost: '{4}{R}{R}',
      targets: ['bulk_up_replay_target_1'],
    } as any);

    game.applyEvent({ type: 'resolveTopOfStack' } as any);

    const creature = ((game.state as any).battlefield || []).find((entry: any) => entry.id === 'bulk_up_replay_target_1');
    const temporaryPTMods = Array.isArray(creature?.temporaryPTMods) ? creature.temporaryPTMods : [];
    const zones = (game.state as any).zones?.[playerId];

    expect(temporaryPTMods).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          power: 3,
          toughness: 0,
        }),
      ]),
    );
    expect((zones?.exile || []).map((card: any) => card.id)).toContain('bulk_up_replay_1');
  });

  it('live flashback Artful Dodge makes the target creature unblockable and exiles itself', async () => {
    const artfulDodgeGameId = `${gameId}_artful_dodge_live`;
    const { game, playerId } = await seedGame(
      artfulDodgeGameId,
      'artful_dodge_1',
      "Target creature can't be blocked this turn.\nFlashback {U} (You may cast this card from your graveyard for its flashback cost. Then exile it.)",
      {
        manaPool: { white: 0, blue: 1, black: 0, red: 0, green: 0, colorless: 0 },
        name: 'Artful Dodge',
        typeLine: 'Sorcery',
      },
    );
    (game.state as any).battlefield = [
      {
        id: 'artful_dodge_target_1',
        controller: playerId,
        owner: playerId,
        tapped: false,
        counters: {},
        temporaryPTMods: [],
        temporaryAbilities: [],
        card: {
          id: 'artful_dodge_target_card_1',
          name: 'Runeclaw Bear',
          type_line: 'Creature - Bear',
          oracle_text: '',
          power: '2',
          toughness: '2',
        },
      },
    ];

    const emitted: Array<{ room?: string; event: string; payload: any }> = [];
    const io = createMockIo(emitted);
    const { socket, handlers } = createMockSocket(playerId, artfulDodgeGameId, emitted);

    registerInteractionHandlers(io as any, socket as any);
    registerResolutionHandlers(io as any, socket as any);

    await handlers['activateGraveyardAbility']({
      gameId: artfulDodgeGameId,
      cardId: 'artful_dodge_1',
      abilityId: 'flashback',
      targets: ['artful_dodge_target_1'],
    });

    game.resolveTopOfStack();

    const creature = ((game.state as any).battlefield || []).find((entry: any) => entry.id === 'artful_dodge_target_1');
    const temporaryAbilities = Array.isArray(creature?.temporaryAbilities) ? creature.temporaryAbilities : [];
    const zones = (game.state as any).zones?.[playerId];

    expect(temporaryAbilities).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          ability: "can't be blocked",
          expiresAt: 'end_of_turn',
        }),
      ]),
    );
    expect((zones?.exile || []).map((card: any) => card.id)).toContain('artful_dodge_1');
  });

  it('replay resolveTopOfStack restores Artful Dodge\'s unblockable modifier and exile result', async () => {
    const replayGameId = `${gameId}_artful_dodge_replay`;
    const { game, playerId } = await seedGame(
      replayGameId,
      'artful_dodge_replay_1',
      "Target creature can't be blocked this turn.\nFlashback {U} (You may cast this card from your graveyard for its flashback cost. Then exile it.)",
      {
        manaPool: { white: 0, blue: 1, black: 0, red: 0, green: 0, colorless: 0 },
        name: 'Artful Dodge',
        typeLine: 'Sorcery',
      },
    );
    (game.state as any).battlefield = [
      {
        id: 'artful_dodge_replay_target_1',
        controller: playerId,
        owner: playerId,
        tapped: false,
        counters: {},
        temporaryPTMods: [],
        temporaryAbilities: [],
        card: {
          id: 'artful_dodge_replay_target_card_1',
          name: 'Runeclaw Bear',
          type_line: 'Creature - Bear',
          oracle_text: '',
          power: '2',
          toughness: '2',
        },
      },
    ];

    game.applyEvent({
      type: 'activateGraveyardAbility',
      playerId,
      cardId: 'artful_dodge_replay_1',
      abilityId: 'flashback',
      stackId: 'stack_artful_dodge_replay_1',
      manaCost: '{U}',
      targets: ['artful_dodge_replay_target_1'],
    } as any);

    game.applyEvent({ type: 'resolveTopOfStack' } as any);

    const creature = ((game.state as any).battlefield || []).find((entry: any) => entry.id === 'artful_dodge_replay_target_1');
    const temporaryAbilities = Array.isArray(creature?.temporaryAbilities) ? creature.temporaryAbilities : [];
    const zones = (game.state as any).zones?.[playerId];

    expect(temporaryAbilities).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          ability: "can't be blocked",
          expiresAt: 'end_of_turn',
        }),
      ]),
    );
    expect((zones?.exile || []).map((card: any) => card.id)).toContain('artful_dodge_replay_1');
  });

  it('live flashback Strike It Rich creates a Treasure token and exiles itself on resolution', async () => {
    const strikeGameId = `${gameId}_strike_it_rich_live`;
    const { game, playerId } = await seedGame(
      strikeGameId,
      'strike_it_rich_1',
      'Create a Treasure token.\nFlashback {2}{R}',
      {
        manaPool: { white: 0, blue: 0, black: 0, red: 1, green: 0, colorless: 2 },
      },
    );
    (game.state as any).zones[playerId].graveyard[0].name = 'Strike It Rich';
    (game.state as any).battlefield = [];

    const emitted: Array<{ room?: string; event: string; payload: any }> = [];
    const io = createMockIo(emitted);
    const { socket, handlers } = createMockSocket(playerId, strikeGameId, emitted);

    registerInteractionHandlers(io as any, socket as any);
    registerResolutionHandlers(io as any, socket as any);

    await handlers['activateGraveyardAbility']({
      gameId: strikeGameId,
      cardId: 'strike_it_rich_1',
      abilityId: 'flashback',
    });

    game.resolveTopOfStack();

    const battlefield = (game.state as any).battlefield || [];
    const treasureTokens = battlefield.filter((perm: any) => perm?.isToken === true && String(perm?.card?.name || '') === 'Treasure');
    expect(treasureTokens).toHaveLength(1);
    expect(String(treasureTokens[0]?.controller || '')).toBe(playerId);

    const zones = (game.state as any).zones?.[playerId];
    expect((zones?.exile || []).map((card: any) => card.id)).toContain('strike_it_rich_1');
  });

  it('replay resolveTopOfStack restores Strike It Rich token-and-exile results', async () => {
    const replayGameId = `${gameId}_strike_it_rich_replay`;
    const { game, playerId } = await seedGame(
      replayGameId,
      'strike_it_rich_replay_1',
      'Create a Treasure token.\nFlashback {2}{R}',
      {
        manaPool: { white: 0, blue: 0, black: 0, red: 1, green: 0, colorless: 2 },
      },
    );
    (game.state as any).zones[playerId].graveyard[0].name = 'Strike It Rich';
    (game.state as any).battlefield = [];

    game.applyEvent({
      type: 'activateGraveyardAbility',
      playerId,
      cardId: 'strike_it_rich_replay_1',
      abilityId: 'flashback',
      stackId: 'stack_strike_it_rich_replay_1',
      manaCost: '{2}{R}',
    } as any);

    game.applyEvent({ type: 'resolveTopOfStack' } as any);

    const battlefield = (game.state as any).battlefield || [];
    const treasureTokens = battlefield.filter((perm: any) => perm?.isToken === true && String(perm?.card?.name || '') === 'Treasure');
    expect(treasureTokens).toHaveLength(1);
    expect(String(treasureTokens[0]?.controller || '')).toBe(playerId);

    const zones = (game.state as any).zones?.[playerId];
    expect((zones?.exile || []).map((card: any) => card.id)).toContain('strike_it_rich_replay_1');
  });

  it('live flashback Deep Analysis pays life, draws two cards, and exiles itself on resolution', async () => {
    const analysisGameId = `${gameId}_deep_analysis_live`;
    const { game, playerId } = await seedGame(
      analysisGameId,
      'deep_analysis_1',
      'Target player draws two cards.\nFlashback {1}{U}, Pay 3 life.',
      {
        life: 20,
        manaPool: { white: 0, blue: 1, black: 0, red: 0, green: 0, colorless: 1 },
      },
    );
    (game.state as any).zones[playerId].graveyard[0].name = 'Deep Analysis';
    (game.state as any).zones[playerId].graveyard[0].type_line = 'Sorcery';
    (game.state as any).zones[playerId].library = [
      {
        id: 'deep_analysis_draw_1',
        name: 'Island',
        type_line: 'Basic Land - Island',
        oracle_text: '',
        zone: 'library',
      },
      {
        id: 'deep_analysis_draw_2',
        name: 'Opt',
        type_line: 'Instant',
        oracle_text: 'Scry 1, then draw a card.',
        zone: 'library',
      },
    ];
    (game.state as any).zones[playerId].libraryCount = 2;
    (game as any).libraries.set(playerId, [
      {
        id: 'deep_analysis_draw_1',
        name: 'Island',
        type_line: 'Basic Land - Island',
        oracle_text: '',
        zone: 'library',
      },
      {
        id: 'deep_analysis_draw_2',
        name: 'Opt',
        type_line: 'Instant',
        oracle_text: 'Scry 1, then draw a card.',
        zone: 'library',
      },
    ]);

    const emitted: Array<{ room?: string; event: string; payload: any }> = [];
    const io = createMockIo(emitted);
    const { socket, handlers } = createMockSocket(playerId, analysisGameId, emitted);

    registerInteractionHandlers(io as any, socket as any);
    registerResolutionHandlers(io as any, socket as any);

    await handlers['activateGraveyardAbility']({
      gameId: analysisGameId,
      cardId: 'deep_analysis_1',
      abilityId: 'flashback',
    });

    const targetStep = ResolutionQueueManager
      .getStepsForPlayer(analysisGameId, playerId)
      .find((step: any) => (step as any)?.graveyardSpellCastTargetSelection === true) as any;
    expect(targetStep).toBeDefined();

    await handlers['submitResolutionResponse']({
      gameId: analysisGameId,
      stepId: String(targetStep.id),
      selections: [playerId],
    });

    game.resolveTopOfStack();

    const zones = (game.state as any).zones?.[playerId];
    expect((zones?.hand || []).map((card: any) => card.id).sort()).toEqual(['deep_analysis_draw_1', 'deep_analysis_draw_2']);
    expect((zones?.exile || []).map((card: any) => card.id)).toContain('deep_analysis_1');
    expect((((game as any).libraries.get(playerId) || []) as any[]).map((card: any) => card.id)).toEqual([]);
    expect((game.state as any).life?.[playerId]).toBe(17);
  });

  it('replay resolveTopOfStack restores Deep Analysis draw-and-exile results', async () => {
    const replayGameId = `${gameId}_deep_analysis_replay`;
    const { game, playerId } = await seedGame(
      replayGameId,
      'deep_analysis_replay_1',
      'Target player draws two cards.\nFlashback {1}{U}, Pay 3 life.',
      {
        life: 20,
        manaPool: { white: 0, blue: 1, black: 0, red: 0, green: 0, colorless: 1 },
      },
    );
    (game.state as any).zones[playerId].graveyard[0].name = 'Deep Analysis';
    (game.state as any).zones[playerId].graveyard[0].type_line = 'Sorcery';
    (game.state as any).zones[playerId].library = [
      {
        id: 'deep_analysis_replay_draw_1',
        name: 'Island',
        type_line: 'Basic Land - Island',
        oracle_text: '',
        zone: 'library',
      },
      {
        id: 'deep_analysis_replay_draw_2',
        name: 'Opt',
        type_line: 'Instant',
        oracle_text: 'Scry 1, then draw a card.',
        zone: 'library',
      },
    ];
    (game.state as any).zones[playerId].libraryCount = 2;
    (game as any).libraries.set(playerId, [
      {
        id: 'deep_analysis_replay_draw_1',
        name: 'Island',
        type_line: 'Basic Land - Island',
        oracle_text: '',
        zone: 'library',
      },
      {
        id: 'deep_analysis_replay_draw_2',
        name: 'Opt',
        type_line: 'Instant',
        oracle_text: 'Scry 1, then draw a card.',
        zone: 'library',
      },
    ]);

    game.applyEvent({
      type: 'activateGraveyardAbility',
      playerId,
      cardId: 'deep_analysis_replay_1',
      abilityId: 'flashback',
      stackId: 'stack_deep_analysis_replay_1',
      manaCost: '{1}{U}',
      lifePaidForCost: 3,
      targets: [playerId],
    } as any);

    game.applyEvent({ type: 'resolveTopOfStack' } as any);

    const zones = (game.state as any).zones?.[playerId];
    expect((zones?.hand || []).map((card: any) => card.id).sort()).toEqual(['deep_analysis_replay_draw_1', 'deep_analysis_replay_draw_2']);
    expect((zones?.exile || []).map((card: any) => card.id)).toContain('deep_analysis_replay_1');
    expect((((game as any).libraries.get(playerId) || []) as any[]).map((card: any) => card.id)).toEqual([]);
    expect((game.state as any).life?.[playerId]).toBe(17);
  });

  it('live flashback Increasing Devotion creates ten Human tokens and exiles itself', async () => {
    const devotionGameId = `${gameId}_increasing_devotion_live`;
    const { game, playerId } = await seedGame(
      devotionGameId,
      'increasing_devotion_1',
      'Create five 1/1 white Human creature tokens. If this spell was cast from a graveyard, create ten of those tokens instead.\nFlashback {7}{W}{W}',
      {
        manaPool: { white: 2, blue: 0, black: 0, red: 0, green: 0, colorless: 7 },
        name: 'Increasing Devotion',
        typeLine: 'Sorcery',
      },
    );
    (game.state as any).battlefield = [];

    const emitted: Array<{ room?: string; event: string; payload: any }> = [];
    const io = createMockIo(emitted);
    const { socket, handlers } = createMockSocket(playerId, devotionGameId, emitted);

    registerInteractionHandlers(io as any, socket as any);
    registerResolutionHandlers(io as any, socket as any);

    await handlers['activateGraveyardAbility']({
      gameId: devotionGameId,
      cardId: 'increasing_devotion_1',
      abilityId: 'flashback',
    });

    game.resolveTopOfStack();

    const battlefield = (game.state as any).battlefield || [];
    const humanTokens = battlefield.filter((perm: any) => perm?.isToken === true && String(perm?.card?.type_line || '').includes('Human'));
    const zones = (game.state as any).zones?.[playerId];

    expect(humanTokens).toHaveLength(10);
    expect(humanTokens.every((perm: any) => Number(perm?.basePower || 0) === 1)).toBe(true);
    expect(humanTokens.every((perm: any) => Number(perm?.baseToughness || 0) === 1)).toBe(true);
    expect(humanTokens.every((perm: any) => {
      const colors = perm?.card?.colors || [];
      return colors.includes('W') || colors.includes('white');
    })).toBe(true);
    expect((zones?.exile || []).map((card: any) => card.id)).toContain('increasing_devotion_1');
  });

  it('replay resolveTopOfStack restores Increasing Devotion token-and-exile results', async () => {
    const replayGameId = `${gameId}_increasing_devotion_replay`;
    const { game, playerId } = await seedGame(
      replayGameId,
      'increasing_devotion_replay_1',
      'Create five 1/1 white Human creature tokens. If this spell was cast from a graveyard, create ten of those tokens instead.\nFlashback {7}{W}{W}',
      {
        manaPool: { white: 2, blue: 0, black: 0, red: 0, green: 0, colorless: 7 },
        name: 'Increasing Devotion',
        typeLine: 'Sorcery',
      },
    );
    (game.state as any).battlefield = [];

    game.applyEvent({
      type: 'activateGraveyardAbility',
      playerId,
      cardId: 'increasing_devotion_replay_1',
      abilityId: 'flashback',
      stackId: 'stack_increasing_devotion_replay_1',
      manaCost: '{7}{W}{W}',
    } as any);

    game.applyEvent({ type: 'resolveTopOfStack' } as any);

    const battlefield = (game.state as any).battlefield || [];
    const humanTokens = battlefield.filter((perm: any) => perm?.isToken === true && String(perm?.card?.type_line || '').includes('Human'));
    const zones = (game.state as any).zones?.[playerId];

    expect(humanTokens).toHaveLength(10);
    expect(humanTokens.every((perm: any) => Number(perm?.basePower || 0) === 1)).toBe(true);
    expect(humanTokens.every((perm: any) => Number(perm?.baseToughness || 0) === 1)).toBe(true);
    expect(humanTokens.every((perm: any) => {
      const colors = perm?.card?.colors || [];
      return colors.includes('W') || colors.includes('white');
    })).toBe(true);
    expect((zones?.exile || []).map((card: any) => card.id)).toContain('increasing_devotion_replay_1');
  });

  it('live flashback Army of the Damned creates thirteen tapped 2/2 black Zombie tokens and exiles itself on resolution', async () => {
    const armyGameId = `${gameId}_army_live`;
    const { game, playerId } = await seedGame(
      armyGameId,
      'army_of_the_damned_1',
      'Create thirteen tapped 2/2 black Zombie creature tokens.\nFlashback {7}{B}{B}{B}',
      {
        manaPool: { white: 0, blue: 0, black: 3, red: 0, green: 0, colorless: 7 },
      },
    );
    (game.state as any).zones[playerId].graveyard[0].name = 'Army of the Damned';
    (game.state as any).zones[playerId].graveyard[0].type_line = 'Sorcery';
    (game.state as any).battlefield = [];

    const emitted: Array<{ room?: string; event: string; payload: any }> = [];
    const io = createMockIo(emitted);
    const { socket, handlers } = createMockSocket(playerId, armyGameId, emitted);

    registerInteractionHandlers(io as any, socket as any);
    registerResolutionHandlers(io as any, socket as any);

    await handlers['activateGraveyardAbility']({
      gameId: armyGameId,
      cardId: 'army_of_the_damned_1',
      abilityId: 'flashback',
    });

    game.resolveTopOfStack();

    const battlefield = (game.state as any).battlefield || [];
    const zombieTokens = battlefield.filter((perm: any) => perm?.isToken === true && String(perm?.card?.type_line || '').includes('Zombie'));
    expect(zombieTokens).toHaveLength(13);
    expect(zombieTokens.every((perm: any) => perm?.tapped === true)).toBe(true);
    expect(zombieTokens.every((perm: any) => Number(perm?.basePower || 0) === 2)).toBe(true);
    expect(zombieTokens.every((perm: any) => Number(perm?.baseToughness || 0) === 2)).toBe(true);

    const zones = (game.state as any).zones?.[playerId];
    expect((zones?.exile || []).map((card: any) => card.id)).toContain('army_of_the_damned_1');
  });

  it('replay resolveTopOfStack restores Army of the Damned token-and-exile results', async () => {
    const replayGameId = `${gameId}_army_replay`;
    const { game, playerId } = await seedGame(
      replayGameId,
      'army_of_the_damned_replay_1',
      'Create thirteen tapped 2/2 black Zombie creature tokens.\nFlashback {7}{B}{B}{B}',
      {
        manaPool: { white: 0, blue: 0, black: 3, red: 0, green: 0, colorless: 7 },
      },
    );
    (game.state as any).zones[playerId].graveyard[0].name = 'Army of the Damned';
    (game.state as any).zones[playerId].graveyard[0].type_line = 'Sorcery';
    (game.state as any).battlefield = [];

    game.applyEvent({
      type: 'activateGraveyardAbility',
      playerId,
      cardId: 'army_of_the_damned_replay_1',
      abilityId: 'flashback',
      stackId: 'stack_army_of_the_damned_replay_1',
      manaCost: '{7}{B}{B}{B}',
    } as any);

    game.applyEvent({ type: 'resolveTopOfStack' } as any);

    const battlefield = (game.state as any).battlefield || [];
    const zombieTokens = battlefield.filter((perm: any) => perm?.isToken === true && String(perm?.card?.type_line || '').includes('Zombie'));
    expect(zombieTokens).toHaveLength(13);
    expect(zombieTokens.every((perm: any) => perm?.tapped === true)).toBe(true);
    expect(zombieTokens.every((perm: any) => Number(perm?.basePower || 0) === 2)).toBe(true);
    expect(zombieTokens.every((perm: any) => Number(perm?.baseToughness || 0) === 2)).toBe(true);

    const zones = (game.state as any).zones?.[playerId];
    expect((zones?.exile || []).map((card: any) => card.id)).toContain('army_of_the_damned_replay_1');
  });

  it('live flashback Otherworldly Gaze queues a surveil prompt and exiles itself on resolution', async () => {
    const gazeGameId = `${gameId}_otherworldly_gaze_live`;
    const { game, playerId } = await seedGame(
      gazeGameId,
      'otherworldly_gaze_1',
      'Surveil 3.\nFlashback {1}{U}',
      {
        manaPool: { white: 0, blue: 1, black: 0, red: 0, green: 0, colorless: 1 },
      },
    );
    (game.state as any).zones[playerId].graveyard[0].name = 'Otherworldly Gaze';
    (game.state as any).zones[playerId].graveyard[0].type_line = 'Instant';
    const libraryCards = [
      { id: 'otherworldly_gaze_top_1', name: 'Island', type_line: 'Basic Land - Island', oracle_text: '', zone: 'library' },
      { id: 'otherworldly_gaze_top_2', name: 'Opt', type_line: 'Instant', oracle_text: 'Scry 1, then draw a card.', zone: 'library' },
      { id: 'otherworldly_gaze_top_3', name: 'Consider', type_line: 'Instant', oracle_text: 'Surveil 1, then draw a card.', zone: 'library' },
    ];
    (game.state as any).zones[playerId].library = libraryCards.map((card) => ({ ...card }));
    (game.state as any).zones[playerId].libraryCount = libraryCards.length;
    (game as any).libraries.set(playerId, libraryCards.map((card) => ({ ...card })));

    const emitted: Array<{ room?: string; event: string; payload: any }> = [];
    const io = createMockIo(emitted);
    const { socket, handlers } = createMockSocket(playerId, gazeGameId, emitted);

    registerInteractionHandlers(io as any, socket as any);
    registerResolutionHandlers(io as any, socket as any);

    await handlers['activateGraveyardAbility']({
      gameId: gazeGameId,
      cardId: 'otherworldly_gaze_1',
      abilityId: 'flashback',
    });

    game.resolveTopOfStack();

    const surveilStep = ResolutionQueueManager
      .getStepsForPlayer(gazeGameId, playerId)
      .find((step: any) => step?.type === ResolutionStepType.SURVEIL) as any;
    expect(surveilStep).toBeDefined();
    expect(Number(surveilStep?.surveilCount || 0)).toBe(3);
    expect((surveilStep?.cards || []).map((card: any) => card.id)).toEqual([
      'otherworldly_gaze_top_1',
      'otherworldly_gaze_top_2',
      'otherworldly_gaze_top_3',
    ]);

    expectFlashbackCardExiledOrDeferredOnStack(game.state, playerId, 'otherworldly_gaze_1');
  });

  it('replay resolveTopOfStack restores Otherworldly Gaze surveil prompt state', async () => {
    const replayGameId = `${gameId}_otherworldly_gaze_replay`;
    const { game, playerId } = await seedGame(
      replayGameId,
      'otherworldly_gaze_replay_1',
      'Surveil 3.\nFlashback {1}{U}',
      {
        manaPool: { white: 0, blue: 1, black: 0, red: 0, green: 0, colorless: 1 },
      },
    );
    (game.state as any).zones[playerId].graveyard[0].name = 'Otherworldly Gaze';
    (game.state as any).zones[playerId].graveyard[0].type_line = 'Instant';
    const libraryCards = [
      { id: 'otherworldly_gaze_replay_top_1', name: 'Island', type_line: 'Basic Land - Island', oracle_text: '', zone: 'library' },
      { id: 'otherworldly_gaze_replay_top_2', name: 'Opt', type_line: 'Instant', oracle_text: 'Scry 1, then draw a card.', zone: 'library' },
      { id: 'otherworldly_gaze_replay_top_3', name: 'Consider', type_line: 'Instant', oracle_text: 'Surveil 1, then draw a card.', zone: 'library' },
    ];
    (game.state as any).zones[playerId].library = libraryCards.map((card) => ({ ...card }));
    (game.state as any).zones[playerId].libraryCount = libraryCards.length;
    (game as any).libraries.set(playerId, libraryCards.map((card) => ({ ...card })));

    game.applyEvent({
      type: 'activateGraveyardAbility',
      playerId,
      cardId: 'otherworldly_gaze_replay_1',
      abilityId: 'flashback',
      stackId: 'stack_otherworldly_gaze_replay_1',
      manaCost: '{1}{U}',
    } as any);

    game.applyEvent({ type: 'resolveTopOfStack' } as any);

    const surveilStep = ResolutionQueueManager
      .getStepsForPlayer(replayGameId, playerId)
      .find((step: any) => step?.type === ResolutionStepType.SURVEIL) as any;
    expect(surveilStep).toBeDefined();
    expect(Number(surveilStep?.surveilCount || 0)).toBe(3);
    expect((surveilStep?.cards || []).map((card: any) => card.id)).toEqual([
      'otherworldly_gaze_replay_top_1',
      'otherworldly_gaze_replay_top_2',
      'otherworldly_gaze_replay_top_3',
    ]);

    expectFlashbackCardExiledOrDeferredOnStack(game.state, playerId, 'otherworldly_gaze_replay_1');
  });

  it('live flashback Forbidden Alchemy queues a top-four selection, moves the chosen card to hand, and exiles itself', async () => {
    const alchemyGameId = `${gameId}_forbidden_alchemy_live`;
    const { game, playerId } = await seedGame(
      alchemyGameId,
      'forbidden_alchemy_1',
      'Look at the top four cards of your library. Put one of them into your hand and the rest into your graveyard.\nFlashback {6}{B}',
      {
        manaPool: { white: 0, blue: 0, black: 1, red: 0, green: 0, colorless: 6 },
        name: 'Forbidden Alchemy',
        typeLine: 'Instant',
      },
    );
    const libraryCards = [
      { id: 'forbidden_alchemy_top_1', name: 'Island', type_line: 'Basic Land - Island', oracle_text: '', zone: 'library' },
      { id: 'forbidden_alchemy_top_2', name: 'Go for the Throat', type_line: 'Instant', oracle_text: 'Destroy target nonartifact creature.', zone: 'library' },
      { id: 'forbidden_alchemy_top_3', name: 'Swamp', type_line: 'Basic Land - Swamp', oracle_text: '', zone: 'library' },
      { id: 'forbidden_alchemy_top_4', name: 'Think Twice', type_line: 'Instant', oracle_text: 'Draw a card.\nFlashback {2}{U}', zone: 'library' },
      { id: 'forbidden_alchemy_bottom_1', name: 'Ponder', type_line: 'Sorcery', oracle_text: 'Look at the top three cards of your library, then put them back in any order. You may shuffle. Draw a card.', zone: 'library' },
    ];
    (game.state as any).zones[playerId].library = libraryCards.map((card) => ({ ...card }));
    (game.state as any).zones[playerId].libraryCount = libraryCards.length;
    (game as any).libraries.set(playerId, libraryCards.map((card) => ({ ...card })));

    const emitted: Array<{ room?: string; event: string; payload: any }> = [];
    const io = createMockIo(emitted);
    const { socket, handlers } = createMockSocket(playerId, alchemyGameId, emitted);

    registerInteractionHandlers(io as any, socket as any);
    registerResolutionHandlers(io as any, socket as any);

    await handlers['activateGraveyardAbility']({
      gameId: alchemyGameId,
      cardId: 'forbidden_alchemy_1',
      abilityId: 'flashback',
    });

    game.resolveTopOfStack();

    const searchStep = ResolutionQueueManager
      .getStepsForPlayer(alchemyGameId, playerId)
      .find((step: any) => step?.type === ResolutionStepType.LIBRARY_SEARCH) as any;
    expect(searchStep).toBeDefined();
    expect(Number(searchStep?.minSelections || 0)).toBe(1);
    expect(Number(searchStep?.maxSelections || 0)).toBe(1);
    expect(String(searchStep?.destination || '')).toBe('hand');
    expect(String(searchStep?.remainderDestination || '')).toBe('graveyard');
    expect(Boolean(searchStep?.reveal)).toBe(false);
    expect((searchStep?.availableCards || []).map((card: any) => card.id)).toEqual([
      'forbidden_alchemy_top_1',
      'forbidden_alchemy_top_2',
      'forbidden_alchemy_top_3',
      'forbidden_alchemy_top_4',
    ]);

    await handlers['submitResolutionResponse']({
      gameId: alchemyGameId,
      stepId: String(searchStep.id),
      selections: ['forbidden_alchemy_top_2'],
    });

    const zones = (game.state as any).zones?.[playerId];
    expect((zones?.hand || []).map((card: any) => card.id)).toEqual(['forbidden_alchemy_top_2']);
    expect((zones?.graveyard || []).map((card: any) => card.id)).toEqual([
      'forbidden_alchemy_top_1',
      'forbidden_alchemy_top_3',
      'forbidden_alchemy_top_4',
    ]);
    expect(Number(zones?.libraryCount || 0)).toBe(1);
    expect((((game as any).libraries.get(playerId) || []) as any[]).map((card: any) => card.id)).toEqual(['forbidden_alchemy_bottom_1']);
    expect((zones?.exile || []).map((card: any) => card.id)).toContain('forbidden_alchemy_1');
  });

  it('replay resolveTopOfStack restores Forbidden Alchemy top-four selection prompt state', async () => {
    const replayGameId = `${gameId}_forbidden_alchemy_replay`;
    const { game, playerId } = await seedGame(
      replayGameId,
      'forbidden_alchemy_replay_1',
      'Look at the top four cards of your library. Put one of them into your hand and the rest into your graveyard.\nFlashback {6}{B}',
      {
        manaPool: { white: 0, blue: 0, black: 1, red: 0, green: 0, colorless: 6 },
        name: 'Forbidden Alchemy',
        typeLine: 'Instant',
      },
    );
    const libraryCards = [
      { id: 'forbidden_alchemy_replay_top_1', name: 'Island', type_line: 'Basic Land - Island', oracle_text: '', zone: 'library' },
      { id: 'forbidden_alchemy_replay_top_2', name: 'Go for the Throat', type_line: 'Instant', oracle_text: 'Destroy target nonartifact creature.', zone: 'library' },
      { id: 'forbidden_alchemy_replay_top_3', name: 'Swamp', type_line: 'Basic Land - Swamp', oracle_text: '', zone: 'library' },
      { id: 'forbidden_alchemy_replay_top_4', name: 'Think Twice', type_line: 'Instant', oracle_text: 'Draw a card.\nFlashback {2}{U}', zone: 'library' },
      { id: 'forbidden_alchemy_replay_bottom_1', name: 'Ponder', type_line: 'Sorcery', oracle_text: 'Look at the top three cards of your library, then put them back in any order. You may shuffle. Draw a card.', zone: 'library' },
    ];
    (game.state as any).zones[playerId].library = libraryCards.map((card) => ({ ...card }));
    (game.state as any).zones[playerId].libraryCount = libraryCards.length;
    (game as any).libraries.set(playerId, libraryCards.map((card) => ({ ...card })));

    game.applyEvent({
      type: 'activateGraveyardAbility',
      playerId,
      cardId: 'forbidden_alchemy_replay_1',
      abilityId: 'flashback',
      stackId: 'stack_forbidden_alchemy_replay_1',
      manaCost: '{6}{B}',
    } as any);

    game.applyEvent({ type: 'resolveTopOfStack' } as any);

    const searchStep = ResolutionQueueManager
      .getStepsForPlayer(replayGameId, playerId)
      .find((step: any) => step?.type === ResolutionStepType.LIBRARY_SEARCH) as any;
    expect(searchStep).toBeDefined();
    expect(Number(searchStep?.minSelections || 0)).toBe(1);
    expect(Number(searchStep?.maxSelections || 0)).toBe(1);
    expect(String(searchStep?.remainderDestination || '')).toBe('graveyard');
    expect((searchStep?.availableCards || []).map((card: any) => card.id)).toEqual([
      'forbidden_alchemy_replay_top_1',
      'forbidden_alchemy_replay_top_2',
      'forbidden_alchemy_replay_top_3',
      'forbidden_alchemy_replay_top_4',
    ]);

    expectFlashbackCardExiledOrDeferredOnStack(game.state, playerId, 'forbidden_alchemy_replay_1');
  });

  it('live flashback Memory Deluge uses the paid flashback cost for X, resolves a top-seven selection, and exiles itself', async () => {
    const delugeGameId = `${gameId}_memory_deluge_live`;
    const { game, playerId } = await seedGame(
      delugeGameId,
      'memory_deluge_1',
      'Look at the top X cards of your library, where X is the amount of mana spent to cast this spell. Put two of them into your hand and the rest on the bottom of your library in a random order.\nFlashback {5}{U}{U}',
      {
        manaPool: { white: 0, blue: 2, black: 0, red: 0, green: 0, colorless: 5 },
        name: 'Memory Deluge',
        typeLine: 'Instant',
      },
    );
    const libraryCards = [
      { id: 'memory_deluge_top_1', name: 'Island', type_line: 'Basic Land - Island', oracle_text: '', zone: 'library' },
      { id: 'memory_deluge_top_2', name: 'Impulse', type_line: 'Instant', oracle_text: 'Look at the top four cards of your library. Put one of them into your hand and the rest on the bottom of your library in any order.', zone: 'library' },
      { id: 'memory_deluge_top_3', name: 'Consider', type_line: 'Instant', oracle_text: 'Surveil 1, then draw a card.', zone: 'library' },
      { id: 'memory_deluge_top_4', name: 'Swamp', type_line: 'Basic Land - Swamp', oracle_text: '', zone: 'library' },
      { id: 'memory_deluge_top_5', name: 'Arcane Signet', type_line: 'Artifact', oracle_text: '{T}: Add one mana of any color in your commander\'s color identity.', zone: 'library' },
      { id: 'memory_deluge_top_6', name: 'Fact or Fiction', type_line: 'Instant', oracle_text: 'Reveal the top five cards of your library. An opponent separates those cards into two piles. Put one pile into your hand and the other into your graveyard.', zone: 'library' },
      { id: 'memory_deluge_top_7', name: 'Plains', type_line: 'Basic Land - Plains', oracle_text: '', zone: 'library' },
      { id: 'memory_deluge_bottom_1', name: 'Opt', type_line: 'Instant', oracle_text: 'Scry 1, then draw a card.', zone: 'library' },
    ];
    (game.state as any).zones[playerId].library = libraryCards.map((card) => ({ ...card }));
    (game.state as any).zones[playerId].libraryCount = libraryCards.length;
    (game as any).libraries.set(playerId, libraryCards.map((card) => ({ ...card })));

    const emitted: Array<{ room?: string; event: string; payload: any }> = [];
    const io = createMockIo(emitted);
    const { socket, handlers } = createMockSocket(playerId, delugeGameId, emitted);

    registerInteractionHandlers(io as any, socket as any);
    registerResolutionHandlers(io as any, socket as any);

    await handlers['activateGraveyardAbility']({
      gameId: delugeGameId,
      cardId: 'memory_deluge_1',
      abilityId: 'flashback',
    });

    game.resolveTopOfStack();

    const searchStep = ResolutionQueueManager
      .getStepsForPlayer(delugeGameId, playerId)
      .find((step: any) => step?.type === ResolutionStepType.LIBRARY_SEARCH) as any;
    expect(searchStep).toBeDefined();
    expect(Number(searchStep?.contextValue || 0)).toBe(7);
    expect(Number(searchStep?.minSelections || 0)).toBe(2);
    expect(Number(searchStep?.maxSelections || 0)).toBe(2);
    expect(String(searchStep?.remainderDestination || '')).toBe('bottom');
    expect(Boolean(searchStep?.remainderRandomOrder)).toBe(true);
    expect((searchStep?.availableCards || []).map((card: any) => card.id)).toEqual([
      'memory_deluge_top_1',
      'memory_deluge_top_2',
      'memory_deluge_top_3',
      'memory_deluge_top_4',
      'memory_deluge_top_5',
      'memory_deluge_top_6',
      'memory_deluge_top_7',
    ]);

    await handlers['submitResolutionResponse']({
      gameId: delugeGameId,
      stepId: String(searchStep.id),
      selections: ['memory_deluge_top_2', 'memory_deluge_top_6'],
    });

    const zones = (game.state as any).zones?.[playerId];
    expect((zones?.hand || []).map((card: any) => card.id).sort()).toEqual([
      'memory_deluge_top_2',
      'memory_deluge_top_6',
    ]);
    expect(Number(zones?.libraryCount || 0)).toBe(6);
    expect((((game as any).libraries.get(playerId) || []) as any[]).map((card: any) => card.id).sort()).toEqual([
      'memory_deluge_bottom_1',
      'memory_deluge_top_1',
      'memory_deluge_top_3',
      'memory_deluge_top_4',
      'memory_deluge_top_5',
      'memory_deluge_top_7',
    ]);
    expect((zones?.exile || []).map((card: any) => card.id)).toContain('memory_deluge_1');
  });

  it('replay resolveTopOfStack restores Memory Deluge top-seven selection prompt state from its flashback cost', async () => {
    const replayGameId = `${gameId}_memory_deluge_replay`;
    const { game, playerId } = await seedGame(
      replayGameId,
      'memory_deluge_replay_1',
      'Look at the top X cards of your library, where X is the amount of mana spent to cast this spell. Put two of them into your hand and the rest on the bottom of your library in a random order.\nFlashback {5}{U}{U}',
      {
        manaPool: { white: 0, blue: 2, black: 0, red: 0, green: 0, colorless: 5 },
        name: 'Memory Deluge',
        typeLine: 'Instant',
      },
    );
    const libraryCards = [
      { id: 'memory_deluge_replay_top_1', name: 'Island', type_line: 'Basic Land - Island', oracle_text: '', zone: 'library' },
      { id: 'memory_deluge_replay_top_2', name: 'Impulse', type_line: 'Instant', oracle_text: 'Look at the top four cards of your library. Put one of them into your hand and the rest on the bottom of your library in any order.', zone: 'library' },
      { id: 'memory_deluge_replay_top_3', name: 'Consider', type_line: 'Instant', oracle_text: 'Surveil 1, then draw a card.', zone: 'library' },
      { id: 'memory_deluge_replay_top_4', name: 'Swamp', type_line: 'Basic Land - Swamp', oracle_text: '', zone: 'library' },
      { id: 'memory_deluge_replay_top_5', name: 'Arcane Signet', type_line: 'Artifact', oracle_text: '{T}: Add one mana of any color in your commander\'s color identity.', zone: 'library' },
      { id: 'memory_deluge_replay_top_6', name: 'Fact or Fiction', type_line: 'Instant', oracle_text: 'Reveal the top five cards of your library. An opponent separates those cards into two piles. Put one pile into your hand and the other into your graveyard.', zone: 'library' },
      { id: 'memory_deluge_replay_top_7', name: 'Plains', type_line: 'Basic Land - Plains', oracle_text: '', zone: 'library' },
      { id: 'memory_deluge_replay_bottom_1', name: 'Opt', type_line: 'Instant', oracle_text: 'Scry 1, then draw a card.', zone: 'library' },
    ];
    (game.state as any).zones[playerId].library = libraryCards.map((card) => ({ ...card }));
    (game.state as any).zones[playerId].libraryCount = libraryCards.length;
    (game as any).libraries.set(playerId, libraryCards.map((card) => ({ ...card })));

    game.applyEvent({
      type: 'activateGraveyardAbility',
      playerId,
      cardId: 'memory_deluge_replay_1',
      abilityId: 'flashback',
      stackId: 'stack_memory_deluge_replay_1',
      manaCost: '{5}{U}{U}',
    } as any);

    game.applyEvent({ type: 'resolveTopOfStack' } as any);

    const searchStep = ResolutionQueueManager
      .getStepsForPlayer(replayGameId, playerId)
      .find((step: any) => step?.type === ResolutionStepType.LIBRARY_SEARCH) as any;
    expect(searchStep).toBeDefined();
    expect(Number(searchStep?.contextValue || 0)).toBe(7);
    expect(Number(searchStep?.minSelections || 0)).toBe(2);
    expect(Number(searchStep?.maxSelections || 0)).toBe(2);
    expect(String(searchStep?.remainderDestination || '')).toBe('bottom');
    expect(Boolean(searchStep?.remainderRandomOrder)).toBe(true);
    expect((searchStep?.availableCards || []).map((card: any) => card.id)).toEqual([
      'memory_deluge_replay_top_1',
      'memory_deluge_replay_top_2',
      'memory_deluge_replay_top_3',
      'memory_deluge_replay_top_4',
      'memory_deluge_replay_top_5',
      'memory_deluge_replay_top_6',
      'memory_deluge_replay_top_7',
    ]);

    expectFlashbackCardExiledOrDeferredOnStack(game.state, playerId, 'memory_deluge_replay_1');
  });

  it('live flashback Siphon Insight exiles a face-down card from target opponent\'s library and lets it be cast with off-color mana', async () => {
    const siphonGameId = `${gameId}_siphon_insight_live`;
    const { game, playerId } = await seedGame(
      siphonGameId,
      'siphon_insight_1',
      "Look at the top two cards of target opponent's library. Exile one of them face down and put the other on the bottom of that library. You may play the exiled card for as long as it remains exiled, and you may spend mana as though it were mana of any color to cast that spell.\nFlashback {1}{U}{B}",
      {
        manaPool: { white: 0, blue: 1, black: 2, red: 0, green: 0, colorless: 0 },
        name: 'Siphon Insight',
        typeLine: 'Instant',
      },
    );
    const opponentId = 'p2';
    (game.state as any).players = [
      { id: playerId, name: 'P1', spectator: false, life: 40 },
      { id: opponentId, name: 'P2', spectator: false, life: 40 },
    ];
    (game.state as any).life = { [playerId]: 40, [opponentId]: 40 };
    (game.state as any).phase = 'main';
    (game.state as any).step = 'MAIN1';
    (game.state as any).turnPlayer = playerId;
    (game.state as any).activePlayer = playerId;
    (game.state as any).priority = playerId;
    (game.state as any).zones[opponentId] = {
      hand: [],
      handCount: 0,
      library: [],
      libraryCount: 2,
      graveyard: [],
      graveyardCount: 0,
      exile: [],
      exileCount: 0,
    };
    const opponentLibrary = [
      {
        id: 'siphon_opponent_top_1',
        name: 'Consider',
        type_line: 'Instant',
        mana_cost: '{U}',
        oracle_text: 'Surveil 1, then draw a card.',
        zone: 'library',
      },
      {
        id: 'siphon_opponent_top_2',
        name: 'Mountain',
        type_line: 'Basic Land - Mountain',
        oracle_text: '',
        zone: 'library',
      },
    ];
    (game.state as any).zones[opponentId].library = opponentLibrary.map((card) => ({ ...card }));
    (game as any).libraries.set(opponentId, opponentLibrary.map((card) => ({ ...card })));

    const emitted: Array<{ room?: string; event: string; payload: any }> = [];
    const io = createMockIo(emitted);
    const { socket, handlers } = createMockSocket(playerId, siphonGameId, emitted);

    registerInteractionHandlers(io as any, socket as any);
    registerResolutionHandlers(io as any, socket as any);
    registerGameActions(io as any, socket as any);

    await handlers['activateGraveyardAbility']({
      gameId: siphonGameId,
      cardId: 'siphon_insight_1',
      abilityId: 'flashback',
    });

    const targetStep = ResolutionQueueManager
      .getStepsForPlayer(siphonGameId, playerId)
      .find((step: any) => (step as any)?.graveyardSpellCastTargetSelection === true) as any;
    expect(targetStep).toBeDefined();
    expect((targetStep.validTargets || []).map((target: any) => String(target.id || ''))).toContain(opponentId);

    await handlers['submitResolutionResponse']({
      gameId: siphonGameId,
      stepId: String(targetStep.id),
      selections: [opponentId],
    });

    game.resolveTopOfStack();

    const searchStep = ResolutionQueueManager
      .getStepsForPlayer(siphonGameId, playerId)
      .find((step: any) => step?.type === ResolutionStepType.LIBRARY_SEARCH) as any;
    expect(searchStep).toBeDefined();
    expect(String(searchStep?.searchOwnerId || '')).toBe(opponentId);
    expect(String(searchStep?.destination || '')).toBe('exile');
    expect(String(searchStep?.remainderDestination || '')).toBe('bottom');
    expect(Boolean(searchStep?.destinationFaceDown)).toBe(true);
    expect(Boolean(searchStep?.grantPlayableFromExileToController)).toBe(true);
    expect(String(searchStep?.grantPlayableFromExileControllerId || '')).toBe(playerId);
    expect(Boolean(searchStep?.grantPlayableFromExileSpendManaAsThoughAnyType)).toBe(true);
    expect((searchStep?.availableCards || []).map((card: any) => card.id)).toEqual([
      'siphon_opponent_top_1',
      'siphon_opponent_top_2',
    ]);

    await handlers['submitResolutionResponse']({
      gameId: siphonGameId,
      stepId: String(searchStep.id),
      selections: ['siphon_opponent_top_1'],
    });

    const opponentZones = (game.state as any).zones?.[opponentId];
    const exiledCard = (opponentZones?.exile || []).find((card: any) => String(card?.id || '') === 'siphon_opponent_top_1');
    expect(exiledCard).toBeDefined();
    expect(exiledCard?.faceDown).toBe(true);
    expect(exiledCard?.spendManaAsThoughAnyType).toBe(true);
    expect((game.state as any).playableFromExile?.[playerId]?.siphon_opponent_top_1).toBe(true);
    expect(Number(opponentZones?.libraryCount || 0)).toBe(1);
    expect((((game as any).libraries.get(opponentId) || []) as any[]).map((card: any) => card.id)).toEqual(['siphon_opponent_top_2']);

    (game.state as any).manaPool[playerId] = { white: 0, blue: 0, black: 1, red: 0, green: 0, colorless: 0 };
    (game.state as any).priority = playerId;

    const exileCandidate = getCastableSpellCandidates({ state: game.state, libraries: (game as any).libraries } as any, playerId as any, {
      mode: 'main',
      allowUnknownCostFallback: false,
    }).find((candidate: any) => String(candidate?.card?.id || '') === 'siphon_opponent_top_1');
    expect(exileCandidate).toEqual(expect.objectContaining({
      sourceZone: 'exile',
      castMethod: 'playable_from_exile',
      manaCost: '{U}',
    }));

    await handlers['requestCastSpell']({ gameId: siphonGameId, cardId: 'siphon_opponent_top_1', fromZone: 'exile' });

    const errors = emitted.filter((entry) => entry.event === 'error').map((entry) => entry.payload?.code);
    expect(errors).not.toContain('NO_PERMISSION');
    expect(errors).not.toContain('INSUFFICIENT_MANA');

    const paymentStep = ResolutionQueueManager.getQueue(siphonGameId).steps.find((step: any) =>
      step.type === ResolutionStepType.MANA_PAYMENT_CHOICE && step.cardId === 'siphon_opponent_top_1'
    ) as any;
    expect(paymentStep).toBeDefined();

    await handlers['submitResolutionResponse']({
      gameId: siphonGameId,
      stepId: String(paymentStep.id),
      selections: {
        payment: [
          { permanentId: '__pool__:black', mana: 'B', count: 1 },
        ],
      },
      cancelled: false,
    });

    const castStackItem = (((game.state as any).stack || []) as any[]).find((entry: any) =>
      String(entry?.card?.id || '') === 'siphon_opponent_top_1'
    );
    expect(castStackItem).toBeDefined();
    expect(String(castStackItem?.castSourceZone || castStackItem?.fromZone || '')).toBe('exile');

    const controllerZones = (game.state as any).zones?.[playerId];
    expect((controllerZones?.exile || []).map((card: any) => card.id)).toContain('siphon_insight_1');
  });

  it('replay resolveTopOfStack restores Siphon Insight target-opponent library search prompt state', async () => {
    const replayGameId = `${gameId}_siphon_insight_replay`;
    const { game, playerId } = await seedGame(
      replayGameId,
      'siphon_insight_replay_1',
      "Look at the top two cards of target opponent's library. Exile one of them face down and put the other on the bottom of that library. You may play the exiled card for as long as it remains exiled, and you may spend mana as though it were mana of any color to cast that spell.\nFlashback {1}{U}{B}",
      {
        manaPool: { white: 0, blue: 1, black: 1, red: 0, green: 0, colorless: 1 },
        name: 'Siphon Insight',
        typeLine: 'Instant',
      },
    );
    const opponentId = 'p2';
    (game.state as any).players = [
      { id: playerId, name: 'P1', spectator: false, life: 40 },
      { id: opponentId, name: 'P2', spectator: false, life: 40 },
    ];
    (game.state as any).life = { [playerId]: 40, [opponentId]: 40 };
    (game.state as any).zones[opponentId] = {
      hand: [],
      handCount: 0,
      library: [],
      libraryCount: 2,
      graveyard: [],
      graveyardCount: 0,
      exile: [],
      exileCount: 0,
    };
    const opponentLibrary = [
      {
        id: 'siphon_replay_top_1',
        name: 'Consider',
        type_line: 'Instant',
        mana_cost: '{U}',
        oracle_text: 'Surveil 1, then draw a card.',
        zone: 'library',
      },
      {
        id: 'siphon_replay_top_2',
        name: 'Mountain',
        type_line: 'Basic Land - Mountain',
        oracle_text: '',
        zone: 'library',
      },
    ];
    (game.state as any).zones[opponentId].library = opponentLibrary.map((card) => ({ ...card }));
    (game as any).libraries.set(opponentId, opponentLibrary.map((card) => ({ ...card })));

    game.applyEvent({
      type: 'activateGraveyardAbility',
      playerId,
      cardId: 'siphon_insight_replay_1',
      abilityId: 'flashback',
      stackId: 'stack_siphon_insight_replay_1',
      manaCost: '{1}{U}{B}',
      targets: [opponentId],
    } as any);

    game.applyEvent({ type: 'resolveTopOfStack' } as any);

    const searchStep = ResolutionQueueManager
      .getStepsForPlayer(replayGameId, playerId)
      .find((step: any) => step?.type === ResolutionStepType.LIBRARY_SEARCH) as any;
    expect(searchStep).toBeDefined();
    expect(String(searchStep?.searchOwnerId || '')).toBe(opponentId);
    expect(String(searchStep?.destination || '')).toBe('exile');
    expect(String(searchStep?.remainderDestination || '')).toBe('bottom');
    expect(Boolean(searchStep?.destinationFaceDown)).toBe(true);
    expect(Boolean(searchStep?.grantPlayableFromExileToController)).toBe(true);
    expect(String(searchStep?.grantPlayableFromExileControllerId || '')).toBe(playerId);
    expect(Boolean(searchStep?.grantPlayableFromExileSpendManaAsThoughAnyType)).toBe(true);
    expect((searchStep?.availableCards || []).map((card: any) => card.id)).toEqual([
      'siphon_replay_top_1',
      'siphon_replay_top_2',
    ]);

    expectFlashbackCardExiledOrDeferredOnStack(game.state, playerId, 'siphon_insight_replay_1');
  });

  it('live flashback Nibelheim Aflame damages each other creature and applies its graveyard rider', async () => {
    const nibelheimGameId = `${gameId}_nibelheim_aflame_live`;
    const { game, playerId } = await seedGame(
      nibelheimGameId,
      'nibelheim_aflame_1',
      'Choose target creature you control. It deals damage equal to its power to each other creature. If this spell was cast from a graveyard, discard your hand and draw four cards.\nFlashback {5}{R}{R}',
      {
        manaPool: { white: 0, blue: 0, black: 0, red: 2, green: 0, colorless: 5 },
        name: 'Nibelheim Aflame',
        typeLine: 'Sorcery',
        hand: [
          {
            id: 'nibelheim_hand_1',
            name: 'Spare Mountain',
            type_line: 'Basic Land - Mountain',
            oracle_text: '',
            zone: 'hand',
          },
          {
            id: 'nibelheim_hand_2',
            name: 'Spare Bolt',
            type_line: 'Instant',
            oracle_text: 'Lightning Bolt deals 3 damage to any target.',
            zone: 'hand',
          },
        ],
      },
    );
    const opponentId = 'p2';
    (game.state as any).players = [
      { id: playerId, name: 'P1', spectator: false, life: 40 },
      { id: opponentId, name: 'P2', spectator: false, life: 40 },
    ];
    (game.state as any).life = { [playerId]: 40, [opponentId]: 40 };
    (game.state as any).turnNumber = 7;
    (game.state as any).zones[opponentId] = {
      hand: [],
      handCount: 0,
      library: [],
      libraryCount: 0,
      graveyard: [],
      graveyardCount: 0,
      exile: [],
      exileCount: 0,
    };
    (game.state as any).battlefield = [
      {
        id: 'nibelheim_target_1',
        controller: playerId,
        owner: playerId,
        tapped: false,
        damageMarked: 0,
        card: {
          id: 'nibelheim_target_card_1',
          name: 'Ifrit',
          type_line: 'Creature - Elemental',
          oracle_text: '',
          power: '3',
          toughness: '3',
        },
      },
      {
        id: 'nibelheim_other_1',
        controller: playerId,
        owner: playerId,
        tapped: false,
        damageMarked: 0,
        card: {
          id: 'nibelheim_other_card_1',
          name: 'Allied Giant',
          type_line: 'Creature - Giant',
          oracle_text: '',
          power: '5',
          toughness: '5',
        },
      },
      {
        id: 'nibelheim_other_2',
        controller: opponentId,
        owner: opponentId,
        tapped: false,
        damageMarked: 0,
        card: {
          id: 'nibelheim_other_card_2',
          name: 'Enemy Beast',
          type_line: 'Creature - Beast',
          oracle_text: '',
          power: '4',
          toughness: '4',
        },
      },
    ];
    const libraryCards = [
      { id: 'nibelheim_draw_1', name: 'Mountain', type_line: 'Basic Land - Mountain', oracle_text: '', zone: 'library' },
      { id: 'nibelheim_draw_2', name: 'Shock', type_line: 'Instant', oracle_text: 'Shock deals 2 damage to any target.', zone: 'library' },
      { id: 'nibelheim_draw_3', name: 'Faithless Looting', type_line: 'Sorcery', oracle_text: 'Draw two cards, then discard two cards.\nFlashback {2}{R}', zone: 'library' },
      { id: 'nibelheim_draw_4', name: 'Tormenting Voice', type_line: 'Sorcery', oracle_text: 'As an additional cost to cast this spell, discard a card. Draw two cards.', zone: 'library' },
    ];
    (game.state as any).zones[playerId].library = libraryCards.map((card) => ({ ...card }));
    (game.state as any).zones[playerId].libraryCount = libraryCards.length;
    (game as any).libraries.set(playerId, libraryCards.map((card) => ({ ...card })));

    const emitted: Array<{ room?: string; event: string; payload: any }> = [];
    const io = createMockIo(emitted);
    const { socket, handlers } = createMockSocket(playerId, nibelheimGameId, emitted);

    registerInteractionHandlers(io as any, socket as any);

    await handlers['activateGraveyardAbility']({
      gameId: nibelheimGameId,
      cardId: 'nibelheim_aflame_1',
      abilityId: 'flashback',
      targets: ['nibelheim_target_1'],
    });

    game.resolveTopOfStack();

    const battlefield = ((game.state as any).battlefield || []) as any[];
    const targetCreature = battlefield.find((entry: any) => entry.id === 'nibelheim_target_1');
    const alliedCreature = battlefield.find((entry: any) => entry.id === 'nibelheim_other_1');
    const opposingCreature = battlefield.find((entry: any) => entry.id === 'nibelheim_other_2');
    const zones = (game.state as any).zones?.[playerId];

    expect(Number(targetCreature?.damageMarked || 0)).toBe(0);
    expect(Number(alliedCreature?.damageMarked || 0)).toBe(3);
    expect(Number(opposingCreature?.damageMarked || 0)).toBe(3);
    expect((zones?.hand || []).map((card: any) => card.id)).toEqual([
      'nibelheim_draw_1',
      'nibelheim_draw_2',
      'nibelheim_draw_3',
      'nibelheim_draw_4',
    ]);
    const discardedCards = (zones?.graveyard || []).filter((card: any) => String(card?.id || '').startsWith('nibelheim_hand_'));
    expect(discardedCards.map((card: any) => card.id).sort()).toEqual(['nibelheim_hand_1', 'nibelheim_hand_2']);
    expect(discardedCards.every((card: any) => String(card?.discardedByPlayerId || '') === playerId)).toBe(true);
    expect(discardedCards.every((card: any) => Number(card?.discardedOnTurn || 0) === 7)).toBe(true);
    expect(Number(zones?.libraryCount || 0)).toBe(0);
    expect((zones?.exile || []).map((card: any) => card.id)).toContain('nibelheim_aflame_1');
  });

  it('replay resolveTopOfStack restores Nibelheim Aflame damage and graveyard rider results', async () => {
    const replayGameId = `${gameId}_nibelheim_aflame_replay`;
    const { game, playerId } = await seedGame(
      replayGameId,
      'nibelheim_aflame_replay_1',
      'Choose target creature you control. It deals damage equal to its power to each other creature. If this spell was cast from a graveyard, discard your hand and draw four cards.\nFlashback {5}{R}{R}',
      {
        manaPool: { white: 0, blue: 0, black: 0, red: 2, green: 0, colorless: 5 },
        name: 'Nibelheim Aflame',
        typeLine: 'Sorcery',
        hand: [
          {
            id: 'nibelheim_replay_hand_1',
            name: 'Spare Mountain',
            type_line: 'Basic Land - Mountain',
            oracle_text: '',
            zone: 'hand',
          },
          {
            id: 'nibelheim_replay_hand_2',
            name: 'Spare Bolt',
            type_line: 'Instant',
            oracle_text: 'Lightning Bolt deals 3 damage to any target.',
            zone: 'hand',
          },
        ],
      },
    );
    const opponentId = 'p2';
    (game.state as any).players = [
      { id: playerId, name: 'P1', spectator: false, life: 40 },
      { id: opponentId, name: 'P2', spectator: false, life: 40 },
    ];
    (game.state as any).life = { [playerId]: 40, [opponentId]: 40 };
    (game.state as any).turnNumber = 9;
    (game.state as any).zones[opponentId] = {
      hand: [],
      handCount: 0,
      library: [],
      libraryCount: 0,
      graveyard: [],
      graveyardCount: 0,
      exile: [],
      exileCount: 0,
    };
    (game.state as any).battlefield = [
      {
        id: 'nibelheim_replay_target_1',
        controller: playerId,
        owner: playerId,
        tapped: false,
        damageMarked: 0,
        card: {
          id: 'nibelheim_replay_target_card_1',
          name: 'Ifrit',
          type_line: 'Creature - Elemental',
          oracle_text: '',
          power: '3',
          toughness: '3',
        },
      },
      {
        id: 'nibelheim_replay_other_1',
        controller: playerId,
        owner: playerId,
        tapped: false,
        damageMarked: 0,
        card: {
          id: 'nibelheim_replay_other_card_1',
          name: 'Allied Giant',
          type_line: 'Creature - Giant',
          oracle_text: '',
          power: '5',
          toughness: '5',
        },
      },
      {
        id: 'nibelheim_replay_other_2',
        controller: opponentId,
        owner: opponentId,
        tapped: false,
        damageMarked: 0,
        card: {
          id: 'nibelheim_replay_other_card_2',
          name: 'Enemy Beast',
          type_line: 'Creature - Beast',
          oracle_text: '',
          power: '4',
          toughness: '4',
        },
      },
    ];
    const libraryCards = [
      { id: 'nibelheim_replay_draw_1', name: 'Mountain', type_line: 'Basic Land - Mountain', oracle_text: '', zone: 'library' },
      { id: 'nibelheim_replay_draw_2', name: 'Shock', type_line: 'Instant', oracle_text: 'Shock deals 2 damage to any target.', zone: 'library' },
      { id: 'nibelheim_replay_draw_3', name: 'Faithless Looting', type_line: 'Sorcery', oracle_text: 'Draw two cards, then discard two cards.\nFlashback {2}{R}', zone: 'library' },
      { id: 'nibelheim_replay_draw_4', name: 'Tormenting Voice', type_line: 'Sorcery', oracle_text: 'As an additional cost to cast this spell, discard a card. Draw two cards.', zone: 'library' },
    ];
    (game.state as any).zones[playerId].library = libraryCards.map((card) => ({ ...card }));
    (game.state as any).zones[playerId].libraryCount = libraryCards.length;
    (game as any).libraries.set(playerId, libraryCards.map((card) => ({ ...card })));

    game.applyEvent({
      type: 'activateGraveyardAbility',
      playerId,
      cardId: 'nibelheim_aflame_replay_1',
      abilityId: 'flashback',
      stackId: 'stack_nibelheim_aflame_replay_1',
      manaCost: '{5}{R}{R}',
      targets: ['nibelheim_replay_target_1'],
    } as any);

    game.applyEvent({ type: 'resolveTopOfStack' } as any);

    const battlefield = ((game.state as any).battlefield || []) as any[];
    const targetCreature = battlefield.find((entry: any) => entry.id === 'nibelheim_replay_target_1');
    const alliedCreature = battlefield.find((entry: any) => entry.id === 'nibelheim_replay_other_1');
    const opposingCreature = battlefield.find((entry: any) => entry.id === 'nibelheim_replay_other_2');
    const zones = (game.state as any).zones?.[playerId];

    expect(Number(targetCreature?.damageMarked || 0)).toBe(0);
    expect(Number(alliedCreature?.damageMarked || 0)).toBe(3);
    expect(Number(opposingCreature?.damageMarked || 0)).toBe(3);
    expect((zones?.hand || []).map((card: any) => card.id)).toEqual([
      'nibelheim_replay_draw_1',
      'nibelheim_replay_draw_2',
      'nibelheim_replay_draw_3',
      'nibelheim_replay_draw_4',
    ]);
    const discardedCards = (zones?.graveyard || []).filter((card: any) => String(card?.id || '').startsWith('nibelheim_replay_hand_'));
    expect(discardedCards.map((card: any) => card.id).sort()).toEqual(['nibelheim_replay_hand_1', 'nibelheim_replay_hand_2']);
    expect(discardedCards.every((card: any) => String(card?.discardedByPlayerId || '') === playerId)).toBe(true);
    expect(discardedCards.every((card: any) => Number(card?.discardedOnTurn || 0) === 9)).toBe(true);
    expect(Number(zones?.libraryCount || 0)).toBe(0);
    expect((zones?.exile || []).map((card: any) => card.id)).toContain('nibelheim_aflame_replay_1');
  });

  it('live flashback Rite of Harmony draws for a creature ETB this turn and expires at cleanup', async () => {
    const riteGameId = `${gameId}_rite_of_harmony_live`;
    const { game, playerId } = await seedGame(
      riteGameId,
      'rite_of_harmony_1',
      'Whenever a creature or enchantment you control enters this turn, draw a card.\nFlashback {2}{G}{W}',
      {
        manaPool: { white: 1, blue: 0, black: 0, red: 0, green: 1, colorless: 2 },
        name: 'Rite of Harmony',
        typeLine: 'Instant',
      },
    );

    (game.state as any).turnNumber = 11;
    (game.state as any).phase = 'main';
    (game.state as any).step = 'MAIN1';
    (game.state as any).turnPlayer = playerId;
    (game.state as any).activePlayer = playerId;
    (game.state as any).priority = playerId;

    const libraryCards = [
      { id: 'rite_draw_1', name: 'Plains', type_line: 'Basic Land - Plains', oracle_text: '', zone: 'library' },
      { id: 'rite_draw_2', name: 'Forest', type_line: 'Basic Land - Forest', oracle_text: '', zone: 'library' },
    ];
    (game.state as any).zones[playerId].library = libraryCards.map((card) => ({ ...card }));
    (game.state as any).zones[playerId].libraryCount = libraryCards.length;
    (game as any).libraries.set(playerId, libraryCards.map((card) => ({ ...card })));

    const emitted: Array<{ room?: string; event: string; payload: any }> = [];
    const io = createMockIo(emitted);
    const { socket, handlers } = createMockSocket(playerId, riteGameId, emitted);

    registerInteractionHandlers(io as any, socket as any);

    await handlers['activateGraveyardAbility']({
      gameId: riteGameId,
      cardId: 'rite_of_harmony_1',
      abilityId: 'flashback',
    });

    game.resolveTopOfStack();

    expect((((game.state as any).zones?.[playerId]?.hand || []) as any[]).map((card: any) => card.id)).toEqual([]);

    expect(Array.isArray((game.state as any).temporaryEtbTriggers)).toBe(true);
    expect((game.state as any).temporaryEtbTriggers).toEqual(expect.arrayContaining([
      expect.objectContaining({
        controller: playerId,
        sourceName: 'Rite of Harmony',
        description: 'draw a card',
        watchTypes: ['creature', 'enchantment'],
      }),
    ]));

    const enteringCreature = {
      id: 'rite_creature_1',
      controller: playerId,
      owner: playerId,
      tapped: false,
      damageMarked: 0,
      card: {
        id: 'rite_creature_card_1',
        name: 'Harmony Bear',
        type_line: 'Creature - Bear',
        oracle_text: '',
        power: '2',
        toughness: '2',
      },
    };
    (game.state as any).battlefield = [...(((game.state as any).battlefield || []) as any[]), enteringCreature];

    triggerETBEffectsForPermanent(game as any, enteringCreature, playerId as any);

    const triggerStack = ((game.state as any).stack || []) as any[];
    expect(triggerStack).toEqual(expect.arrayContaining([
      expect.objectContaining({
        type: 'triggered_ability',
        sourceName: 'Rite of Harmony',
        description: 'draw a card',
      }),
    ]));

    game.resolveTopOfStack();

    const zones = (game.state as any).zones?.[playerId];
    expect((zones?.hand || []).map((card: any) => card.id)).toEqual(['rite_draw_1']);
    expect(Number(zones?.libraryCount || 0)).toBe(1);
    expect((zones?.exile || []).map((card: any) => card.id)).toContain('rite_of_harmony_1');

    (game.state as any).phase = 'ending';
    (game.state as any).step = 'CLEANUP';
    (game.state as any).stack = [];
    nextStep(game as any);

    expect(Array.isArray((game.state as any).temporaryEtbTriggers)).toBe(false);

    const laterCreature = {
      id: 'rite_creature_2',
      controller: playerId,
      owner: playerId,
      tapped: false,
      damageMarked: 0,
      card: {
        id: 'rite_creature_card_2',
        name: 'Afterglow Cub',
        type_line: 'Creature - Cat',
        oracle_text: '',
        power: '1',
        toughness: '1',
      },
    };
    (game.state as any).battlefield = [...(((game.state as any).battlefield || []) as any[]), laterCreature];

    triggerETBEffectsForPermanent(game as any, laterCreature, playerId as any);

    expect((((game.state as any).stack || []) as any[]).some((entry: any) => String(entry?.sourceName || '') === 'Rite of Harmony')).toBe(false);
  });

  it('replay resolveTopOfStack restores Rite of Harmony draw window for an enchantment ETB', async () => {
    const liveGameId = `${gameId}_rite_of_harmony_replay_live`;
    const replayGameId = `${gameId}_rite_of_harmony_replay`;
    const oracleText = 'Whenever a creature or enchantment you control enters this turn, draw a card.\nFlashback {2}{G}{W}';
    const seedRiteGame = async (targetGameId: string, cardId: string) => {
      const seeded = await seedGame(targetGameId, cardId, oracleText, {
        manaPool: { white: 1, blue: 0, black: 0, red: 0, green: 1, colorless: 2 },
        name: 'Rite of Harmony',
        typeLine: 'Instant',
      });
      (seeded.game.state as any).turnNumber = 13;
      (seeded.game.state as any).phase = 'main';
      (seeded.game.state as any).step = 'MAIN1';
      (seeded.game.state as any).turnPlayer = seeded.playerId;
      (seeded.game.state as any).activePlayer = seeded.playerId;
      (seeded.game.state as any).priority = seeded.playerId;
      const libraryCards = [
        { id: `${targetGameId}_draw_1`, name: 'Temple Garden', type_line: 'Land - Forest Plains', oracle_text: '', zone: 'library' },
      ];
      (seeded.game.state as any).zones[seeded.playerId].library = libraryCards.map((card) => ({ ...card }));
      (seeded.game.state as any).zones[seeded.playerId].libraryCount = libraryCards.length;
      (seeded.game as any).libraries.set(seeded.playerId, libraryCards.map((card) => ({ ...card })));
      return seeded;
    };

    const live = await seedRiteGame(liveGameId, 'rite_of_harmony_replay_1');
    const activatePayload = {
      playerId: live.playerId,
      cardId: 'rite_of_harmony_replay_1',
      abilityId: 'flashback',
      stackId: 'stack_rite_of_harmony_replay_1',
      manaCost: '{2}{G}{W}',
    };
    live.game.applyEvent({
      type: 'activateGraveyardAbility',
      ...activatePayload,
    } as any);
    live.game.resolveTopOfStack();

    const { game, playerId } = await seedRiteGame(replayGameId, 'rite_of_harmony_replay_1');
    game.applyEvent({ type: 'activateGraveyardAbility', ...activatePayload, playerId } as any);
    replayLiveOracleIrMutationsBeforeResolve(game, liveGameId);
    game.applyEvent({ type: 'resolveTopOfStack' } as any);

    expect((((game.state as any).zones?.[playerId]?.hand || []) as any[]).map((card: any) => card.id)).toEqual([]);

    expect(Array.isArray((game.state as any).temporaryEtbTriggers)).toBe(true);
    expect((game.state as any).temporaryEtbTriggers).toEqual(expect.arrayContaining([
      expect.objectContaining({
        controller: playerId,
        sourceName: 'Rite of Harmony',
        watchTypes: ['creature', 'enchantment'],
      }),
    ]));

    const enteringEnchantment = {
      id: 'rite_enchantment_1',
      controller: playerId,
      owner: playerId,
      tapped: false,
      damageMarked: 0,
      card: {
        id: 'rite_enchantment_card_1',
        name: 'Harmony Sigil',
        type_line: 'Enchantment',
        oracle_text: '',
      },
    };
    (game.state as any).battlefield = [...(((game.state as any).battlefield || []) as any[]), enteringEnchantment];

    triggerETBEffectsForPermanent(game as any, enteringEnchantment, playerId as any);

    const triggerStack = ((game.state as any).stack || []) as any[];
    expect(triggerStack).toEqual(expect.arrayContaining([
      expect.objectContaining({
        type: 'triggered_ability',
        sourceName: 'Rite of Harmony',
        description: 'draw a card',
      }),
    ]));

    game.resolveTopOfStack();

    const zones = (game.state as any).zones?.[playerId];
    expect((zones?.hand || []).map((card: any) => card.id)).toEqual([`${replayGameId}_draw_1`]);
    expect(Number(zones?.libraryCount || 0)).toBe(0);
    expect((zones?.exile || []).map((card: any) => card.id)).toContain('rite_of_harmony_replay_1');
  });

  it('live flashback Divine Reckoning lets each player choose a creature and destroys the rest', async () => {
    const divineGameId = `${gameId}_divine_reckoning_live`;
    const { game, playerId } = await seedGame(
      divineGameId,
      'divine_reckoning_1',
      'Each player chooses a creature they control. Destroy the rest.\nFlashback {5}{W}{W}',
      {
        manaPool: { white: 2, blue: 0, black: 0, red: 0, green: 0, colorless: 5 },
        name: 'Divine Reckoning',
        typeLine: 'Sorcery',
      },
    );
    const opponentId = 'p2';
    (game.state as any).players = [
      { id: playerId, name: 'P1', spectator: false, life: 40 },
      { id: opponentId, name: 'P2', spectator: false, life: 40 },
    ];
    (game.state as any).life = { [playerId]: 40, [opponentId]: 40 };
    (game.state as any).turnPlayer = playerId;
    (game.state as any).activePlayer = playerId;
    (game.state as any).zones[opponentId] = {
      hand: [],
      handCount: 0,
      library: [],
      libraryCount: 0,
      graveyard: [],
      graveyardCount: 0,
      exile: [],
      exileCount: 0,
    };
    (game.state as any).battlefield = [
      {
        id: 'divine_p1_keep',
        controller: playerId,
        owner: playerId,
        tapped: false,
        counters: {},
        card: {
          id: 'divine_p1_keep_card',
          name: 'Faithful Knight',
          type_line: 'Creature - Human Knight',
          oracle_text: '',
          power: '2',
          toughness: '2',
        },
      },
      {
        id: 'divine_p1_destroy',
        controller: playerId,
        owner: playerId,
        tapped: false,
        counters: {},
        card: {
          id: 'divine_p1_destroy_card',
          name: 'Devout Soldier',
          type_line: 'Creature - Human Soldier',
          oracle_text: '',
          power: '1',
          toughness: '1',
        },
      },
      {
        id: 'divine_p2_keep',
        controller: opponentId,
        owner: opponentId,
        tapped: false,
        counters: {},
        card: {
          id: 'divine_p2_keep_card',
          name: 'Watchful Griffin',
          type_line: 'Creature - Griffin',
          oracle_text: '',
          power: '2',
          toughness: '3',
        },
      },
      {
        id: 'divine_p2_destroy',
        controller: opponentId,
        owner: opponentId,
        tapped: false,
        counters: {},
        card: {
          id: 'divine_p2_destroy_card',
          name: 'Silent Monk',
          type_line: 'Creature - Monk',
          oracle_text: '',
          power: '1',
          toughness: '2',
        },
      },
      {
        id: 'divine_artifact_1',
        controller: playerId,
        owner: playerId,
        tapped: false,
        card: {
          id: 'divine_artifact_card_1',
          name: 'Marble Diamond',
          type_line: 'Artifact',
          oracle_text: '{T}: Add {W}.',
        },
      },
    ];

    const emitted: Array<{ room?: string; event: string; payload: any }> = [];
    const io = createMockIo(emitted);
    const { socket: controllerSocket, handlers: controllerHandlers } = createMockSocket(playerId, divineGameId, emitted);
    const { socket: opponentSocket, handlers: opponentHandlers } = createMockSocket(opponentId, divineGameId, emitted);

    registerInteractionHandlers(io as any, controllerSocket as any);
    registerResolutionHandlers(io as any, controllerSocket as any);
    registerResolutionHandlers(io as any, opponentSocket as any);

    await controllerHandlers['activateGraveyardAbility']({
      gameId: divineGameId,
      cardId: 'divine_reckoning_1',
      abilityId: 'flashback',
    });

    game.resolveTopOfStack();

    const queuedChoiceSteps = ResolutionQueueManager.getQueue(divineGameId).steps
      .filter((step: any) => step?.divineReckoningChoice === true) as any[];
    expect(queuedChoiceSteps.map((step: any) => String(step.playerId))).toEqual([playerId, opponentId]);

    const controllerChoiceStep = ResolutionQueueManager
      .getStepsForPlayer(divineGameId, playerId)
      .find((step: any) => step?.divineReckoningChoice === true) as any;
    const opponentChoiceStep = ResolutionQueueManager
      .getStepsForPlayer(divineGameId, opponentId)
      .find((step: any) => step?.divineReckoningChoice === true) as any;

    expect(controllerChoiceStep).toBeDefined();
    expect(opponentChoiceStep).toBeDefined();
    expect((controllerChoiceStep.validTargets || []).map((target: any) => target.id).sort()).toEqual(['divine_p1_destroy', 'divine_p1_keep']);
    expect((opponentChoiceStep.validTargets || []).map((target: any) => target.id).sort()).toEqual(['divine_p2_destroy', 'divine_p2_keep']);
    expect(controllerChoiceStep.divineReckoningExpectedPlayerIds).toEqual([playerId, opponentId]);
    expect(opponentChoiceStep.divineReckoningExpectedPlayerIds).toEqual([playerId, opponentId]);

    await controllerHandlers['submitResolutionResponse']({
      gameId: divineGameId,
      stepId: String(controllerChoiceStep.id),
      selections: ['divine_p1_keep'],
    });

    expect((((game.state as any).battlefield || []) as any[]).map((permanent: any) => permanent.id).sort()).toEqual([
      'divine_artifact_1',
      'divine_p1_destroy',
      'divine_p1_keep',
      'divine_p2_destroy',
      'divine_p2_keep',
    ]);

    await opponentHandlers['submitResolutionResponse']({
      gameId: divineGameId,
      stepId: String(opponentChoiceStep.id),
      selections: ['divine_p2_keep'],
    });

    const remainingPermanentIds = (((game.state as any).battlefield || []) as any[])
      .map((permanent: any) => permanent.id)
      .sort();
    expect(remainingPermanentIds).toEqual(['divine_artifact_1', 'divine_p1_keep', 'divine_p2_keep']);
    expect((game.state as any).divineReckoningChoiceBatches).toBeUndefined();
    expect(ResolutionQueueManager.getQueue(divineGameId).steps.some((step: any) => step?.divineReckoningChoice === true)).toBe(false);
    expect(((game.state as any).zones?.[playerId]?.exile || []).map((card: any) => card.id)).toContain('divine_reckoning_1');

    const persistedEvents = getEvents(divineGameId);
    expect(persistedEvents.filter((event: any) => event.type === 'divineReckoningChoiceResolve')).toHaveLength(2);
    expect(persistedEvents.some((event: any) => event.type === 'divineReckoningBatchResolve')).toBe(true);
  });

  it('replay Divine Reckoning choice and batch events restore the final battlefield', async () => {
    const replayGameId = `${gameId}_divine_reckoning_replay`;
    const { game, playerId } = await seedGame(
      replayGameId,
      'divine_reckoning_replay_1',
      'Each player chooses a creature they control. Destroy the rest.\nFlashback {5}{W}{W}',
      {
        manaPool: { white: 2, blue: 0, black: 0, red: 0, green: 0, colorless: 5 },
        name: 'Divine Reckoning',
        typeLine: 'Sorcery',
      },
    );
    const opponentId = 'p2';
    (game.state as any).players = [
      { id: playerId, name: 'P1', spectator: false, life: 40 },
      { id: opponentId, name: 'P2', spectator: false, life: 40 },
    ];
    (game.state as any).life = { [playerId]: 40, [opponentId]: 40 };
    (game.state as any).turnPlayer = playerId;
    (game.state as any).activePlayer = playerId;
    (game.state as any).zones[opponentId] = {
      hand: [],
      handCount: 0,
      library: [],
      libraryCount: 0,
      graveyard: [],
      graveyardCount: 0,
      exile: [],
      exileCount: 0,
    };
    (game.state as any).battlefield = [
      {
        id: 'divine_replay_p1_keep',
        controller: playerId,
        owner: playerId,
        tapped: false,
        counters: {},
        card: {
          id: 'divine_replay_p1_keep_card',
          name: 'Vigilant Knight',
          type_line: 'Creature - Human Knight',
          oracle_text: '',
          power: '2',
          toughness: '2',
        },
      },
      {
        id: 'divine_replay_p1_destroy',
        controller: playerId,
        owner: playerId,
        tapped: false,
        counters: {},
        card: {
          id: 'divine_replay_p1_destroy_card',
          name: 'Militia Guard',
          type_line: 'Creature - Human Soldier',
          oracle_text: '',
          power: '1',
          toughness: '1',
        },
      },
      {
        id: 'divine_replay_p2_keep',
        controller: opponentId,
        owner: opponentId,
        tapped: false,
        counters: {},
        card: {
          id: 'divine_replay_p2_keep_card',
          name: 'Aerial Defender',
          type_line: 'Creature - Bird Soldier',
          oracle_text: '',
          power: '2',
          toughness: '3',
        },
      },
      {
        id: 'divine_replay_p2_destroy',
        controller: opponentId,
        owner: opponentId,
        tapped: false,
        counters: {},
        card: {
          id: 'divine_replay_p2_destroy_card',
          name: 'Cloister Monk',
          type_line: 'Creature - Monk',
          oracle_text: '',
          power: '1',
          toughness: '2',
        },
      },
      {
        id: 'divine_replay_artifact_1',
        controller: playerId,
        owner: playerId,
        tapped: false,
        card: {
          id: 'divine_replay_artifact_card_1',
          name: 'Pearl Medallion',
          type_line: 'Artifact',
          oracle_text: 'White spells you cast cost {1} less to cast.',
        },
      },
    ];

    game.applyEvent({
      type: 'activateGraveyardAbility',
      playerId,
      cardId: 'divine_reckoning_replay_1',
      abilityId: 'flashback',
      stackId: 'stack_divine_reckoning_replay_1',
      manaCost: '{5}{W}{W}',
    } as any);

    game.applyEvent({ type: 'resolveTopOfStack' } as any);

    const controllerChoiceStep = ResolutionQueueManager
      .getStepsForPlayer(replayGameId, playerId)
      .find((step: any) => step?.divineReckoningChoice === true) as any;
    const opponentChoiceStep = ResolutionQueueManager
      .getStepsForPlayer(replayGameId, opponentId)
      .find((step: any) => step?.divineReckoningChoice === true) as any;
    expect(controllerChoiceStep).toBeDefined();
    expect(opponentChoiceStep).toBeDefined();

    const batchId = String(controllerChoiceStep.divineReckoningBatchId || '');
    expect(batchId).toContain('divine_reckoning');

    game.applyEvent({
      type: 'divineReckoningChoiceResolve',
      playerId,
      batchId,
      resolvedStepId: String(controllerChoiceStep.id),
      sourceId: String(controllerChoiceStep.sourceId || ''),
      sourceName: 'Divine Reckoning',
      selectedPermanentId: 'divine_replay_p1_keep',
      expectedPlayerIds: [playerId, opponentId],
    } as any);
    game.applyEvent({
      type: 'divineReckoningChoiceResolve',
      playerId: opponentId,
      batchId,
      resolvedStepId: String(opponentChoiceStep.id),
      sourceId: String(opponentChoiceStep.sourceId || ''),
      sourceName: 'Divine Reckoning',
      selectedPermanentId: 'divine_replay_p2_keep',
      expectedPlayerIds: [playerId, opponentId],
    } as any);

    expect((game.state as any).divineReckoningChoiceBatches?.[batchId]?.choices).toEqual({
      [playerId]: 'divine_replay_p1_keep',
      [opponentId]: 'divine_replay_p2_keep',
    });
    expect(ResolutionQueueManager.getQueue(replayGameId).steps.some((step: any) => step?.divineReckoningChoice === true)).toBe(false);

    game.applyEvent({
      type: 'divineReckoningBatchResolve',
      batchId,
      sourceId: String(controllerChoiceStep.sourceId || ''),
      sourceName: 'Divine Reckoning',
      survivorIds: ['divine_replay_p1_keep', 'divine_replay_p2_keep'],
      destroyedIds: ['divine_replay_p1_destroy', 'divine_replay_p2_destroy'],
    } as any);

    const remainingPermanentIds = (((game.state as any).battlefield || []) as any[])
      .map((permanent: any) => permanent.id)
      .sort();
    expect(remainingPermanentIds).toEqual(['divine_replay_artifact_1', 'divine_replay_p1_keep', 'divine_replay_p2_keep']);
    expect((game.state as any).divineReckoningChoiceBatches).toBeUndefined();
    expect(((game.state as any).zones?.[playerId]?.exile || []).map((card: any) => card.id)).toContain('divine_reckoning_replay_1');
  });

  it('live flashback Prisoner\'s Dilemma keeps choices hidden until all opponents choose and resolves mixed damage', async () => {
    const prisonersGameId = `${gameId}_prisoners_dilemma_live`;
    const { game, playerId } = await seedGame(
      prisonersGameId,
      'prisoners_dilemma_1',
      "Each opponent secretly chooses silence or snitch, then the choices are revealed. If each opponent chose silence, Prisoner's Dilemma deals 4 damage to each of them. If each opponent chose snitch, Prisoner's Dilemma deals 8 damage to each of them. Otherwise, Prisoner's Dilemma deals 12 damage to each opponent who chose silence.\nFlashback {5}{R}{R}",
      {
        manaPool: { white: 0, blue: 0, black: 0, red: 2, green: 0, colorless: 5 },
        name: "Prisoner's Dilemma",
        typeLine: 'Sorcery',
      },
    );
    const opponentOneId = 'p2';
    const opponentTwoId = 'p3';
    const opponentThreeId = 'p4';
    (game.state as any).players = [
      { id: playerId, name: 'P1', spectator: false, life: 40 },
      { id: opponentOneId, name: 'P2', spectator: false, life: 40 },
      { id: opponentTwoId, name: 'P3', spectator: false, life: 40 },
      { id: opponentThreeId, name: 'P4', spectator: false, life: 40 },
    ];
    (game.state as any).life = { [playerId]: 40, [opponentOneId]: 40, [opponentTwoId]: 40, [opponentThreeId]: 40 };
    (game.state as any).turnPlayer = playerId;
    (game.state as any).activePlayer = playerId;
    for (const opponentId of [opponentOneId, opponentTwoId, opponentThreeId]) {
      (game.state as any).zones[opponentId] = {
        hand: [],
        handCount: 0,
        library: [],
        libraryCount: 0,
        graveyard: [],
        graveyardCount: 0,
        exile: [],
        exileCount: 0,
      };
    }

    const emitted: Array<{ room?: string; event: string; payload: any }> = [];
    const io = createMockIo(emitted);
    const { socket: controllerSocket, handlers: controllerHandlers } = createMockSocket(playerId, prisonersGameId, emitted);
    const { socket: opponentOneSocket, handlers: opponentOneHandlers } = createMockSocket(opponentOneId, prisonersGameId, emitted);
    const { socket: opponentTwoSocket, handlers: opponentTwoHandlers } = createMockSocket(opponentTwoId, prisonersGameId, emitted);
    const { socket: opponentThreeSocket, handlers: opponentThreeHandlers } = createMockSocket(opponentThreeId, prisonersGameId, emitted);

    registerInteractionHandlers(io as any, controllerSocket as any);
    registerResolutionHandlers(io as any, opponentOneSocket as any);
    registerResolutionHandlers(io as any, opponentTwoSocket as any);
    registerResolutionHandlers(io as any, opponentThreeSocket as any);

    await controllerHandlers['activateGraveyardAbility']({
      gameId: prisonersGameId,
      cardId: 'prisoners_dilemma_1',
      abilityId: 'flashback',
    });

    game.resolveTopOfStack();

    const queuedChoiceSteps = ResolutionQueueManager.getQueue(prisonersGameId).steps
      .filter((step: any) => step?.prisonersDilemmaChoice === true) as any[];
    expect(queuedChoiceSteps.map((step: any) => String(step.playerId))).toEqual([opponentOneId, opponentTwoId, opponentThreeId]);
    for (const choiceStep of queuedChoiceSteps) {
      expect(choiceStep.type).toBe(ResolutionStepType.OPTION_CHOICE);
      expect(choiceStep.secretChoice).toBe(true);
      expect(choiceStep.prisonersDilemmaExpectedPlayerIds).toEqual([opponentOneId, opponentTwoId, opponentThreeId]);
      expect((choiceStep.options || []).map((option: any) => String(option.id || ''))).toEqual(['silence', 'snitch']);
    }

    const opponentOneStep = ResolutionQueueManager.getStepsForPlayer(prisonersGameId, opponentOneId)
      .find((step: any) => step?.prisonersDilemmaChoice === true) as any;
    const opponentTwoStep = ResolutionQueueManager.getStepsForPlayer(prisonersGameId, opponentTwoId)
      .find((step: any) => step?.prisonersDilemmaChoice === true) as any;
    const opponentThreeStep = ResolutionQueueManager.getStepsForPlayer(prisonersGameId, opponentThreeId)
      .find((step: any) => step?.prisonersDilemmaChoice === true) as any;

    await opponentOneHandlers['submitResolutionResponse']({
      gameId: prisonersGameId,
      stepId: String(opponentOneStep.id),
      selections: ['silence'],
    });
    await opponentTwoHandlers['submitResolutionResponse']({
      gameId: prisonersGameId,
      stepId: String(opponentTwoStep.id),
      selections: ['snitch'],
    });

    expect((game.state as any).life).toMatchObject({
      [playerId]: 40,
      [opponentOneId]: 40,
      [opponentTwoId]: 40,
      [opponentThreeId]: 40,
    });
    const preRevealMessages = emitted
      .filter((entry) => entry.event === 'chat')
      .map((entry) => String(entry.payload?.message || ''));
    expect(preRevealMessages.some((message) => message.includes('P2: silence') || message.includes('P3: snitch'))).toBe(false);

    await opponentThreeHandlers['submitResolutionResponse']({
      gameId: prisonersGameId,
      stepId: String(opponentThreeStep.id),
      selections: ['silence'],
    });

    expect((game.state as any).life).toMatchObject({
      [playerId]: 40,
      [opponentOneId]: 28,
      [opponentTwoId]: 40,
      [opponentThreeId]: 28,
    });
    expect((game.state as any).damageTakenThisTurnByPlayer).toMatchObject({
      [opponentOneId]: 12,
      [opponentThreeId]: 12,
    });
    expect((game.state as any).prisonersDilemmaChoiceBatches).toBeUndefined();
    expect(ResolutionQueueManager.getQueue(prisonersGameId).steps.some((step: any) => step?.prisonersDilemmaChoice === true)).toBe(false);
    expect(((game.state as any).zones?.[playerId]?.exile || []).map((card: any) => card.id)).toContain('prisoners_dilemma_1');

    const revealMessages = emitted
      .filter((entry) => entry.event === 'chat')
      .map((entry) => String(entry.payload?.message || ''));
    expect(revealMessages.some((message) => message.includes('P2: silence') && message.includes('P3: snitch') && message.includes('P4: silence'))).toBe(true);

    const persistedEvents = getEvents(prisonersGameId);
    expect(persistedEvents.filter((event: any) => event.type === 'prisonersDilemmaChoiceResolve')).toHaveLength(3);
    const batchEvent = persistedEvents.find((event: any) => event.type === 'prisonersDilemmaBatchResolve') as any;
    expect(batchEvent?.payload?.choices).toEqual({
      [opponentOneId]: 'silence',
      [opponentTwoId]: 'snitch',
      [opponentThreeId]: 'silence',
    });
    expect(batchEvent?.payload?.damageByPlayerId).toEqual({
      [opponentOneId]: 12,
      [opponentThreeId]: 12,
    });
  });

  it('replay Prisoner\'s Dilemma choice and batch events recompute all-snitch damage', async () => {
    const replayGameId = `${gameId}_prisoners_dilemma_replay`;
    const { game, playerId } = await seedGame(
      replayGameId,
      'prisoners_dilemma_replay_1',
      "Each opponent secretly chooses silence or snitch, then the choices are revealed. If each opponent chose silence, Prisoner's Dilemma deals 4 damage to each of them. If each opponent chose snitch, Prisoner's Dilemma deals 8 damage to each of them. Otherwise, Prisoner's Dilemma deals 12 damage to each opponent who chose silence.\nFlashback {5}{R}{R}",
      {
        manaPool: { white: 0, blue: 0, black: 0, red: 2, green: 0, colorless: 5 },
        name: "Prisoner's Dilemma",
        typeLine: 'Sorcery',
      },
    );
    const opponentOneId = 'p2';
    const opponentTwoId = 'p3';
    (game.state as any).players = [
      { id: playerId, name: 'P1', spectator: false, life: 40 },
      { id: opponentOneId, name: 'P2', spectator: false, life: 40 },
      { id: opponentTwoId, name: 'P3', spectator: false, life: 40 },
    ];
    (game.state as any).life = { [playerId]: 40, [opponentOneId]: 40, [opponentTwoId]: 40 };
    (game.state as any).turnPlayer = playerId;
    (game.state as any).activePlayer = playerId;
    for (const opponentId of [opponentOneId, opponentTwoId]) {
      (game.state as any).zones[opponentId] = {
        hand: [],
        handCount: 0,
        library: [],
        libraryCount: 0,
        graveyard: [],
        graveyardCount: 0,
        exile: [],
        exileCount: 0,
      };
    }

    game.applyEvent({
      type: 'activateGraveyardAbility',
      playerId,
      cardId: 'prisoners_dilemma_replay_1',
      abilityId: 'flashback',
      stackId: 'stack_prisoners_dilemma_replay_1',
      manaCost: '{5}{R}{R}',
    } as any);

    game.applyEvent({ type: 'resolveTopOfStack' } as any);

    const opponentOneStep = ResolutionQueueManager.getStepsForPlayer(replayGameId, opponentOneId)
      .find((step: any) => step?.prisonersDilemmaChoice === true) as any;
    const opponentTwoStep = ResolutionQueueManager.getStepsForPlayer(replayGameId, opponentTwoId)
      .find((step: any) => step?.prisonersDilemmaChoice === true) as any;
    expect(opponentOneStep).toBeDefined();
    expect(opponentTwoStep).toBeDefined();

    const batchId = String(opponentOneStep.prisonersDilemmaBatchId || '');
    const expectedPlayerIds = [opponentOneId, opponentTwoId];

    game.applyEvent({
      type: 'prisonersDilemmaChoiceResolve',
      playerId: opponentOneId,
      batchId,
      resolvedStepId: String(opponentOneStep.id),
      sourceId: String(opponentOneStep.sourceId || ''),
      sourceName: "Prisoner's Dilemma",
      choice: 'snitch',
      expectedPlayerIds,
    } as any);
    game.applyEvent({
      type: 'prisonersDilemmaChoiceResolve',
      playerId: opponentTwoId,
      batchId,
      resolvedStepId: String(opponentTwoStep.id),
      sourceId: String(opponentTwoStep.sourceId || ''),
      sourceName: "Prisoner's Dilemma",
      choice: 'snitch',
      expectedPlayerIds,
    } as any);

    expect((game.state as any).prisonersDilemmaChoiceBatches?.[batchId]?.choices).toEqual({
      [opponentOneId]: 'snitch',
      [opponentTwoId]: 'snitch',
    });
    expect(ResolutionQueueManager.getQueue(replayGameId).steps.some((step: any) => step?.prisonersDilemmaChoice === true)).toBe(false);

    game.applyEvent({
      type: 'prisonersDilemmaBatchResolve',
      batchId,
      sourceId: String(opponentOneStep.sourceId || ''),
      sourceName: "Prisoner's Dilemma",
      expectedPlayerIds,
      choices: {
        [opponentOneId]: 'snitch',
        [opponentTwoId]: 'snitch',
      },
    } as any);

    expect((game.state as any).life).toMatchObject({
      [playerId]: 40,
      [opponentOneId]: 32,
      [opponentTwoId]: 32,
    });
    expect((game.state as any).damageTakenThisTurnByPlayer).toMatchObject({
      [opponentOneId]: 8,
      [opponentTwoId]: 8,
    });
    expect((game.state as any).prisonersDilemmaChoiceBatches).toBeUndefined();
    expect(((game.state as any).zones?.[playerId]?.exile || []).map((card: any) => card.id)).toContain('prisoners_dilemma_replay_1');
  });

  it('live flashback Faithless Looting draws, queues discard, and exiles itself on resolution', async () => {
    const lootingGameId = `${gameId}_faithless_looting_live`;
    const { game, playerId } = await seedGame(
      lootingGameId,
      'faithless_looting_1',
      'Draw two cards, then discard two cards.\nFlashback {2}{R}',
      {
        manaCost: '{R}',
        manaPool: { white: 0, blue: 0, black: 0, red: 1, green: 0, colorless: 2 },
        hand: [
          {
            id: 'faithless_keep_1',
            name: 'Shock',
            type_line: 'Instant',
            oracle_text: 'Shock deals 2 damage to any target.',
            zone: 'hand',
          },
        ],
      },
    );
    (game.state as any).zones[playerId].graveyard[0].name = 'Faithless Looting';
    (game.state as any).zones[playerId].graveyard[0].type_line = 'Sorcery';
    const libraryCards = [
      { id: 'faithless_draw_1', name: 'Mountain', type_line: 'Basic Land - Mountain', oracle_text: '', zone: 'library' },
      { id: 'faithless_draw_2', name: 'Lightning Bolt', type_line: 'Instant', oracle_text: 'Lightning Bolt deals 3 damage to any target.', zone: 'library' },
    ];
    (game.state as any).zones[playerId].library = libraryCards.map((card) => ({ ...card }));
    (game.state as any).zones[playerId].libraryCount = libraryCards.length;
    (game as any).libraries.set(playerId, libraryCards.map((card) => ({ ...card })));

    const emitted: Array<{ room?: string; event: string; payload: any }> = [];
    const io = createMockIo(emitted);
    const { socket, handlers } = createMockSocket(playerId, lootingGameId, emitted);

    registerInteractionHandlers(io as any, socket as any);
    registerResolutionHandlers(io as any, socket as any);

    await handlers['activateGraveyardAbility']({
      gameId: lootingGameId,
      cardId: 'faithless_looting_1',
      abilityId: 'flashback',
    });

    game.resolveTopOfStack();

    const discardStep = ResolutionQueueManager
      .getStepsForPlayer(lootingGameId, playerId)
      .find((step: any) => step?.type === ResolutionStepType.DISCARD_SELECTION) as any;
    expect(discardStep).toBeDefined();
    expect(Number(discardStep?.discardCount || 0)).toBe(2);
    expect((discardStep?.hand || []).map((card: any) => card.id)).toEqual([
      'faithless_keep_1',
      'faithless_draw_1',
      'faithless_draw_2',
    ]);

    const zonesAfterResolve = (game.state as any).zones?.[playerId];
    expect((zonesAfterResolve?.hand || []).map((card: any) => card.id)).toEqual([
      'faithless_keep_1',
      'faithless_draw_1',
      'faithless_draw_2',
    ]);
    expectFlashbackCardExiledOrDeferredOnStack(game.state, playerId, 'faithless_looting_1');

    await handlers['submitResolutionResponse']({
      gameId: lootingGameId,
      stepId: String(discardStep.id),
      selections: ['faithless_draw_1', 'faithless_draw_2'],
    });

    const zonesAfterDiscard = (game.state as any).zones?.[playerId];
    expect((zonesAfterDiscard?.hand || []).map((card: any) => card.id)).toEqual(['faithless_keep_1']);
    expect((zonesAfterDiscard?.graveyard || []).map((card: any) => card.id)).toEqual([
      'faithless_draw_1',
      'faithless_draw_2',
    ]);
    expect((zonesAfterDiscard?.exile || []).map((card: any) => card.id)).toContain('faithless_looting_1');
  });

  it('replay resolveTopOfStack restores Faithless Looting discard prompt state', async () => {
    const replayGameId = `${gameId}_faithless_looting_replay`;
    const { game, playerId } = await seedGame(
      replayGameId,
      'faithless_looting_replay_1',
      'Draw two cards, then discard two cards.\nFlashback {2}{R}',
      {
        manaCost: '{R}',
        manaPool: { white: 0, blue: 0, black: 0, red: 1, green: 0, colorless: 2 },
        hand: [
          {
            id: 'faithless_replay_keep_1',
            name: 'Shock',
            type_line: 'Instant',
            oracle_text: 'Shock deals 2 damage to any target.',
            zone: 'hand',
          },
        ],
      },
    );
    (game.state as any).zones[playerId].graveyard[0].name = 'Faithless Looting';
    (game.state as any).zones[playerId].graveyard[0].type_line = 'Sorcery';
    const libraryCards = [
      { id: 'faithless_replay_draw_1', name: 'Mountain', type_line: 'Basic Land - Mountain', oracle_text: '', zone: 'library' },
      { id: 'faithless_replay_draw_2', name: 'Lightning Bolt', type_line: 'Instant', oracle_text: 'Lightning Bolt deals 3 damage to any target.', zone: 'library' },
    ];
    (game.state as any).zones[playerId].library = libraryCards.map((card) => ({ ...card }));
    (game.state as any).zones[playerId].libraryCount = libraryCards.length;
    (game as any).libraries.set(playerId, libraryCards.map((card) => ({ ...card })));

    game.applyEvent({
      type: 'activateGraveyardAbility',
      playerId,
      cardId: 'faithless_looting_replay_1',
      abilityId: 'flashback',
      stackId: 'stack_faithless_looting_replay_1',
      manaCost: '{2}{R}',
    } as any);

    game.applyEvent({ type: 'resolveTopOfStack' } as any);

    const discardStep = ResolutionQueueManager
      .getStepsForPlayer(replayGameId, playerId)
      .find((step: any) => step?.type === ResolutionStepType.DISCARD_SELECTION) as any;
    expect(discardStep).toBeDefined();
    expect(Number(discardStep?.discardCount || 0)).toBe(2);
    expect((discardStep?.hand || []).map((card: any) => card.id)).toEqual([
      'faithless_replay_keep_1',
      'faithless_replay_draw_1',
      'faithless_replay_draw_2',
    ]);

    const zonesAfterResolve = (game.state as any).zones?.[playerId];
    expect((zonesAfterResolve?.hand || []).map((card: any) => card.id)).toEqual([
      'faithless_replay_keep_1',
      'faithless_replay_draw_1',
      'faithless_replay_draw_2',
    ]);
    expectFlashbackCardExiledOrDeferredOnStack(game.state, playerId, 'faithless_looting_replay_1');
  });

  it('live flashback Faithful Mending gains life, queues discard, and exiles itself on resolution', async () => {
    const faithfulMendingGameId = `${gameId}_faithful_mending_live`;
    const { game, playerId } = await seedGame(
      faithfulMendingGameId,
      'faithful_mending_1',
      'You gain 2 life, draw two cards, then discard two cards.\nFlashback {1}{W}{U}',
      {
        manaCost: '{W}{U}',
        manaPool: { white: 1, blue: 1, black: 0, red: 0, green: 0, colorless: 1 },
        life: 10,
        hand: [
          {
            id: 'faithful_keep_1',
            name: 'Consider',
            type_line: 'Instant',
            oracle_text: 'Look at the top card of your library. You may put that card into your graveyard. Draw a card.',
            zone: 'hand',
          },
        ],
      },
    );
    (game.state as any).zones[playerId].graveyard[0].name = 'Faithful Mending';
    (game.state as any).zones[playerId].graveyard[0].type_line = 'Instant';
    const libraryCards = [
      { id: 'faithful_draw_1', name: 'Plains', type_line: 'Basic Land - Plains', oracle_text: '', zone: 'library' },
      { id: 'faithful_draw_2', name: 'Ponder', type_line: 'Sorcery', oracle_text: 'Look at the top three cards of your library, then put them back in any order. You may shuffle. Draw a card.', zone: 'library' },
    ];
    (game.state as any).zones[playerId].library = libraryCards.map((card) => ({ ...card }));
    (game.state as any).zones[playerId].libraryCount = libraryCards.length;
    (game as any).libraries.set(playerId, libraryCards.map((card) => ({ ...card })));

    const emitted: Array<{ room?: string; event: string; payload: any }> = [];
    const io = createMockIo(emitted);
    const { socket, handlers } = createMockSocket(playerId, faithfulMendingGameId, emitted);

    registerInteractionHandlers(io as any, socket as any);
    registerResolutionHandlers(io as any, socket as any);

    await handlers['activateGraveyardAbility']({
      gameId: faithfulMendingGameId,
      cardId: 'faithful_mending_1',
      abilityId: 'flashback',
    });

    game.resolveTopOfStack();

    const discardStep = ResolutionQueueManager
      .getStepsForPlayer(faithfulMendingGameId, playerId)
      .find((step: any) => step?.type === ResolutionStepType.DISCARD_SELECTION) as any;
    expect(discardStep).toBeDefined();
    expect(Number(discardStep?.discardCount || 0)).toBe(2);
    expect((discardStep?.hand || []).map((card: any) => card.id)).toEqual([
      'faithful_keep_1',
      'faithful_draw_1',
      'faithful_draw_2',
    ]);

    const zonesAfterResolve = (game.state as any).zones?.[playerId];
    expect((game.state as any).life?.[playerId]).toBe(12);
    expect((zonesAfterResolve?.hand || []).map((card: any) => card.id)).toEqual([
      'faithful_keep_1',
      'faithful_draw_1',
      'faithful_draw_2',
    ]);
    expectFlashbackCardExiledOrDeferredOnStack(game.state, playerId, 'faithful_mending_1');

    await handlers['submitResolutionResponse']({
      gameId: faithfulMendingGameId,
      stepId: String(discardStep.id),
      selections: ['faithful_draw_1', 'faithful_draw_2'],
    });

    const zonesAfterDiscard = (game.state as any).zones?.[playerId];
    expect((game.state as any).life?.[playerId]).toBe(12);
    expect((zonesAfterDiscard?.hand || []).map((card: any) => card.id)).toEqual(['faithful_keep_1']);
    expect((zonesAfterDiscard?.graveyard || []).map((card: any) => card.id)).toEqual([
      'faithful_draw_1',
      'faithful_draw_2',
    ]);
    expect((zonesAfterDiscard?.exile || []).map((card: any) => card.id)).toContain('faithful_mending_1');
  });

  it('replay resolveTopOfStack restores Faithful Mending life gain and discard prompt state', async () => {
    const replayGameId = `${gameId}_faithful_mending_replay`;
    const { game, playerId } = await seedGame(
      replayGameId,
      'faithful_mending_replay_1',
      'You gain 2 life, draw two cards, then discard two cards.\nFlashback {1}{W}{U}',
      {
        manaCost: '{W}{U}',
        manaPool: { white: 1, blue: 1, black: 0, red: 0, green: 0, colorless: 1 },
        life: 10,
        hand: [
          {
            id: 'faithful_replay_keep_1',
            name: 'Consider',
            type_line: 'Instant',
            oracle_text: 'Look at the top card of your library. You may put that card into your graveyard. Draw a card.',
            zone: 'hand',
          },
        ],
      },
    );
    (game.state as any).zones[playerId].graveyard[0].name = 'Faithful Mending';
    (game.state as any).zones[playerId].graveyard[0].type_line = 'Instant';
    const libraryCards = [
      { id: 'faithful_replay_draw_1', name: 'Plains', type_line: 'Basic Land - Plains', oracle_text: '', zone: 'library' },
      { id: 'faithful_replay_draw_2', name: 'Ponder', type_line: 'Sorcery', oracle_text: 'Look at the top three cards of your library, then put them back in any order. You may shuffle. Draw a card.', zone: 'library' },
    ];
    (game.state as any).zones[playerId].library = libraryCards.map((card) => ({ ...card }));
    (game.state as any).zones[playerId].libraryCount = libraryCards.length;
    (game as any).libraries.set(playerId, libraryCards.map((card) => ({ ...card })));

    game.applyEvent({
      type: 'activateGraveyardAbility',
      playerId,
      cardId: 'faithful_mending_replay_1',
      abilityId: 'flashback',
      stackId: 'stack_faithful_mending_replay_1',
      manaCost: '{1}{W}{U}',
    } as any);

    game.applyEvent({ type: 'resolveTopOfStack' } as any);

    const discardStep = ResolutionQueueManager
      .getStepsForPlayer(replayGameId, playerId)
      .find((step: any) => step?.type === ResolutionStepType.DISCARD_SELECTION) as any;
    expect(discardStep).toBeDefined();
    expect(Number(discardStep?.discardCount || 0)).toBe(2);
    expect((discardStep?.hand || []).map((card: any) => card.id)).toEqual([
      'faithful_replay_keep_1',
      'faithful_replay_draw_1',
      'faithful_replay_draw_2',
    ]);

    const zonesAfterResolve = (game.state as any).zones?.[playerId];
    expect((game.state as any).life?.[playerId]).toBe(12);
    expect((zonesAfterResolve?.hand || []).map((card: any) => card.id)).toEqual([
      'faithful_replay_keep_1',
      'faithful_replay_draw_1',
      'faithful_replay_draw_2',
    ]);
    expectFlashbackCardExiledOrDeferredOnStack(game.state, playerId, 'faithful_mending_replay_1');
  });

  it('live flashback Angelfire Ignition adds counters, grants keywords, and exiles itself', async () => {
    const angelfireGameId = `${gameId}_angelfire_ignition_live`;
    const { game, playerId } = await seedGame(
      angelfireGameId,
      'angelfire_ignition_1',
      'Put two +1/+1 counters on target creature. It gains vigilance, trample, lifelink, indestructible, and haste until end of turn.\nFlashback {2}{R}{W}',
      {
        manaPool: { white: 1, blue: 0, black: 0, red: 1, green: 0, colorless: 2 },
        name: 'Angelfire Ignition',
        typeLine: 'Sorcery',
      },
    );
    (game.state as any).battlefield = [
      {
        id: 'angelfire_target_1',
        controller: playerId,
        owner: playerId,
        tapped: false,
        counters: {},
        temporaryPTMods: [],
        temporaryAbilities: [],
        card: {
          id: 'angelfire_target_card_1',
          name: 'Silvercoat Lion',
          type_line: 'Creature - Cat',
          oracle_text: '',
          power: '2',
          toughness: '2',
        },
      },
    ];

    const emitted: Array<{ room?: string; event: string; payload: any }> = [];
    const io = createMockIo(emitted);
    const { socket, handlers } = createMockSocket(playerId, angelfireGameId, emitted);

    registerInteractionHandlers(io as any, socket as any);
    registerResolutionHandlers(io as any, socket as any);

    await handlers['activateGraveyardAbility']({
      gameId: angelfireGameId,
      cardId: 'angelfire_ignition_1',
      abilityId: 'flashback',
      targets: ['angelfire_target_1'],
    });

    game.resolveTopOfStack();

    const creature = ((game.state as any).battlefield || []).find((entry: any) => entry.id === 'angelfire_target_1');
    const temporaryAbilities = Array.isArray(creature?.temporaryAbilities) ? creature.temporaryAbilities : [];
    const grantedAbilities = temporaryAbilities.map((entry: any) => String(entry?.ability || entry).toLowerCase());
    const zones = (game.state as any).zones?.[playerId];

    expect(Number(creature?.counters?.['+1/+1'] || 0)).toBe(2);
    expect(grantedAbilities).toEqual(expect.arrayContaining(['vigilance', 'trample', 'lifelink', 'indestructible', 'haste']));
    expect(temporaryAbilities).toEqual(expect.arrayContaining([expect.objectContaining({ expiresAt: 'end_of_turn' })]));
    expect((zones?.exile || []).map((card: any) => card.id)).toContain('angelfire_ignition_1');
  });

  it('replay resolveTopOfStack restores Angelfire Ignition counters, keywords, and exile result', async () => {
    const replayGameId = `${gameId}_angelfire_ignition_replay`;
    const { game, playerId } = await seedGame(
      replayGameId,
      'angelfire_ignition_replay_1',
      'Put two +1/+1 counters on target creature. It gains vigilance, trample, lifelink, indestructible, and haste until end of turn.\nFlashback {2}{R}{W}',
      {
        manaPool: { white: 1, blue: 0, black: 0, red: 1, green: 0, colorless: 2 },
        name: 'Angelfire Ignition',
        typeLine: 'Sorcery',
      },
    );
    (game.state as any).battlefield = [
      {
        id: 'angelfire_replay_target_1',
        controller: playerId,
        owner: playerId,
        tapped: false,
        counters: {},
        temporaryPTMods: [],
        temporaryAbilities: [],
        card: {
          id: 'angelfire_replay_target_card_1',
          name: 'Silvercoat Lion',
          type_line: 'Creature - Cat',
          oracle_text: '',
          power: '2',
          toughness: '2',
        },
      },
    ];

    game.applyEvent({
      type: 'activateGraveyardAbility',
      playerId,
      cardId: 'angelfire_ignition_replay_1',
      abilityId: 'flashback',
      stackId: 'stack_angelfire_ignition_replay_1',
      manaCost: '{2}{R}{W}',
      targets: ['angelfire_replay_target_1'],
    } as any);

    game.applyEvent({ type: 'resolveTopOfStack' } as any);

    const creature = ((game.state as any).battlefield || []).find((entry: any) => entry.id === 'angelfire_replay_target_1');
    const temporaryAbilities = Array.isArray(creature?.temporaryAbilities) ? creature.temporaryAbilities : [];
    const grantedAbilities = temporaryAbilities.map((entry: any) => String(entry?.ability || entry).toLowerCase());
    const zones = (game.state as any).zones?.[playerId];

    expect(Number(creature?.counters?.['+1/+1'] || 0)).toBe(2);
    expect(grantedAbilities).toEqual(expect.arrayContaining(['vigilance', 'trample', 'lifelink', 'indestructible', 'haste']));
    expect(temporaryAbilities).toEqual(expect.arrayContaining([expect.objectContaining({ expiresAt: 'end_of_turn' })]));
    expect((zones?.exile || []).map((card: any) => card.id)).toContain('angelfire_ignition_replay_1');
  });

  it('live flashback Laughing Mad pays the discard cost, draws two cards, and exiles itself on resolution', async () => {
    const laughingMadGameId = `${gameId}_laughing_mad_live`;
    const { game, playerId } = await seedGame(
      laughingMadGameId,
      'laughing_mad_1',
      'As an additional cost to cast this spell, discard a card.\nDraw two cards.\nFlashback {3}{R}',
      {
        manaCost: '{2}{R}',
        manaPool: { white: 0, blue: 0, black: 0, red: 1, green: 0, colorless: 3 },
        hand: [
          {
            id: 'laughing_mad_discard_1',
            name: 'Spare Goblin',
            type_line: 'Creature - Goblin',
            oracle_text: '',
            zone: 'hand',
          },
        ],
      },
    );
    (game.state as any).zones[playerId].graveyard[0].name = 'Laughing Mad';
    (game.state as any).zones[playerId].graveyard[0].type_line = 'Instant';
    const libraryCards = [
      { id: 'laughing_mad_draw_1', name: 'Mountain', type_line: 'Basic Land - Mountain', oracle_text: '', zone: 'library' },
      { id: 'laughing_mad_draw_2', name: 'Thrill of Possibility', type_line: 'Instant', oracle_text: 'As an additional cost to cast this spell, discard a card. Draw two cards.', zone: 'library' },
    ];
    (game.state as any).zones[playerId].library = libraryCards.map((card) => ({ ...card }));
    (game.state as any).zones[playerId].libraryCount = libraryCards.length;
    (game as any).libraries.set(playerId, libraryCards.map((card) => ({ ...card })));

    const emitted: Array<{ room?: string; event: string; payload: any }> = [];
    const io = createMockIo(emitted);
    const { socket, handlers } = createMockSocket(playerId, laughingMadGameId, emitted);

    registerInteractionHandlers(io as any, socket as any);
    registerResolutionHandlers(io as any, socket as any);

    await handlers['activateGraveyardAbility']({
      gameId: laughingMadGameId,
      cardId: 'laughing_mad_1',
      abilityId: 'flashback',
    });

    const discardStep = ResolutionQueueManager
      .getStepsForPlayer(laughingMadGameId, playerId)
      .find((step: any) => step?.type === ResolutionStepType.DISCARD_SELECTION) as any;
    expect(discardStep).toBeDefined();
    expect((discardStep?.hand || []).map((card: any) => card.id)).toEqual(['laughing_mad_discard_1']);

    const activateEvent = [...getEvents(laughingMadGameId)].reverse().find((event) => event.type === 'activateGraveyardAbility') as any;
    expect(activateEvent?.payload?.queuedResolutionStep?.type).toBe(ResolutionStepType.DISCARD_SELECTION);
    expect(activateEvent?.payload?.queuedResolutionStep?.graveyardCastDiscardAsCost).toBe(true);

    await handlers['submitResolutionResponse']({
      gameId: laughingMadGameId,
      stepId: String(discardStep.id),
      selections: ['laughing_mad_discard_1'],
    });

    const stack = (game.state as any).stack || [];
    expect(stack).toHaveLength(1);
    expect(stack[0]?.card?.id).toBe('laughing_mad_1');
    expect(stack[0]?.card?.castWithAbility).toBe('flashback');

    game.resolveTopOfStack();

    const zones = (game.state as any).zones?.[playerId];
    expect((zones?.hand || []).map((card: any) => card.id)).toEqual([
      'laughing_mad_draw_1',
      'laughing_mad_draw_2',
    ]);
    expect((zones?.graveyard || []).map((card: any) => card.id)).toEqual(['laughing_mad_discard_1']);
    expect((zones?.exile || []).map((card: any) => card.id)).toContain('laughing_mad_1');
  });

  it('replays queued Laughing Mad discard prompts before the additional cost is paid', async () => {
    const replayGameId = `${gameId}_laughing_mad_replay`;
    const { game, playerId } = await seedGame(
      replayGameId,
      'laughing_mad_replay_1',
      'As an additional cost to cast this spell, discard a card.\nDraw two cards.\nFlashback {3}{R}',
      {
        hand: [
          {
            id: 'laughing_mad_replay_discard_1',
            name: 'Spare Goblin',
            type_line: 'Creature - Goblin',
            oracle_text: '',
            zone: 'hand',
          },
        ],
      },
    );
    (game.state as any).zones[playerId].graveyard[0].name = 'Laughing Mad';
    (game.state as any).zones[playerId].graveyard[0].type_line = 'Instant';

    game.applyEvent({
      type: 'activateGraveyardAbility',
      playerId,
      cardId: 'laughing_mad_replay_1',
      abilityId: 'flashback',
      queuedResolutionStep: {
        id: 'queued_laughing_mad_discard_1',
        type: ResolutionStepType.DISCARD_SELECTION,
        playerId,
        sourceId: 'laughing_mad_replay_1',
        sourceName: 'Laughing Mad',
        description: 'Laughing Mad: Discard 1 card to cast it.',
        mandatory: true,
        hand: [
          {
            id: 'laughing_mad_replay_discard_1',
            name: 'Spare Goblin',
            type_line: 'Creature - Goblin',
            oracle_text: '',
            zone: 'hand',
          },
        ],
        discardCount: 1,
        currentHandSize: 1,
        maxHandSize: 7,
        reason: 'activation_cost',
        graveyardCastDiscardAsCost: true,
        cardId: 'laughing_mad_replay_1',
        abilityId: 'flashback',
        cardName: 'Laughing Mad',
      },
    } as any);

    const zones = (game.state as any).zones?.[playerId];
    expect((zones?.graveyard || []).map((card: any) => card.id)).toContain('laughing_mad_replay_1');
    expect((game.state as any).stack || []).toHaveLength(0);

    const steps = ResolutionQueueManager.getStepsForPlayer(replayGameId, playerId);
    expect(steps).toHaveLength(1);
    expect(String((steps[0] as any)?.id || '')).toBe('queued_laughing_mad_discard_1');
    expect((steps[0] as any)?.graveyardCastDiscardAsCost).toBe(true);
    expect((steps[0] as any)?.hand?.map((card: any) => card.id)).toEqual(['laughing_mad_replay_discard_1']);
  });

  it('live flashback Seize the Day untaps the target and adds an extra combat', async () => {
    const seizeGameId = `${gameId}_seize_the_day_live`;
    const { game, playerId } = await seedGame(
      seizeGameId,
      'seize_the_day_1',
      'Untap target creature. After this main phase, there is an additional combat phase followed by an additional main phase.\nFlashback {2}{R}',
      {
        manaCost: '{3}{R}',
        manaPool: { white: 0, blue: 0, black: 0, red: 1, green: 0, colorless: 2 },
      },
    );
    (game.state as any).zones[playerId].graveyard[0].name = 'Seize the Day';
    (game.state as any).battlefield = [
      {
        id: 'seize_target_1',
        controller: playerId,
        owner: playerId,
        tapped: true,
        attacking: false,
        card: {
          id: 'seize_target_card_1',
          name: 'Goblin Raider',
          type_line: 'Creature - Goblin',
          oracle_text: '',
        },
      },
    ];

    const emitted: Array<{ room?: string; event: string; payload: any }> = [];
    const io = createMockIo(emitted);
    const { socket, handlers } = createMockSocket(playerId, seizeGameId, emitted);

    registerInteractionHandlers(io as any, socket as any);
    registerResolutionHandlers(io as any, socket as any);

    await handlers['activateGraveyardAbility']({
      gameId: seizeGameId,
      cardId: 'seize_the_day_1',
      abilityId: 'flashback',
    });

    const targetStep = ResolutionQueueManager
      .getStepsForPlayer(seizeGameId, playerId)
      .find((step: any) => (step as any)?.graveyardSpellCastTargetSelection === true) as any;
    expect(targetStep).toBeDefined();
    expect((targetStep.validTargets || []).map((target: any) => target.id)).toEqual(['seize_target_1']);

    await handlers['submitResolutionResponse']({
      gameId: seizeGameId,
      stepId: String(targetStep.id),
      selections: ['seize_target_1'],
    });

    game.resolveTopOfStack();

    const battlefield = (game.state as any).battlefield || [];
    expect(Boolean(battlefield[0]?.tapped)).toBe(false);
    expect(((game.state as any).extraCombats || []).length).toBe(1);
    expect(((game.state as any).extraCombats || [])[0]?.source).toBe('Seize the Day');
    const zones = (game.state as any).zones?.[playerId];
    expect((zones?.exile || []).map((card: any) => card.id)).toContain('seize_the_day_1');
  });

  it('replay resolveTopOfStack restores Seize the Day untap and extra-combat results', async () => {
    const replayGameId = `${gameId}_seize_the_day_replay`;
    const { game, playerId } = await seedGame(
      replayGameId,
      'seize_the_day_replay_1',
      'Untap target creature. After this main phase, there is an additional combat phase followed by an additional main phase.\nFlashback {2}{R}',
      {
        manaCost: '{3}{R}',
        manaPool: { white: 0, blue: 0, black: 0, red: 1, green: 0, colorless: 2 },
      },
    );
    (game.state as any).zones[playerId].graveyard[0].name = 'Seize the Day';
    (game.state as any).battlefield = [
      {
        id: 'seize_replay_target_1',
        controller: playerId,
        owner: playerId,
        tapped: true,
        attacking: false,
        card: {
          id: 'seize_replay_target_card_1',
          name: 'Goblin Raider',
          type_line: 'Creature - Goblin',
          oracle_text: '',
        },
      },
    ];

    game.applyEvent({
      type: 'activateGraveyardAbility',
      playerId,
      cardId: 'seize_the_day_replay_1',
      abilityId: 'flashback',
      stackId: 'stack_seize_the_day_replay_1',
      manaCost: '{2}{R}',
      targets: ['seize_replay_target_1'],
    } as any);

    game.applyEvent({ type: 'resolveTopOfStack' } as any);

    const battlefield = (game.state as any).battlefield || [];
    expect(Boolean(battlefield[0]?.tapped)).toBe(false);
    expect(((game.state as any).extraCombats || []).length).toBe(1);
    expect(((game.state as any).extraCombats || [])[0]?.source).toBe('Seize the Day');
    const zones = (game.state as any).zones?.[playerId];
    expect((zones?.exile || []).map((card: any) => card.id)).toContain('seize_the_day_replay_1');
  });

  it('live flashback Electroduplicate creates a hasty token copy and schedules it for sacrifice', async () => {
    const electroduplicateGameId = `${gameId}_electroduplicate_live`;
    const { game, playerId } = await seedGame(
      electroduplicateGameId,
      'electroduplicate_1',
      'Create a token that\'s a copy of target creature you control, except it has haste and "At the beginning of the end step, sacrifice this token."\nFlashback {2}{R}{R}',
      {
        manaCost: '{2}{R}',
        manaPool: { white: 0, blue: 0, black: 0, red: 2, green: 0, colorless: 2 },
      },
    );
    (game.state as any).zones[playerId].graveyard[0].name = 'Electroduplicate';
    (game.state as any).battlefield = [
      {
        id: 'electroduplicate_target_1',
        controller: playerId,
        owner: playerId,
        tapped: false,
        basePower: 3,
        baseToughness: 3,
        counters: {},
        card: {
          id: 'electroduplicate_target_card_1',
          name: 'Goblin Heelcutter',
          type_line: 'Creature - Goblin Berserker',
          oracle_text: '',
          power: '3',
          toughness: '3',
        },
      },
    ];

    const emitted: Array<{ room?: string; event: string; payload: any }> = [];
    const io = createMockIo(emitted);
    const { socket, handlers } = createMockSocket(playerId, electroduplicateGameId, emitted);

    registerInteractionHandlers(io as any, socket as any);
    registerResolutionHandlers(io as any, socket as any);

    await handlers['activateGraveyardAbility']({
      gameId: electroduplicateGameId,
      cardId: 'electroduplicate_1',
      abilityId: 'flashback',
    });

    const targetStep = ResolutionQueueManager
      .getStepsForPlayer(electroduplicateGameId, playerId)
      .find((step: any) => (step as any)?.graveyardSpellCastTargetSelection === true) as any;
    expect(targetStep).toBeDefined();
    expect((targetStep.validTargets || []).map((target: any) => target.id)).toEqual(['electroduplicate_target_1']);

    await handlers['submitResolutionResponse']({
      gameId: electroduplicateGameId,
      stepId: String(targetStep.id),
      selections: ['electroduplicate_target_1'],
    });

    game.resolveTopOfStack();

    const battlefield = (game.state as any).battlefield || [];
    expect(battlefield).toHaveLength(2);
    const tokenPerm = battlefield.find((perm: any) => String(perm?.id || '') !== 'electroduplicate_target_1');
    expect(tokenPerm?.isToken).toBe(true);
    expect(String(tokenPerm?.card?.name || '')).toBe('Goblin Heelcutter');
    expect((tokenPerm?.grantedAbilities || []).map((ability: any) => String(ability))).toEqual(expect.arrayContaining([
      'Haste',
      'At the beginning of the end step, sacrifice this token.',
    ]));
    expect((game.state as any).pendingSacrificeAtNextEndStep || []).toEqual(expect.arrayContaining([
      expect.objectContaining({ permanentId: String(tokenPerm?.id || '') }),
    ]));
    const zones = (game.state as any).zones?.[playerId];
    expect((zones?.exile || []).map((card: any) => card.id)).toContain('electroduplicate_1');
  });

  it('replay resolveTopOfStack restores Electroduplicate token-copy rider state', async () => {
    const replayGameId = `${gameId}_electroduplicate_replay`;
    const { game, playerId } = await seedGame(
      replayGameId,
      'electroduplicate_replay_1',
      'Create a token that\'s a copy of target creature you control, except it has haste and "At the beginning of the end step, sacrifice this token."\nFlashback {2}{R}{R}',
      {
        manaCost: '{2}{R}',
        manaPool: { white: 0, blue: 0, black: 0, red: 2, green: 0, colorless: 2 },
      },
    );
    (game.state as any).zones[playerId].graveyard[0].name = 'Electroduplicate';
    (game.state as any).battlefield = [
      {
        id: 'electroduplicate_replay_target_1',
        controller: playerId,
        owner: playerId,
        tapped: false,
        basePower: 3,
        baseToughness: 3,
        counters: {},
        card: {
          id: 'electroduplicate_replay_target_card_1',
          name: 'Goblin Heelcutter',
          type_line: 'Creature - Goblin Berserker',
          oracle_text: '',
          power: '3',
          toughness: '3',
        },
      },
    ];

    game.applyEvent({
      type: 'activateGraveyardAbility',
      playerId,
      cardId: 'electroduplicate_replay_1',
      abilityId: 'flashback',
      stackId: 'stack_electroduplicate_replay_1',
      manaCost: '{2}{R}{R}',
      targets: ['electroduplicate_replay_target_1'],
    } as any);

    game.applyEvent({ type: 'resolveTopOfStack' } as any);

    const battlefield = (game.state as any).battlefield || [];
    expect(battlefield).toHaveLength(2);
    const tokenPerm = battlefield.find((perm: any) => String(perm?.id || '') !== 'electroduplicate_replay_target_1');
    expect(tokenPerm?.isToken).toBe(true);
    expect((tokenPerm?.grantedAbilities || []).map((ability: any) => String(ability))).toEqual(expect.arrayContaining([
      'Haste',
      'At the beginning of the end step, sacrifice this token.',
    ]));
    expect((game.state as any).pendingSacrificeAtNextEndStep || []).toEqual(expect.arrayContaining([
      expect.objectContaining({ permanentId: String(tokenPerm?.id || '') }),
    ]));
    const zones = (game.state as any).zones?.[playerId];
    expect((zones?.exile || []).map((card: any) => card.id)).toContain('electroduplicate_replay_1');
  });

  it('live flashback Echo of Eons shuffles each player hand and graveyard into library, then draws seven', async () => {
    const echoGameId = `${gameId}_echo_of_eons_live`;
    const { game, playerId } = await seedGame(
      echoGameId,
      'echo_of_eons_1',
      'Each player shuffles their hand and graveyard into their library, then draws seven cards.\nFlashback {2}{U}',
      {
        manaCost: '{4}{U}{U}',
        manaPool: { white: 0, blue: 1, black: 0, red: 0, green: 0, colorless: 2 },
        hand: [
          { id: 'echo_hand_1', name: 'Opt', type_line: 'Instant', oracle_text: 'Scry 1, then draw a card.', zone: 'hand' },
          { id: 'echo_hand_2', name: 'Shock', type_line: 'Instant', oracle_text: 'Shock deals 2 damage to any target.', zone: 'hand' },
        ],
        extraGraveyard: [
          { id: 'echo_gy_1', name: 'Island', type_line: 'Basic Land - Island', oracle_text: '' },
          { id: 'echo_gy_2', name: 'Consider', type_line: 'Instant', oracle_text: 'Surveil 1, then draw a card.' },
        ],
      },
    );
    (game.state as any).players = [
      { id: playerId, name: 'P1', spectator: false, life: 40 },
      { id: 'p2', name: 'P2', spectator: false, life: 40 },
    ];
    (game.state as any).life = { [playerId]: 40, p2: 40 };
    (game.state as any).zones[playerId].graveyard[0].name = 'Echo of Eons';
    (game.state as any).zones[playerId].graveyard[0].type_line = 'Sorcery';
    (game.state as any).zones[playerId].library = Array.from({ length: 10 }, (_value, index) => ({
      id: `echo_p1_lib_${index + 1}`,
      name: `P1 Library ${index + 1}`,
      type_line: 'Sorcery',
      oracle_text: '',
      zone: 'library',
    }));
    (game.state as any).zones[playerId].libraryCount = 10;
    (game as any).libraries.set(playerId, [...(game.state as any).zones[playerId].library]);
    (game.state as any).zones.p2 = {
      hand: [
        { id: 'echo_p2_hand_1', name: 'Brainstorm', type_line: 'Instant', oracle_text: 'Draw three cards, then put two cards from your hand on top of your library in any order.', zone: 'hand' },
      ],
      handCount: 1,
      library: Array.from({ length: 9 }, (_value, index) => ({
        id: `echo_p2_lib_${index + 1}`,
        name: `P2 Library ${index + 1}`,
        type_line: 'Sorcery',
        oracle_text: '',
        zone: 'library',
      })),
      libraryCount: 9,
      graveyard: [
        { id: 'echo_p2_gy_1', name: 'Mountain', type_line: 'Basic Land - Mountain', oracle_text: '', zone: 'graveyard' },
        { id: 'echo_p2_gy_2', name: 'Faithless Looting', type_line: 'Sorcery', oracle_text: 'Draw two cards, then discard two cards.', zone: 'graveyard' },
      ],
      graveyardCount: 2,
      exile: [],
      exileCount: 0,
    };
    (game.state as any).manaPool.p2 = { white: 0, blue: 0, black: 0, red: 0, green: 0, colorless: 0 };
    (game as any).libraries.set('p2', [...(game.state as any).zones.p2.library]);

    const emitted: Array<{ room?: string; event: string; payload: any }> = [];
    const io = createMockIo(emitted);
    const { socket, handlers } = createMockSocket(playerId, echoGameId, emitted);

    registerInteractionHandlers(io as any, socket as any);
    registerResolutionHandlers(io as any, socket as any);

    await handlers['activateGraveyardAbility']({
      gameId: echoGameId,
      cardId: 'echo_of_eons_1',
      abilityId: 'flashback',
    });

    game.resolveTopOfStack();

    const p1Zones = (game.state as any).zones?.[playerId];
    const p2Zones = (game.state as any).zones?.p2;
    expect((p1Zones?.hand || [])).toHaveLength(7);
    expect((p1Zones?.graveyard || [])).toEqual([]);
    expect((p1Zones?.exile || []).map((card: any) => card.id)).toContain('echo_of_eons_1');
    expect(Number(p1Zones?.libraryCount || 0)).toBe(7);
    expect((((game as any).libraries.get(playerId) || []) as any[])).toHaveLength(7);

    expect((p2Zones?.hand || [])).toHaveLength(7);
    expect((p2Zones?.graveyard || [])).toEqual([]);
    expect(Number(p2Zones?.libraryCount || 0)).toBe(5);
    expect((((game as any).libraries.get('p2') || []) as any[])).toHaveLength(5);
  });

  it('replay resolveTopOfStack restores Echo of Eons wheel results for each player', async () => {
    const replayGameId = `${gameId}_echo_of_eons_replay`;
    const { game, playerId } = await seedGame(
      replayGameId,
      'echo_of_eons_replay_1',
      'Each player shuffles their hand and graveyard into their library, then draws seven cards.\nFlashback {2}{U}',
      {
        manaCost: '{4}{U}{U}',
        manaPool: { white: 0, blue: 1, black: 0, red: 0, green: 0, colorless: 2 },
        hand: [
          { id: 'echo_replay_hand_1', name: 'Opt', type_line: 'Instant', oracle_text: 'Scry 1, then draw a card.', zone: 'hand' },
          { id: 'echo_replay_hand_2', name: 'Shock', type_line: 'Instant', oracle_text: 'Shock deals 2 damage to any target.', zone: 'hand' },
        ],
        extraGraveyard: [
          { id: 'echo_replay_gy_1', name: 'Island', type_line: 'Basic Land - Island', oracle_text: '' },
          { id: 'echo_replay_gy_2', name: 'Consider', type_line: 'Instant', oracle_text: 'Surveil 1, then draw a card.' },
        ],
      },
    );
    (game.state as any).players = [
      { id: playerId, name: 'P1', spectator: false, life: 40 },
      { id: 'p2', name: 'P2', spectator: false, life: 40 },
    ];
    (game.state as any).life = { [playerId]: 40, p2: 40 };
    (game.state as any).zones[playerId].graveyard[0].name = 'Echo of Eons';
    (game.state as any).zones[playerId].graveyard[0].type_line = 'Sorcery';
    (game.state as any).zones[playerId].library = Array.from({ length: 10 }, (_value, index) => ({
      id: `echo_replay_p1_lib_${index + 1}`,
      name: `Replay P1 Library ${index + 1}`,
      type_line: 'Sorcery',
      oracle_text: '',
      zone: 'library',
    }));
    (game.state as any).zones[playerId].libraryCount = 10;
    (game as any).libraries.set(playerId, [...(game.state as any).zones[playerId].library]);
    (game.state as any).zones.p2 = {
      hand: [
        { id: 'echo_replay_p2_hand_1', name: 'Brainstorm', type_line: 'Instant', oracle_text: 'Draw three cards, then put two cards from your hand on top of your library in any order.', zone: 'hand' },
      ],
      handCount: 1,
      library: Array.from({ length: 9 }, (_value, index) => ({
        id: `echo_replay_p2_lib_${index + 1}`,
        name: `Replay P2 Library ${index + 1}`,
        type_line: 'Sorcery',
        oracle_text: '',
        zone: 'library',
      })),
      libraryCount: 9,
      graveyard: [
        { id: 'echo_replay_p2_gy_1', name: 'Mountain', type_line: 'Basic Land - Mountain', oracle_text: '', zone: 'graveyard' },
        { id: 'echo_replay_p2_gy_2', name: 'Faithless Looting', type_line: 'Sorcery', oracle_text: 'Draw two cards, then discard two cards.', zone: 'graveyard' },
      ],
      graveyardCount: 2,
      exile: [],
      exileCount: 0,
    };
    (game.state as any).manaPool.p2 = { white: 0, blue: 0, black: 0, red: 0, green: 0, colorless: 0 };
    (game as any).libraries.set('p2', [...(game.state as any).zones.p2.library]);

    game.applyEvent({
      type: 'activateGraveyardAbility',
      playerId,
      cardId: 'echo_of_eons_replay_1',
      abilityId: 'flashback',
      stackId: 'stack_echo_of_eons_replay_1',
      manaCost: '{2}{U}',
    } as any);

    game.applyEvent({ type: 'resolveTopOfStack' } as any);

    const p1Zones = (game.state as any).zones?.[playerId];
    const p2Zones = (game.state as any).zones?.p2;
    expect((p1Zones?.hand || [])).toHaveLength(7);
    expect((p1Zones?.graveyard || [])).toEqual([]);
    expect((p1Zones?.exile || []).map((card: any) => card.id)).toContain('echo_of_eons_replay_1');
    expect(Number(p1Zones?.libraryCount || 0)).toBe(7);
    expect((((game as any).libraries.get(playerId) || []) as any[])).toHaveLength(7);

    expect((p2Zones?.hand || [])).toHaveLength(7);
    expect((p2Zones?.graveyard || [])).toEqual([]);
    expect(Number(p2Zones?.libraryCount || 0)).toBe(5);
    expect((((game as any).libraries.get('p2') || []) as any[])).toHaveLength(5);
  });

  it('live flashback Galvanic Iteration copies the next instant or sorcery spell this turn', async () => {
    const galvanicGameId = `${gameId}_galvanic_iteration_live`;
    const { game, playerId } = await seedGame(
      galvanicGameId,
      'galvanic_iteration_1',
      'When you next cast an instant or sorcery spell this turn, copy that spell. You may choose new targets for the copy.\nFlashback {1}{U}{R}',
      {
        manaCost: '{U}{R}',
        manaPool: { white: 0, blue: 1, black: 0, red: 1, green: 0, colorless: 1 },
        hand: [
          {
            id: 'galvanic_followup_1',
            name: 'Galvanic Follow-Up',
            mana_cost: '',
            manaCost: '{0}',
            type_line: 'Instant',
            oracle_text: 'Draw a card.',
            zone: 'hand',
          },
        ],
      },
    );
    (game.state as any).zones[playerId].graveyard[0].name = 'Galvanic Iteration';
    (game.state as any).zones[playerId].graveyard[0].type_line = 'Instant';
    (game.state as any).phase = 'main1';
    (game.state as any).step = 'MAIN1';
    (game.state as any).priority = playerId;
    (game.state as any).activePlayer = playerId;
    (game.state as any).turnPlayer = playerId;
    (game.state as any).turnNumber = 3;
    (game.state as any).zones[playerId].library = [
      { id: 'galvanic_draw_1', name: 'Island', type_line: 'Basic Land - Island', oracle_text: '', zone: 'library' },
      { id: 'galvanic_draw_2', name: 'Mountain', type_line: 'Basic Land - Mountain', oracle_text: '', zone: 'library' },
    ];
    (game.state as any).zones[playerId].libraryCount = 2;
    (game as any).libraries.set(playerId, [...(game.state as any).zones[playerId].library]);

    const emitted: Array<{ room?: string; event: string; payload: any }> = [];
    const io = createMockIo(emitted);
    const { socket, handlers } = createMockSocket(playerId, galvanicGameId, emitted);

    registerInteractionHandlers(io as any, socket as any);
    registerResolutionHandlers(io as any, socket as any);
    registerGameActions(io as any, socket as any);

    await handlers['activateGraveyardAbility']({
      gameId: galvanicGameId,
      cardId: 'galvanic_iteration_1',
      abilityId: 'flashback',
    });

    game.resolveTopOfStack();

    expect(Array.isArray((game.state as any).delayedSpellCopiesThisTurn)).toBe(true);
    expect((game.state as any).delayedSpellCopiesThisTurn || []).toEqual(expect.arrayContaining([
      expect.objectContaining({ controllerId: playerId, sourceName: 'Galvanic Iteration' }),
    ]));

    await handlers['castSpellFromHand']({
      gameId: galvanicGameId,
      cardId: 'galvanic_followup_1',
      targets: [],
    });

    expect((game.state as any).delayedSpellCopiesThisTurn || []).toEqual([]);

    const stack = (game.state as any).stack || [];
    expect(stack).toHaveLength(2);
    const originalSpell = stack.find((item: any) => !item?.copiedFromStackItemId);
    const copiedSpell = stack.find((item: any) => item?.copiedFromStackItemId);
    expect(originalSpell?.card?.id).toBe('galvanic_followup_1');
    expect(copiedSpell?.copiedFromStackItemId).toBe(originalSpell?.id);

    game.resolveTopOfStack();
    game.resolveTopOfStack();

    const zones = (game.state as any).zones?.[playerId];
    expect((zones?.hand || []).map((card: any) => card.id)).toEqual(['galvanic_draw_1', 'galvanic_draw_2']);
    expect((zones?.exile || []).map((card: any) => card.id)).toContain('galvanic_iteration_1');
    expect((game.state as any).delayedSpellCopiesThisTurn || []).toEqual([]);
  });

  it('replay resolves Galvanic Iteration delayed copy on the next instant or sorcery spell', async () => {
    const replayGameId = `${gameId}_galvanic_iteration_replay`;
    const { game, playerId } = await seedGame(
      replayGameId,
      'galvanic_iteration_replay_1',
      'When you next cast an instant or sorcery spell this turn, copy that spell. You may choose new targets for the copy.\nFlashback {1}{U}{R}',
      {
        manaCost: '{U}{R}',
        manaPool: { white: 0, blue: 1, black: 0, red: 1, green: 0, colorless: 1 },
        hand: [
          {
            id: 'galvanic_followup_replay_1',
            name: 'Galvanic Follow-Up',
            mana_cost: '',
            manaCost: '{0}',
            type_line: 'Instant',
            oracle_text: 'Draw a card.',
            zone: 'hand',
          },
        ],
      },
    );
    (game.state as any).zones[playerId].graveyard[0].name = 'Galvanic Iteration';
    (game.state as any).zones[playerId].graveyard[0].type_line = 'Instant';
    (game.state as any).zones[playerId].library = [
      { id: 'galvanic_replay_draw_1', name: 'Island', type_line: 'Basic Land - Island', oracle_text: '', zone: 'library' },
      { id: 'galvanic_replay_draw_2', name: 'Mountain', type_line: 'Basic Land - Mountain', oracle_text: '', zone: 'library' },
    ];
    (game.state as any).zones[playerId].libraryCount = 2;
    (game as any).libraries.set(playerId, [...(game.state as any).zones[playerId].library]);

    game.applyEvent({
      type: 'activateGraveyardAbility',
      playerId,
      cardId: 'galvanic_iteration_replay_1',
      abilityId: 'flashback',
      stackId: 'stack_galvanic_iteration_replay_1',
      manaCost: '{1}{U}{R}',
    } as any);

    game.applyEvent({ type: 'resolveTopOfStack' } as any);

    expect((game.state as any).delayedSpellCopiesThisTurn || []).toEqual(expect.arrayContaining([
      expect.objectContaining({ controllerId: playerId, sourceName: 'Galvanic Iteration' }),
    ]));

    game.applyEvent({
      type: 'castSpell',
      playerId,
      fromZone: 'hand',
      stackItemId: 'stack_galvanic_followup_replay_1',
      card: {
        id: 'galvanic_followup_replay_1',
        name: 'Galvanic Follow-Up',
        mana_cost: '',
        manaCost: '{0}',
        type_line: 'Instant',
        oracle_text: 'Draw a card.',
        zone: 'hand',
      },
      targets: [],
    } as any);

    game.applyEvent({
      type: 'copyTriggeredSpellResolve',
      sourceName: 'Galvanic Iteration',
      controllerId: playerId,
      triggeringStackItemId: 'stack_galvanic_followup_replay_1',
      copiedStackItemId: 'copied_galvanic_followup_replay_1',
    } as any);

    const stack = (game.state as any).stack || [];
    expect(stack).toHaveLength(2);
    const copiedSpell = stack.find((item: any) => String(item?.id || '') === 'copied_galvanic_followup_replay_1');
    expect(copiedSpell?.copiedFromStackItemId).toBe('stack_galvanic_followup_replay_1');

    game.applyEvent({ type: 'resolveTopOfStack' } as any);
    game.applyEvent({ type: 'resolveTopOfStack' } as any);

    const zones = (game.state as any).zones?.[playerId];
    expect((zones?.hand || []).map((card: any) => card.id)).toEqual(['galvanic_replay_draw_1', 'galvanic_replay_draw_2']);
    expect((zones?.exile || []).map((card: any) => card.id)).toContain('galvanic_iteration_replay_1');
    expect((game.state as any).delayedSpellCopiesThisTurn || []).toEqual([]);
  });

  for (const abilityId of ['flashback', 'retrace', 'escape']) {
    it(`replays ${abilityId} as a cast-from-graveyard stack item`, async () => {
      const replayGameId = `${gameId}_${abilityId}`;
      const oracleText = abilityId === 'flashback'
        ? 'Target player draws two cards.\nFlashback—{1}{U}, Pay 3 life.'
        : abilityId === 'escape'
          ? 'Escape {2}{G}, Exile three other cards from your graveyard.'
          : `${abilityId} sample text`;
      const { game, playerId } = await seedGame(replayGameId, `${abilityId}_1`, oracleText, {
        manaCost: abilityId === 'retrace' ? '{2}{B}' : undefined,
        manaPool: abilityId === 'flashback'
          ? { white: 0, blue: 1, black: 0, red: 0, green: 0, colorless: 1 }
          : abilityId === 'escape'
            ? { white: 0, blue: 0, black: 0, red: 0, green: 1, colorless: 2 }
            : { white: 0, blue: 0, black: 1, red: 0, green: 0, colorless: 2 },
        life: abilityId === 'flashback' ? 20 : 40,
      });

      game.applyEvent({
        type: 'activateGraveyardAbility',
        playerId,
        cardId: `${abilityId}_1`,
        abilityId,
        ...(abilityId === 'flashback' ? { manaCost: '{1}{U}', lifePaidForCost: 3 } : {}),
        ...(abilityId === 'escape' ? { manaCost: '{2}{G}' } : {}),
        ...(abilityId === 'retrace' ? { manaCost: '{2}{B}' } : {}),
      });

      const zones = (game.state as any).zones?.[playerId];
      expect(zones?.graveyardCount).toBe(0);
      const stack = (game.state as any).stack || [];
      expect(stack).toHaveLength(1);
      expect(stack[0]?.card?.id).toBe(`${abilityId}_1`);
      expect(stack[0]?.card?.castWithAbility).toBe(abilityId);
      expect((game.state as any).castFromGraveyardThisTurn?.[playerId]).toBe(true);
      expect((game.state as any).noncreatureSpellsCastThisTurn?.[playerId]).toBe(1);
      if (abilityId === 'flashback') {
        expect((game.state as any).manaPool?.[playerId]).toEqual({ white: 0, blue: 0, black: 0, red: 0, green: 0, colorless: 0 });
        expect((game.state as any).life?.[playerId]).toBe(17);
      }
    });
  }

  it('replays escape creature casts with escape entry counters on the stack item', async () => {
    const replayGameId = `${gameId}_woe_strider_replay`;
    const { game, playerId } = await seedGame(
      replayGameId,
      'woe_strider_replay_1',
      'When this creature enters, create a 0/1 white Goat creature token.\nSacrifice another creature: Scry 1.\nEscape—{3}{B}{B}, Exile four other cards from your graveyard. (You may cast this card from your graveyard for its escape cost.)\nThis creature escapes with two +1/+1 counters on it.',
      {
        manaCost: '{2}{B}',
        manaPool: { white: 0, blue: 0, black: 2, red: 0, green: 0, colorless: 3 },
        extraGraveyard: [
          { id: 'woe_replay_cost_1', name: 'Cost One', type_line: 'Instant', oracle_text: '' },
          { id: 'woe_replay_cost_2', name: 'Cost Two', type_line: 'Sorcery', oracle_text: '' },
          { id: 'woe_replay_cost_3', name: 'Cost Three', type_line: 'Creature - Human', oracle_text: '' },
          { id: 'woe_replay_cost_4', name: 'Cost Four', type_line: 'Enchantment', oracle_text: '' },
        ],
      },
    );
    Object.assign((game.state as any).zones?.[playerId]?.graveyard?.[0] || {}, {
      name: 'Woe Strider',
      type_line: 'Creature — Horror',
      power: '3',
      toughness: '2',
    });

    game.applyEvent({
      type: 'activateGraveyardAbility',
      playerId,
      cardId: 'woe_strider_replay_1',
      abilityId: 'escape',
      manaCost: '{3}{B}{B}',
      exiledCardIdsFromGraveyardForCost: ['woe_replay_cost_1', 'woe_replay_cost_2', 'woe_replay_cost_3', 'woe_replay_cost_4'],
    } as any);

    const stack = (game.state as any).stack || [];
    expect(stack).toHaveLength(1);
    expect(stack[0]?.card?.castWithAbility).toBe('escape');
    expect(stack[0]?.card?.entersBattlefieldWithCounters).toEqual({ '+1/+1': 2 });

    game.resolveTopOfStack();

    const battlefield = (game.state as any).battlefield || [];
    const woeStrider = battlefield.find((permanent: any) => permanent?.card?.name === 'Woe Strider');
    expect(woeStrider?.counters?.['+1/+1']).toBe(2);
  });

  it('replays escaped Uro with the escape marker preserved and its ETB value trigger queued', async () => {
    const replayGameId = `${gameId}_uro_replay`;
    const { game, playerId } = await seedGame(
      replayGameId,
      'uro_replay_1',
      "When Uro enters, sacrifice it unless it escaped.\nWhenever Uro enters or attacks, you gain 3 life and draw a card, then you may put a land card from your hand onto the battlefield.\nEscape—{G}{G}{U}{U}, Exile five other cards from your graveyard. (You may cast this card from your graveyard for its escape cost.)",
      {
        manaCost: '{1}{G}{U}',
        manaPool: { white: 0, blue: 2, black: 0, red: 0, green: 2, colorless: 0 },
        extraGraveyard: [
          { id: 'uro_replay_cost_1', name: 'Cost One', type_line: 'Instant', oracle_text: '' },
          { id: 'uro_replay_cost_2', name: 'Cost Two', type_line: 'Sorcery', oracle_text: '' },
          { id: 'uro_replay_cost_3', name: 'Cost Three', type_line: 'Creature - Human', oracle_text: '' },
          { id: 'uro_replay_cost_4', name: 'Cost Four', type_line: 'Enchantment', oracle_text: '' },
          { id: 'uro_replay_cost_5', name: 'Cost Five', type_line: 'Artifact', oracle_text: '' },
        ],
      },
    );
    Object.assign((game.state as any).zones?.[playerId]?.graveyard?.[0] || {}, {
      name: "Uro, Titan of Nature's Wrath",
      type_line: 'Legendary Creature — Elder Giant',
      power: '6',
      toughness: '6',
    });

    game.applyEvent({
      type: 'activateGraveyardAbility',
      playerId,
      cardId: 'uro_replay_1',
      abilityId: 'escape',
      manaCost: '{G}{G}{U}{U}',
      exiledCardIdsFromGraveyardForCost: ['uro_replay_cost_1', 'uro_replay_cost_2', 'uro_replay_cost_3', 'uro_replay_cost_4', 'uro_replay_cost_5'],
    } as any);

    game.resolveTopOfStack();

    const battlefield = (game.state as any).battlefield || [];
    const uro = battlefield.find((permanent: any) => permanent?.card?.name === "Uro, Titan of Nature's Wrath");
    expect(uro).toBeDefined();
    expect(uro?.escapedFrom).toBe('graveyard');

    const stack = (game.state as any).stack || [];
    expect(stack).toHaveLength(1);
    expect(String(stack[0]?.description || stack[0]?.effect || '')).toMatch(/gain 3 life and draw a card/i);
  });

  it('live Torrential Gearhulk casts a targeted instant from graveyard for free and exiles it on resolution', async () => {
    const torrentialGameId = `${gameId}_torrential_live`;
    const { game, playerId } = await castWithTorrentialGearhulk(
      torrentialGameId,
      'torrential_instant_1',
      'torrential_draw_1',
    );

    game.resolveTopOfStack();

    const zones = (game.state as any).zones?.[playerId];
    expect((zones?.hand || []).map((card: any) => card.id)).toEqual(['torrential_draw_1']);
    expect((zones?.exile || []).map((card: any) => card.id)).toContain('torrential_instant_1');
    expect((zones?.graveyard || []).map((card: any) => card.id)).not.toContain('torrential_instant_1');
  });

  it('declining an optional Torrential Gearhulk graveyard cast leaves the card in the graveyard', async () => {
    const torrentialGameId = `${gameId}_torrential_decline`;
    const { game, playerId } = await seedGame(
      torrentialGameId,
      'torrential_decline_instant_1',
      'Draw a card.',
      {
        manaCost: '{U}',
        name: 'Think Twice',
        typeLine: 'Instant',
        extraGraveyard: [
          {
            id: 'torrential_decline_noninstant_1',
            name: 'Divination',
            type_line: 'Sorcery',
            mana_cost: '{2}{U}',
            oracle_text: 'Draw two cards.',
          },
        ],
      },
    );

    (game.state as any).phase = 'main';
    (game.state as any).step = 'MAIN1';
    (game.state as any).turnPlayer = playerId;
    (game.state as any).activePlayer = playerId;
    (game.state as any).priority = playerId;
    (game.state as any).stack = [
      {
        id: `stack_${torrentialGameId}_gearhulk`,
        type: 'spell',
        controller: playerId,
        card: {
          id: `torrential_gearhulk_${torrentialGameId}`,
          name: 'Torrential Gearhulk',
          mana_cost: '{4}{U}{U}',
          type_line: 'Artifact Creature - Construct',
          oracle_text: 'Flash\nWhen this creature enters, you may cast target instant card from your graveyard without paying its mana cost. If that spell would be put into your graveyard, exile it instead.',
          zone: 'stack',
          power: '5',
          toughness: '6',
        },
      },
    ];

    const emitted: Array<{ room?: string; event: string; payload: any }> = [];
    const io = createMockIo(emitted);
    const { socket, handlers } = createMockSocket(playerId, torrentialGameId, emitted);

    registerInteractionHandlers(io as any, socket as any);
    registerResolutionHandlers(io as any, socket as any);
    registerGameActions(io as any, socket as any);

    game.resolveTopOfStack();
    game.resolveTopOfStack();

    let targetStep = ResolutionQueueManager.getQueue(torrentialGameId).steps[0] as any;
    if (targetStep?.type === ResolutionStepType.OPTION_CHOICE) {
      await handlers['submitResolutionResponse']({
        gameId: torrentialGameId,
        stepId: String(targetStep.id),
        selections: 'yes',
      });
      targetStep = ResolutionQueueManager.getQueue(torrentialGameId).steps[0] as any;
    }

    expect(targetStep?.type).toBe(ResolutionStepType.GRAVEYARD_SELECTION);

    await handlers['submitResolutionResponse']({
      gameId: torrentialGameId,
      stepId: String(targetStep.id),
      selections: ['torrential_decline_instant_1'],
    });

    const castChoiceStep = ResolutionQueueManager.getQueue(torrentialGameId).steps[0] as any;
    expect(castChoiceStep?.type).toBe(ResolutionStepType.OPTION_CHOICE);

    await handlers['submitResolutionResponse']({
      gameId: torrentialGameId,
      stepId: String(castChoiceStep.id),
      selections: 'decline',
    });

    const zones = (game.state as any).zones?.[playerId];
    expect((zones?.graveyard || []).map((card: any) => card.id)).toContain('torrential_decline_instant_1');
    expect(((game.state as any).stack || []).some((entry: any) => String(entry?.card?.id || '') === 'torrential_decline_instant_1')).toBe(false);
    expect(ResolutionQueueManager.getStepsForPlayer(torrentialGameId, playerId).some((step: any) => String((step as any)?.castFromGraveyardCardId || '') === 'torrential_decline_instant_1')).toBe(false);
  });

  it('replays a declined cast-from-graveyard prompt without moving the card', async () => {
    const replayGameId = `${gameId}_graveyard_decline_replay`;
    const { game, playerId } = await seedGame(
      replayGameId,
      'graveyard_decline_replay_instant_1',
      'Draw a card.',
      {
        manaCost: '{U}',
        name: 'Think Twice',
        typeLine: 'Instant',
      },
    );

    const graveyardCard = (game.state as any).zones?.[playerId]?.graveyard?.[0];
    const step = ResolutionQueueManager.addStep(replayGameId, {
      type: ResolutionStepType.OPTION_CHOICE,
      playerId: playerId as any,
      sourceId: 'graveyard_decline_replay_source_1',
      sourceName: 'Replay Source',
      description: 'You may cast Think Twice from your graveyard.',
      mandatory: false,
      options: [
        { id: 'cast', label: 'Cast' },
        { id: 'decline', label: 'Decline' },
      ],
      minSelections: 1,
      maxSelections: 1,
      castFromGraveyardCardId: 'graveyard_decline_replay_instant_1',
      castFromGraveyardCard: { ...(graveyardCard as any) },
      castFromGraveyardWithoutPayingManaCost: true,
      castFromGraveyardExileAfterResolution: true,
    });

    game.applyEvent({
      type: 'castFromGraveyardPromptResolve',
      playerId,
      sourceId: 'graveyard_decline_replay_source_1',
      resolvedStepId: step.id,
      cardId: 'graveyard_decline_replay_instant_1',
      choice: 'decline',
    } as any);

    const zones = (game.state as any).zones?.[playerId];
    expect((zones?.graveyard || []).map((card: any) => card.id)).toContain('graveyard_decline_replay_instant_1');
    expect((zones?.exile || []).map((card: any) => card.id)).not.toContain('graveyard_decline_replay_instant_1');
    expect(((game.state as any).stack || []).some((entry: any) => String(entry?.card?.id || '') === 'graveyard_decline_replay_instant_1')).toBe(false);
    expect(ResolutionQueueManager.getStepsForPlayer(replayGameId, playerId).some((queuedStep: any) => String((queuedStep as any)?.castFromGraveyardCardId || '') === 'graveyard_decline_replay_instant_1')).toBe(false);
  });

  it('replays Torrential Gearhulk free graveyard casts with exile replacement after resolution', async () => {
    const replayGameId = `${gameId}_torrential_replay`;
    const { game, playerId } = await castWithTorrentialGearhulk(
      replayGameId,
      'torrential_replay_instant_1',
      'torrential_replay_draw_1',
    );

    const persistedEvents = getEvents(replayGameId);
    game.reset!(true);
    (game.state as any).phase = 'main';
    (game.state as any).step = 'MAIN1';
    (game.state as any).turnPlayer = playerId;
    (game.state as any).activePlayer = playerId;
    (game.state as any).priority = playerId;
    (game.state as any).zones[playerId].library = [
      {
        id: 'torrential_replay_draw_1',
        name: 'Island',
        type_line: 'Basic Land - Island',
        oracle_text: '',
        zone: 'library',
      },
    ];
    (game.state as any).zones[playerId].libraryCount = 1;
    (game as any).libraries.set(playerId, [
      {
        id: 'torrential_replay_draw_1',
        name: 'Island',
        type_line: 'Basic Land - Island',
        oracle_text: '',
        zone: 'library',
      },
    ]);
    game.replay!(transformDbEventsForReplay(persistedEvents as any));

    const replayedStackItem = (((game.state as any).stack || []) as any[]).find((entry: any) => String(entry?.card?.id || '') === 'torrential_replay_instant_1');
    expect(replayedStackItem).toBeDefined();
    expect(replayedStackItem?.castFromGraveyard).toBe(true);

    game.applyEvent({ type: 'resolveTopOfStack' } as any);

    const replayZones = (game.state as any).zones?.[playerId];
    expect((replayZones?.exile || []).map((card: any) => card.id)).toContain('torrential_replay_instant_1');
    expect((replayZones?.graveyard || []).map((card: any) => card.id)).not.toContain('torrential_replay_instant_1');
    expect(ResolutionQueueManager.getStepsForPlayer(replayGameId, playerId).some((step: any) => String((step as any)?.castFromGraveyardCardId || '') === 'torrential_replay_instant_1')).toBe(false);
  });

  it('replays cast-from-graveyard abilities using the persisted live stack id when present', async () => {
    const replayGameId = `${gameId}_flashback_stack_id`;
    const { game, playerId } = await seedGame(replayGameId, 'flashback_stack_id_1', 'Target player draws two cards.\nFlashback—{1}{U}, Pay 3 life.', {
      manaPool: { white: 0, blue: 1, black: 0, red: 0, green: 0, colorless: 1 },
      life: 20,
    });

    game.applyEvent({
      type: 'activateGraveyardAbility',
      playerId,
      cardId: 'flashback_stack_id_1',
      abilityId: 'flashback',
      stackId: 'stack_flashback_live_1',
      manaCost: '{1}{U}',
      lifePaidForCost: 3,
    });

    const stack = (game.state as any).stack || [];
    expect(stack).toHaveLength(1);
    expect(stack[0]?.id).toBe('stack_flashback_live_1');
    expect(stack[0]?.card?.id).toBe('flashback_stack_id_1');
    expect(stack[0]?.card?.castWithAbility).toBe('flashback');
    expect((game.state as any).noncreatureSpellsCastThisTurn?.[playerId]).toBe(1);
  });
  
  it('replay restores persisted targets for graveyard spell casts', async () => {
    const replayGameId = `${gameId}_flashback_targets`;
    const { game, playerId } = await seedGame(replayGameId, 'flashback_targeted_1', 'Target creature gets +1/+1 until end of turn.\nFlashback {U}', {
      manaPool: { white: 0, blue: 1, black: 0, red: 0, green: 0, colorless: 0 },
    });

    game.applyEvent({
      type: 'activateGraveyardAbility',
      playerId,
      cardId: 'flashback_targeted_1',
      abilityId: 'flashback',
      stackId: 'stack_flashback_targeted_1',
      manaCost: '{U}',
      targets: ['battlefield_target_1'],
    });

    const stack = (game.state as any).stack || [];
    expect(stack).toHaveLength(1);
    expect(stack[0]?.id).toBe('stack_flashback_targeted_1');
    expect(stack[0]?.card?.id).toBe('flashback_targeted_1');
    expect(stack[0]?.targets).toEqual(['battlefield_target_1']);
  });

  it('replay applies recorded jump-start discard choices before moving the spell to the stack', async () => {
    const replayGameId = `${gameId}_jump_start_replay`;
    const { game, playerId } = await seedGame(replayGameId, 'jump_start_replay_1', 'Draw a card.\nJump-start {1}{U}', {
      manaPool: { white: 0, blue: 1, black: 0, red: 0, green: 0, colorless: 1 },
      hand: [
        {
          id: 'jump_start_replay_discard_1',
          name: 'Spare Idea',
          type_line: 'Instant',
          oracle_text: '',
          zone: 'hand',
        },
      ],
    });

    game.applyEvent({
      type: 'activateGraveyardAbility',
      playerId,
      cardId: 'jump_start_replay_1',
      abilityId: 'jump-start',
      manaCost: '{1}{U}',
      discardedCardIds: ['jump_start_replay_discard_1'],
    });

    const zones = (game.state as any).zones?.[playerId];
    expect((zones?.hand || []).map((card: any) => card.id)).toEqual([]);
    expect((zones?.graveyard || []).map((card: any) => card.id)).toEqual(['jump_start_replay_discard_1']);
    const stack = (game.state as any).stack || [];
    expect(stack).toHaveLength(1);
    expect(stack[0]?.card?.id).toBe('jump_start_replay_1');
    expect(stack[0]?.card?.castWithAbility).toBe('jump-start');
    expect((game.state as any).manaPool?.[playerId]).toEqual({ white: 0, blue: 0, black: 0, red: 0, green: 0, colorless: 0 });
  });

  it('replays queued retrace discard prompts before the discard cost is paid', async () => {
    const replayGameId = `${gameId}_retrace_prompt_replay`;
    const { game, playerId } = await seedGame(replayGameId, 'retrace_prompt_1', 'Flame Jab deals 1 damage to any target.\nRetrace', {
      hand: [
        {
          id: 'retrace_prompt_land_1',
          name: 'Mountain',
          type_line: 'Basic Land - Mountain',
          oracle_text: '',
          zone: 'hand',
        },
      ],
    });

    game.applyEvent({
      type: 'activateGraveyardAbility',
      playerId,
      cardId: 'retrace_prompt_1',
      abilityId: 'retrace',
      queuedResolutionStep: {
        id: 'queued_retrace_discard_1',
        type: ResolutionStepType.DISCARD_SELECTION,
        playerId,
        sourceId: 'retrace_prompt_1',
        sourceName: 'Grave Spell',
        description: 'Grave Spell: Discard 1 land card to cast it using retrace.',
        mandatory: false,
        hand: [
          {
            id: 'retrace_prompt_land_1',
            name: 'Mountain',
            type_line: 'Basic Land - Mountain',
            oracle_text: '',
            zone: 'hand',
          },
        ],
        discardCount: 1,
        currentHandSize: 1,
        maxHandSize: 7,
        reason: 'activation_cost',
        graveyardCastDiscardAsCost: true,
        cardId: 'retrace_prompt_1',
        abilityId: 'retrace',
        cardName: 'Grave Spell',
        discardTypeRestriction: 'land',
      },
    } as any);

    const zones = (game.state as any).zones?.[playerId];
    expect((zones?.graveyard || []).map((card: any) => card.id)).toContain('retrace_prompt_1');
    expect((game.state as any).stack || []).toHaveLength(0);
    const steps = ResolutionQueueManager.getStepsForPlayer(replayGameId, playerId);
    expect(steps).toHaveLength(1);
    expect(String((steps[0] as any)?.id || '')).toBe('queued_retrace_discard_1');
    expect((steps[0] as any)?.graveyardCastDiscardAsCost).toBe(true);
  });

  it('replays queued escape exile prompts before the exile cost is paid', async () => {
    const replayGameId = `${gameId}_escape_prompt_replay`;
    const { game, playerId } = await seedGame(replayGameId, 'escape_prompt_1', 'Return target creature card from your graveyard to your hand.\nEscape {2}{G}, Exile three other cards from your graveyard.', {
      extraGraveyard: [
        { id: 'escape_prompt_cost_1', name: 'Card One', type_line: 'Instant', oracle_text: '' },
        { id: 'escape_prompt_cost_2', name: 'Card Two', type_line: 'Sorcery', oracle_text: '' },
        { id: 'escape_prompt_cost_3', name: 'Card Three', type_line: 'Creature - Human', oracle_text: '' },
      ],
    });

    game.applyEvent({
      type: 'activateGraveyardAbility',
      playerId,
      cardId: 'escape_prompt_1',
      abilityId: 'escape',
      queuedResolutionStep: {
        id: 'queued_escape_exile_1',
        type: ResolutionStepType.GRAVEYARD_SELECTION,
        playerId,
        sourceId: 'escape_prompt_1',
        sourceName: 'Grave Spell',
        description: 'Grave Spell: Exile 3 other cards from your graveyard to cast it using escape.',
        mandatory: false,
        targetPlayerId: playerId,
        minTargets: 3,
        maxTargets: 3,
        destination: 'exile',
        cardId: 'escape_prompt_1',
        cardName: 'Grave Spell',
        title: 'Exile 3 other cards for Grave Spell',
        validTargets: [
          { id: 'escape_prompt_cost_1', label: 'Card One', description: 'Instant', imageUrl: undefined },
          { id: 'escape_prompt_cost_2', label: 'Card Two', description: 'Sorcery', imageUrl: undefined },
          { id: 'escape_prompt_cost_3', label: 'Card Three', description: 'Creature - Human', imageUrl: undefined },
        ],
        graveyardCastExileAsCost: true,
        abilityId: 'escape',
        manaCost: '{2}{G}',
      },
    } as any);

    const zones = (game.state as any).zones?.[playerId];
    expect((zones?.graveyard || []).map((card: any) => card.id).sort()).toEqual(['escape_prompt_1', 'escape_prompt_cost_1', 'escape_prompt_cost_2', 'escape_prompt_cost_3']);
    expect((zones?.exile || []).map((card: any) => card.id)).toEqual([]);
    expect((game.state as any).stack || []).toHaveLength(0);
    const steps = ResolutionQueueManager.getStepsForPlayer(replayGameId, playerId);
    expect(steps).toHaveLength(1);
    expect(String((steps[0] as any)?.id || '')).toBe('queued_escape_exile_1');
    expect((steps[0] as any)?.graveyardCastExileAsCost).toBe(true);
  });

  it('replays queued Dread Return sacrifice prompts before the sacrifice cost is paid', async () => {
    const replayGameId = `${gameId}_dread_return_prompt_replay`;
    const { game, playerId } = await seedGame(
      replayGameId,
      'dread_return_prompt_1',
      'Return target creature card from your graveyard to the battlefield.\nFlashback-Sacrifice three creatures.',
      {
        extraGraveyard: [
          { id: 'dread_return_prompt_target_1', name: 'Runeclaw Bear', type_line: 'Creature - Bear', oracle_text: '' },
        ],
      },
    );
    (game.state as any).battlefield = [
      {
        id: 'dread_return_prompt_sac_1',
        controller: playerId,
        owner: playerId,
        card: { id: 'dread_return_prompt_sac_1', name: 'Sacrifice One', type_line: 'Creature - Zombie', oracle_text: '' },
      },
      {
        id: 'dread_return_prompt_sac_2',
        controller: playerId,
        owner: playerId,
        card: { id: 'dread_return_prompt_sac_2', name: 'Sacrifice Two', type_line: 'Creature - Skeleton', oracle_text: '' },
      },
      {
        id: 'dread_return_prompt_sac_3',
        controller: playerId,
        owner: playerId,
        card: { id: 'dread_return_prompt_sac_3', name: 'Sacrifice Three', type_line: 'Creature - Spirit', oracle_text: '' },
      },
    ];

    game.applyEvent({
      type: 'activateGraveyardAbility',
      playerId,
      cardId: 'dread_return_prompt_1',
      abilityId: 'flashback',
      queuedResolutionStep: {
        id: 'queued_dread_return_sacrifice_1',
        type: ResolutionStepType.TARGET_SELECTION,
        playerId,
        sourceId: 'dread_return_prompt_1',
        sourceName: 'Grave Spell',
        description: 'Grave Spell: Sacrifice 3 creatures to cast it using flashback.',
        mandatory: false,
        validTargets: [
          { id: 'dread_return_prompt_sac_1', label: 'Sacrifice One', description: 'Creature - Zombie', imageUrl: undefined },
          { id: 'dread_return_prompt_sac_2', label: 'Sacrifice Two', description: 'Creature - Skeleton', imageUrl: undefined },
          { id: 'dread_return_prompt_sac_3', label: 'Sacrifice Three', description: 'Creature - Spirit', imageUrl: undefined },
        ],
        targetTypes: ['sacrifice_cost'],
        minTargets: 3,
        maxTargets: 3,
        targetDescription: 'creatures you control',
        sacrificeSelection: true,
        sacrificeSourceName: 'Grave Spell',
        sacrificePermanentType: 'creature',
        sacrificeReason: 'Cast Grave Spell using flashback',
        graveyardCastSacrificeAsCost: true,
        cardId: 'dread_return_prompt_1',
        abilityId: 'flashback',
        cardName: 'Grave Spell',
        sacrificeType: 'creature',
        sacrificeCount: 3,
      },
    } as any);

    const zones = (game.state as any).zones?.[playerId];
    expect((zones?.graveyard || []).map((card: any) => card.id).sort()).toEqual(['dread_return_prompt_1', 'dread_return_prompt_target_1']);
    expect((game.state as any).stack || []).toHaveLength(0);
    const steps = ResolutionQueueManager.getStepsForPlayer(replayGameId, playerId);
    expect(steps).toHaveLength(1);
    expect(String((steps[0] as any)?.id || '')).toBe('queued_dread_return_sacrifice_1');
    expect((steps[0] as any)?.graveyardCastSacrificeAsCost).toBe(true);
  });

  it('replay applies recorded escape exile choices before moving the spell to the stack', async () => {
    const replayGameId = `${gameId}_escape_replay`;
    const { game, playerId } = await seedGame(replayGameId, 'escape_replay_1', 'Return target creature card from your graveyard to your hand.\nEscape {2}{G}, Exile three other cards from your graveyard.', {
      manaPool: { white: 0, blue: 0, black: 0, red: 0, green: 1, colorless: 2 },
      extraGraveyard: [
        { id: 'escape_replay_cost_1', name: 'Card One', type_line: 'Instant', oracle_text: '' },
        { id: 'escape_replay_cost_2', name: 'Card Two', type_line: 'Sorcery', oracle_text: '' },
        { id: 'escape_replay_cost_3', name: 'Card Three', type_line: 'Creature - Human', oracle_text: '' },
      ],
    });

    game.applyEvent({
      type: 'activateGraveyardAbility',
      playerId,
      cardId: 'escape_replay_1',
      abilityId: 'escape',
      manaCost: '{2}{G}',
      exiledCardIdsFromGraveyardForCost: ['escape_replay_cost_1', 'escape_replay_cost_2', 'escape_replay_cost_3'],
    });

    const zones = (game.state as any).zones?.[playerId];
    expect((zones?.graveyard || []).map((card: any) => card.id)).toEqual([]);
    expect((zones?.exile || []).map((card: any) => card.id).sort()).toEqual(['escape_replay_cost_1', 'escape_replay_cost_2', 'escape_replay_cost_3']);
    const stack = (game.state as any).stack || [];
    expect(stack).toHaveLength(1);
    expect(stack[0]?.card?.id).toBe('escape_replay_1');
    expect(stack[0]?.card?.castWithAbility).toBe('escape');
    expect((game.state as any).manaPool?.[playerId]).toEqual({ white: 0, blue: 0, black: 0, red: 0, green: 0, colorless: 0 });
  });
});