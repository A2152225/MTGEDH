import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { initDb } from '../src/db/index.js';
import { chooseAIModeSelectionsForStep } from '../src/socket/ai-handlers/aiModeChoiceHandlers.js';
import { tryResolveSpellViaOracleIR } from '../src/state/modules/oracleIrSpellExecution.js';
import { resolveTopOfStack } from '../src/state/modules/stack.js';
import { tryApplyOracleIRToActivatedAbility } from '../src/state/modules/oracleIrAbilityExecution.js';
import {
  activateGraveyardExileStackAbility,
  handleGraveyardExileAbilityTargetSelection,
  parseGraveyardExileSelfAbility,
} from '../src/socket/interaction-handlers/interactionGraveyardExileStackAbility.js';
import {
  maybeApplyOracleIrChoiceStepFromResolution,
  maybeResumeOracleIRStepsAfterResolution,
} from '../src/state/modules/oracleIrServerZoneSync.js';
import { ResolutionQueueManager, ResolutionStepType } from '../src/state/resolution/index.js';

let prevSpellPrimary: string | undefined;
beforeAll(async () => {
  prevSpellPrimary = process.env.ORACLE_IR_SPELL_PRIMARY;
  process.env.ORACLE_IR_SPELL_PRIMARY = "1";
  await initDb();
});

function makeIo() {
  const emitted: any[] = [];
  const io: any = { to: () => ({ emit: (...args: any[]) => emitted.push(args) }) };
  return { io, emitted };
}

function makeZones(opts: { hand?: any[]; graveyard?: any[]; exile?: any[]; library?: any[] } = {}) {
  const hand = (opts.hand || []).map((c) => ({ ...c }));
  const graveyard = (opts.graveyard || []).map((c) => ({ ...c }));
  const exile = (opts.exile || []).map((c) => ({ ...c }));
  const library = (opts.library || []).map((c) => ({ ...c }));
  return {
    hand,
    handCount: hand.length,
    graveyard,
    graveyardCount: graveyard.length,
    exile,
    exileCount: exile.length,
    library,
    libraryCount: library.length,
  };
}

function makeGame(
  gameId: string,
  opts: {
    p1?: { hand?: any[]; graveyard?: any[]; exile?: any[]; library?: any[] };
    p2?: { hand?: any[]; graveyard?: any[]; exile?: any[]; library?: any[] };
    battlefield?: any[];
    stack?: any[];
    manaPool?: Record<string, any>;
  } = {},
) {
  const p1Zones = makeZones(opts.p1);
  const p2Zones = makeZones(opts.p2);
  const state: any = {
    turnPlayer: 'p1',
    activePlayer: 'p1',
    turnNumber: 4,
    phase: 'precombatMain',
    step: 'MAIN1',
    players: [
      { id: 'p1', name: 'P1', life: 40, hand: p1Zones.hand, graveyard: p1Zones.graveyard, exile: p1Zones.exile, library: p1Zones.library },
      { id: 'p2', name: 'P2', life: 40, hand: p2Zones.hand, graveyard: p2Zones.graveyard, exile: p2Zones.exile, library: p2Zones.library },
    ],
    zones: { p1: p1Zones, p2: p2Zones },
    battlefield: (opts.battlefield || []).map((p) => ({ ...p })),
    stack: (opts.stack || []).map((s) => ({ ...s })),
    manaPool: opts.manaPool || {
      p1: { white: 5, blue: 5, black: 5, red: 5, green: 5, colorless: 5 },
      p2: { white: 0, blue: 0, black: 0, red: 0, green: 0, colorless: 0 },
    },
  };
  const { io, emitted } = makeIo();
  const libraries = new Map<string, any[]>([
    ['p1', p1Zones.library],
    ['p2', p2Zones.library],
  ]);
  const game: any = {
    gameId,
    state,
    libraries,
    io,
    seq: { value: 1 },
    bumpSeq: () => { game.seq.value += 1; },
  };
  game.ctx = game;
  return { game, state, io, emitted };
}

afterAll(() => {
  if (prevSpellPrimary === undefined) delete process.env.ORACLE_IR_SPELL_PRIMARY;
  else process.env.ORACLE_IR_SPELL_PRIMARY = prevSpellPrimary;
});

const createdGames: string[] = [];
afterEach(() => {
  while (createdGames.length > 0) {
    ResolutionQueueManager.removeQueue(createdGames.pop()!);
  }
});

describe('full_1227 server bridges wave 4: 5 remaining prompt/copy clusters', () => {
  it('Cluster 1 (Final Act): AI does not mis-score "loses all counters" as counterspell+life-loss and multi-mode executes both modes', () => {
    const gameId = 'am71_w4_final_act';
    createdGames.push(gameId);
    const { game, state } = makeGame(gameId, {
      p2: { graveyard: [{ id: 'p2_g1', name: 'Swamp', type_line: 'Basic Land — Swamp' }] },
      battlefield: [
        { id: 'bf_c1', controller: 'p2', owner: 'p2', card: { id: 'c1', name: 'Hill Giant', type_line: 'Creature — Giant', power: '3', toughness: '3' } },
      ],
    });

    const step: any = {
      id: 'step_fa',
      type: ResolutionStepType.MODE_SELECTION,
      playerId: 'p1',
      sourceName: 'Final Act',
      minModes: 1,
      maxModes: 5,
      modeSelectionPurpose: 'modalSpell',
      modes: [
        { id: 'Mode 1', label: 'Destroy all creatures.', description: 'Destroy all creatures.' },
        { id: 'Mode 2', label: 'Destroy all planeswalkers.', description: 'Destroy all planeswalkers.' },
        { id: 'Mode 3', label: 'Destroy all battles.', description: 'Destroy all battles.' },
        { id: 'Mode 4', label: 'Exile all graveyards.', description: 'Exile all graveyards.' },
        { id: 'Mode 5', label: 'Each opponent loses all counters.', description: 'Each opponent loses all counters.' },
      ],
    };

    const decision = chooseAIModeSelectionsForStep(game, 'p1' as any, step);
    expect(decision.cancelled).toBe(false);
    expect(decision.selections).not.toEqual(['Mode 5']);
    expect(decision.selections.some((m) => m === 'Mode 1' || m === 'Mode 2' || m === 'Mode 4')).toBe(true);

    const finalActCard = {
      id: 'fa_card',
      name: 'Final Act',
      type_line: 'Sorcery',
      oracle_text: 'Choose one or more —\n• Destroy all creatures.\n• Destroy all planeswalkers.\n• Destroy all battles.\n• Exile all graveyards.\n• Each opponent loses all counters.',
    };
    const prev = process.env.ORACLE_IR_SPELL_PRIMARY;
    process.env.ORACLE_IR_SPELL_PRIMARY = '1';
    let res: any;
    try {
      res = tryResolveSpellViaOracleIR(game.ctx, {
      spellName: 'Final Act',
      sourceItem: { id: 'st_fa', type: 'spell', controller: 'p1', card: finalActCard, selectedModes: ['Mode 1', 'Mode 4'] },
      selectedModeIds: ['Mode 1', 'Mode 4'],
      card: finalActCard,
      controller: 'p1' as any,
      oracleText: 'Destroy all creatures.\nExile all graveyards.',
    } as any);
    } finally {
      if (prev === undefined) delete process.env.ORACLE_IR_SPELL_PRIMARY;
      else process.env.ORACLE_IR_SPELL_PRIMARY = prev;
    }
    expect(res.handled).toBe(true);
    expect(state.battlefield.length).toBe(0);
    expect(state.zones.p2.graveyard.length).toBe(0);
    expect(state.zones.p2.exile.length).toBeGreaterThanOrEqual(1);
  });

  it('Cluster 2 (Hunted Wumpus / Charmed Griffin / Tempting Wurm): ETB triggers defer to hand GRAVEYARD_SELECTION instead of auto-applying empty with interveningIfSubjectPermanentId', () => {
    const cases = [
      {
        name: 'Hunted Wumpus',
        effect: 'each other player may put a creature card from their hand onto the battlefield.',
        expectedOffered: ['p2_bears'],
        pickId: 'p2_bears',
      },
      {
        name: 'Charmed Griffin',
        effect: 'each other player may put an artifact or enchantment card onto the battlefield from their hand.',
        expectedOffered: ['p2_ring'],
        pickId: 'p2_ring',
      },
      {
        name: 'Tempting Wurm',
        effect: 'each opponent may put any number of artifact, creature, enchantment, and/or land cards from their hand onto the battlefield.',
        expectedOffered: ['p2_bears', 'p2_ring', 'p2_island'],
        pickId: 'p2_bears',
      },
    ];

    for (const tc of cases) {
      const gameId = `am71_w4_${tc.name.toLowerCase().replace(/\s+/g, '_')}`;
      createdGames.push(gameId);
      const { game, state } = makeGame(gameId, {
        p2: {
          hand: [
            { id: 'p2_bears', name: 'Grizzly Bears', type_line: 'Creature — Bear' },
            { id: 'p2_ring', name: 'Sol Ring', type_line: 'Artifact' },
            { id: 'p2_island', name: 'Island', type_line: 'Basic Land — Island' },
            { id: 'p2_bolt', name: 'Lightning Bolt', type_line: 'Instant' },
          ],
        },
        battlefield: [
          { id: 'perm_src', controller: 'p1', owner: 'p1', card: { id: 'card_src', name: tc.name, type_line: 'Creature' } },
        ],
        stack: [
          {
            id: 'trig_etb',
            type: 'triggered_ability',
            controller: 'p1',
            source: 'perm_src',
            permanentId: 'perm_src',
            sourceName: tc.name,
            triggerType: 'etb',
            mandatory: true,
            description: tc.effect,
            effect: tc.effect,
            interveningIfSubjectPermanentId: 'perm_src',
          },
        ],
      });

      resolveTopOfStack(game.ctx);
      const steps = ResolutionQueueManager.getQueue(gameId).steps as any[];
      expect(steps.length, tc.name).toBe(1);
      const prompt = steps[0];
      expect(prompt.type, tc.name).toBe(ResolutionStepType.GRAVEYARD_SELECTION);
      expect(prompt.playerId, tc.name).toBe('p2');
      expect(prompt.title, tc.name).toBe(`${tc.name} — Select from hand`);
      expect(prompt.zoneLabel, tc.name).toBe('hand');
      expect(prompt.emptyMessage, tc.name).toBe('No valid cards in hand.');
      expect((prompt.graveyardCards || []).map((c: any) => c.id), tc.name).toEqual(tc.expectedOffered);

      ResolutionQueueManager.removeQueue(gameId);
      maybeApplyOracleIrChoiceStepFromResolution(game.ctx, prompt, {
        stepId: prompt.id,
        playerId: 'p2',
        selections: [tc.pickId],
        cancelled: false,
      } as any);
      expect(state.battlefield.some((p: any) => p.controller === 'p2' && p.card?.id === tc.pickId), tc.name).toBe(true);
      expect(state.zones.p2.hand.some((c: any) => c.id === tc.pickId), tc.name).toBe(false);
    }
  });

  it('Cluster 3 (Deliver Unto Evil): prompts opponent to choose 2 of targeted graveyard cards to leave in graveyard, returning the rest to hand', () => {
    const gameId = 'am71_w4_deliver_unto_evil';
    createdGames.push(gameId);
    const dueCard = {
      id: 'card_due',
      name: 'Deliver Unto Evil',
      type_line: 'Sorcery',
      oracle_text:
        'Choose up to four target cards in your graveyard. If you control a Bolas planeswalker, return those cards to your hand. Otherwise, an opponent chooses two of them. Leave the chosen cards in your graveyard and put the rest into your hand.\nExile Deliver Unto Evil.',
    };
    const { game, state } = makeGame(gameId, {
      p1: {
        graveyard: [
          { id: 'g1', name: 'Card One', type_line: 'Instant' },
          { id: 'g2', name: 'Card Two', type_line: 'Sorcery' },
          { id: 'g3', name: 'Card Three', type_line: 'Creature' },
          { id: 'g4', name: 'Card Four', type_line: 'Artifact' },
        ],
      },
    });

    const prev = process.env.ORACLE_IR_SPELL_PRIMARY;
    process.env.ORACLE_IR_SPELL_PRIMARY = '1';
    let res: any;
    try {
      res = tryResolveSpellViaOracleIR(game.ctx, {
      spellName: 'Deliver Unto Evil',
      sourceItem: { id: 'st_due', type: 'spell', controller: 'p1', card: dueCard, targets: ['g1', 'g2', 'g3', 'g4'] },
      card: dueCard,
      controller: 'p1' as any,
      oracleText: dueCard.oracle_text,
      targets: ['g1', 'g2', 'g3', 'g4'],
    } as any);
    } finally {
      if (prev === undefined) delete process.env.ORACLE_IR_SPELL_PRIMARY;
      else process.env.ORACLE_IR_SPELL_PRIMARY = prev;
    }
    expect(res.handled).toBe(true);

    const steps = ResolutionQueueManager.getQueue(gameId).steps as any[];
    expect(steps.length).toBe(1);
    const oppStep = steps[0];
    expect(oppStep.type).toBe(ResolutionStepType.GRAVEYARD_SELECTION);
    expect(oppStep.playerId).toBe('p2');
    expect(oppStep.zoneLabel).toBe('graveyard');
    expect(oppStep.minSelections).toBe(2);
    expect(oppStep.maxSelections).toBe(2);
    expect((oppStep.graveyardCards || []).map((c: any) => c.id)).toEqual(['g1', 'g2', 'g3', 'g4']);

    ResolutionQueueManager.removeQueue(gameId);
    maybeApplyOracleIrChoiceStepFromResolution(game.ctx, oppStep, {
      stepId: oppStep.id,
      playerId: 'p2',
      selections: ['g1', 'g3'],
      cancelled: false,
    } as any);
    maybeResumeOracleIRStepsAfterResolution(game.ctx, oppStep);
    expect(state.zones.p1.graveyard.map((c: any) => c.id).sort()).toEqual(['g1', 'g3']);
    expect(state.zones.p1.hand.map((c: any) => c.id).sort()).toEqual(['g2', 'g4']);
  });

  it('Cluster 4 (Omnispell Adept & Lady Octopus): grant_cast_permission from hand queues hand GRAVEYARD_SELECTION with eligible spells', () => {
    const gameId = 'am71_w4_omnispell_adept';
    createdGames.push(gameId);
    const { game } = makeGame(gameId, {
      p1: {
        hand: [
          { id: 'h_bolt', name: 'Lightning Bolt', type_line: 'Instant', mana_cost: '{R}', cmc: 1 },
          { id: 'h_bears', name: 'Grizzly Bears', type_line: 'Creature — Bear', mana_cost: '{1}{G}', cmc: 2 },
          { id: 'h_island', name: 'Island', type_line: 'Basic Land — Island', cmc: 0 },
        ],
      },
      battlefield: [
        { id: 'perm_oa', controller: 'p1', owner: 'p1', card: { id: 'c_oa', name: 'Omnispell Adept', type_line: 'Creature — Human Wizard' } },
      ],
    });

    const oaRes = tryApplyOracleIRToActivatedAbility(game.ctx, {
      controller: 'p1' as any,
      sourcePermanentId: 'perm_oa',
      sourceName: 'Omnispell Adept',
      oracleText: '{2}{U}, {T}: You may cast an instant or sorcery spell from your hand without paying its mana cost.',
    });
    expect(oaRes.handled).toBe(true);
    const steps = ResolutionQueueManager.getQueue(gameId).steps as any[];
    expect(steps.length).toBe(1);
    expect(steps[0].type).toBe(ResolutionStepType.GRAVEYARD_SELECTION);
    expect(steps[0].playerId).toBe('p1');
    expect(steps[0].title).toBe('Omnispell Adept — Cast from hand');
    expect(steps[0].zoneLabel).toBe('hand');
    expect(steps[0].grantCastFromHandWithoutPaying).toBe(true);
    expect((steps[0].graveyardCards || []).map((c: any) => c.id)).toEqual(['h_bolt']);

    const gameId2 = 'am71_w4_lady_octopus';
    createdGames.push(gameId2);
    const { game: game2 } = makeGame(gameId2, {
      p1: {
        hand: [
          { id: 'h_ring', name: 'Sol Ring', type_line: 'Artifact', mana_cost: '{1}', cmc: 1 },
          { id: 'h_hedron', name: 'Hedron Archive', type_line: 'Artifact', mana_cost: '{4}', cmc: 4 },
          { id: 'h_bolt', name: 'Lightning Bolt', type_line: 'Instant', mana_cost: '{R}', cmc: 1 },
        ],
      },
      battlefield: [
        {
          id: 'perm_lo',
          controller: 'p1',
          owner: 'p1',
          counters: { ingenuity: 2 },
          card: { id: 'c_lo', name: 'Lady Octopus, Inspired Inventor', type_line: 'Legendary Creature — Human Scientist Villain' },
        },
      ],
    });
    const loRes = tryApplyOracleIRToActivatedAbility(game2.ctx, {
      controller: 'p1' as any,
      sourcePermanentId: 'perm_lo',
      sourceName: 'Lady Octopus, Inspired Inventor',
      oracleText: '{T}: You may cast an artifact spell from your hand with mana value less than or equal to the number of ingenuity counters on Lady Octopus without paying its mana cost.',
    });
    expect(loRes.handled).toBe(true);
    const loSteps = ResolutionQueueManager.getQueue(gameId2).steps as any[];
    expect(loSteps.length).toBe(1);
    expect((loSteps[0].graveyardCards || []).map((c: any) => c.id)).toEqual(['h_ring']);
  });

  it('Cluster 5 (Geistblast): graveyard-exile ability targets instant/sorcery spell on stack and copies it on resolution', () => {
    const gameId = 'am71_w4_geistblast';
    createdGames.push(gameId);
    const geistCard = {
      id: 'card_geist',
      name: 'Geistblast',
      type_line: 'Instant',
      oracle_text:
        'Geistblast deals 2 damage to any target.\n{2}{U}, Exile this card from your graveyard: Copy target instant or sorcery spell you control. You may choose new targets for the copy.',
    };
    const { game, state, io } = makeGame(gameId, {
      p1: { graveyard: [geistCard] },
      stack: [
        {
          id: 'st_bolt_p1',
          type: 'spell',
          controller: 'p1',
          card: { id: 'c_bolt', name: 'Lightning Bolt', type_line: 'Instant', oracle_text: 'Lightning Bolt deals 3 damage to any target.' },
          targets: ['p2'],
        },
        {
          id: 'st_bolt_p2',
          type: 'spell',
          controller: 'p2',
          card: { id: 'c_bolt2', name: 'Shock', type_line: 'Instant', oracle_text: 'Shock deals 2 damage to any target.' },
          targets: ['p1'],
        },
        {
          id: 'st_bears_p1',
          type: 'spell',
          controller: 'p1',
          card: { id: 'c_bears', name: 'Grizzly Bears', type_line: 'Creature — Bear', oracle_text: '' },
        },
      ],
    });

    const ability = parseGraveyardExileSelfAbility(geistCard);
    expect(ability).not.toBeNull();

    const errors: any[] = [];
    const fakeSocket: any = { emit: (ev: string, payload: any) => { if (ev === 'error') errors.push(payload); } };
    activateGraveyardExileStackAbility({
      io,
      socket: fakeSocket,
      game,
      gameId,
      pid: 'p1',
      card: geistCard,
      cardId: 'card_geist',
      zones: state.zones.p1,
      ability: ability!,
    });
    expect(errors).toEqual([]);

    const steps = ResolutionQueueManager.getQueue(gameId).steps as any[];
    expect(steps.length).toBe(1);
    expect(steps[0].type).toBe(ResolutionStepType.TARGET_SELECTION);
    expect((steps[0].validTargets || []).map((v: any) => v.id)).toEqual(['st_bolt_p1']);

    ResolutionQueueManager.removeQueue(gameId);
    handleGraveyardExileAbilityTargetSelection(io, game, gameId, steps[0], {
      stepId: steps[0].id,
      playerId: 'p1',
      selections: ['st_bolt_p1'],
      cancelled: false,
    } as any);
    expect(state.zones.p1.graveyard.length).toBe(0);
    expect(state.zones.p1.exile.some((c: any) => c.id === 'card_geist')).toBe(true);
    const topAbility = state.stack[state.stack.length - 1];
    expect(topAbility?.type).toBe('ability');
    expect(topAbility?.targets).toEqual(['st_bolt_p1']);

    resolveTopOfStack(game.ctx);
    const copies = state.stack.filter((item: any) => item?.isCopy === true && item?.card?.name === 'Lightning Bolt');
    expect(copies.length).toBe(1);
    expect((state.oracleAutomationGaps || []).some((g: any) => g.reasonCode === 'server_stack_copy_required')).toBe(false);
  });
});
