import { describe, expect, it } from 'vitest';
import { parseOracleTextToIR } from '../src/oracleIRParser';

const CARDS: Array<{ name: string; oracle: string; residualRaws: string[] }> = [
  {
    name: 'Academic Probation',
    oracle: "Choose one —\n• Choose a nonland card name. Opponents can't cast spells with the chosen name until your next turn.\n• Choose target nonland permanent. Until your next turn, it can't attack or block, and its activated abilities can't be activated.",
    residualRaws: ["Opponents can't cast spells with the chosen name"],
  },
  {
    name: 'Gaddock Teeg',
    oracle: "Noncreature spells with mana value 4 or greater can't be cast.\nNoncreature spells with {X} in their mana costs can't be cast.",
    residualRaws: ["can't be cast"],
  },
  {
    name: 'As Foretold',
    oracle: 'At the beginning of your upkeep, put a time counter on this enchantment.\nOnce each turn, you may pay {0} rather than pay the mana cost for a spell you cast with mana value X or less, where X is the number of time counters on this enchantment.',
    residualRaws: ['you may pay {0} rather than pay the mana cost'],
  },
  {
    name: 'City of Solitude',
    oracle: 'Players can cast spells and activate abilities only during their own turns.',
    residualRaws: ['Players can cast spells and activate abilities only during their own turns'],
  },
  {
    name: 'Battlefield Thaumaturge',
    oracle: 'Each instant and sorcery spell you cast costs {1} less to cast for each creature it targets.\nHeroic — Whenever you cast a spell that targets this creature, this creature gains hexproof until end of turn.',
    residualRaws: ['costs {1} less to cast for each creature it targets'],
  },
  {
    name: 'Defiler of Dreams',
    oracle: 'Flying\nAs an additional cost to cast blue permanent spells, you may pay 2 life. Those spells cost {U} less to cast if you paid life this way. This effect reduces only the amount of blue mana you pay.\nWhenever you cast a blue permanent spell, draw a card.',
    residualRaws: ['As an additional cost to cast blue permanent spells'],
  },
  {
    name: 'Endurance',
    oracle: 'Flash\nReach\nWhen this creature enters, up to one target player puts all the cards from their graveyard on the bottom of their library in a random order.\nEvoke—Exile a green card from your hand.',
    residualRaws: ['Evoke'],
  },
  {
    name: "Bilbo's Gambit",
    oracle: "Gift a Treasure (You may promise an opponent a gift as you cast this spell. If you do, they create a Treasure token before its other effects. It's an artifact with \"{T}, Sacrifice this token: Add one mana of any color.\")\nReturn target spell to its owner's hand. If the gift was promised, players can't cast spells this turn.",
    residualRaws: ["players can't cast spells this turn"],
  },
  {
    name: 'Gemstone Caverns',
    oracle: "If this card is in your opening hand and you're not the starting player, you may begin the game with Gemstone Caverns on the battlefield with a luck counter on it. If you do, exile a card from your hand.\n{T}: Add {C}. If Gemstone Caverns has a luck counter on it, instead add one mana of any color.",
    residualRaws: ['opening hand'],
  },
  {
    name: 'Geth, Thane of Contracts',
    oracle: 'Other creatures you control get -1/-1.\n{1}{B}{B}, {T}: Return target creature card from your graveyard to the battlefield. It gains "If this creature would leave the battlefield, exile it instead of putting it anywhere else." Activate only as a sorcery.',
    residualRaws: ['If this creature would leave the battlefield'],
  },
  {
    name: 'Kitesail Larcenist',
    oracle: 'Flying, ward {1}\nWhen this creature enters, for each player, choose up to one other target artifact or creature that player controls. For as long as this creature remains on the battlefield, the chosen permanents become Treasure artifacts with "{T}, Sacrifice this artifact: Add one mana of any color" and lose all other abilities.',
    residualRaws: ['become Treasure artifacts'],
  },
  {
    name: 'Radagast of Rhosgobel',
    oracle: 'The first creature spell you cast each turn costs {2} less to cast and can be cast as though it had flash.',
    residualRaws: ['costs {2} less to cast'],
  },
  {
    name: 'Susan Foreman',
    oracle: "If you would planeswalk, instead look at the top two cards of your planar deck, put one on the bottom of your planar deck and the other on top, then planeswalk.\n{T}: Add {G}.\nDoctor's companion (You can have two commanders if the other is the Doctor.)",
    residualRaws: ['look at the top two cards of your planar deck'],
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

describe('static action-like residual rewrites', () => {
  it('rewrites leftover static lock, cost, reminder, and draft dumps off residual grants', () => {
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

  it("Geth's leave-the-battlefield clause becomes a leave replacement", () => {
    const steps = flattenSteps(
      parseOracleTextToIR(
        'Other creatures you control get -1/-1.\n{1}{B}{B}, {T}: Return target creature card from your graveyard to the battlefield. It gains "If this creature would leave the battlefield, exile it instead of putting it anywhere else." Activate only as a sorcery.',
        'Geth, Thane of Contracts',
      ).abilities.flatMap((ability) => ability.steps || []),
    );
    const replacement = steps.find((step) => step.kind === 'grant_leave_battlefield_replacement');
    expect(replacement).toBeTruthy();
    expect(replacement?.destination).toBe('exile');
  });

  it('Endurance evoke reminder stays static metadata instead of a live exile', () => {
    const steps = flattenSteps(
      parseOracleTextToIR(
        'Flash\nReach\nWhen this creature enters, up to one target player puts all the cards from their graveyard on the bottom of their library in a random order.\nEvoke—Exile a green card from your hand.',
        'Endurance',
      ).abilities.flatMap((ability) => ability.steps || []),
    );
    const evoke = steps.find((step) => /evoke/i.test(String(step.raw || '')));
    expect(evoke).toBeTruthy();
    expect(evoke?.kind).toBe('grant_static_ability');
    expect(String(evoke?.target?.text || evoke?.target?.raw || '')).not.toMatch(/residual/i);
  });
});
