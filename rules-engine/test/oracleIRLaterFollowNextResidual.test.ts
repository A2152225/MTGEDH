import { describe, expect, it } from 'vitest';
import type { GameState, PlayerID } from '../../shared/src';
import { parseOracleTextToIR } from '../src/oracleIRParser';
import { applyOracleIRStepsToGameState } from '../src/oracleIRExecutor';

const LIVE = {
  doomsday: {
    name: 'Doomsday',
    oracle: 'Search your library and graveyard for five cards and exile the rest. Put the chosen cards on top of your library in any order. You lose half your life, rounded up.',
  },
  keeper: {
    name: 'Keeper of Tresserhorn',
    oracle: "Whenever this creature attacks and isn't blocked, it assigns no combat damage this turn and defending player loses 2 life.",
  },
  jadelight: {
    name: 'Jadelight Spelunker',
    oracle: "When this creature enters, it explores X times. (To have it explore, reveal the top card of your library. Put that card into your hand if it's a land. Otherwise, put a +1/+1 counter on that creature, then put the card back or put it into your graveyard.)",
  },
  over: {
    name: 'Over the Top',
    oracle: 'Each player reveals a number of cards from the top of their library equal to the number of nonland permanents they control, puts all permanent cards they revealed this way onto the battlefield, and puts the rest into their graveyard.',
  },
  allSuns: {
    name: "All Suns' Dawn",
    oracle: "For each color, return up to one target card of that color from your graveyard to your hand. Exile All Suns' Dawn.",
  },
  rogues: {
    name: "Rogues' Gallery",
    oracle: 'For each color, return up to one target creature card of that color from your graveyard to your hand.',
  },
  revival: {
    name: 'Revival Experiment',
    oracle: 'For each permanent type, return up to one card of that type from your graveyard to the battlefield. You lose 3 life for each card returned this way. Exile Revival Experiment.',
  },
  sage: {
    name: 'Sage of Hours',
    oracle: 'Heroic — Whenever you cast a spell that targets this creature, put a +1/+1 counter on it.\nRemove all +1/+1 counters from this creature: For each five counters removed this way, take an extra turn after this one.',
  },
  fblthp: {
    name: 'Fblthp, Impossibly Lost',
    oracle: "When one or more of your opponents are dealt combat damage during your turn, draw two cards. If your library has no cards in it, you win the game. Fblthp's owner shuffles him into their library.",
  },
  frost: {
    name: 'Frost Bite',
    oracle: 'Frost Bite deals 2 damage to target creature or planeswalker. If you control three or more snow permanents, it deals 3 damage instead.',
  },
  reclaim: {
    name: 'Reclaim the Wastes',
    oracle: 'Kicker {3}\nSearch your library for a basic land card, reveal it, put it into your hand, then shuffle. If this spell was kicked, search your library for two basic land cards instead of one.',
  },
  turtles: {
    name: 'Turtles Forever',
    oracle: 'Search your library and/or outside the game for exactly four legendary creature cards you own with different names, then reveal those cards. An opponent chooses two of them. Put the chosen cards into your hand and shuffle the rest into your library.',
  },
  olorin: {
    name: "Olórin's Searing Light",
    oracle: 'Each opponent exiles a creature with the greatest power among creatures that player controls.',
  },
  growth: {
    name: 'Growth Cycle',
    oracle: 'Target creature gets +3/+3 until end of turn. It gets an additional +2/+2 until end of turn for each card named Growth Cycle in your graveyard.',
  },
  momentum: {
    name: 'Momentum Breaker',
    oracle: 'When this enchantment enters, each opponent sacrifices a creature or Vehicle of their choice. Each opponent who can\'t discards a card.',
  },
  chaos: {
    name: 'Chaos Dragon',
    oracle: "Flying, haste\nThis creature attacks each combat if able.\nAt the beginning of combat on your turn, each player rolls a d20.",
  },
};

const CONVERTED_RAWS = [
  'Put the chosen cards on top of your library in any order',
  "it assigns no combat damage this turn and defending player loses 2 life",
  'it explores X times',
  'Each player reveals a number of cards from the top of their library equal to the number of nonland permanents they control, puts all permanent cards they revealed this way onto the battlefield, and puts the rest into their graveyard',
  'For each color, return up to one target card of that color from your graveyard to your hand',
  'For each color, return up to one target creature card of that color from your graveyard to your hand',
  'For each permanent type, return up to one card of that type from your graveyard to the battlefield',
  'For each five counters removed this way, take an extra turn after this one',
  'If your library has no cards in it, you win the game',
  'If you control three or more snow permanents, it deals 3 damage instead',
  'If this spell was kicked, search your library for two basic land cards instead of one',
  'Search your library and/or outside the game for exactly four legendary creature cards you own with different names',
  'Each opponent exiles a creature with the greatest power among creatures that player controls',
  'It gets an additional +2/+2 until end of turn for each card named Growth Cycle in your graveyard',
  "Each opponent who can't discards a card",
  'each player rolls a d20',
];

function flatten(steps: readonly any[]): any[] {
  const out: any[] = [];
  for (const step of steps || []) {
    out.push(step);
    if (Array.isArray(step.steps)) out.push(...flatten(step.steps));
    if (Array.isArray(step.elseSteps)) out.push(...flatten(step.elseSteps));
    if (Array.isArray(step.modes)) {
      for (const mode of step.modes) out.push(...flatten(mode.steps || []));
    }
  }
  return out;
}

function residualDumps(name: string, oracle: string): any[] {
  return flatten(parseOracleTextToIR(oracle, name).abilities.flatMap((ability) => ability.steps || []))
    .filter((step) => {
      if (step.kind === 'unknown') return true;
      if (step.kind !== 'grant_static_ability') return false;
      return /residual/i.test(String(step.target?.text || step.target?.raw || ''));
    });
}

function stepsOf(name: string, oracle: string): any[] {
  return flatten(parseOracleTextToIR(oracle, name).abilities.flatMap((ability) => ability.steps || []));
}

describe('later follow next residual rewrites', () => {
  it('rewrites leftover live dumps off residual grants', () => {
    for (const card of Object.values(LIVE)) {
      const leftover = residualDumps(card.name, card.oracle)
        .map((step) => String(step.raw || '').replace(/[.]+$/g, '').trim());
      for (const raw of CONVERTED_RAWS) {
        expect(leftover, `${card.name}: ${raw}`).not.toContain(raw);
      }
    }
  });

  it('puts Doomsday chosen cards on top of the library', () => {
    const steps = stepsOf(LIVE.doomsday.name, LIVE.doomsday.oracle).filter((step) => step.kind === 'move_zone');
    expect(steps).toHaveLength(1);
    const state = {
      players: [{
        id: 'p1',
        library: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }, { id: 'c', name: 'C' }],
        graveyard: [],
        hand: [],
      }],
      battlefield: [],
    } as unknown as GameState;
    const result = applyOracleIRStepsToGameState(state, steps, {
      controllerId: 'p1' as PlayerID,
      sourceName: LIVE.doomsday.name,
      selectorContext: { chosenObjectIds: ['c', 'a'] },
    } as any);
    const library = ((result.state.players || [])[0] as any).library || [];
    expect(library.map((card: any) => card.id)).toEqual(['c', 'a', 'b']);
  });

  it('makes Keeper of Tresserhorn assign no combat damage and lose 2 life', () => {
    const steps = stepsOf(LIVE.keeper.name, LIVE.keeper.oracle).filter((step) =>
      step.kind === 'assign_no_combat_damage' || step.kind === 'lose_life',
    );
    expect(steps.map((step) => step.kind)).toEqual(['assign_no_combat_damage', 'lose_life']);
    const state = {
      players: [{ id: 'p1', life: 40 }, { id: 'p2', life: 40 }],
      life: { p1: 40, p2: 40 },
      battlefield: [{ id: 'k1', controller: 'p1', card: { name: 'Keeper of Tresserhorn', type_line: 'Creature' } }],
    } as unknown as GameState;
    const result = applyOracleIRStepsToGameState(state, steps, {
      controllerId: 'p1' as PlayerID,
      sourceId: 'k1',
      sourceName: LIVE.keeper.name,
      defendingPlayerId: 'p2',
      selectorContext: { defendingPlayerId: 'p2', targetPlayerId: 'p2' },
    } as any);
    expect(Number((result.state as any).life?.p2 ?? (result.state.players || []).find((player: any) => player.id === 'p2')?.life)).toBe(38);
  });

  it('explores X times for Jadelight Spelunker', () => {
    const steps = stepsOf(LIVE.jadelight.name, LIVE.jadelight.oracle).filter((step) => step.kind === 'explore');
    expect(steps).toHaveLength(1);
    const state = {
      players: [{
        id: 'p1',
        library: [
          { id: 'l1', name: 'Forest', type_line: 'Basic Land — Forest' },
          { id: 'l2', name: 'Island', type_line: 'Basic Land — Island' },
        ],
        hand: [],
      }],
      battlefield: [{ id: 'j1', controller: 'p1', card: { name: 'Jadelight Spelunker', type_line: 'Creature — Merfolk Scout' } }],
    } as unknown as GameState;
    const result = applyOracleIRStepsToGameState(state, steps, {
      controllerId: 'p1' as PlayerID,
      sourceId: 'j1',
      sourceName: LIVE.jadelight.name,
      xValue: 2,
    } as any);
    expect((((result.state.players || [])[0] as any).hand || []).map((card: any) => card.id)).toEqual(['l1', 'l2']);
  });

  it('returns All Suns Dawn graveyard cards by color', () => {
    const steps = stepsOf(LIVE.allSuns.name, LIVE.allSuns.oracle).filter((step) => step.kind === 'move_zone');
    expect(steps).toHaveLength(1);
    const gy = [
      { id: 'w1', name: 'Plains Rider', colors: ['W'], mana_cost: '{W}', type_line: 'Creature' },
      { id: 'u1', name: 'Merfolk', colors: ['U'], mana_cost: '{U}', type_line: 'Creature' },
    ];
    const state = {
      players: [{ id: 'p1', graveyard: gy, hand: [] }],
      battlefield: [],
    } as unknown as GameState;
    const result = applyOracleIRStepsToGameState(state, steps, {
      controllerId: 'p1' as PlayerID,
      sourceName: LIVE.allSuns.name,
    } as any);
    const hand = ((result.state.players || [])[0] as any).hand || [];
    expect(hand.map((card: any) => card.id).sort()).toEqual(['u1', 'w1']);
  });

  it('exiles each opponent creature with the greatest power', () => {
    const steps = stepsOf(LIVE.olorin.name, LIVE.olorin.oracle).filter((step) => step.kind === 'exile');
    expect(steps).toHaveLength(1);
    const state = {
      players: [{ id: 'p1' }, { id: 'p2', exile: [] }],
      battlefield: [
        { id: 's1', controller: 'p2', power: 2, card: { id: 's1', name: 'Bear', type_line: 'Creature — Bear', power: '2' } },
        { id: 's2', controller: 'p2', power: 5, card: { id: 's2', name: 'Wurm', type_line: 'Creature — Wurm', power: '5' } },
      ],
    } as unknown as GameState;
    const result = applyOracleIRStepsToGameState(state, steps, {
      controllerId: 'p1' as PlayerID,
      sourceName: LIVE.olorin.name,
    } as any);
    const names = ((result.state.battlefield || []) as any[]).map((perm) => String(perm?.card?.name || perm?.name || ''));
    expect(names).toEqual(['Bear']);
  });

  it('searches Turtles Forever for four differently named legendary creatures', () => {
    const steps = stepsOf(LIVE.turtles.name, LIVE.turtles.oracle).filter((step) => step.kind === 'search_library');
    expect(steps).toHaveLength(1);
    const library = [
      { id: 't1', name: 'Leonardo', type_line: 'Legendary Creature — Turtle' },
      { id: 't2', name: 'Raphael', type_line: 'Legendary Creature — Turtle' },
      { id: 't3', name: 'Donatello', type_line: 'Legendary Creature — Turtle' },
      { id: 't4', name: 'Michelangelo', type_line: 'Legendary Creature — Turtle' },
      { id: 't5', name: 'Forest', type_line: 'Basic Land — Forest' },
    ];
    const state = {
      players: [{ id: 'p1', library, hand: [] }],
      battlefield: [],
    } as unknown as GameState;
    const result = applyOracleIRStepsToGameState(state, steps, {
      controllerId: 'p1' as PlayerID,
      sourceName: LIVE.turtles.name,
    } as any);
    expect((((result.state.players || [])[0] as any).hand || []).map((card: any) => card.id).sort()).toEqual(['t1', 't2', 't3', 't4']);
  });
});
