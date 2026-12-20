import { describe, expect, it } from 'vitest';
import type { GameState, PlayerID } from '../../shared/src';
import { parseOracleTextToIR } from '../src/oracleIRParser';
import { applyOracleIRStepsToGameState } from '../src/oracleIRExecutor';

const LIVE = {
  tutelage: {
    name: "Sphinx's Tutelage",
    oracle: 'Whenever you draw a card, target opponent mills two cards. If two nonland cards that share a color were milled this way, repeat this process.\n{5}{U}: Draw a card, then discard a card.',
  },
  pollen: {
    name: 'Pollen Lullaby',
    oracle: "Prevent all combat damage that would be dealt this turn. Clash with an opponent. If you win, creatures that player controls don't untap during the player's next untap step. (Each clashing player reveals the top card of their library, then puts that card on their choice of the top or bottom. A player wins if their card had a greater mana value.)",
  },
  whim: {
    name: "Pir's Whim",
    oracle: 'For each player, choose friend or foe. Each friend searches their library for a land card, puts it onto the battlefield tapped, then shuffles. Each foe sacrifices an artifact or enchantment of their choice.',
  },
  bend: {
    name: 'Bend or Break',
    oracle: 'Each player separates all nontoken lands they control into two piles. For each player, one of their piles is chosen by one of their opponents of their choice. Destroy all lands in the chosen piles. Tap all lands in the other piles.',
  },
  goblin: {
    name: 'Goblin Game',
    oracle: 'Each player hides at least one item, then all players reveal them simultaneously. Each player loses life equal to the number of items they revealed. The player who revealed the fewest items then loses half their life, rounded up. If two or more players are tied for fewest, each loses half their life, rounded up.',
  },
  hoarder: {
    name: "Hoarder's Greed",
    oracle: 'You lose 2 life and draw two cards, then clash with an opponent. If you win, repeat this process. (Each clashing player reveals the top card of their library, then puts that card on their choice of the top or bottom. A player wins if their card had a greater mana value.)',
  },
  tyrant: {
    name: 'Tyrant of Discord',
    oracle: 'When this creature enters, target opponent chooses a permanent they control at random and sacrifices it. If a nonland permanent is sacrificed this way, repeat this process.',
  },
  rally: {
    name: 'Rally the Horde',
    oracle: "Exile the top card of your library. Exile the top card of your library. Exile the top card of your library. If the last card exiled isn't a land card, repeat this process. Create a 1/1 red Warrior creature token for each nonland card exiled this way.",
  },
  midnight: {
    name: 'Midnight Crusader Shuttle',
    oracle: "Midnight Entity — Whenever this Vehicle attacks, defending player faces a villainous choice — That player sacrifices a creature of their choice, or you gain control of a creature of your choice that player controls until end of turn. If you gain control of a creature this way, tap it, and it's attacking that player.\nCrew 2",
  },
  impulsive: {
    name: 'Impulsive Maneuvers',
    oracle: 'Whenever a creature attacks, flip a coin. If you win the flip, the next time that creature would deal combat damage this turn, it deals double that damage instead. If you lose the flip, the next time that creature would deal combat damage this turn, prevent that damage.',
  },
  assimilate: {
    name: 'Assimilate the Wounded',
    oracle: "For each opponent, assimilate up to one target creature card from that player's graveyard that was put there from the battlefield this turn. (Put it onto the battlefield under your control with a +1/+1 counter. It's a Borg artifact creature and loses all other creature types.)",
  },
  belzenlok: {
    name: 'Demonlord Belzenlok',
    oracle: "Flying, trample\nWhen Demonlord Belzenlok enters, exile cards from the top of your library until you exile a nonland card, then put that card into your hand. If the card's mana value is 4 or greater, repeat this process. Demonlord Belzenlok deals 1 damage to you for each card put into your hand this way.",
  },
  scalpelexis: {
    name: 'Scalpelexis',
    oracle: "Flying (This creature can't be blocked except by creatures with flying or reach.)\nWhenever this creature deals combat damage to a player, that player exiles the top four cards of their library. If two or more of those cards have the same name, repeat this process.",
  },
  sin: {
    name: "Sin, Spira's Punishment",
    oracle: "Flying\nWhenever Sin enters or attacks, exile a permanent card from your graveyard at random, then create a tapped token that's a copy of that card. If the exiled card is a land card, repeat this process.",
  },
  multiple: {
    name: 'Multiple Choice',
    oracle: "If X is 1, scry 1, then draw a card.\nIf X is 2, you may choose a player. They return a creature they control to its owner's hand.\nIf X is 3, create a 4/4 blue and red Elemental creature token.\nIf X is 4 or more, do all of the above.",
  },
  rhystic: {
    name: 'Rhystic Circle',
    oracle: '{1}: Any player may pay {1}. If no one does, the next time a source of your choice would deal damage to you this turn, prevent that damage.',
  },
};

function stepsOf(name: string, oracle: string): any[] {
  const ir = parseOracleTextToIR(oracle, name);
  const out: any[] = [];
  const walk = (steps: readonly any[]) => {
    for (const step of steps || []) {
      out.push(step);
      if (Array.isArray(step.steps)) walk(step.steps);
      if (Array.isArray(step.elseSteps)) walk(step.elseSteps);
      if (Array.isArray(step.modes)) {
        for (const mode of step.modes) walk(mode.steps || []);
      }
    }
  };
  for (const ability of ir.abilities || []) walk(ability.steps || []);
  return out;
}

function residualOrUnknown(steps: readonly any[]): any[] {
  return steps.filter((step) => {
    if (step.kind === 'unknown') return true;
    if (step.kind !== 'grant_static_ability') return false;
    const target = String(step.target?.text || step.target?.raw || '');
    return /residual/i.test(target);
  });
}

describe('next after later residual rewrites', () => {
  it('rewrites leftover live dumps off residual grants', () => {
    for (const card of Object.values(LIVE)) {
      const leftovers = residualOrUnknown(stepsOf(card.name, card.oracle)).filter((step) => {
        const raw = String(step.raw || '');
        return !/clash with an opponent|crew 2|cast this spell only/i.test(raw);
      });
      expect(leftovers, card.name).toEqual([]);
    }
  });

  it("repeats Sphinx's Tutelage mill while milled nonlands share a color", () => {
    const ir = parseOracleTextToIR(LIVE.tutelage.oracle, LIVE.tutelage.name);
    const steps = (ir.abilities.flatMap((ability) => ability.steps || []) as any[])
      .filter((step) => step.kind === 'mill' || step.kind === 'conditional');
    const library = [
      { id: 'a', name: 'Opt', type_line: 'Instant', mana_cost: '{U}', colors: ['U'] },
      { id: 'b', name: 'Unsummon', type_line: 'Instant', mana_cost: '{U}', colors: ['U'] },
      { id: 'c', name: 'Brainstorm', type_line: 'Instant', mana_cost: '{U}', colors: ['U'] },
      { id: 'd', name: 'Ponder', type_line: 'Sorcery', mana_cost: '{U}', colors: ['U'] },
      { id: 'e', name: 'Shock', type_line: 'Instant', mana_cost: '{R}', colors: ['R'] },
      { id: 'f', name: 'Lightning Bolt', type_line: 'Instant', mana_cost: '{R}', colors: ['R'] },
    ];
    const state = {
      players: [
        { id: 'p1', library: [], graveyard: [] },
        { id: 'p2', library: [...library], graveyard: [] },
      ],
      battlefield: [],
    } as unknown as GameState;
    const result = applyOracleIRStepsToGameState(state, steps, {
      controllerId: 'p1' as PlayerID,
      sourceName: LIVE.tutelage.name,
      targetPlayerId: 'p2',
      selectorContext: { targetPlayerId: 'p2', targetOpponentId: 'p2' },
    } as any);
    const gy = ((result.state.players || [])[1] as any).graveyard || [];
    expect(gy.map((card: any) => card.name)).toEqual(['Opt', 'Unsummon', 'Brainstorm', 'Ponder', 'Shock', 'Lightning Bolt']);
  });

  it("marks Pollen Lullaby skip-untap on clash win", () => {
    const steps = stepsOf(LIVE.pollen.name, LIVE.pollen.oracle).filter((step) => step.kind === 'conditional');
    const state = {
      players: [{ id: 'p1' }, { id: 'p2' }],
      battlefield: [{ id: 'c1', controller: 'p2', tapped: false, card: { name: 'Bear', type_line: 'Creature — Bear' } }],
    } as unknown as GameState;
    const result = applyOracleIRStepsToGameState(state, steps, {
      controllerId: 'p1' as PlayerID,
      sourceName: LIVE.pollen.name,
      targetPlayerId: 'p2',
      selectorContext: { targetPlayerId: 'p2', targetOpponentId: 'p2' },
      lastClashWon: true,
    } as any);
    const bear = ((result.state.battlefield || []) as any[]).find((perm) => perm.id === 'c1');
    expect(
      Boolean(bear?.doesntUntapNextTurn)
      || Boolean((result.state as any).skipNextUntapStepByPlayer?.p2)
      || (bear?.temporaryEffects || []).some((effect: any) => /doesnt-untap-next-untap-step$/.test(String(effect?.id || ''))),
    ).toBe(true);
  });

  it("sacrifices a foe artifact for Pir's Whim", () => {
    const ir = parseOracleTextToIR(LIVE.whim.oracle, LIVE.whim.name);
    const steps = (ir.abilities.flatMap((ability) => ability.steps || []) as any[])
      .filter((step) => step.kind === 'sacrifice');
    expect(steps).toHaveLength(1);
    const state = {
      players: [{ id: 'p1' }, { id: 'p2' }],
      battlefield: [
        { id: 'a1', controller: 'p2', card: { name: 'Sol Ring', type_line: 'Artifact' } },
        { id: 'b1', controller: 'p2', card: { name: 'Bear', type_line: 'Creature — Bear' } },
      ],
    } as unknown as GameState;
    const result = applyOracleIRStepsToGameState(state, steps, {
      controllerId: 'p1' as PlayerID,
      sourceName: LIVE.whim.name,
    } as any);
    const names = ((result.state.battlefield || []) as any[]).map((perm) => String(perm?.card?.name || ''));
    expect(names).toEqual(['Bear']);
  });
});
