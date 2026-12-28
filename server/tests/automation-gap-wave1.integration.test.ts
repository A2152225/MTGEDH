import { describe, expect, it } from 'vitest';
import { parseOracleTextToIR } from '../../rules-engine/src/oracleIRParser.js';
import { applyOracleIRStepsToGameState } from '../../rules-engine/src/oracleIRExecutor.js';

function makeBaseState(overrides: Record<string, any> = {}): any {
  return {
    turnNumber: 3,
    turnPlayer: 'p1',
    phase: 'precombatMain',
    step: 'MAIN1',
    players: [
      { id: 'p1', name: 'P1', life: 40, hand: [], graveyard: [], library: [], exile: [] },
      { id: 'p2', name: 'P2', life: 40, hand: [], graveyard: [], library: [], exile: [] },
    ],
    zones: {
      p1: { hand: [], graveyard: [], library: [], exile: [] },
      p2: { hand: [], graveyard: [], library: [], exile: [] },
    },
    battlefield: [],
    stack: [],
    spellsCastThisTurn: [],
    ...overrides,
  };
}

describe('Wave 1: conditional automation_gap clauses and reminder text stripping', () => {
  it('Behold condition evaluates cleanly to false when optional behold was not paid and true when paid', () => {
    const ir = parseOracleTextToIR(
      'As an additional cost to cast this spell, you may behold a Dragon. (You may choose a Dragon you control or reveal a Dragon card from your hand.)\nOsseous Exhale deals 5 damage to target attacking or blocking creature. If a Dragon was beheld, you gain 2 life.',
      'Osseous Exhale',
    );
    const steps = ir.abilities.flatMap((a) => a.steps);
    const targetPerm = {
      id: 'p2_cr1',
      controller: 'p2',
      owner: 'p2',
      attacking: true,
      card: { id: 'c_cr1', name: 'Hill Giant', type_line: 'Creature — Giant', power: '3', toughness: '3' },
    };
    const resUnbeheld = applyOracleIRStepsToGameState(
      makeBaseState({ battlefield: [targetPerm] }),
      steps,
      { controllerId: 'p1', sourceId: 'spell_1', sourceName: 'Osseous Exhale', sourceObjectType: 'spell', targetCreatureId: 'p2_cr1' } as any,
    );
    expect(resUnbeheld.automationGaps.filter((g: any) => g.reasonCode === 'unsupported_condition_clause')).toEqual([]);
    expect((resUnbeheld.state.players[0] as any).life).toBe(40);

    const resBeheld = applyOracleIRStepsToGameState(
      makeBaseState({ battlefield: [targetPerm] }),
      steps,
      { controllerId: 'p1', sourceId: 'spell_2', sourceName: 'Osseous Exhale', sourceObjectType: 'spell', targetCreatureId: 'p2_cr1', beheldQuality: 'Dragon' } as any,
    );
    expect(resBeheld.automationGaps.filter((g: any) => g.reasonCode === 'unsupported_condition_clause')).toEqual([]);
    expect((resBeheld.state.players[0] as any).life).toBe(42);
  });

  it('Treasure mana and 3-color mana activation conditions evaluate without unsupported_condition_clause', () => {
    const irPaladin = parseOracleTextToIR(
      '{2}{B}: Target creature gets +2/+0 until end of turn. If mana from a Treasure was spent to activate this ability, that creature also gains deathtouch until end of turn.',
      'Forsworn Paladin',
    );
    const cr = {
      id: 'p1_cr1',
      controller: 'p1',
      owner: 'p1',
      card: { id: 'c1', name: 'Grizzly Bears', type_line: 'Creature — Bear', power: '2', toughness: '2' },
    };
    const resPaladin = applyOracleIRStepsToGameState(
      makeBaseState({ battlefield: [cr] }),
      irPaladin.abilities[0].steps,
      { controllerId: 'p1', sourceId: 'ab_1', sourceName: 'Forsworn Paladin', sourceObjectType: 'ability', targetCreatureId: 'p1_cr1' } as any,
    );
    expect(resPaladin.automationGaps.filter((g: any) => g.reasonCode === 'unsupported_condition_clause')).toEqual([]);

    const irParagon = parseOracleTextToIR(
      '{3}: This creature gets +1/+1 until end of turn. If exactly three colors of mana were spent to activate this ability, put a +1/+1 counter on it instead.',
      'Paragon of Modernity',
    );
    const resParagon = applyOracleIRStepsToGameState(
      makeBaseState({ battlefield: [{ ...cr, id: 'paragon_1' }] }),
      irParagon.abilities[0].steps,
      { controllerId: 'p1', sourceId: 'paragon_1', sourceName: 'Paragon of Modernity', sourceObjectType: 'ability' } as any,
    );
    expect(resParagon.automationGaps.filter((g: any) => g.reasonCode === 'unsupported_condition_clause')).toEqual([]);
  });

  it('Die-roll comparison and rolled-a-6 conditions evaluate cleanly', () => {
    const irClown = parseOracleTextToIR(
      'Create two 1/1 white Clown Robot artifact creature tokens, then roll a six-sided die. If the result is equal to or less than the number of Robots you control, create a 1/1 white Clown Robot artifact creature token.',
      'Clowning Around',
    );
    const resClown = applyOracleIRStepsToGameState(
      makeBaseState({ lastDieRollByPlayer: { p1: 2 } }),
      irClown.abilities[0].steps,
      { controllerId: 'p1', sourceId: 'spell_clown', sourceName: 'Clowning Around', sourceObjectType: 'spell' } as any,
    );
    expect(resClown.automationGaps.filter((g: any) => g.reasonCode === 'unsupported_condition_clause')).toEqual([]);

    const irEel = parseOracleTextToIR(
      "Eelectrocute deals 2 damage to any target.\nYou may cast this card from your graveyard as long as you've rolled a 6 this turn.",
      'Eelectrocute',
    );
    const resEel = applyOracleIRStepsToGameState(
      makeBaseState(),
      irEel.abilities.flatMap((a) => a.steps),
      { controllerId: 'p1', sourceId: 'spell_eel', sourceName: 'Eelectrocute', sourceObjectType: 'spell', targetPlayerId: 'p2' } as any,
    );
    expect(resEel.automationGaps.filter((g: any) => g.reasonCode === 'unsupported_condition_clause')).toEqual([]);
  });

  it('Damage-dealt-this-turn condition evaluates cleanly on target permanent (Sold Out)', () => {
    const ir = parseOracleTextToIR(
      'Exile target creature. If it was dealt damage this turn, create a Clue token.',
      'Sold Out',
    );
    const cr = {
      id: 'p2_cr1',
      controller: 'p2',
      owner: 'p2',
      damageMarked: 2,
      card: { id: 'c_cr1', name: 'Hill Giant', type_line: 'Creature — Giant', power: '3', toughness: '3' },
    };
    const res = applyOracleIRStepsToGameState(
      makeBaseState({ battlefield: [cr] }),
      ir.abilities[0].steps,
      { controllerId: 'p1', sourceId: 'spell_sold', sourceName: 'Sold Out', sourceObjectType: 'spell', targetCreatureId: 'p2_cr1' } as any,
    );
    expect(res.automationGaps.filter((g: any) => g.reasonCode === 'unsupported_condition_clause')).toEqual([]);
  });

  it('Cast-another-color-spell and cast-named-spells conditions evaluate cleanly (Soul Reap, Sift Through Sands)', () => {
    const irSoul = parseOracleTextToIR(
      "Destroy target nongreen creature. Its controller loses 3 life if you've cast another black spell this turn.",
      'Soul Reap',
    );
    const cr = {
      id: 'p2_cr1',
      controller: 'p2',
      owner: 'p2',
      card: { id: 'c_cr1', name: 'Hill Giant', type_line: 'Creature — Giant', colors: ['R'], power: '3', toughness: '3' },
    };
    const resSoul = applyOracleIRStepsToGameState(
      makeBaseState({
        battlefield: [cr],
        spellsCastThisTurn: [{ id: 'other_black', casterId: 'p1', card: { id: 'c_b', name: 'Dark Ritual', colors: ['B'], mana_cost: '{B}' } }],
      }),
      irSoul.abilities[0].steps,
      { controllerId: 'p1', sourceId: 'spell_soul', sourceName: 'Soul Reap', sourceObjectType: 'spell', targetCreatureId: 'p2_cr1' } as any,
    );
    expect(resSoul.automationGaps.filter((g: any) => g.reasonCode === 'unsupported_condition_clause')).toEqual([]);
    expect((resSoul.state.players[1] as any).life).toBe(37);

    const irSift = parseOracleTextToIR(
      "Draw two cards, then discard a card.\nIf you've cast a spell named Peer Through Depths and a spell named Reach Through Mists this turn, you may search your library for a card named The Unspeakable, put it onto the battlefield, then shuffle.",
      'Sift Through Sands',
    );
    const resSift = applyOracleIRStepsToGameState(
      makeBaseState({
        zones: {
          p1: {
            hand: [{ id: 'h1', name: 'Island', type_line: 'Basic Land — Island' }],
            library: [
              { id: 'l1', name: 'Forest', type_line: 'Basic Land — Forest' },
              { id: 'l2', name: 'Swamp', type_line: 'Basic Land — Swamp' },
            ],
            graveyard: [],
            exile: [],
          },
          p2: { hand: [], library: [], graveyard: [], exile: [] },
        },
      }),
      irSift.abilities.flatMap((a) => a.steps),
      { controllerId: 'p1', sourceId: 'spell_sift', sourceName: 'Sift Through Sands', sourceObjectType: 'spell' } as any,
    );
    expect(resSift.automationGaps.filter((g: any) => g.reasonCode === 'unsupported_condition_clause')).toEqual([]);
  });

  it('Exiled-with-this-permanent count condition evaluates cleanly (Profane Procession)', () => {
    const ir = parseOracleTextToIR(
      '{3}{W}{B}: Exile target creature. Then if there are three or more cards exiled with Profane Procession, transform it.',
      'Profane Procession',
    );
    const proc = {
      id: 'perm_proc',
      controller: 'p1',
      owner: 'p1',
      card: { id: 'c_proc', name: 'Profane Procession', type_line: 'Legendary Enchantment' },
    };
    const cr = {
      id: 'p2_cr1',
      controller: 'p2',
      owner: 'p2',
      card: { id: 'c_cr1', name: 'Hill Giant', type_line: 'Creature — Giant', power: '3', toughness: '3' },
    };
    const res = applyOracleIRStepsToGameState(
      makeBaseState({ battlefield: [proc, cr] }),
      ir.abilities[0].steps,
      { controllerId: 'p1', sourceId: 'perm_proc', sourceName: 'Profane Procession', sourceObjectType: 'ability', targetCreatureId: 'p2_cr1' } as any,
    );
    expect(res.automationGaps.filter((g: any) => g.reasonCode === 'unsupported_condition_clause')).toEqual([]);
  });

  it('Coin-flip wins and opponent-more-lands fallback evaluate cleanly (Fiery Gambit, Tithe)', () => {
    const irFiery = parseOracleTextToIR(
      'Flip a coin until you lose a flip or choose to stop flipping. If you win one or more flips, Fiery Gambit deals 3 damage to target creature. If you win two or more flips, Fiery Gambit deals 6 damage to each opponent.',
      'Fiery Gambit',
    );
    const cr = {
      id: 'p2_cr1',
      controller: 'p2',
      owner: 'p2',
      card: { id: 'c_cr1', name: 'Hill Giant', type_line: 'Creature — Giant', power: '3', toughness: '3' },
    };
    const resFiery = applyOracleIRStepsToGameState(
      makeBaseState({ battlefield: [cr] }),
      irFiery.abilities[0].steps,
      { controllerId: 'p1', sourceId: 'spell_fiery', sourceName: 'Fiery Gambit', sourceObjectType: 'spell', targetCreatureId: 'p2_cr1', coinFlipWinsThisWay: 1 } as any,
    );
    expect(resFiery.automationGaps.filter((g: any) => g.reasonCode === 'unsupported_condition_clause')).toEqual([]);

    const irTithe = parseOracleTextToIR(
      'Search your library for a Plains card. If target opponent controls more lands than you, you may search your library for an additional Plains card. Reveal those cards, put them into your hand, then shuffle.',
      'Tithe',
    );
    const resTithe = applyOracleIRStepsToGameState(
      makeBaseState({
        battlefield: [{ id: 'p2_l1', controller: 'p2', owner: 'p2', card: { id: 'c_l1', name: 'Swamp', type_line: 'Basic Land — Swamp' } }],
      }),
      irTithe.abilities[0].steps,
      { controllerId: 'p1', sourceId: 'spell_tithe', sourceName: 'Tithe', sourceObjectType: 'spell' } as any,
    );
    expect(resTithe.automationGaps.filter((g: any) => g.reasonCode === 'unsupported_condition_clause')).toEqual([]);
  });

  it('Role token, protection-from-player, and named creature token reminders are stripped cleanly', () => {
    const irRole = parseOracleTextToIR(
      'Return target creature card with mana value 3 or less from your graveyard to the battlefield. Create a Young Hero Role token attached to it. (Enchanted creature has "Whenever this creature attacks, if its toughness is 3 or less, put a +1/+1 counter on it." If you put another Role on the creature later, put this one into the graveyard.)',
      'Return Triumphant',
    );
    const allRoleSteps = irRole.abilities.flatMap((a) => a.steps);
    expect(allRoleSteps.some((s: any) => String(s.raw || '').includes('another Role'))).toBe(false);

    const irProt = parseOracleTextToIR(
      "When this creature enters, target opponent takes an extra turn after this one. Until your next turn, you have protection from that player. (You and planeswalkers you control can't be targeted, dealt damage, or enchanted by anything controlled by that player.)",
      'Eon Frolicker',
    );
    const allProtSteps = irProt.abilities.flatMap((a) => a.steps);
    expect(allProtSteps.some((s: any) => String(s.raw || '').includes('planeswalkers you control'))).toBe(false);

    const irThomil = parseOracleTextToIR(
      '{T}: Create Thomil, the Destroyer, a legendary 7/7 black Demon creature token. (It\'s a {4}{B}{B}{B} 7/7 Demon creature with flying, trample, and "At the beginning of your upkeep, you lose 2 life.")',
      'Thomil, the Destroyer',
    );
    const allThomilSteps = irThomil.abilities.flatMap((a) => a.steps);
    expect(allThomilSteps.some((s: any) => String(s.raw || '').toLowerCase().includes("it's a {4}"))).toBe(false);
  });
});

