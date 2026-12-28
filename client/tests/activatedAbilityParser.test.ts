import { describe, it, expect } from 'vitest';
import { getConditionalManaAbilityStatus, parseActivatedAbilities } from '../src/utils/activatedAbilityParser';
import { stampAnyPlayerMayActivate } from '../src/utils/activatedAbilityParser-handlers/stampAnyPlayerMayActivate';
import type { KnownCardRef } from '../../shared/src';
import {
  countMatchingCountersOnPermanent,
  parseRemoveXCountersCost,
  removeXCountersPickerProps,
} from '../src/utils/activatedAbilityParser-handlers/removeXCountersCost';

describe('parseActivatedAbilities station parsing', () => {
  it('parses Station when the threshold is on the next line', () => {
    const card: KnownCardRef = {
      id: 'station-card-1',
      name: 'Squadron Carrier',
      type_line: 'Artifact — Spacecraft',
      oracle_text: 'Spacecraft you control have "Exhaust — {W}: Conjure a card named Starfighter Pilot onto the battlefield."\nStation\n10+ | Creatures you control have flying.',
    };

    const abilities = parseActivatedAbilities(card);
    const stationAbility = abilities.find((ability) => ability.isStationAbility);

    expect(stationAbility).toBeDefined();
    expect(stationAbility?.label).toBe('Station 10');
    expect(stationAbility?.stationThreshold).toBe(10);
  });

  it('parses text-only sacrifice activations as generic abilities', () => {
    const card: KnownCardRef = {
      id: 'sphere-card-1',
      name: "Commander's Sphere",
      type_line: 'Artifact',
      oracle_text: "{T}: Add one mana of any color in your commander's color identity.\nSacrifice Commander's Sphere: Draw a card.",
    };

    const abilities = parseActivatedAbilities(card);

    expect(abilities).toHaveLength(2);
    expect(abilities[0]?.id).toBe('sphere-card-1-ability-0');
    expect(abilities[0]?.cost).toBe('{T}');
    expect(abilities[0]?.isManaAbility).toBe(true);
    expect(abilities[1]?.id).toBe('sphere-card-1-ability-1');
    expect(abilities[1]?.cost).toBe("Sacrifice Commander's Sphere");
    expect(abilities[1]?.effect).toBe('Draw a card.');
    expect(abilities[1]?.requiresSacrifice).toBe(true);
    expect(abilities[1]?.isManaAbility).toBe(false);
  });

  it('parses Arcane Signet as a single mana ability without a duplicate synthetic entry', () => {
    const card: KnownCardRef = {
      id: 'signet-card-1',
      name: 'Arcane Signet',
      type_line: 'Artifact',
      oracle_text: "{T}: Add one mana of any color in your commander's color identity.",
    };

    const abilities = parseActivatedAbilities(card);

    expect(abilities).toHaveLength(1);
    expect(abilities[0]?.id).toBe('signet-card-1-ability-0');
    expect(abilities[0]?.cost).toBe('{T}');
    expect(abilities[0]?.effect).toBe("Add one mana of any color in your commander's color identity.");
    expect(abilities[0]?.isManaAbility).toBe(true);
  });

  it('marks Mox Amber mana activation unavailable without a colored legendary creature or planeswalker', () => {
    const card: KnownCardRef = {
      id: 'mox-amber-card-1',
      name: 'Mox Amber',
      type_line: 'Legendary Artifact',
      oracle_text: '{T}: Add one mana of any color among legendary creatures and planeswalkers you control.',
    };

    const abilities = parseActivatedAbilities(card);
    expect(abilities).toHaveLength(1);

    const status = getConditionalManaAbilityStatus(
      abilities[0],
      {
        id: 'mox-amber-perm-1',
        controller: 'player1',
        owner: 'player1',
        card,
      },
      [
        {
          id: 'mox-amber-perm-1',
          controller: 'player1',
          owner: 'player1',
          card,
        },
        {
          id: 'bear-perm-1',
          controller: 'player1',
          owner: 'player1',
          card: {
            id: 'bear-card-1',
            name: 'Grizzly Bears',
            type_line: 'Creature — Bear',
            oracle_text: '',
            colors: ['G'],
          },
        },
      ],
    );

    expect(status).toEqual({
      canActivate: false,
      reason: 'Needs a colored legendary creature or planeswalker',
    });
  });

  it('marks Mox Amber mana activation available when a qualifying legend provides a color', () => {
    const card: KnownCardRef = {
      id: 'mox-amber-card-1',
      name: 'Mox Amber',
      type_line: 'Legendary Artifact',
      oracle_text: '{T}: Add one mana of any color among legendary creatures and planeswalkers you control.',
    };

    const abilities = parseActivatedAbilities(card);
    const status = getConditionalManaAbilityStatus(
      abilities[0],
      {
        id: 'mox-amber-perm-1',
        controller: 'player1',
        owner: 'player1',
        card,
      },
      [
        {
          id: 'mox-amber-perm-1',
          controller: 'player1',
          owner: 'player1',
          card,
        },
        {
          id: 'legend-perm-1',
          controller: 'player1',
          owner: 'player1',
          card: {
            id: 'legend-card-1',
            name: 'Yoshimaru, Ever Faithful',
            type_line: 'Legendary Creature — Dog',
            oracle_text: '',
            colors: ['W'],
          },
        },
      ],
    );

    expect(status).toEqual({ canActivate: true });
  });

  it('parses Cryptolith Rite granted mana text on the creature receiving it', () => {
    const card: KnownCardRef = {
      id: 'bear-card-1',
      name: 'Grizzly Bears',
      type_line: 'Creature — Bear',
      oracle_text: '',
    };

    const abilities = parseActivatedAbilities(card, ['tap_for_any_color']);

    expect(abilities).toHaveLength(1);
    expect(abilities[0]?.id).toBe('native_any');
    expect(abilities[0]?.cost).toBe('{T}');
    expect(abilities[0]?.effect).toBe('Add one mana of any color');
    expect(abilities[0]?.isManaAbility).toBe(true);
  });

  it('does not treat Cryptolith Rite itself as having the granted tap ability', () => {
    const card: KnownCardRef = {
      id: 'cryptolith-card-1',
      name: 'Cryptolith Rite',
      type_line: 'Enchantment',
      oracle_text: 'Creatures you control have "{T}: Add one mana of any color."',
    };

    const abilities = parseActivatedAbilities(card);

    expect(abilities).toHaveLength(0);
  });

  it('parses quoted granted mana abilities from battlefield effects', () => {
    const card: KnownCardRef = {
      id: 'elf-card-1',
      name: 'Llanowar Scout',
      type_line: 'Creature — Elf Scout',
      oracle_text: '',
    };

    const abilities = parseActivatedAbilities(card, ['"{T}: Add {G}."']);

    expect(abilities).toHaveLength(1);
    expect(abilities[0]?.id).toBe('native_g');
    expect(abilities[0]?.cost).toBe('{T}');
    expect(abilities[0]?.effect).toBe('Add {G}');
    expect(abilities[0]?.isManaAbility).toBe(true);
  });

  it('parses Luxury Suite mana text as a mana ability', () => {
    const card: KnownCardRef = {
      id: 'suite-card-1',
      name: 'Luxury Suite',
      type_line: 'Land',
      oracle_text: 'Luxury Suite enters the battlefield tapped unless you have two or more opponents.\n{T}: Add {B} or {R}.',
    };

    const abilities = parseActivatedAbilities(card);

    expect(abilities).toHaveLength(1);
    expect(abilities[0]?.id).toBe('suite-card-1-ability-0');
    expect(abilities[0]?.cost).toBe('{T}');
    expect(abilities[0]?.effect).toBe('Add {B} or {R}.');
    expect(abilities[0]?.isManaAbility).toBe(true);
  });

  it('prefers explicit basic-land mana text over a synthetic type-based entry', () => {
    const card: KnownCardRef = {
      id: 'forest-card-1',
      name: 'Forest',
      type_line: 'Basic Land — Forest',
      oracle_text: '{T}: Add {G}.',
    };

    const abilities = parseActivatedAbilities(card);

    expect(abilities).toHaveLength(1);
    expect(abilities[0]?.id).toBe('forest-card-1-ability-0');
    expect(abilities[0]?.cost).toBe('{T}');
    expect(abilities[0]?.effect).toBe('Add {G}.');
    expect(abilities[0]?.isManaAbility).toBe(true);
  });

  it('keeps Myriad Landscape abilities aligned with server scoped ability indexes', () => {
    const card: KnownCardRef = {
      id: 'myriad-card-1',
      name: 'Myriad Landscape',
      type_line: 'Land',
      oracle_text: '{T}: Add {C}.\n{2}, {T}, Sacrifice Myriad Landscape: Search your library for up to two basic land cards that share a land type, put them onto the battlefield tapped, then shuffle.',
    };

    const abilities = parseActivatedAbilities(card);

    expect(abilities).toHaveLength(2);
    expect(abilities[0]?.id).toBe('myriad-card-1-ability-0');
    expect(abilities[0]?.cost).toBe('{T}');
    expect(abilities[0]?.isManaAbility).toBe(true);
    expect(abilities[0]?.isFetchAbility).toBe(false);
    expect(abilities[1]?.id).toBe('myriad-card-1-ability-1');
    expect(abilities[1]?.cost).toBe('{2}, {T}, Sacrifice Myriad Landscape');
    expect(abilities[1]?.isManaAbility).toBe(false);
    expect(abilities[1]?.isFetchAbility).toBe(true);
  });

  it('parses Evendo threshold mana ability alongside Station', () => {
    const card: KnownCardRef = {
      id: 'evendo-card-1',
      name: 'Evendo, Waking Haven',
      type_line: 'Land',
      oracle_text: 'Evendo, Waking Haven enters tapped.\n{T}: Add {G}.\nStation\n12+ | {G}, {T}: Add {G} for each creature you control.',
    };

    const abilities = parseActivatedAbilities(card);

    expect(abilities).toHaveLength(3);
    expect(abilities[0]?.id).toBe('evendo-card-1-ability-0');
    expect(abilities[0]?.isManaAbility).toBe(true);
    expect(abilities[1]?.id).toBe('evendo-card-1-ability-1');
    expect(abilities[1]?.cost).toBe('{G}, {T}');
    expect(abilities[1]?.effect).toBe('Add {G} for each creature you control.');
    expect(abilities[1]?.isManaAbility).toBe(true);
    expect(abilities[1]?.stationThreshold).toBe(12);
    expect(abilities[2]?.id).toBe('evendo-card-1-station-2');
    expect(abilities[2]?.isStationAbility).toBe(true);
  });

  it('parses pay-life activations as generic abilities with a life cost', () => {
    const card: KnownCardRef = {
      id: 'greed-card-1',
      name: 'Greed',
      type_line: 'Enchantment',
      oracle_text: 'Pay 2 life: Draw a card.',
    };

    const abilities = parseActivatedAbilities(card);

    expect(abilities).toHaveLength(1);
    expect(abilities[0]?.id).toBe('greed-card-1-ability-0');
    expect(abilities[0]?.cost).toBe('Pay 2 life');
    expect(abilities[0]?.effect).toBe('Draw a card.');
    expect(abilities[0]?.lifeCost).toBe(2);
    expect(abilities[0]?.isManaAbility).toBe(false);
  });

  it('parses discard and exile-from-hand text-only activations as generic abilities', () => {
    const discardCard: KnownCardRef = {
      id: 'looter-card-1',
      name: 'Test Looter',
      type_line: 'Artifact',
      oracle_text: 'Discard a card: Draw a card.',
    };

    const exileCard: KnownCardRef = {
      id: 'relic-card-1',
      name: 'Test Relic',
      type_line: 'Artifact',
      oracle_text: 'Exile a card from your hand: Draw a card.',
    };

    const discardAbilities = parseActivatedAbilities(discardCard);
    const exileAbilities = parseActivatedAbilities(exileCard);

    expect(discardAbilities).toHaveLength(1);
    expect(discardAbilities[0]?.id).toBe('looter-card-1-ability-0');
    expect(discardAbilities[0]?.cost).toBe('Discard a card');
    expect(discardAbilities[0]?.effect).toBe('Draw a card.');

    expect(exileAbilities).toHaveLength(1);
    expect(exileAbilities[0]?.id).toBe('relic-card-1-ability-0');
    expect(exileAbilities[0]?.cost).toBe('Exile a card from your hand');
    expect(exileAbilities[0]?.effect).toBe('Draw a card.');
  });

  it('parses mixed pay-life plus discard text-cost activations as one generic ability', () => {
    const card: KnownCardRef = {
      id: 'hybrid-cost-card-1',
      name: 'Test Engine',
      type_line: 'Artifact',
      oracle_text: 'Pay 2 life, Discard a card: Draw a card.',
    };

    const abilities = parseActivatedAbilities(card);

    expect(abilities).toHaveLength(1);
    expect(abilities[0]?.id).toBe('hybrid-cost-card-1-ability-0');
    expect(abilities[0]?.cost).toBe('Pay 2 life, Discard a card');
    expect(abilities[0]?.effect).toBe('Draw a card.');
    expect(abilities[0]?.lifeCost).toBe(2);
    expect(abilities[0]?.otherCosts).toContain('Discard a card');
    expect(abilities[0]?.isManaAbility).toBe(false);
  });

  it('parses cycling abilities with parser-emitted cycling ids', () => {
    const card: KnownCardRef = {
      id: 'cycler-card-1',
      name: 'Test Cycler',
      type_line: 'Creature - Beast',
      oracle_text: 'Cycling {2}',
    };

    const abilities = parseActivatedAbilities(card);

    expect(abilities).toHaveLength(1);
    expect(abilities[0]?.id).toBe('cycler-card-1-cycling-0');
    expect(abilities[0]?.manaCost).toBe('{2}');
    expect(abilities[0]?.effect).toBe('Discard this card, then draw a card');
  });

  it('hides cycling on the battlefield (CR 702.29a)', () => {
    const card: KnownCardRef = {
      id: 'cycler-card-1',
      name: 'Test Cycler',
      type_line: 'Creature - Beast',
      oracle_text: 'Cycling {2}',
    };
    const permanent = {
      id: 'perm-cycler',
      controller: 'p1',
      owner: 'p1',
      card,
    } as any;

    expect(parseActivatedAbilities(card, undefined, { permanent })).toHaveLength(0);
  });

  it('parses basic landcycling as a cycling-routed library search ability', () => {
    const card: KnownCardRef = {
      id: 'landcycler-card-1',
      name: 'Test Landcycler',
      type_line: 'Creature - Wurm',
      oracle_text: 'Basic landcycling {2}',
    };

    const abilities = parseActivatedAbilities(card);

    expect(abilities).toHaveLength(1);
    expect(abilities[0]?.id).toBe('landcycler-card-1-cycling-0');
    expect(abilities[0]?.label).toBe('Basic Landcycling {2}');
    expect(abilities[0]?.effect).toBe('Discard this card, then search your library for a Basic Land card');
  });

  it('parses wizardcycling as a creature-type library search ability', () => {
    const card: KnownCardRef = {
      id: 'wizardcycler-card-1',
      name: 'Test Wizardcycler',
      type_line: 'Creature - Horror',
      oracle_text: 'Wizardcycling {3}',
    };

    const abilities = parseActivatedAbilities(card);

    expect(abilities).toHaveLength(1);
    expect(abilities[0]?.id).toBe('wizardcycler-card-1-cycling-0');
    expect(abilities[0]?.label).toBe('Wizardcycling {3}');
    expect(abilities[0]?.effect).toBe('Discard this card, then search your library for a Wizard creature card');
  });

  it('parses Folio of Fancies as two activated abilities without a merged duplicate', () => {
    const card: KnownCardRef = {
      id: 'folio-card-1',
      name: 'Folio of Fancies',
      type_line: 'Artifact',
      oracle_text:
        'Players have no maximum hand size.\n' +
        '{X}{X}, {T}: Each player draws X cards.\n' +
        '{2}{U}, {T}: Each opponent mills cards equal to the number of cards in their hand.',
    };

    const abilities = parseActivatedAbilities(card);

    expect(abilities).toHaveLength(2);
    expect(abilities[0]?.id).toBe('folio-card-1-ability-0');
    expect(abilities[0]?.hasXCost).toBe(true);
    expect(abilities[0]?.xCount).toBe(2);
    expect(abilities[0]?.effect).toBe('Each player draws X cards.');
    expect(abilities[1]?.id).toBe('folio-card-1-ability-1');
    expect(abilities[1]?.isMillAbility).toBe(true);
    expect(abilities[1]?.millTargetType).toBe('opponent');
    expect(abilities[1]?.effect).toBe(
      'Each opponent mills cards equal to the number of cards in their hand.',
    );
  });

  it('parses Breeding Pool parenthetical mana like Botanical Sanctum (single choice ability)', () => {
    const breedingPool: KnownCardRef = {
      id: 'breeding-pool-1',
      name: 'Breeding Pool',
      type_line: 'Land — Forest Island',
      oracle_text:
        "({T}: Add {G} or {U}.)\nAs Breeding Pool enters, you may pay 2 life. If you don't, it enters tapped.",
    };
    const sanctum: KnownCardRef = {
      id: 'botanical-sanctum-1',
      name: 'Botanical Sanctum',
      type_line: 'Land',
      oracle_text:
        '{T}: Add {G} or {U}.\nBotanical Sanctum enters tapped unless you control two or fewer other lands.',
    };

    const poolAbilities = parseActivatedAbilities(breedingPool).filter((a) => a.isManaAbility);
    const sanctumAbilities = parseActivatedAbilities(sanctum).filter((a) => a.isManaAbility);

    expect(poolAbilities).toHaveLength(1);
    expect(sanctumAbilities).toHaveLength(1);
    expect(poolAbilities[0]?.effect).toMatch(/\{G\}.*or.*\{U\}|\{U\}.*or.*\{G\}/i);
    expect(sanctumAbilities[0]?.effect).toMatch(/\{G\}.*or.*\{U\}|\{U\}.*or.*\{G\}/i);
    expect(poolAbilities.some((a) => /-mana-[gu]-\d+$/i.test(a.id))).toBe(false);
  });

  it('keeps ordinary braced battlefield activations on generic -ability- ids', () => {
    const cards: KnownCardRef[] = [
      {
        id: 'draw-card-1',
        name: 'Draw Device',
        type_line: 'Artifact',
        oracle_text: '{2}, {T}: Draw a card.',
      },
      {
        id: 'damage-card-1',
        name: 'Damage Device',
        type_line: 'Artifact',
        oracle_text: '{2}, {T}: Deal 1 damage to any target.',
      },
      {
        id: 'search-card-1',
        name: 'Search Device',
        type_line: 'Artifact',
        oracle_text: '{2}, {T}: Search your library for a basic land card, reveal it, put it into your hand, then shuffle.',
      },
      {
        id: 'counter-card-1',
        name: 'Counter Device',
        type_line: 'Artifact',
        oracle_text: '{2}, {T}: Put a +1/+1 counter on target creature.',
      },
    ];

    for (const card of cards) {
      const abilities = parseActivatedAbilities(card);
      expect(abilities).toHaveLength(1);
      expect(abilities[0]?.id).toBe(`${card.id}-ability-0`);
    }
  });

  it('parses Equip Wizard / Equip {cost} and compound type Equip modes', () => {
    const staff: KnownCardRef = {
      id: 'staff-1',
      name: "Wizard's Staff",
      type_line: 'Artifact — Equipment',
      oracle_text:
        'Equipped creature has prowess.\nIf a triggered ability of equipped creature triggers, that ability triggers an additional time.\nEquip Wizard {1}\nEquip {3}',
    };
    const staffAbilities = parseActivatedAbilities(staff);
    const equips = staffAbilities.filter((a) => /-equip-\d+$/i.test(a.id));
    expect(equips.map((a) => ({ label: a.label, cost: a.manaCost, target: a.targetDescription }))).toEqual([
      {
        label: 'Equip Wizard {1}',
        cost: '{1}',
        target: 'wizard creature you control',
      },
      {
        label: 'Equip {3}',
        cost: '{3}',
        target: 'creature you control',
      },
    ]);

    const robe: KnownCardRef = {
      id: 'robe-1',
      name: 'Robe of the Archmagi',
      type_line: 'Artifact — Equipment',
      oracle_text: 'Equipped creature has ward {4}.\nEquip Shaman, Warlock, or Wizard {2}\nEquip {4}',
    };
    const robeEquips = parseActivatedAbilities(robe).filter((a) => /-equip-\d+$/i.test(a.id));
    expect(robeEquips[0]?.label).toBe('Equip Shaman, Warlock, or Wizard {2}');
    expect(robeEquips[0]?.targetDescription).toMatch(/shaman.*warlock.*wizard/i);
  });

  it('surfaces quoted activated grants from attached Equipment on the host', () => {
    const host = {
      id: 'host1',
      controller: 'p1',
      card: {
        id: 'host-card',
        name: 'Grizzly Bears',
        type_line: 'Creature — Bear',
        oracle_text: '',
      } as KnownCardRef,
    };
    const longbow = {
      id: 'bow1',
      controller: 'p1',
      attachedTo: 'host1',
      card: {
        id: 'bow-card',
        name: 'Viridian Longbow',
        type_line: 'Artifact — Equipment',
        oracle_text: 'Equipped creature has "{T}: This creature deals 1 damage to any target."\nEquip {3}',
      } as KnownCardRef,
    };

    const abilities = parseActivatedAbilities(host.card, undefined, {
      permanent: host as any,
      battlefield: [host, longbow] as any,
    });
    const granted = abilities.find((a) => /-granted-\d+$/i.test(a.id));
    expect(granted).toEqual(expect.objectContaining({
      id: 'host-card-granted-0',
      cost: '{T}',
      effect: 'This creature deals 1 damage to any target',
      requiresTap: true,
      requiresTarget: true,
    }));
  });
});

describe('any-player activated abilities', () => {
  it('stamps Xantcha {3} as anyPlayerMayActivate', () => {
    const card: KnownCardRef = {
      id: 'xantcha-card',
      name: 'Xantcha, Sleeper Agent',
      type_line: 'Legendary Creature — Phyrexian Minion',
      oracle_text:
        "Xantcha enters under the control of an opponent of your choice.\n" +
        "Xantcha attacks each combat if able and can't attack its owner or planeswalkers its owner controls.\n" +
        "{3}: Xantcha's controller loses 2 life and you draw a card. Any player may activate this ability.",
    };

    const abilities = parseActivatedAbilities(card);
    const payThree = abilities.find((ability) => ability.manaCost === '{3}' || ability.cost === '{3}');
    expect(payThree).toBeTruthy();
    expect(payThree?.anyPlayerMayActivate).toBe(true);
    expect(payThree?.effect).toMatch(/controller loses 2 life/i);
  });

  it('stamps Xantcha {3} even when the parsed effect dropped the reminder sentence', () => {
    const card: KnownCardRef = {
      id: 'xantcha-card',
      name: 'Xantcha, Sleeper Agent',
      type_line: 'Legendary Creature — Phyrexian Minion',
      oracle_text:
        "Xantcha enters under the control of an opponent of your choice.\n" +
        "Xantcha attacks each combat if able and can't attack its owner or planeswalkers its owner controls.\n" +
        "{3}: Xantcha's controller loses 2 life and you draw a card. Any player may activate this ability.",
    };

    const abilities = stampAnyPlayerMayActivate(
      [{
        id: 'xantcha-card-ability-0',
        label: '{3}: ...',
        description: "Xantcha's controller loses 2 life and you draw a card.",
        cost: '{3}',
        effect: "Xantcha's controller loses 2 life and you draw a card.",
        requiresTap: false,
        requiresUntap: false,
        requiresSacrifice: false,
        manaCost: '{3}',
        isManaAbility: false,
        isLoyaltyAbility: false,
        isFetchAbility: false,
      }],
      card.oracle_text,
    );
    expect(abilities[0]?.anyPlayerMayActivate).toBe(true);
  });

  it('marks Remove X +1/+1 counters activation costs as having X so the picker opens', () => {
    const cruel: KnownCardRef = {
      id: 'cruel-sadist-1',
      name: 'Cruel Sadist',
      type_line: 'Creature — Human Assassin',
      oracle_text:
        '{B}, {T}, Pay 1 life: Put a +1/+1 counter on Cruel Sadist.\n{2}{B}, {T}, Remove X +1/+1 counters from Cruel Sadist: It deals X damage to target creature.',
    };
    const auntie: KnownCardRef = {
      id: 'auntie-blyte-1',
      name: 'Auntie Blyte, Bad Influence',
      type_line: 'Legendary Creature — Devil Advisor',
      oracle_text:
        'Whenever you are dealt damage, put that many +1/+1 counters on Auntie Blyte.\n{1}{R}, {T}, Remove X +1/+1 counters from Auntie Blyte: It deals X damage to any target.',
    };

    const cruelAbilities = parseActivatedAbilities(cruel);
    const cruelRemove = cruelAbilities.find((ability) => /remove\s+x/i.test(ability.cost));
    expect(cruelRemove).toBeTruthy();
    expect(cruelRemove?.hasXCost).toBe(true);
    expect(cruelRemove?.xCount).toBe(1);
    expect(cruelAbilities.find((ability) => /pay 1 life/i.test(ability.cost))?.hasXCost).toBeFalsy();

    const auntieAbilities = parseActivatedAbilities(auntie);
    const auntieRemove = auntieAbilities.find((ability) => /remove\s+x/i.test(ability.cost));
    expect(auntieRemove).toBeTruthy();
    expect(auntieRemove?.hasXCost).toBe(true);
    expect(auntieRemove?.xCount).toBe(1);
  });

  it('does not treat a fixed Remove-N counters cost as an X cost', () => {
    const card: KnownCardRef = {
      id: 'pentad-1',
      name: 'Pentad Prism',
      type_line: 'Artifact',
      oracle_text: 'Sunburst\nRemove two charge counters from Pentad Prism: Add one mana of any color.',
    };
    const abilities = parseActivatedAbilities(card);
    const remove = abilities.find((ability) => /remove two charge/i.test(ability.cost));
    expect(remove).toBeTruthy();
    expect(remove?.hasXCost).toBeFalsy();
  });
});

describe('removeXCountersCost', () => {
  it('parses the kind and prompt and counts matching counters, including aliases', () => {
    expect(parseRemoveXCountersCost('{2}{B}, {T}, Remove X +1/+1 counters from Cruel Sadist')).toEqual({
      kind: '+1/+1',
      promptText: 'Remove X +1/+1 counters',
    });
    expect(parseRemoveXCountersCost('Remove two charge counters from Pentad Prism')).toBeNull();
    expect(countMatchingCountersOnPermanent({ '+1/+1': 3 }, '+1/+1')).toBe(3);
    expect(countMatchingCountersOnPermanent({ p1p1: 4 }, '+1/+1')).toBe(4);
    expect(countMatchingCountersOnPermanent({ charge: 2 }, 'charge')).toBe(2);
    expect(countMatchingCountersOnPermanent({}, '+1/+1')).toBe(0);
    expect(removeXCountersPickerProps('Remove X +1/+1 counters from Cruel Sadist', { '+1/+1': 3 })).toEqual({
      maxValue: 3,
      titleText: 'Remove X +1/+1 counters',
    });
  });
});
