import { describe, expect, it } from 'vitest';
import type { GameState } from '../../shared/src';
import { parseOracleTextToIR } from '../src/oracleIRParser';
import { applyOracleIRStepsToGameState } from '../src/oracleIRExecutor';

const CARDS: Array<{ name: string; oracle: string; residualRaws: string[] }> = [
  {
    name: 'Death Pits of Rath',
    oracle: "Whenever a creature is dealt damage, destroy it. It can't be regenerated.",
    residualRaws: ["It can't be regenerated"],
  },
  {
    name: 'Fatal Mutation',
    oracle: "Enchant creature\nWhen enchanted creature is turned face up, destroy it. It can't be regenerated.",
    residualRaws: ["It can't be regenerated"],
  },
  {
    name: 'Necrite',
    oracle: "Whenever this creature attacks and isn't blocked, you may sacrifice it. If you do, destroy target creature defending player controls. It can't be regenerated.",
    residualRaws: ["It can't be regenerated"],
  },
  {
    name: 'Chainer, Nightmare Adept',
    oracle: "Discard a card: You may cast a creature spell from your graveyard this turn. Activate only once each turn.\nWhenever a nontoken creature you control enters, if you didn't cast it from your hand, it gains haste until your next turn.",
    residualRaws: ['it gains haste until your next turn'],
  },
  {
    name: "Kardur's Vicious Return",
    oracle: '(As this Saga enters and after your draw step, add a lore counter. Sacrifice after III.)\nI — You may sacrifice a creature. When you do, this Saga deals 3 damage to any target.\nII — Each player discards a card.\nIII — Return target creature card from your graveyard to the battlefield. Put a +1/+1 counter on it. It gains haste until your next turn.',
    residualRaws: ['It gains haste until your next turn'],
  },
  {
    name: 'Triskaidekaphobia',
    oracle: 'At the beginning of your upkeep, choose one —\n• Each player with exactly 13 life loses the game, then each player gains 1 life.\n• Each player with exactly 13 life loses the game, then each player loses 1 life.',
    residualRaws: ['Each player with exactly 13 life loses the game'],
  },
  {
    name: "Glen Elendra's Answer",
    oracle: "This spell can't be countered.\nCounter all spells your opponents control and all abilities your opponents control. Create a 1/1 blue and black Faerie creature token with flying for each spell and ability countered this way.",
    residualRaws: ['Counter all spells your opponents control and all abilities your opponents control'],
  },
  {
    name: 'Myr Servitor',
    oracle: 'At the beginning of your upkeep, if this creature is on the battlefield, each player returns all cards named Myr Servitor from their graveyard to the battlefield.',
    residualRaws: ['each player returns all cards named Myr Servitor from their graveyard to the battlefield'],
  },
  {
    name: 'Treasure Keeper',
    oracle: 'When this creature dies, reveal cards from the top of your library until you reveal a nonland card with mana value 3 or less. You may cast that card without paying its mana cost. Put all revealed cards not cast this way on the bottom of your library in a random order.',
    residualRaws: ['Put all revealed cards not cast this way on the bottom of your library in a random order'],
  },
  {
    name: 'Amplifire',
    oracle: "At the beginning of your upkeep, reveal cards from the top of your library until you reveal a creature card. Until your next turn, this creature's base power becomes twice that card's power and its base toughness becomes twice that card's toughness. Put the revealed cards on the bottom of your library in a random order.",
    residualRaws: ['Put the revealed cards on the bottom of your library in a random order'],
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
        id: 'p1', name: 'P1', seat: 0, life: 13,
        library: [
          { id: 'y1', name: 'Forest', type_line: 'Basic Land — Forest' },
          { id: 'y2', name: 'Shock', type_line: 'Instant', cmc: 1 },
        ],
        hand: [],
        graveyard: [
          { id: 'g1', name: 'Myr Servitor', type_line: 'Artifact Creature — Myr', power: '1', toughness: '1' },
          { id: 'g1b', name: 'Bear', type_line: 'Creature — Bear', power: '2', toughness: '2' },
        ],
        exile: [],
      },
      {
        id: 'p2', name: 'P2', seat: 1, life: 40,
        library: [{ id: 'l1', name: 'Island', type_line: 'Basic Land — Island' }],
        hand: [],
        graveyard: [
          { id: 'g2', name: 'Myr Servitor', type_line: 'Artifact Creature — Myr', power: '1', toughness: '1' },
        ],
        exile: [],
      },
    ],
    startingLife: 40,
    life: { p1: 13, p2: 40 },
    turnPlayer: 'p1',
    turnNumber: 3,
    priority: 'p1',
    stack: [
      { id: 's1', type: 'spell', controller: 'p2', card: { id: 's1c', name: 'Shock', type_line: 'Instant' } },
      { id: 's2', type: 'activated_ability', controller: 'p2', card: { id: 's2c', name: 'Prodigal Pyromancer', type_line: 'Creature — Human Wizard' } },
    ],
    battlefield: [
      { id: 'b1', controller: 'p1', owner: 'p1', tapped: false, summoningSickness: true, counters: {}, card: { id: 'b1c', name: 'Runeclaw Bear', type_line: 'Creature — Bear', power: '2', toughness: '2' } },
      { id: 'b2', controller: 'p2', owner: 'p2', tapped: false, summoningSickness: false, counters: {}, regenerationShield: true, card: { id: 'b2c', name: 'Hill Giant', type_line: 'Creature — Giant', power: '3', toughness: '3' } },
    ],
    commandZone: {},
    winner: null,
    status: 'playing',
  } as any;
}

describe('live follow-up residual rewrites', () => {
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

  it('keeps Adamant Will indestructible reminder from becoming a destroy', () => {
    const steps = flattenSteps(stepsOf(
      'Target creature gets +2/+2 and gains indestructible until end of turn. (Damage and effects that say "destroy" don\'t destroy it.)',
      'Adamant Will',
    ));
    expect(steps.some((step) => step.kind === 'destroy')).toBe(false);
  });

  it('Death Pits of Rath destroys the damaged creature and ignores regeneration', () => {
    const steps = flattenSteps(stepsOf(CARDS[0].oracle, CARDS[0].name));
    expect(steps.some((step) => step.kind === 'destroy' && step.cantBeRegenerated)).toBe(true);
    const result = applyOracleIRStepsToGameState(
      makeState(),
      steps.filter((step) => step.kind === 'destroy'),
      { controllerId: 'p1', chosenObjectIds: ['b2'], targets: ['b2'], targetCreatureId: 'b2' } as any,
    );
    expect((result.state.battlefield || []).map((perm: any) => perm.id)).toEqual(['b1']);
  });

  it('Chainer grants haste until the next turn to the entering creature', () => {
    const steps = flattenSteps(stepsOf(CARDS[3].oracle, CARDS[3].name)).filter((step) => step.kind === 'grant_temporary_ability');
    const result = applyOracleIRStepsToGameState(
      makeState(),
      steps,
      { controllerId: 'p1', sourceId: 'b1', lastAntecedentBattlefieldPermanentIds: ['b1'] } as any,
    );
    const bear = (result.state.battlefield || []).find((perm: any) => perm.id === 'b1') as any;
    expect(bear?.grantedAbilities || []).toEqual(expect.arrayContaining(['haste']));
    expect(bear?.summoningSickness).toBeFalsy();
  });

  it('Triskaidekaphobia makes only the player at 13 life lose', () => {
    const steps = flattenSteps(stepsOf(CARDS[5].oracle, CARDS[5].name)).filter((step) => step.kind === 'lose_game');
    const result = applyOracleIRStepsToGameState(makeState(), steps.slice(0, 1), { controllerId: 'p1' } as any);
    expect((result.state.players[0] as any).hasLost).toBe(true);
    expect((result.state.players[1] as any).hasLost).toBeFalsy();
  });

  it("Glen Elendra's Answer counters opponent spells and abilities", () => {
    const result = applyOracleIRStepsToGameState(
      makeState(),
      stepsOf(CARDS[6].oracle, CARDS[6].name),
      { controllerId: 'p1', sourceId: 'answer' } as any,
    );
    expect((result.state as any).stack || []).toEqual([]);
    const faeries = (result.state.battlefield || []).filter((perm: any) => /faerie/i.test(String(perm?.card?.name || perm?.name || '')));
    expect(faeries.length).toBe(2);
  });

  it('Myr Servitor returns only cards named Myr Servitor from each graveyard', () => {
    const state = makeState();
    (state.battlefield as any[]).push({
      id: 'myr1', controller: 'p1', owner: 'p1', tapped: false, summoningSickness: false, counters: {},
      card: { id: 'myr1c', name: 'Myr Servitor', type_line: 'Artifact Creature — Myr', power: '1', toughness: '1' },
    });
    const result = applyOracleIRStepsToGameState(state, stepsOf(CARDS[7].oracle, CARDS[7].name), { controllerId: 'p1', sourceId: 'myr1' } as any);
    const names = (result.state.battlefield || []).map((perm: any) => String(perm?.card?.name || perm?.name || ''));
    expect(names.filter((name) => name === 'Myr Servitor').length).toBeGreaterThanOrEqual(3);
    expect(((result.state.players[0] as any).graveyard || []).map((card: any) => card.name)).toEqual(['Bear']);
    expect((result.state.players[1] as any).graveyard || []).toEqual([]);
  });

  it('Treasure Keeper puts uncast revealed cards on the bottom of the library', () => {
    const state = makeState();
    (state.players[0] as any).library = [
      { id: 'r1', name: 'Forest', type_line: 'Basic Land — Forest' },
      { id: 'r2', name: 'Shock', type_line: 'Instant', cmc: 1 },
    ];
    const steps = flattenSteps(stepsOf(CARDS[8].oracle, CARDS[8].name)).filter((step) => step.kind === 'move_zone');
    const result = applyOracleIRStepsToGameState(
      state,
      steps,
      {
        controllerId: 'p1',
        lastRevealedCards: [
          { id: 'r1', name: 'Forest', type_line: 'Basic Land — Forest' },
          { id: 'r2', name: 'Shock', type_line: 'Instant', cmc: 1 },
        ],
      } as any,
    );
    expect(((result.state.players[0] as any).library || []).map((card: any) => card.id).sort()).toEqual(['r1', 'r2']);
  });
});
