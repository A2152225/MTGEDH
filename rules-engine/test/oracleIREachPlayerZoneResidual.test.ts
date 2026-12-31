import { describe, expect, it } from 'vitest';
import type { GameState } from '../../shared/src';
import { parseOracleTextToIR } from '../src/oracleIRParser';
import { applyOracleIRStepsToGameState } from '../src/oracleIRExecutor';

const CARDS: Array<{ name: string; oracle: string; residualRaws: string[] }> = [
  {
    name: "Twilight's Call",
    oracle: 'You may cast this spell as though it had flash if you pay {2} more to cast it. (You may cast it any time you could cast an instant.)\nEach player returns all creature cards from their graveyard to the battlefield.',
    residualRaws: ['Each player returns all creature cards from their graveyard to the battlefield'],
  },
  {
    name: 'Empty the Catacombs',
    oracle: 'Each player returns all creature cards from their graveyard to their hand.',
    residualRaws: ['Each player returns all creature cards from their graveyard to their hand'],
  },
  {
    name: 'Exhume',
    oracle: 'Each player puts a creature card from their graveyard onto the battlefield.',
    residualRaws: ['Each player puts a creature card from their graveyard onto the battlefield'],
  },
  {
    name: 'Roar of Reclamation',
    oracle: 'Each player returns all artifact cards from their graveyard to the battlefield.',
    residualRaws: ['Each player returns all artifact cards from their graveyard to the battlefield'],
  },
  {
    name: 'Balthor the Defiled',
    oracle: 'Minion creatures get +1/+1.\n{B}{B}{B}, Exile Balthor: Each player returns all black and all red creature cards from their graveyard to the battlefield.',
    residualRaws: ['Each player returns all black and all red creature cards from their graveyard to the battlefield'],
  },
  {
    name: 'Crypt Champion',
    oracle: 'Double strike\nWhen this creature enters, each player puts a creature card with mana value 3 or less from their graveyard onto the battlefield.\nWhen this creature enters, sacrifice it unless {R} was spent to cast it.',
    residualRaws: ['each player puts a creature card with mana value 3 or less from their graveyard onto the battlefield'],
  },
  {
    name: 'Second Sunrise',
    oracle: 'Each player returns to the battlefield all artifact, creature, enchantment, and land cards in their graveyard that were put there from the battlefield this turn.',
    residualRaws: ['Each player returns to the battlefield all artifact, creature, enchantment, and land cards in their graveyard'],
  },
  {
    name: 'Gleancrawler',
    oracle: '({B/G} can be paid with either {B} or {G}.)\nTrample\nAt the beginning of your end step, return to your hand all creature cards in your graveyard that were put there from the battlefield this turn.',
    residualRaws: ['return to your hand all creature cards in your graveyard that were put there from the battlefield this turn'],
  },
  {
    name: 'Terminus',
    oracle: "Put all creatures on the bottom of their owners' libraries.\nMiracle {W} (You may cast this card for its miracle cost when you draw it if it's the first card you drew this turn.)",
    residualRaws: ["Put all creatures on the bottom of their owners' libraries"],
  },
  {
    name: 'Hallowed Burial',
    oracle: "Put all creatures on the bottom of their owners' libraries.",
    residualRaws: ["Put all creatures on the bottom of their owners' libraries"],
  },
  {
    name: 'Powerful Broker',
    oracle: '{T}: For each kind of counter on target permanent or player, give that permanent or player another counter of that kind. Activate only as a sorcery.',
    residualRaws: ['For each kind of counter on target permanent or player, give that permanent or player another counter of that kind'],
  },
  {
    name: 'Labyrinth of Skophos',
    oracle: '{T}: Add {C}.\n{4}, {T}: Remove target attacking or blocking creature from combat.',
    residualRaws: ['Remove target attacking or blocking creature from combat'],
  },
  {
    name: 'Tinybones, Trinket Thief',
    oracle: 'At the beginning of each end step, if an opponent discarded a card this turn, you draw a card and you lose 1 life.\n{4}{B}{B}: Each opponent with no cards in hand loses 10 life.',
    residualRaws: ['Each opponent with no cards in hand loses 10 life'],
  },
  {
    name: 'Ghirapur Orrery',
    oracle: "Each player may play an additional land on each of their turns.\nAt the beginning of each player's upkeep, if that player has no cards in hand, that player draws three cards.",
    residualRaws: ['Each player may play an additional land on each of their turns'],
  },
  {
    name: 'Nissa, Sage Animist',
    oracle: 'Create Ashaya, the Awoken World, a legendary 4/4 green Elemental creature token.',
    residualRaws: ['Create Ashaya, the Awoken World'],
  },
  {
    name: 'Tolsimir, Friend to Wolves',
    oracle: "When Tolsimir enters, create Voja, Friend to Elves, a legendary 3/3 green and white Wolf creature token.\nWhenever a Wolf you control enters, you gain 3 life and that creature fights up to one target creature you don't control.",
    residualRaws: ['create Voja, Friend to Elves'],
  },
  {
    name: 'Step Between Worlds',
    oracle: 'Each player may shuffle their hand and graveyard into their library. Each player who does draws seven cards. Exile Step Between Worlds.\nPlot {4}{U}{U} (You may pay {4}{U}{U} and exile this card from your hand. Cast it as a sorcery on a later turn without paying its mana cost. Plot only as a sorcery.)',
    residualRaws: ['Each player may shuffle their hand and graveyard into their library'],
  },
];

function flattenSteps(steps: readonly any[]): any[] {
  const out: any[] = [];
  for (const step of steps || []) {
    out.push(step);
    if (Array.isArray(step.steps)) out.push(...flattenSteps(step.steps));
    if (Array.isArray(step.elseSteps)) out.push(...flattenSteps(step.elseSteps));
    if (Array.isArray(step.modes)) {
      for (const mode of step.modes) out.push(...flattenSteps(mode.steps || []));
    }
  }
  return out;
}

function stepsOf(oracle: string, name: string) {
  return parseOracleTextToIR(oracle, name).abilities.flatMap((ability) => ability.steps || []);
}

function makeState(): GameState {
  return {
    id: 'g',
    format: 'commander',
    players: [
      {
        id: 'p1', name: 'P1', seat: 0, life: 40,
        library: [{ id: 'y1', name: 'Forest', type_line: 'Basic Land — Forest' }],
        hand: [],
        graveyard: [
          { id: 'g1', name: 'Bear', type_line: 'Creature — Bear', power: '2', toughness: '2', cmc: 2, colors: ['G'], putIntoGraveyardTurn: 3, putIntoGraveyardFrom: 'battlefield' },
          { id: 'g1b', name: 'Shock', type_line: 'Instant', cmc: 1, colors: ['R'] },
          { id: 'g1c', name: 'Ornithopter', type_line: 'Artifact Creature — Thopter', power: '0', toughness: '2', cmc: 0, colors: [], putIntoGraveyardTurn: 3, putIntoGraveyardFrom: 'battlefield' },
          { id: 'g1d', name: 'Old Bear', type_line: 'Creature — Bear', power: '2', toughness: '2', cmc: 2, colors: ['G'], putIntoGraveyardTurn: 1, putIntoGraveyardFrom: 'battlefield' },
        ],
        exile: [],
      },
      {
        id: 'p2', name: 'P2', seat: 1, life: 40,
        library: [{ id: 'l1', name: 'Island', type_line: 'Basic Land — Island' }],
        hand: [{ id: 'oh1', name: 'Giant Card', type_line: 'Creature — Giant' }],
        graveyard: [
          { id: 'g2', name: 'Giant', type_line: 'Creature — Giant', power: '3', toughness: '3', cmc: 3, colors: ['R'], putIntoGraveyardTurn: 3, putIntoGraveyardFrom: 'battlefield' },
        ],
        exile: [],
      },
    ],
    startingLife: 40,
    life: { p1: 40, p2: 40 },
    turnPlayer: 'p1',
    turnNumber: 3,
    priority: 'p1',
    stack: [],
    battlefield: [
      { id: 'b1', controller: 'p1', owner: 'p1', tapped: false, summoningSickness: false, attacking: 'p2', counters: { '+1/+1': 1 }, card: { id: 'b1c', name: 'Runeclaw Bear', type_line: 'Creature — Bear', power: '2', toughness: '2' } },
      { id: 'b2', controller: 'p2', owner: 'p2', tapped: false, summoningSickness: false, counters: {}, card: { id: 'b2c', name: 'Hill Giant', type_line: 'Creature — Giant', power: '3', toughness: '3' } },
    ],
    commandZone: {},
    winner: null,
    status: 'playing',
  } as any;
}

describe('each-player zone residual rewrites', () => {
  it('rewrites leftover residual dumps off grant_static', () => {
    for (const card of CARDS) {
      const steps = flattenSteps(stepsOf(card.oracle, card.name));
      for (const fragment of card.residualRaws) {
        const match = steps.find((step) => String(step.raw || '').toLowerCase().includes(fragment.toLowerCase()));
        expect(match, `${card.name} missing step for ${fragment}`).toBeTruthy();
        const residual = match?.kind === 'grant_static_ability'
          && /residual/i.test(String(match?.target?.text || match?.target?.raw || ''));
        expect(residual, `${card.name} still residual: ${match?.kind} ${match?.raw}`).toBe(false);
        expect(match?.kind, `${card.name} still unknown: ${match?.raw}`).not.toBe('unknown');
      }
    }
  });

  it("Twilight's Call returns each player's graveyard creatures to the battlefield", () => {
    const steps = flattenSteps(stepsOf(CARDS[0].oracle, CARDS[0].name)).filter((step) => step.kind === 'move_zone');
    const result = applyOracleIRStepsToGameState(makeState(), steps, { controllerId: 'p1' } as any);
    const names = (result.state.battlefield || []).map((perm: any) => String(perm?.card?.name || perm?.name || ''));
    expect(names).toEqual(expect.arrayContaining(['Bear', 'Giant', 'Runeclaw Bear', 'Hill Giant']));
    expect(((result.state.players[0] as any).graveyard || []).map((card: any) => card.name)).toEqual(['Shock']);
    expect((result.state.players[1] as any).graveyard || []).toEqual([]);
  });

  it('Empty the Catacombs returns graveyard creatures to hand', () => {
    const result = applyOracleIRStepsToGameState(makeState(), stepsOf(CARDS[1].oracle, CARDS[1].name), { controllerId: 'p1' } as any);
    expect(((result.state.players[0] as any).hand || []).map((card: any) => card.name)).toEqual(expect.arrayContaining(['Bear', 'Ornithopter', 'Old Bear']));
    expect(((result.state.players[1] as any).hand || []).map((card: any) => card.name)).toEqual(expect.arrayContaining(['Giant']));
  });

  it('Exhume puts a creature from each graveyard onto the battlefield', () => {
    const result = applyOracleIRStepsToGameState(makeState(), stepsOf(CARDS[2].oracle, CARDS[2].name), { controllerId: 'p1' } as any);
    const names = (result.state.battlefield || []).map((perm: any) => String(perm?.card?.name || perm?.name || ''));
    expect(names).toEqual(expect.arrayContaining(['Bear', 'Giant']));
  });

  it('Terminus puts all creatures on the bottom of their owners libraries', () => {
    const result = applyOracleIRStepsToGameState(makeState(), stepsOf(CARDS[8].oracle, CARDS[8].name), { controllerId: 'p1' } as any);
    expect(result.state.battlefield || []).toEqual([]);
    expect(((result.state.players[0] as any).library || []).map((card: any) => card.name)).toEqual(expect.arrayContaining(['Runeclaw Bear']));
    expect(((result.state.players[1] as any).library || []).map((card: any) => card.name)).toEqual(expect.arrayContaining(['Hill Giant']));
  });

  it('Gleancrawler returns only this-turn battlefield creatures from your graveyard', () => {
    const result = applyOracleIRStepsToGameState(makeState(), stepsOf(CARDS[7].oracle, CARDS[7].name), { controllerId: 'p1' } as any);
    const hand = ((result.state.players[0] as any).hand || []).map((card: any) => card.name);
    expect(hand).toEqual(expect.arrayContaining(['Bear', 'Ornithopter']));
    expect(hand).not.toContain('Old Bear');
  });

  it('Second Sunrise returns this-turn artifact, creature, enchantment, and land cards', () => {
    const state = makeState();
    (state.players[0] as any).graveyard.push(
      { id: 'g1e', name: 'Sol Ring', type_line: 'Artifact', cmc: 1, putIntoGraveyardTurn: 3, putIntoGraveyardFrom: 'battlefield' },
      { id: 'g1f', name: 'Plains', type_line: 'Basic Land — Plains', putIntoGraveyardTurn: 3, putIntoGraveyardFrom: 'battlefield' },
    );
    const result = applyOracleIRStepsToGameState(state, stepsOf(CARDS[6].oracle, CARDS[6].name), { controllerId: 'p1' } as any);
    const names = (result.state.battlefield || []).map((perm: any) => String(perm?.card?.name || perm?.name || ''));
    expect(names).toEqual(expect.arrayContaining(['Bear', 'Ornithopter', 'Sol Ring', 'Plains', 'Giant']));
    expect(names).not.toContain('Shock');
    expect(names).not.toContain('Old Bear');
  });

  it('Powerful Broker doubles counters on the targeted permanent', () => {
    const result = applyOracleIRStepsToGameState(
      makeState(),
      stepsOf(CARDS[10].oracle, CARDS[10].name),
      { controllerId: 'p1', targets: ['b1'], chosenObjectIds: ['b1'] } as any,
    );
    const bear = (result.state.battlefield || []).find((perm: any) => perm.id === 'b1') as any;
    expect(bear?.counters?.['+1/+1']).toBe(2);
  });

  it('Labyrinth of Skophos removes the targeted attacker from combat', () => {
    const result = applyOracleIRStepsToGameState(
      makeState(),
      stepsOf(CARDS[11].oracle, CARDS[11].name),
      { controllerId: 'p1', targets: ['b1'], chosenObjectIds: ['b1'], targetCreatureId: 'b1' } as any,
    );
    const bear = (result.state.battlefield || []).find((perm: any) => perm.id === 'b1') as any;
    expect(bear?.attacking).toBeFalsy();
  });

  it('creates Voja from the leftover named-token dump', () => {
    const result = applyOracleIRStepsToGameState(
      makeState(),
      stepsOf('When Tolsimir enters, create Voja, Friend to Elves, a legendary 3/3 green and white Wolf creature token.', 'Tolsimir, Friend to Wolves'),
      { controllerId: 'p1' } as any,
    );
    expect((result.state.battlefield || []).length).toBeGreaterThan(2);
  });

  it('Tinybones makes only empty-handed opponents lose 10 life', () => {
    const result = applyOracleIRStepsToGameState(makeState(), stepsOf(CARDS[12].oracle, CARDS[12].name), { controllerId: 'p1' } as any);
    expect((result.state.life as any).p2).toBe(40);
    const empty = makeState();
    (empty.players[1] as any).hand = [];
    const emptied = applyOracleIRStepsToGameState(empty, stepsOf(CARDS[12].oracle, CARDS[12].name), { controllerId: 'p1' } as any);
    expect((emptied.state.life as any).p2).toBe(30);
    expect((emptied.state.life as any).p1).toBe(40);
  });
});
