import { describe, expect, it } from 'vitest';
import type { GameState } from '../../shared/src';
import { parseOracleTextToIR } from '../src/oracleIRParser';
import { applyOracleIRStepsToGameState } from '../src/oracleIRExecutor';

const LIVE = {
  latNam: {
    name: 'Library of Lat-Nam',
    oracle: "An opponent chooses one —\n• You draw three cards at the beginning of the next turn's upkeep.\n• You search your library for a card, put that card into your hand, then shuffle.",
  },
  fatalLore: {
    name: 'Fatal Lore',
    oracle: "An opponent chooses one —\n• You draw three cards.\n• You destroy up to two target creatures that player controls. They can't be regenerated. That player draws up to three cards.",
  },
  misfortune: {
    name: 'Misfortune',
    oracle: 'An opponent chooses one —\n• You put a +1/+1 counter on each creature you control and gain 4 life.\n• You put a -1/-1 counter on each creature that player controls and Misfortune deals 4 damage to that player.',
  },
  unwanted: {
    name: 'Unwanted Remake',
    oracle: "Destroy target creature. Its controller manifests dread. (That player looks at the top two cards of their library, then puts one onto the battlefield face down as a 2/2 creature and the other into their graveyard. If it's a creature card, it can be turned face up any time for its mana cost.)",
  },
  fear: {
    name: 'Fear of Impostors',
    oracle: "Flash\nWhen this creature enters, counter target spell. Its controller manifests dread. (That player looks at the top two cards of their library, then puts one onto the battlefield face down as a 2/2 creature and the other into their graveyard. If it's a creature card, it can be turned face up any time for its mana cost.)",
  },
  rite: {
    name: 'Rite of the Raging Storm',
    oracle: 'Creatures named Lightning Rager can\'t attack you or planeswalkers you control.\nAt the beginning of each player\'s upkeep, that player creates a 5/1 red Elemental creature token named Lightning Rager. It has trample, haste, and "At the beginning of the end step, sacrifice this token."',
  },
  sparkspitter: {
    name: 'Sparkspitter',
    oracle: '{R}, {T}, Discard a card: Create a 3/1 red Elemental creature token named Spark Elemental. It has trample, haste, and "At the beginning of the end step, sacrifice this token."',
  },
  dawns: {
    name: "Dawn's Reflection",
    oracle: 'Enchant land\nWhenever enchanted land is tapped for mana, its controller adds an additional two mana in any combination of colors.',
  },
  aether: {
    name: 'Aether Gust',
    oracle: "Choose target spell or permanent that's red or green. Its owner puts it on their choice of the top or bottom of their library.",
  },
  wei: {
    name: 'Wei Assassins',
    oracle: 'When this creature enters, target opponent chooses a creature they control. Destroy that creature.',
  },
  sakashima: {
    name: "Sakashima's Will",
    oracle: 'Choose one. If you control a commander as you cast this spell, you may choose both instead.\n• Target opponent chooses a creature they control. You gain control of it.\n• Choose a creature you control. Each other creature you control becomes a copy of that creature until end of turn.',
  },
  wild: {
    name: 'Wild Evocation',
    oracle: "At the beginning of each player's upkeep, that player reveals a card at random from their hand. If it's a land card, the player puts it onto the battlefield. Otherwise, the player casts it without paying its mana cost if able.",
  },
  omen: {
    name: 'Omen Machine',
    oracle: "Players can't draw cards.\nAt the beginning of each player's draw step, that player exiles the top card of their library. If it's a land card, the player puts it onto the battlefield. Otherwise, the player casts it without paying its mana cost if able.",
  },
  scolding: {
    name: 'Scolding Administrator',
    oracle: "Menace\nRepartee — Whenever you cast an instant or sorcery spell that targets a creature, put a +1/+1 counter on this creature.\nWhen this creature dies, if it had counters on it, put those counters on up to one target creature.",
  },
  silverquill: {
    name: 'Silverquill Lecturer',
    oracle: 'Creature spells you cast have demonstrate. (Whenever you cast a creature spell, you may copy it. If you do, choose an opponent to also copy it. Each copy becomes a token.)',
  },
  hobbit: {
    name: 'Feasting Hobbit',
    oracle: "Devour Food 3 (As this creature enters, you may sacrifice any number of Foods. It enters with three times that many +1/+1 counters on it.)\nCreatures with power less than this creature's power can't block it.",
  },
  brainstealer: {
    name: 'Brainstealer Dragon',
    oracle: "Flying\nAt the beginning of your end step, exile the top card of each opponent's library. You may play those cards for as long as they remain exiled. If you cast a spell this way, you may spend mana as though it were mana of any color to cast it.\nWhenever a nonland permanent an opponent owns enters the battlefield under your control, they lose life equal to its mana value.",
  },
} as const;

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

function residualDump(step: any): boolean {
  return (step?.kind === 'grant_static_ability'
    && /residual/i.test(String(step?.target?.text || step?.target?.raw || '')))
    || step?.kind === 'unknown';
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
          { id: 'p1l1', name: 'Plains', type_line: 'Basic Land — Plains' },
          { id: 'p1l2', name: 'Island', type_line: 'Basic Land — Island' },
          { id: 'p1l3', name: 'Swamp', type_line: 'Basic Land — Swamp' },
        ],
        hand: [],
        graveyard: [],
        exile: [],
      },
      {
        id: 'p2',
        name: 'P2',
        seat: 1,
        life: 40,
        library: [
          { id: 'p2l1', name: 'Forest', type_line: 'Basic Land — Forest' },
          { id: 'p2l2', name: 'Mountain', type_line: 'Basic Land — Mountain' },
        ],
        hand: [{ id: 'p2h1', name: 'Forest', type_line: 'Basic Land — Forest' }],
        graveyard: [],
        exile: [],
      },
    ],
    startingLife: 40,
    life: { p1: 40, p2: 40 },
    manaPool: {
      p1: { white: 0, blue: 0, black: 0, red: 0, green: 0, colorless: 0 },
      p2: { white: 0, blue: 0, black: 0, red: 0, green: 0, colorless: 0 },
    },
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

describe('remaining live residual rewrites', () => {
  it('rewrites leftover live dumps off residual grants', () => {
    for (const card of Object.values(LIVE)) {
      const steps = flattenSteps(stepsOf(card.oracle, card.name));
      expect(steps.some(residualDump), `${card.name} still residual`).toBe(false);
    }
    const misfortune = parseOracleTextToIR(LIVE.misfortune.oracle, LIVE.misfortune.name)
      .abilities.flatMap((ability) => ability.steps || [])
      .find((step) => step.kind === 'choose_mode') as any;
    expect(misfortune?.who).toBe('an_opponent');
    expect(misfortune?.modes?.[0]?.steps?.map((step: any) => step.kind)).toEqual(['add_counter', 'gain_life']);
    expect(misfortune?.modes?.[1]?.steps?.map((step: any) => step.kind)).toEqual(['add_counter', 'deal_damage']);
    expect(flattenSteps(stepsOf(LIVE.unwanted.oracle, LIVE.unwanted.name)).some((step) => step.kind === 'manifest_dread')).toBe(true);
    expect(flattenSteps(stepsOf(LIVE.sparkspitter.oracle, LIVE.sparkspitter.name)).some((step) =>
      step.kind === 'create_token' && step.atNextEndStep === 'sacrifice' && (step.grantsAbilitiesPermanent || []).includes('trample'),
    )).toBe(true);
    expect(flattenSteps(stepsOf(LIVE.omen.oracle, LIVE.omen.name)).some((step) =>
      step.kind === 'conditional' && step.condition?.raw === 'the exiled card is a land card',
    )).toBe(true);
  });

  it('Fatal Lore waits for an opponent mode, then draws three on mode 1', () => {
    const steps = stepsOf(LIVE.fatalLore.oracle, LIVE.fatalLore.name);
    const waiting = applyOracleIRStepsToGameState(makeState(), steps, {
      controllerId: 'p1',
      sourceName: 'Fatal Lore',
    } as any, { haltOnPlayerChoiceRequired: true });
    expect((waiting.automationGaps || []).some((gap: any) => gap.stepKind === 'choose_mode' || gap.reason === 'player_choice_required')).toBe(true);

    const applied = applyOracleIRStepsToGameState(makeState(), steps, {
      controllerId: 'p1',
      sourceName: 'Fatal Lore',
    } as any, { selectedModeIds: ['Mode 1'] });
    expect((applied.state.players.find((player) => player.id === 'p1') as any)?.hand?.length).toBe(3);
  });

  it("Aether Gust puts the targeted permanent onto its owner's library", () => {
    const state = makeState() as any;
    state.battlefield = [{
      id: 'bear1',
      controller: 'p2',
      owner: 'p2',
      card: { id: 'bear1c', name: 'Grizzly Bears', type_line: 'Creature — Bear', colors: ['G'] },
    }];
    const result = applyOracleIRStepsToGameState(state, stepsOf(LIVE.aether.oracle, LIVE.aether.name), {
      controllerId: 'p1',
      sourceName: 'Aether Gust',
      targetPermanentId: 'bear1',
      targetCreatureId: 'bear1',
    } as any);
    expect((result.state.battlefield || []).some((perm: any) => perm.id === 'bear1')).toBe(false);
    const owner = result.state.players.find((player) => player.id === 'p2') as any;
    expect((owner.library || []).some((card: any) => card.id === 'bear1c' || card.name === 'Grizzly Bears')).toBe(true);
  });

  it("Dawn's Reflection adds two mana to the enchanted land's controller", () => {
    const state = makeState() as any;
    state.battlefield = [
      { id: 'land1', controller: 'p2', owner: 'p2', card: { id: 'land1c', name: 'Forest', type_line: 'Basic Land — Forest' } },
      { id: 'dawn1', controller: 'p1', owner: 'p1', attachedTo: 'land1', card: { id: 'dawn1c', name: "Dawn's Reflection", type_line: 'Enchantment — Aura' } },
    ];
    const steps = flattenSteps(stepsOf(LIVE.dawns.oracle, LIVE.dawns.name)).filter((step) => step.kind === 'add_mana');
    const result = applyOracleIRStepsToGameState(state, steps, {
      controllerId: 'p1',
      sourceId: 'dawn1',
      sourceName: "Dawn's Reflection",
      targetPermanentId: 'land1',
      selectorContext: { chosenMana: '{G}{G}', targetPermanentId: 'land1' },
    } as any);
    expect((result.state as any).manaPool?.p2?.green).toBe(2);
  });

  it('Wei Assassins destroys the creature the opponent chose', () => {
    const state = makeState() as any;
    state.battlefield = [
      { id: 'wei1', controller: 'p1', owner: 'p1', card: { id: 'wei1c', name: 'Wei Assassins', type_line: 'Creature — Human Assassin', power: '2', toughness: '2' } },
      { id: 'bear1', controller: 'p2', owner: 'p2', card: { id: 'bear1c', name: 'Grizzly Bears', type_line: 'Creature — Bear', power: '2', toughness: '2' } },
    ];
    const waiting = applyOracleIRStepsToGameState(state, stepsOf(LIVE.wei.oracle, LIVE.wei.name), {
      controllerId: 'p1',
      sourceId: 'wei1',
      sourceName: 'Wei Assassins',
      targetOpponentId: 'p2',
      selectorContext: { targetOpponentId: 'p2' },
    } as any, { haltOnPlayerChoiceRequired: true });
    expect((waiting.automationGaps || []).some((gap: any) => gap.stepKind === 'targeted_player_action')).toBe(true);

    const applied = applyOracleIRStepsToGameState(state, stepsOf(LIVE.wei.oracle, LIVE.wei.name), {
      controllerId: 'p1',
      sourceId: 'wei1',
      sourceName: 'Wei Assassins',
      targetOpponentId: 'p2',
      selectorContext: { targetOpponentId: 'p2', chosenObjectIds: ['bear1'] },
    } as any);
    expect((applied.state.battlefield || []).some((perm: any) => perm.id === 'bear1')).toBe(false);
    expect((applied.state.battlefield || []).some((perm: any) => perm.id === 'wei1')).toBe(true);
  });

  it('Wild Evocation puts a revealed land onto the battlefield', () => {
    const result = applyOracleIRStepsToGameState(makeState(), stepsOf(LIVE.wild.oracle, LIVE.wild.name), {
      controllerId: 'p1',
      sourceName: 'Wild Evocation',
      targetPlayerId: 'p2',
      selectorContext: { targetPlayerId: 'p2' },
    } as any);
    expect((result.state.battlefield || []).some((perm: any) => String(perm?.card?.name || perm?.name) === 'Forest')).toBe(true);
    const owner = result.state.players.find((player) => player.id === 'p2') as any;
    expect((owner.hand || []).some((card: any) => card.id === 'p2h1')).toBe(false);
  });

  it('Sparkspitter creates a hasty trampling token that is sacrificed later', () => {
    const result = applyOracleIRStepsToGameState(makeState(), stepsOf(LIVE.sparkspitter.oracle, LIVE.sparkspitter.name), {
      controllerId: 'p1',
      sourceName: 'Sparkspitter',
    } as any);
    const token = (result.state.battlefield || []).find((perm: any) => /elemental/i.test(String(perm?.card?.name || perm?.name || ''))) as any;
    expect(token).toBeTruthy();
    const granted = [
      ...(token.grantedAbilities || []),
      ...(token.keywords || []),
      ...(token.card?.keywords || []),
    ].map((entry: unknown) => String(entry).toLowerCase());
    expect(granted.some((entry: string) => entry.includes('haste'))).toBe(true);
    expect(granted.some((entry: string) => entry.includes('trample'))).toBe(true);
  });

  it('Scolding Administrator moves last-known counters onto the chosen creature', () => {
    const state = makeState() as any;
    state.battlefield = [
      { id: 'bear1', controller: 'p1', owner: 'p1', counters: {}, card: { id: 'bear1c', name: 'Grizzly Bears', type_line: 'Creature — Bear', power: '2', toughness: '2' } },
    ];
    const steps = stepsOf(LIVE.scolding.oracle, LIVE.scolding.name).filter((step) => step.kind === 'conditional');
    const result = applyOracleIRStepsToGameState(state, steps, {
      controllerId: 'p1',
      sourceId: 'scold1',
      sourceName: 'Scolding Administrator',
      targetPermanentId: 'bear1',
      targetCreatureId: 'bear1',
      sourceLastKnownPermanent: {
        id: 'scold1',
        controller: 'p1',
        owner: 'p1',
        counters: { '+1/+1': 2 },
        card: { id: 'scold1c', name: 'Scolding Administrator', type_line: 'Creature — Human Advisor' },
      },
      selectorContext: { chosenObjectIds: ['bear1'], targetCreatureId: 'bear1' },
    } as any, { allowOptional: true });
    const bear = (result.state.battlefield || []).find((perm: any) => perm.id === 'bear1') as any;
    expect(Number(bear?.counters?.['+1/+1'] || 0)).toBe(2);
  });
});
