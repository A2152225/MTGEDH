import { describe, expect, it } from 'vitest';
import type { GameState, PlayerID } from '../../shared/src';
import { parseOracleTextToIR } from '../src/oracleIRParser';
import { applyOracleIRStepsToGameState } from '../src/oracleIRExecutor';

const LIVE = {
  akoum: {
    name: 'Akoum Hellkite',
    oracle: "Flying\nLandfall — Whenever a land you control enters, this creature deals 1 damage to any target. If that land is a Mountain, this creature deals 2 damage instead.",
  },
  liliana: {
    name: "Liliana's Defeat",
    oracle: "Destroy target black creature or black planeswalker. If that permanent was a Liliana planeswalker, her controller loses 3 life.",
  },
  sanity: {
    name: 'Sanity Grinding',
    oracle: 'Chroma — Reveal the top ten cards of your library. For each blue mana symbol in the mana costs of the revealed cards, target opponent mills a card. Then put the cards you revealed this way on the bottom of your library in any order.',
  },
  burning: {
    name: 'Burning Hands',
    oracle: 'Burning Hands deals 2 damage to target creature or planeswalker. If that permanent is green, Burning Hands deals 6 damage instead.',
  },
  expand: {
    name: 'Expand the Sphere',
    oracle: 'Look at the top six cards of your library. Put up to two land cards from among them onto the battlefield tapped and the rest on the bottom of your library in a random order. If you put fewer than two lands onto the battlefield this way, proliferate a number of times equal to the difference. (Choose any number of permanents and/or players, then give each another counter of each kind already there.)',
  },
  golgothian: {
    name: 'Golgothian Sylex',
    oracle: '{1}, {T}: Each nontoken permanent with a name originally printed in the Antiquities expansion is sacrificed by its controller.',
  },
  tainted: {
    name: 'Tainted Specter',
    oracle: 'Flying\n{1}{B}{B}, {T}: Target player discards a card unless they put a card from their hand on top of their library. If that player discards a card this way, this creature deals 1 damage to each creature and each player. Activate only as a sorcery.',
  },
  cenn: {
    name: "Cenn's Tactician",
    oracle: '{W}, {T}: Put a +1/+1 counter on target Soldier creature.\nEach creature you control with a +1/+1 counter on it can block an additional creature each combat.',
  },
  animate: {
    name: 'Animate Dead',
    oracle: 'Enchant creature card in a graveyard\nWhen this Aura enters, if it\'s on the battlefield, it loses "enchant creature card in a graveyard" and gains "enchant creature put onto the battlefield with this Aura." Return enchanted creature card to the battlefield under your control and attach this Aura to it. When this Aura leaves the battlefield, that creature\'s controller sacrifices it.\nEnchanted creature gets -1/-0.',
  },
  caradhras: {
    name: 'Travel Through Caradhras',
    oracle: "Council's dilemma — Starting with you, each player votes for Redhorn Pass or Mines of Moria. For each Redhorn Pass vote, search your library for a basic land card and put it onto the battlefield tapped. If you search your library this way, shuffle. For each Mines of Moria vote, return a card from your graveyard to your hand.\nExile Travel Through Caradhras.",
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

describe('after later next residual rewrites', () => {
  it('rewrites leftover live dumps off residual grants', () => {
    for (const card of Object.values(LIVE)) {
      const leftovers = residualOrUnknown(stepsOf(card.name, card.oracle)).filter((step) => {
        const raw = String(step.raw || '');
        return !/cascade|cycling \{2\}|chroma — reveal|council's dilemma|enchant creature card in a graveyard$/i.test(raw);
      });
      expect(leftovers, card.name).toEqual([]);
    }
  });

  it('deals Akoum Hellkite extra landfall damage when the land is a Mountain', () => {
    const steps = stepsOf(LIVE.akoum.name, LIVE.akoum.oracle).filter((step) => step.kind === 'deal_damage');
    expect(steps.length).toBeGreaterThanOrEqual(2);
    const state = {
      players: [{ id: 'p1', life: 40 }, { id: 'p2', life: 40 }],
      life: { p1: 40, p2: 40 },
      battlefield: [{ id: 'k1', controller: 'p1', card: { name: 'Akoum Hellkite', type_line: 'Creature — Dragon' } }],
    } as unknown as GameState;
    const result = applyOracleIRStepsToGameState(state, steps, {
      controllerId: 'p1' as PlayerID,
      sourceId: 'k1',
      sourceName: LIVE.akoum.name,
      targetPlayerId: 'p2',
      selectorContext: { targetPlayerId: 'p2' },
      lastMovedCards: [{ id: 'm1', name: 'Mountain', type_line: 'Basic Land — Mountain' }],
    } as any);
    expect(Number((result.state as any).life?.p2 ?? 40)).toBe(38);
  });

  it("makes Liliana's Defeat lose 3 life when the destroyed permanent was Liliana", () => {
    const steps = stepsOf(LIVE.liliana.name, LIVE.liliana.oracle).filter((step) => step.kind === 'conditional');
    expect(steps.some((step) => step.kind === 'conditional')).toBe(true);
    const state = {
      players: [{ id: 'p1', life: 40 }, { id: 'p2', life: 40 }],
      life: { p1: 40, p2: 40 },
      battlefield: [],
    } as unknown as GameState;
    const result = applyOracleIRStepsToGameState(state, steps, {
      controllerId: 'p1' as PlayerID,
      sourceName: LIVE.liliana.name,
      targetPlayerId: 'p2',
      lastMovedCards: [{ id: 'l1', name: 'Liliana of the Veil', type_line: 'Legendary Planeswalker — Liliana' }],
    } as any);
    expect(Number((result.state as any).life?.p2 ?? 40)).toBe(37);
  });

  it('mills for each blue mana symbol on Sanity Grinding', () => {
    const steps = stepsOf(LIVE.sanity.name, LIVE.sanity.oracle).filter((step) => step.kind === 'mill');
    expect(steps).toHaveLength(1);
    const state = {
      players: [
        { id: 'p1', library: [], graveyard: [] },
        {
          id: 'p2',
          library: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }, { id: 'c', name: 'C' }],
          graveyard: [],
        },
      ],
      battlefield: [],
    } as unknown as GameState;
    const result = applyOracleIRStepsToGameState(state, steps, {
      controllerId: 'p1' as PlayerID,
      sourceName: LIVE.sanity.name,
      targetPlayerId: 'p2',
      selectorContext: { targetPlayerId: 'p2', targetOpponentId: 'p2' },
      lastRevealedCards: [
        { id: 'u1', name: 'Counterspell', mana_cost: '{U}{U}' },
        { id: 'r1', name: 'Shock', mana_cost: '{R}' },
      ],
    } as any);
    const gy = ((result.state.players || [])[1] as any).graveyard || [];
    expect(gy).toHaveLength(2);
  });

  it('sacrifices Antiquities permanents for Golgothian Sylex', () => {
    const steps = stepsOf(LIVE.golgothian.name, LIVE.golgothian.oracle).filter((step) => step.kind === 'sacrifice');
    expect(steps).toHaveLength(1);
    const state = {
      players: [{ id: 'p1' }, { id: 'p2' }],
      battlefield: [
        { id: 'a1', controller: 'p2', card: { id: 'a1', name: 'Ornithopter', set: 'atq', type_line: 'Artifact Creature — Thopter' } },
        { id: 'b1', controller: 'p2', card: { id: 'b1', name: 'Bear', set: 'lea', type_line: 'Creature — Bear' } },
      ],
    } as unknown as GameState;
    const result = applyOracleIRStepsToGameState(state, steps, {
      controllerId: 'p1' as PlayerID,
      sourceName: LIVE.golgothian.name,
    } as any);
    const names = ((result.state.battlefield || []) as any[]).map((perm) => String(perm?.card?.name || ''));
    expect(names).toEqual(['Bear']);
  });
});
