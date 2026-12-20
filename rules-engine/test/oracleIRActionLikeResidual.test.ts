import { describe, expect, it } from 'vitest';
import type { GameState } from '../../shared/src';
import { parseOracleTextToIR } from '../src/oracleIRParser';
import { applyOracleIRStepsToGameState } from '../src/oracleIRExecutor';

const CARDS: Array<{ name: string; oracle: string; residualRaws: string[] }> = [
  { name: 'Gonti, Lord of Luxury', oracle: "When Gonti enters, look at the top four cards of target opponent's library, exile one of them face down, then put the rest on the bottom of that library in a random order. You may cast that card for as long as it remains exiled, and mana of any type can be spent to cast that spell.", residualRaws: ['look at the top four'] },
  { name: 'Thief of Sanity', oracle: "Whenever this creature deals combat damage to a player, look at the top three cards of that player's library, exile one of them face down, then put the rest into their graveyard.", residualRaws: ['look at the top three'] },
  { name: 'Clone Shell', oracle: 'When this creature enters, look at the top four cards of your library, exile one face down, then put the rest on the bottom of your library in any order.', residualRaws: ['exile one face down'] },
  { name: 'Through the Forest Gate', oracle: 'Look at the top twenty cards of your library, put any number of land cards from among them onto the battlefield tapped, then shuffle.', residualRaws: ['look at the top twenty'] },
  { name: 'Gollum, Scheming Guide', oracle: 'Whenever Gollum attacks, look at the top two cards of your library, put them back in any order, then choose land or nonland.', residualRaws: ['look at the top two'] },
  { name: 'Curator of Destinies', oracle: 'When this creature enters, look at the top five cards of your library and separate them into a face-down pile and a face-up pile. An opponent chooses one of those piles. Put that pile into your hand and the other into your graveyard.', residualRaws: ['separate them into'] },
  { name: 'Riddles in the Dark', oracle: 'Look at the top four cards of your library and separate them into a face-down pile and a face-up pile. An opponent chooses one of the piles. Put that pile into your hand and the other into your graveyard.', residualRaws: ['separate them into'] },
  { name: 'Polymorph', oracle: "Destroy target creature. It can't be regenerated. Its controller reveals cards from the top of their library until they reveal a creature card. The player puts that card onto the battlefield, then shuffles all other cards revealed this way into their library.", residualRaws: ['reveals cards from the top'] },
  { name: 'Mind Grind', oracle: "Each opponent reveals cards from the top of their library until they reveal X land cards, then puts all cards revealed this way into their graveyard.", residualRaws: ['until they reveal X land'] },
  { name: 'Show and Tell', oracle: 'Each player may put an artifact, creature, enchantment, or land card from their hand onto the battlefield.', residualRaws: ['each player may put'] },
  { name: 'Hunted Wumpus', oracle: 'When this creature enters, each other player may put a creature card from their hand onto the battlefield.', residualRaws: ['each other player may put'] },
  { name: 'Braids, Arisen Nightmare', oracle: "At the beginning of your end step, you may sacrifice an artifact, creature, enchantment, land, or planeswalker. If you do, each opponent may sacrifice a permanent of their choice that shares a card type with it.", residualRaws: ['each opponent may sacrifice'] },
  { name: 'Fandaniel, Telophoroi Ascian', oracle: "At the beginning of your end step, each opponent may sacrifice a nontoken creature of their choice.", residualRaws: ['each opponent may sacrifice'] },
  { name: 'Brine Elemental', oracle: 'When this creature is turned face up, each opponent skips their next untap step.', residualRaws: ['skips their next untap'] },
  { name: 'Savor the Moment', oracle: 'Take an extra turn after this one. Skip the untap step of that turn.', residualRaws: ['skip the untap step'] },
  { name: 'Liliana, Dreadhorde General', oracle: '−9: Each opponent chooses a permanent they control of each permanent type and sacrifices the rest.', residualRaws: ['chooses a permanent they control of each permanent type'] },
  { name: 'Callous Oppressor', oracle: 'As this creature enters, an opponent chooses a creature type.', residualRaws: ['opponent chooses a creature type'] },
  { name: 'Animal Magnetism', oracle: 'Reveal the top five cards of your library. An opponent chooses a creature card from among them. Put that card onto the battlefield and the rest into your graveyard.', residualRaws: ['opponent chooses a creature card'] },
  { name: 'Brazen Bluff', oracle: "If they don't, you may cast a noncreature spell from your hand without paying its mana cost.", residualRaws: ['without paying'] },
  { name: 'Menacing Ogre', oracle: 'When this creature enters, each player secretly chooses a number.', residualRaws: ['secretly chooses a number'] },
  { name: 'Wild Magic Surge', oracle: 'They put that card onto the battlefield and the rest on the bottom of their library in a random order.', residualRaws: ['put that card onto the battlefield'] },
  { name: 'Brazen Bluff exile', oracle: 'That player may exile it.', residualRaws: ['may exile it'] },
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

function makeState(): GameState {
  return {
    id: 'g',
    format: 'commander',
    players: [
      { id: 'p1', name: 'P1', seat: 0, life: 40, library: [
        { id: 'y1', name: 'Forest', type_line: 'Basic Land — Forest' },
        { id: 'y2', name: 'Bear', type_line: 'Creature — Bear', cmc: 2 },
        { id: 'y3', name: 'Island', type_line: 'Basic Land — Island' },
        { id: 'y4', name: 'Swamp', type_line: 'Basic Land — Swamp' },
        { id: 'y5', name: 'Mountain', type_line: 'Basic Land — Mountain' },
      ], hand: [{ id: 'h1', name: 'Shock', type_line: 'Instant' }], graveyard: [], exile: [] } as any,
      { id: 'p2', name: 'P2', seat: 1, life: 40, library: [
        { id: 'l1', name: 'Island', type_line: 'Basic Land — Island' },
        { id: 'c1', name: 'Bear', type_line: 'Creature — Bear', cmc: 2 },
        { id: 'l2', name: 'Swamp', type_line: 'Basic Land — Swamp' },
        { id: 'l3', name: 'Mountain', type_line: 'Basic Land — Mountain' },
        { id: 'l4', name: 'Plains', type_line: 'Basic Land — Plains' },
      ], hand: [{ id: 'oh1', name: 'Giant', type_line: 'Creature — Giant' }], graveyard: [], exile: [] } as any,
    ],
    startingLife: 40,
    life: { p1: 40, p2: 40 },
    turnPlayer: 'p1',
    turnNumber: 3,
    priority: 'p1',
    stack: [],
    battlefield: [
      { id: 'opp_bear', controller: 'p2', owner: 'p2', tapped: false, summoningSickness: false, counters: {}, card: { id: 'opp_bear_card', name: 'Runeclaw Bear', type_line: 'Creature — Bear', power: '2', toughness: '2' } },
    ],
    commandZone: {},
    winner: null,
    status: 'playing',
  } as any;
}

describe('action-like residual rewrites', () => {
  it('rewrites live-game residual families off grant_static dumps', () => {
    for (const card of CARDS) {
      const ir = parseOracleTextToIR(card.oracle, card.name);
      const steps = flattenSteps(ir.abilities.flatMap((ability) => ability.steps || []));
      for (const fragment of card.residualRaws) {
        const match = steps.find((step) => String(step.raw || '').toLowerCase().includes(fragment.toLowerCase()));
        expect(match, `${card.name} missing step for ${fragment}`).toBeTruthy();
        expect(['grant_static_ability', 'unknown'], `${card.name} still residual: ${match?.kind} ${match?.raw}`).not.toContain(match.kind);
      }
    }
  });

  it('Brine Elemental flags each opponent to skip their next untap step', () => {
    const steps = parseOracleTextToIR('When this creature is turned face up, each opponent skips their next untap step.', 'Brine Elemental')
      .abilities.flatMap((ability) => ability.steps || []);
    const result = applyOracleIRStepsToGameState(makeState(), steps, { controllerId: 'p1' } as any);
    expect((result.state as any).skipNextUntapStepByPlayer?.p2).toBe(true);
    expect((result.state as any).skipNextUntapStepByPlayer?.p1).not.toBe(true);
    expect(result.replayMutations?.some((mutation) => mutation.kind === 'grantSkipNextUntap' && mutation.playerIds.includes('p2'))).toBe(true);
  });

  it('Mind Grind mills each opponent until X lands', () => {
    const steps = parseOracleTextToIR(
      'Each opponent reveals cards from the top of their library until they reveal X land cards, then puts all cards revealed this way into their graveyard.',
      'Mind Grind',
    ).abilities.flatMap((ability) => ability.steps || []);
    const result = applyOracleIRStepsToGameState(makeState(), steps, { controllerId: 'p1', xValue: 1 } as any);
    const p2 = result.state.players.find((player) => player.id === 'p2') as any;
    expect((p2.graveyard || []).length).toBeGreaterThan(0);
  });

  it('Show and Tell waits for each player to choose a card from hand', () => {
    const steps = parseOracleTextToIR(
      'Each player may put an artifact, creature, enchantment, or land card from their hand onto the battlefield.',
      'Show and Tell',
    ).abilities.flatMap((ability) => ability.steps || []);
    const result = applyOracleIRStepsToGameState(
      makeState(),
      steps,
      { controllerId: 'p1', interactivePlayerChoices: true, deferOptionalPerPlayerChoices: true } as any,
      { haltOnPlayerChoiceRequired: true },
    );
    expect((result.pendingOptionalSteps || []).some((step) => step.kind === 'move_zone')
      || (result.skippedSteps || []).some((step) => step.kind === 'move_zone')).toBe(true);
  });
});
