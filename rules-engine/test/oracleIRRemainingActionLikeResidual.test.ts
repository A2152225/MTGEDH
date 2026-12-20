import { describe, expect, it } from 'vitest';
import type { GameState } from '../../shared/src';
import { parseOracleTextToIR } from '../src/oracleIRParser';
import { applyOracleIRStepsToGameState } from '../src/oracleIRExecutor';

const CARDS: Array<{ name: string; oracle: string; residualRaws: string[] }> = [
  {
    name: 'Hide in Plain Sight',
    oracle: 'Look at the top five cards of your library, cloak two of them, and put the rest on the bottom of your library in a random order.',
    residualRaws: ['cloak two of them'],
  },
  {
    name: 'Sands of Time',
    oracle: 'Each player skips their untap step.',
    residualRaws: ['skips their untap step'],
  },
  {
    name: 'Eon Hub',
    oracle: 'Players skip their upkeep steps.',
    residualRaws: ['skip their upkeep steps'],
  },
  {
    name: 'Assemble the Players',
    oracle: 'Once each turn, you may cast a creature spell with power 2 or less from the top of your library.',
    residualRaws: ['from the top of your library'],
  },
  {
    name: 'Barrensteppe Siege',
    oracle: 'As this enchantment enters, choose Abzan or Mardu.',
    residualRaws: ['choose Abzan or Mardu'],
  },
  {
    name: 'Charmed Griffin',
    oracle: 'When this creature enters, each other player may put an artifact or enchantment card onto the battlefield from their hand.',
    residualRaws: ['each other player may put'],
  },
  {
    name: 'Lay Bare',
    oracle: "Counter target spell. Look at its controller's hand.",
    residualRaws: ["controller's hand"],
  },
  {
    name: 'An Unearthly Child',
    oracle: 'I, II, III — Reveal cards from the top of your library until you reveal a Doctor card, a card with doctor\'s companion, or a Vehicle card. Put that card into your hand and the rest on the bottom of your library in a random order.',
    residualRaws: ['until you reveal a Doctor card'],
  },
  {
    name: 'Chaos Mutation',
    oracle: 'Exile any number of target creatures controlled by different players. For each creature exiled this way, its controller reveals cards from the top of their library until they reveal a creature card, puts that card onto the battlefield, then puts the rest on the bottom of their library in a random order.',
    residualRaws: ['until they reveal a creature card'],
  },
  {
    name: 'Call to the Void',
    oracle: 'Each player secretly chooses a creature they control and a creature they don\'t control. Then those choices are revealed. Destroy each creature chosen this way.',
    residualRaws: ['secretly chooses a creature'],
  },
  {
    name: 'Bruse Tarl, Roving Rancher',
    oracle: 'Whenever Bruse Tarl enters or attacks, exile the top card of your library. If it\'s a land card, create a 2/2 white Ox creature token. Otherwise, you may cast it until the end of your next turn.',
    residualRaws: ['you may cast it until the end of your next turn'],
  },
  {
    name: 'Atraxa, Grand Unifier',
    oracle: 'When Atraxa enters, reveal the top ten cards of your library. For each card type, you may put a card of that type from among the revealed cards into your hand. Put the rest on the bottom of your library in a random order.',
    residualRaws: ['for each card type'],
  },
  {
    name: "Ajani's Chosen",
    oracle: 'Whenever an enchantment you control enters, create a 2/2 white Cat creature token. If that enchantment is an Aura, you may attach it to the token.',
    residualRaws: ['you may attach it to the token'],
  },
  {
    name: 'Splinter',
    oracle: "Exile target artifact. Search its controller's graveyard, hand, and library for all cards with the same name as that artifact and exile them. Then that player shuffles.",
    residualRaws: ['same name as that artifact'],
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

function makeState(): GameState {
  return {
    id: 'g',
    format: 'commander',
    players: [
      {
        id: 'p1',
        name: 'P1',
        seat: 0,
        life: 40,
        library: [
          { id: 'c1', name: 'Forest', type_line: 'Basic Land — Forest' },
          { id: 'c2', name: 'Bear', type_line: 'Creature — Bear', cmc: 2, manaCost: '{1}{G}' },
          { id: 'c3', name: 'Island', type_line: 'Basic Land — Island' },
          { id: 'c4', name: 'Shock', type_line: 'Instant' },
          { id: 'c5', name: 'Ox', type_line: 'Creature — Ox', cmc: 3 },
        ],
        hand: [],
        graveyard: [],
        exile: [],
      } as any,
      { id: 'p2', name: 'P2', seat: 1, life: 40, library: [], hand: [{ id: 'oh1', name: 'Giant', type_line: 'Creature — Giant' }], graveyard: [], exile: [] } as any,
    ],
    startingLife: 40,
    life: { p1: 40, p2: 40 },
    turnPlayer: 'p1',
    turnNumber: 3,
    priority: 'p1',
    stack: [],
    battlefield: [],
    commandZone: {},
    winner: null,
    status: 'playing',
  } as any;
}

describe('remaining action-like residual rewrites', () => {
  it('rewrites leftover live-game residual families off grant_static dumps', () => {
    for (const card of CARDS) {
      const ir = parseOracleTextToIR(card.oracle, card.name);
      const steps = flattenSteps(ir.abilities.flatMap((ability) => ability.steps || []));
      for (const fragment of card.residualRaws) {
        const match = steps.find((step) => String(step.raw || '').toLowerCase().includes(fragment.toLowerCase()));
        expect(match, `${card.name} missing step for ${fragment}`).toBeTruthy();
        const residualTarget = String(match?.target?.text || match?.target?.raw || '');
        expect(
          match.kind === 'unknown' || (match.kind === 'grant_static_ability' && /residual/i.test(residualTarget)),
          `${card.name} still residual: ${match?.kind} ${residualTarget} ${match?.raw}`,
        ).toBe(false);
      }
    }
  });

  it('Hide in Plain Sight cloaks two looked cards onto the battlefield face down', () => {
    const steps = parseOracleTextToIR(
      'Look at the top five cards of your library, cloak two of them, and put the rest on the bottom of your library in a random order.',
      'Hide in Plain Sight',
    ).abilities.flatMap((ability) => ability.steps || []);
    const result = applyOracleIRStepsToGameState(
      makeState(),
      steps,
      { controllerId: 'p1', interactivePlayerChoices: false, selectorContext: { chosenObjectIds: ['c2', 'c5'] } } as any,
    );
    const cloaked = (result.state.battlefield || []).filter((perm: any) => perm.controller === 'p1');
    expect(cloaked.length).toBe(2);
    expect(cloaked.every((perm: any) => perm.isFaceDown === true || perm.card?.faceDown === true)).toBe(true);
    expect(cloaked.every((perm: any) => String(perm.wardCost || perm.card?.wardCost || '') === '{2}')).toBe(true);
  });

  it('An Unearthly Child reveals until a Doctor, companion, or Vehicle and puts it into hand', () => {
    const state = makeState();
    (state.players[0] as any).library = [
      { id: 'n1', name: 'Forest', type_line: 'Basic Land — Forest' },
      { id: 'n2', name: 'TARDIS', type_line: 'Artifact — Vehicle' },
      { id: 'n3', name: 'Island', type_line: 'Basic Land — Island' },
    ];
    const steps = parseOracleTextToIR(
      'Reveal cards from the top of your library until you reveal a Doctor card, a card with doctor\'s companion, or a Vehicle card. Put that card into your hand and the rest on the bottom of your library in a random order.',
      'An Unearthly Child',
    ).abilities.flatMap((ability) => ability.steps || []);
    const result = applyOracleIRStepsToGameState(state, steps, { controllerId: 'p1' } as any);
    const hand = ((result.state.players.find((player) => player.id === 'p1') as any)?.hand || []) as any[];
    expect(hand.some((card) => card.id === 'n2' || card.name === 'TARDIS')).toBe(true);
  });
});
