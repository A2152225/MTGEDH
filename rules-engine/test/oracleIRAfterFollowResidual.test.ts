import { describe, expect, it } from 'vitest';
import type { GameState, PlayerID } from '../../shared/src';
import { parseOracleTextToIR } from '../src/oracleIRParser';
import { applyOracleIRStepsToGameState } from '../src/oracleIRExecutor';

const LIVE = {
  stealing: {
    name: "You've Been Caught Stealing",
    oracle: 'Choose one —\n• Threaten the Merchant — Each creature blocks this turn if able.\n• Bribe the Guards — You create a Treasure token for each opponent who was dealt damage this turn. (It\'s an artifact with "{T}, Sacrifice this token: Add one mana of any color.")',
  },
  rampage: {
    name: 'Predatory Rampage',
    oracle: 'Creatures you control get +3/+3 until end of turn. Each creature your opponents control blocks this turn if able.',
  },
  plans: {
    name: 'Change of Plans',
    oracle: 'Each of X target creatures you control connive. You may have any number of them phase out. (To have a creature connive, draw a card, then discard a card. If you discarded a nonland card, put a +1/+1 counter on that creature. Treat phased-out permanents and anything attached to them as though they don\'t exist until their controller\'s next turn.)',
  },
  gambit: {
    name: "Alchemist's Gambit",
    oracle: "Cleave {4}{U}{U}{R} (You may cast this spell for its cleave cost. If you do, remove the words in square brackets.)\nTake an extra turn after this one. During that turn, damage can't be prevented. [At the beginning of that turn's end step, you lose the game.]\nExile Alchemist's Gambit.",
  },
  isshin: {
    name: 'Isshin, Two Heavens as One',
    oracle: 'If a creature attacking causes a triggered ability of a permanent you control to trigger, that ability triggers an additional time.',
  },
  doran: {
    name: 'Doran, the Siege Tower',
    oracle: 'Each creature assigns combat damage equal to its toughness rather than its power.',
  },
  altisaur: {
    name: 'Temple Altisaur',
    oracle: 'If a source would deal damage to another Dinosaur you control, prevent all but 1 of that damage.',
  },
  gnat: {
    name: 'Gnat Miser',
    oracle: "Each opponent's maximum hand size is reduced by one.",
  },
  kassandra: {
    name: 'Kassandra, Eagle Bearer',
    oracle: 'Haste\nWhen Kassandra enters, search your graveyard, hand, and library for a card named The Spear of Leonidas, put it onto the battlefield, then shuffle.\nWhenever a creature you control with a legendary Equipment attached to it deals combat damage to a player, draw a card.',
  },
  lastLight: {
    name: "Last Light of Durin's Day",
    oracle: "Whenever a Mountain you control enters, put a quest counter on this enchantment. If it has six or more quest counters on it, sacrifice it. If you do, search your hand and/or library for a Dragon card and put it onto the battlefield. If you search your library this way, shuffle.\nMountaincycling {2} ({2}, Discard this card: Search your library for a Mountain card, reveal it, put it into your hand, then shuffle.)",
  },
  bringer: {
    name: 'Bringer of the Black Dawn',
    oracle: "You may pay {W}{U}{B}{R}{G} rather than pay this spell's mana cost.\nTrample\nAt the beginning of your upkeep, you may pay 2 life. If you do, search your library for a card, then shuffle and put that card on top.",
  },
  dominion: {
    name: 'Eternal Dominion',
    oracle: "Search target opponent's library for an artifact, creature, enchantment, or land card. Put that card onto the battlefield under your control. Then that player shuffles.\nEpic (For the rest of the game, you can't cast spells. At the beginning of each of your upkeeps, copy this spell except for its epic ability. You may choose a new target for the copy.)",
  },
  exploit: {
    name: 'Knowledge Exploitation',
    oracle: "Prowl {3}{U} (You may cast this for its prowl cost if you dealt combat damage to a player this turn with a Rogue.)\nSearch target opponent's library for an instant or sorcery card. You may cast that card without paying its mana cost. Then that player shuffles.",
  },
  arachnus: {
    name: 'Arachnus Spinner',
    oracle: 'Reach\nTap an untapped Spider you control: Search your graveyard and/or library for a card named Arachnus Web and put it onto the battlefield attached to target creature. If you search your library this way, shuffle.',
  },
  uhura: {
    name: 'Lieutenant Nyota Uhura',
    oracle: 'Strange new worlds — {4}, {T}: Target opponent exiles the top X cards of their library, where X is the number of differently named lands you control. You may cast an instant or sorcery spell from among them without paying its mana cost. Then that player puts the rest on the bottom of their library in a random order.',
  },
  procrastinate: {
    name: 'Procrastinate',
    oracle: 'Tap target creature. Put twice X stun counters on it. (If a permanent with a stun counter would become untapped, remove one from it instead.)',
  },
  teferi: {
    name: 'Teferi, Who Slows the Sunset',
    oracle: "+1: Choose up to one target artifact, up to one target creature, and up to one target land. Untap the chosen permanents you control. Tap the chosen permanents you don't control. You gain 2 life.\n−2: Look at the top three cards of your library. Put one of them into your hand and the rest on the bottom of your library in any order.\n−7: You get an emblem with \"Untap all permanents you control during each opponent's untap step\" and \"You draw a card during each opponent's draw step.\"",
  },
};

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

describe('after follow residual rewrites', () => {
  it('rewrites leftover live dumps off residual grants', () => {
    for (const card of Object.values(LIVE)) {
      expect(residualDumps(card.name, card.oracle), card.name).toEqual([]);
    }
  });

  it('stamps each creature to block this turn if able', () => {
    const steps = flatten(parseOracleTextToIR(LIVE.stealing.oracle, LIVE.stealing.name).abilities.flatMap((ability) => ability.steps || []))
      .filter((step) => step.kind === 'grant_temporary_ability');
    expect(steps.some((step) => (step.effectText || []).includes('blocks this turn if able'))).toBe(true);
    const state = {
      players: [{ id: 'p1', life: 40 }, { id: 'p2', life: 40 }],
      battlefield: [
        { id: 'bear1', controller: 'p1', card: { name: 'Grizzly Bears', type_line: 'Creature — Bear' } },
        { id: 'bear2', controller: 'p2', card: { name: 'Runeclaw Bear', type_line: 'Creature — Bear' } },
      ],
    } as unknown as GameState;
    const result = applyOracleIRStepsToGameState(state, steps, {
      controllerId: 'p1' as PlayerID,
      sourceName: LIVE.stealing.name,
    } as any);
    const stamped = (result.state.battlefield || []).filter((perm: any) =>
      (perm.temporaryEffects || []).some((entry: any) =>
        /blocks this turn if able/i.test(String(entry?.description || entry || '')),
      ),
    );
    expect(stamped).toHaveLength(2);
  });

  it('puts Kassandra\'s named Equipment onto the battlefield from the graveyard', () => {
    const steps = flatten(parseOracleTextToIR(LIVE.kassandra.oracle, LIVE.kassandra.name).abilities.flatMap((ability) => ability.steps || []))
      .filter((step) => step.kind === 'search_named_card_from_zones');
    expect(steps).toHaveLength(1);
    const state = {
      players: [{
        id: 'p1',
        graveyard: [{ id: 'spear1', name: 'The Spear of Leonidas', type_line: 'Legendary Artifact — Equipment' }],
        hand: [],
        library: [],
      }],
      battlefield: [],
    } as unknown as GameState;
    const result = applyOracleIRStepsToGameState(state, steps, {
      controllerId: 'p1' as PlayerID,
      sourceName: LIVE.kassandra.name,
    } as any);
    expect((result.state.battlefield || []).some((perm: any) => String(perm?.card?.name || perm?.name) === 'The Spear of Leonidas')).toBe(true);
  });

  it('puts a Dragon from hand for Last Light of Durin\'s Day', () => {
    const steps = flatten(parseOracleTextToIR(LIVE.lastLight.oracle, LIVE.lastLight.name).abilities.flatMap((ability) => ability.steps || []))
      .filter((step) => step.kind === 'search_named_card_from_zones');
    expect(steps[0]?.cardType).toBe('Dragon');
    const state = {
      players: [{
        id: 'p1',
        hand: [{ id: 'drag1', name: 'Shivan Dragon', type_line: 'Creature — Dragon' }],
        library: [],
        graveyard: [],
      }],
      battlefield: [],
    } as unknown as GameState;
    const result = applyOracleIRStepsToGameState(state, steps, {
      controllerId: 'p1' as PlayerID,
      sourceName: LIVE.lastLight.name,
    } as any);
    expect((result.state.battlefield || []).some((perm: any) => String(perm?.card?.name || perm?.name) === 'Shivan Dragon')).toBe(true);
  });

  it('exiles a matching card from the target opponent library for Eternal Dominion', () => {
    const steps = flatten(parseOracleTextToIR(LIVE.dominion.oracle, LIVE.dominion.name).abilities.flatMap((ability) => ability.steps || []))
      .filter((step) => step.kind === 'search_library');
    expect(steps[0]?.who?.kind).toBe('target_opponent');
    const state = {
      players: [
        { id: 'p1', library: [], exile: [], hand: [], graveyard: [] },
        {
          id: 'p2',
          library: [{ id: 'bear1', name: 'Grizzly Bears', type_line: 'Creature — Bear' }],
          exile: [],
          hand: [],
          graveyard: [],
        },
      ],
      battlefield: [],
    } as unknown as GameState;
    const result = applyOracleIRStepsToGameState(state, steps, {
      controllerId: 'p1' as PlayerID,
      sourceName: LIVE.dominion.name,
      targetOpponentId: 'p2',
      interactivePlayerChoices: false,
    } as any);
    const p2 = (result.state.players || []).find((player: any) => player.id === 'p2') as any;
    expect((p2.exile || []).some((card: any) => card.id === 'bear1')).toBe(true);
  });

  it('puts twice X stun counters for Procrastinate', () => {
    const steps = flatten(parseOracleTextToIR(LIVE.procrastinate.oracle, LIVE.procrastinate.name).abilities.flatMap((ability) => ability.steps || []))
      .filter((step) => step.kind === 'add_counter');
    expect(steps).toHaveLength(1);
    const state = {
      players: [{ id: 'p1', life: 40 }, { id: 'p2', life: 40 }],
      battlefield: [{ id: 'bear1', controller: 'p2', card: { name: 'Grizzly Bears', type_line: 'Creature — Bear' } }],
    } as unknown as GameState;
    const result = applyOracleIRStepsToGameState(state, steps, {
      controllerId: 'p1' as PlayerID,
      sourceName: LIVE.procrastinate.name,
      xValue: 2,
      targetCreatureId: 'bear1',
      selectorContext: { chosenObjectIds: ['bear1'] },
    } as any);
    const bear = (result.state.battlefield || []).find((perm: any) => perm.id === 'bear1') as any;
    expect(Number(bear?.counters?.stun || 0)).toBe(4);
  });
});
