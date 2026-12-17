import { afterEach, describe, expect, it, vi } from 'vitest';

import { parseOracleTextToIR } from '../../rules-engine/src/oracleIRParser.js';
import { applyOracleIRStepsOnServer } from '../src/state/modules/oracleIrServerZoneSync.js';
import { buildOracleIRExecutionContext } from '../../rules-engine/src/oracleIRExecutorExecutionContext.js';
import { ResolutionQueueManager, ResolutionStepType } from '../src/state/resolution/index.js';
import { handleGraveyardSelectionResponse } from '../src/socket/resolutionGraveyardSelectionApplyHandlers.js';
import { getStackItems } from '../../rules-engine/src/stackOperations.js';

const ORACLE =
  'Vigilance\n{T}: Target opponent whose turn it is may cast a spell from their hand without paying its mana cost. If they do, you copy that spell. You may choose new targets for the copy. If they don\'t, you draw a card.';

describe('Cmdr. Troi, Outgoing Empath (#126)', () => {
  const gameId = 'test_cmdr_troi_outgoing_empath';

  afterEach(() => {
    ResolutionQueueManager.removeQueue(gameId);
    vi.unstubAllEnvs();
  });

  it('parses activated effect as opponent_may_cast_from_hand_copy_or_draw', () => {
    const ir = parseOracleTextToIR(ORACLE, 'Cmdr. Troi, Outgoing Empath');
    const activated = ir.abilities.find((a) => a.type === 'activated');
    expect(activated).toBeTruthy();
    const steps = activated?.steps || [];
    expect(steps.map((s) => s.kind)).toEqual(['opponent_may_cast_from_hand_copy_or_draw']);
    expect(steps[0]).toMatchObject({
      kind: 'opponent_may_cast_from_hand_copy_or_draw',
      whoseTurnItIs: true,
      withoutPayingManaCost: true,
      allowNewTargets: true,
      drawIfDeclined: { kind: 'number', value: 1 },
    });
  });

  it('queues a hand free-cast prompt for the active opponent; decline draws for the controller', async () => {
    vi.stubEnv('ORACLE_IR_ACTIVATED_PRIMARY', '1');
    vi.stubEnv('ORACLE_IR_SPELL_PRIMARY', '1');

    const controller = 'p_rot';
    const opponent = 'p_a2';
    const sourceId = 'perm_troi_1';

    const state: any = {
      players: [
        { id: controller, name: 'Rot', life: 40, hand: [], library: [{ id: 'lib1', name: 'Island' }], graveyard: [] },
        { id: opponent, name: 'A2', life: 40, hand: [{ id: 'bolt1', name: 'Lightning Bolt', type_line: 'Instant', oracle_text: 'Lightning Bolt deals 3 damage to any target.' }], library: [], graveyard: [] },
      ],
      turnPlayer: opponent,
      activePlayerId: opponent,
      activePlayerIndex: 1,
      stack: [],
      battlefield: [
        {
          id: sourceId,
          controller,
          card: { id: 'troi_card', name: 'Cmdr. Troi, Outgoing Empath', type_line: 'Legendary Creature — Betazoid Human Advisor', oracle_text: ORACLE },
          tapped: true,
        },
      ],
      zones: {
        [controller]: { hand: [], library: [{ id: 'lib1', name: 'Island' }], graveyard: [], exile: [] },
        [opponent]: {
          hand: [{ id: 'bolt1', name: 'Lightning Bolt', type_line: 'Instant', oracle_text: 'Lightning Bolt deals 3 damage to any target.' }],
          library: [],
          graveyard: [],
          exile: [],
        },
      },
    };

    const libraries = new Map<string, any[]>([
      [controller, state.zones[controller].library],
      [opponent, []],
    ]);
    const ctx: any = {
      gameId,
      state,
      libraries,
      bumpSeq: vi.fn(),
      io: { to: () => ({ emit: vi.fn() }) },
    };

    const ir = parseOracleTextToIR(ORACLE, 'Cmdr. Troi, Outgoing Empath');
    const steps = ir.abilities.find((a) => a.type === 'activated')?.steps || [];
    const irCtx = buildOracleIRExecutionContext({
      controllerId: controller,
      sourceId,
      sourceName: 'Cmdr. Troi, Outgoing Empath',
      sourceObjectType: 'ability',
      targetPlayerId: opponent,
      selectorContext: { targetPlayerId: opponent },
    });

    const result = applyOracleIRStepsOnServer(ctx, state, steps, irCtx, { allowOptional: true }, {
      controller,
      card: state.battlefield[0].card,
      effectiveCard: state.battlefield[0].card,
      item: { id: sourceId, source: sourceId },
    });

    expect(result.automationGaps.some((g) => g.stepKind === 'opponent_may_cast_from_hand_copy_or_draw')).toBe(true);

    const prompt = ResolutionQueueManager.getStepsForPlayer(gameId, opponent)
      .find((s) => (s as any).opponentMayCastFromHandCopyOrDraw === true);
    expect(prompt).toBeTruthy();
    expect(prompt?.type).toBe(ResolutionStepType.GRAVEYARD_SELECTION);
    expect((prompt as any).validTargets?.some((t: any) => t.id === 'bolt1')).toBe(true);

    const handBefore = state.zones[controller].hand.length;
    const game: any = { state, ctx, bumpSeq: vi.fn(), seq: 0 };
    ctx.state = state;
    await handleGraveyardSelectionResponse(
      { to: () => ({ emit: vi.fn() }) } as any,
      game,
      gameId,
      prompt as any,
      { playerId: opponent, cancelled: true, selections: [] },
    );

    expect(game.state.zones[controller].hand.length).toBe(handBefore + 1);
  });

  it('on free cast, copies the spell for the Troi controller', async () => {
    vi.stubEnv('ORACLE_IR_ACTIVATED_PRIMARY', '1');
    vi.stubEnv('ORACLE_IR_SPELL_PRIMARY', '1');

    const controller = 'p_rot';
    const opponent = 'p_a2';
    const sourceId = 'perm_troi_2';
    const drawSpell = {
      id: 'div1',
      name: 'Divination',
      type_line: 'Sorcery',
      oracle_text: 'Draw two cards.',
      mana_cost: '{2}{U}',
      cmc: 3,
    };

    const state: any = {
      players: [
        { id: controller, name: 'Rot', life: 40, hand: [], library: [], graveyard: [] },
        { id: opponent, name: 'A2', life: 40, hand: [drawSpell], library: [], graveyard: [] },
      ],
      turnPlayer: opponent,
      activePlayerId: opponent,
      stack: [],
      battlefield: [
        {
          id: sourceId,
          controller,
          card: { id: 'troi_card', name: 'Cmdr. Troi, Outgoing Empath', oracle_text: ORACLE },
          tapped: true,
        },
      ],
      zones: {
        [controller]: { hand: [], library: [], graveyard: [], exile: [] },
        [opponent]: { hand: [drawSpell], library: [], graveyard: [], exile: [] },
      },
    };

    const game: any = {
      state,
      seq: 1,
      bumpSeq: vi.fn(),
      applyEvent: (ev: any) => {
        if (ev?.type === 'castSpell' || ev?.kind === 'castSpell') {
          const card = state.zones[opponent].hand.find((c: any) => c.id === ev.cardId) || drawSpell;
          state.zones[opponent].hand = state.zones[opponent].hand.filter((c: any) => c.id !== card.id);
          state.stack.push({
            id: 'stack_div1',
            type: 'spell',
            controller: opponent,
            card: { ...card },
            castWithoutPayingManaCost: true,
          });
        }
      },
      ctx: null as any,
    };
    game.ctx = {
      gameId,
      state,
      libraries: { [controller]: [], [opponent]: [] },
      bumpSeq: game.bumpSeq,
      io: { to: () => ({ emit: vi.fn() }) },
    };

    const ir = parseOracleTextToIR(ORACLE, 'Cmdr. Troi, Outgoing Empath');
    const steps = ir.abilities.find((a) => a.type === 'activated')?.steps || [];
    const irCtx = buildOracleIRExecutionContext({
      controllerId: controller,
      sourceId,
      sourceName: 'Cmdr. Troi, Outgoing Empath',
      sourceObjectType: 'ability',
      targetPlayerId: opponent,
      selectorContext: { targetPlayerId: opponent },
    });

    applyOracleIRStepsOnServer(game.ctx, state, steps, irCtx, { allowOptional: true }, {
      controller,
      card: state.battlefield[0].card,
      effectiveCard: state.battlefield[0].card,
      item: { id: sourceId, source: sourceId },
    });

    const prompt = ResolutionQueueManager.getStepsForPlayer(gameId, opponent)
      .find((s) => (s as any).opponentMayCastFromHandCopyOrDraw === true);
    expect(prompt).toBeTruthy();

    // Bypass full cast pipeline: stash pending + put spell on stack + apply copy helper.
    const { maybeApplyPendingOpponentMayCastCopy } = await import(
      '../src/socket/resolutionOpponentMayCastFromHandHandlers.js'
    );
    (state as any).pendingOpponentMayCastCopy = {
      controllerId: controller,
      casterId: opponent,
      cardId: 'div1',
      sourceName: 'Cmdr. Troi, Outgoing Empath',
      sourceId,
      allowNewTargets: true,
    };
    state.zones[opponent].hand = [];
    state.stack.push({
      id: 'stack_div1',
      type: 'spell',
      controller: opponent,
      card: { ...drawSpell },
      castWithoutPayingManaCost: true,
    });

    const copied = maybeApplyPendingOpponentMayCastCopy(gameId, game, opponent, 'div1', 'stack_div1');
    expect(copied).toBe(true);

    const stackItems = getStackItems(state.stack);
    const copies = stackItems.filter((item: any) => item?.isCopy === true && item?.copiedFromStackItemId === 'stack_div1');
    expect(copies.length).toBeGreaterThanOrEqual(1);
    expect(copies.some((item: any) => String(item.controller) === controller)).toBe(true);
  });
});
