import { describe, expect, it } from 'vitest';
import { parseOracleTextToIR } from '../src/oracleIRParser';

const CARDS: Array<{ name: string; oracle: string; residualRaws: string[] }> = [
  {
    name: "Bandit's Talent",
    oracle: 'When this Class enters, each opponent discards two cards unless they discard a nonland card.',
    residualRaws: ['each opponent discards two cards'],
  },
  {
    name: 'Grave Consequences',
    oracle: 'Each player may exile any number of cards from their graveyard. Then each player loses 1 life for each card in their graveyard.\nDraw a card.',
    residualRaws: ['each player may exile any number'],
  },
  {
    name: 'Heartless Conscription',
    oracle: 'Exile all creatures. For each card exiled this way, you may play that card for as long as it remains exiled, and mana of any type can be spent to cast that spell. Exile Heartless Conscription.',
    residualRaws: ['you may play that card for as long as it remains exiled'],
  },
  {
    name: 'Uba Mask',
    oracle: 'If a player would draw a card, that player exiles that card face up instead.\nEach player may play lands and cast spells from among cards they exiled with this artifact this turn.',
    residualRaws: ['each player may play lands and cast spells'],
  },
  {
    name: 'Storm Cauldron',
    oracle: 'Each player may play an additional land during each of their turns.\nWhenever a land is tapped for mana, return it to its owner\'s hand.',
    residualRaws: ['each player may play an additional land'],
  },
  {
    name: 'Depala, Pilot Exemplar',
    oracle: 'Whenever Depala becomes tapped, you may pay {X}. If you do, reveal the top X cards of your library, put all Dwarf and Vehicle cards from among them into your hand, then put the rest on the bottom of your library in a random order.',
    residualRaws: ['put all Dwarf and Vehicle cards'],
  },
  {
    name: "Kamahl's Summons",
    oracle: 'Each player may reveal any number of creature cards from their hand. Then each player creates a 2/2 green Bear creature token for each card they revealed this way.',
    residualRaws: ['each player may reveal any number of creature cards'],
  },
  {
    name: 'Natural Balance',
    oracle: 'Each player who controls six or more lands chooses five lands they control and sacrifices the rest. Each player who controls four or fewer lands may search their library for up to X basic land cards and put them onto the battlefield, where X is five minus the number of lands they control. Then each player who searched their library this way shuffles.',
    residualRaws: ['chooses five lands they control'],
  },
  {
    name: 'Will of the Abzan',
    oracle: 'Choose one. If you control a commander as you cast this spell, you may choose both instead.\n• Any number of target opponents each sacrifice a creature with the greatest power among creatures that player controls and lose 3 life.\n• Return target creature card from your graveyard to the battlefield.',
    residualRaws: ['each sacrifice a creature with the greatest power'],
  },
  {
    name: 'The Day of the Doctor',
    oracle: 'IV — Choose up to three Doctors. You may exile all other creatures. If you do, this Saga deals 13 damage to you.',
    residualRaws: ['choose up to three Doctors'],
  },
  {
    name: 'Summon: Valefor',
    oracle: 'I — Sonic Wings — Each opponent chooses a creature with the greatest mana value among creatures they control. Return those creatures to their owners\' hands.',
    residualRaws: ['each opponent chooses a creature with the greatest mana value'],
  },
  {
    name: 'Manifold Insights',
    oracle: 'Reveal the top ten cards of your library. Starting with the next opponent in turn order, each opponent chooses a different nonland card from among them. Put the chosen cards into your hand and the rest on the bottom of your library in a random order.',
    residualRaws: ['each opponent chooses a different nonland card'],
  },
  {
    name: 'Auratouched Mage',
    oracle: 'When this creature enters, search your library for an Aura card that could enchant it. If this creature is still on the battlefield, put that Aura card onto the battlefield attached to it. Otherwise, reveal the Aura card and put it into your hand. Then shuffle.',
    residualRaws: ['reveal the Aura card and put it into your hand'],
  },
  {
    name: 'Follow the Lumarets',
    oracle: 'Look at the top four cards of your library. You may reveal a creature or land card from among them and put it into your hand. If you gained life this turn, you may instead reveal two creature and/or land cards from among them and put them into your hand. Put the rest on the bottom of your library in a random order.',
    residualRaws: ['you may instead reveal two creature and/or land cards'],
  },
  {
    name: 'Unexplained Absence',
    oracle: 'For each player, exile up to one target nonland permanent that player controls. For each permanent exiled this way, its controller cloaks the top card of their library.',
    residualRaws: ['cloaks the top card of their library'],
  },
  {
    name: 'Wheel of Potential',
    oracle: 'Each player may exile their hand and draw a number of cards equal to the amount of {E} paid this way.',
    residualRaws: ['each player may exile their hand'],
  },
  {
    name: 'Aether Snap',
    oracle: 'Remove all counters from all permanents and exile all tokens.',
    residualRaws: ['exile all tokens'],
  },
  {
    name: 'Messenger Jays',
    oracle: 'Flying\nWhen this creature enters, draw two cards. For each card drawn this way, discard a card.',
    residualRaws: ['for each card drawn this way, discard a card'],
  },
  {
    name: 'Invasive Surgery',
    oracle: "Counter target instant or sorcery spell. If that spell is countered this way, exile it instead of putting it into its owner's graveyard. If that spell is countered this way, search the graveyard, hand, and library of that spell's controller for any number of cards with the same name as that spell, exile those cards, then that player shuffles.",
    residualRaws: ["same name as that spell"],
  },
  {
    name: 'Spelltwine',
    oracle: "Exile target instant or sorcery card from your graveyard and target instant or sorcery card from an opponent's graveyard. Copy those cards. Cast the copies if able without paying their mana costs. Exile Spelltwine.",
    residualRaws: ['copy those cards'],
  },
  {
    name: 'Rosheen, Roaring Prophet',
    oracle: 'Reveal any number of cards with {X} in their mana cost in your hand.',
    residualRaws: ['reveal any number of cards with {X}'],
  },
  {
    name: "Lim-Dûl's Vault",
    oracle: "Look at the top five cards of your library. As many times as you choose, you may pay 1 life, put those cards on the bottom of your library in any order, then look at the top five cards of your library. Then shuffle the rest of your library.",
    residualRaws: ['put those cards on the bottom of your library'],
  },
  {
    name: 'Tainted Pact',
    oracle: 'Exile the top card of your library. You may put that card into your hand unless it has the same name as another card exiled this way. Repeat this process until you put a card into your hand or you exile two cards with the same name, whichever comes first.',
    residualRaws: ['repeat this process until you put a card into your hand'],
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

describe('live-game action-like residual rewrites', () => {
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

  it("Bandit's Talent rewrites the each-opponent discard residual to a discard step", () => {
    const steps = parseOracleTextToIR(
      'When this Class enters, each opponent discards two cards unless they discard a nonland card.',
      "Bandit's Talent",
    ).abilities.flatMap((ability) => ability.steps || []);
    const discard = flattenSteps(steps).find((step) => step.kind === 'discard');
    expect(discard).toBeTruthy();
    expect(discard?.who?.kind).toBe('each_opponent');
    expect(discard?.amount).toEqual({ kind: 'number', value: 2 });
  });
});
