import { describe, expect, it } from 'vitest';
import type { GameState } from '../../shared/src';
import { parseOracleTextToIR } from '../src/oracleIRParser';
import { applyOracleIRStepsToGameState } from '../src/oracleIRExecutor';

const LIVE = {
  opulence: {
    name: 'Curse of Opulence',
    oracle: 'Enchant player\nWhenever enchanted player is attacked, create a Gold token. Each opponent attacking that player does the same. (A Gold token is an artifact with "Sacrifice this token: Add one mana of any color.")',
  },
  disturbance: {
    name: 'Curse of Disturbance',
    oracle: 'Enchant player\nWhenever enchanted player is attacked, create a 2/2 black Zombie creature token. Each opponent attacking that player does the same.',
  },
  verbosity: {
    name: 'Curse of Verbosity',
    oracle: 'Enchant player\nWhenever enchanted player is attacked, you draw a card. Each opponent attacking that player does the same.',
  },
  vitality: {
    name: 'Curse of Vitality',
    oracle: 'Enchant player\nWhenever enchanted player is attacked, you gain 2 life. Each opponent attacking that player does the same.',
  },
  intoTheNight: {
    name: 'Into the Night',
    oracle: 'It becomes night. Discard any number of cards, then draw that many cards plus one.',
  },
  unnaturalMoonrise: {
    name: 'Unnatural Moonrise',
    oracle: 'It becomes night. Until end of turn, target creature gets +1/+0 and gains trample and "Whenever this creature deals combat damage to a player, draw a card."\nFlashback {2}{R}{G} (You may cast this card from your graveyard for its flashback cost. Then exile it.)',
  },
  tovolar: {
    name: 'Tovolar, Dire Overlord',
    oracle: 'Whenever a Wolf or Werewolf you control deals combat damage to a player, draw a card.\nAt the beginning of your upkeep, if you control three or more Wolves and/or Werewolves, it becomes night. Then transform any number of Human Werewolves you control.\nDaybound',
  },
  celestus: {
    name: 'The Celestus',
    oracle: "If it's neither day nor night, it becomes day as The Celestus enters.\n{T}: Add one mana of any color.\n{3}, {T}: If it's night, it becomes day. Otherwise, it becomes night. Activate only as a sorcery.\nWhenever day becomes night or night becomes day, you gain 1 life. You may draw a card. If you do, discard a card.",
  },
} as const;

function flattenSteps(steps: readonly any[]): any[] {
  const out: any[] = [];
  for (const step of steps || []) {
    out.push(step);
    if (Array.isArray(step.steps)) out.push(...flattenSteps(step.steps));
    if (Array.isArray(step.elseSteps)) out.push(...flattenSteps(step.elseSteps));
    if (step.repeatedStep) out.push(step.repeatedStep);
    if (Array.isArray(step.modes)) {
      for (const mode of step.modes) out.push(...flattenSteps(mode.steps || []));
    }
  }
  return out;
}

function stepsOf(oracle: string, name: string) {
  return parseOracleTextToIR(oracle, name).abilities.flatMap((ability) => ability.steps || []);
}

function stepsMatching(oracle: string, name: string, pattern: RegExp) {
  const ability = parseOracleTextToIR(oracle, name).abilities.find((entry) =>
    pattern.test(String((entry as { text?: string; effectText?: string }).text
      || (entry as { effectText?: string }).effectText
      || '')),
  );
  return ability?.steps || [];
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
      { id: 'p1', name: 'P1', seat: 0, life: 40, library: [{ id: 'l1', name: 'Mountain', type_line: 'Basic Land — Mountain' }], hand: [], graveyard: [], exile: [] },
      { id: 'p2', name: 'P2', seat: 1, life: 40, library: [{ id: 'l2', name: 'Island', type_line: 'Basic Land — Island' }], hand: [], graveyard: [], exile: [] },
      { id: 'p3', name: 'P3', seat: 2, life: 40, library: [{ id: 'l3', name: 'Forest', type_line: 'Basic Land — Forest' }], hand: [], graveyard: [], exile: [] },
    ],
    startingLife: 40,
    life: { p1: 40, p2: 40, p3: 40 },
    turnPlayer: 'p1',
    turnNumber: 3,
    priority: 'p1',
    stack: [],
    battlefield: [
      {
        id: 'curse1',
        controller: 'p1',
        owner: 'p1',
        enchantedPlayerId: 'p2',
        attachedTo: 'p2',
        card: { id: 'curse1c', name: 'Curse of Opulence', type_line: 'Enchantment — Aura Curse' },
      },
      {
        id: 'atk1',
        controller: 'p1',
        owner: 'p1',
        attacking: 'p2',
        card: { id: 'atk1c', name: 'Raging Goblin', type_line: 'Creature — Goblin', power: '1', toughness: '1' },
      },
      {
        id: 'atk3',
        controller: 'p3',
        owner: 'p3',
        attacking: 'p2',
        card: { id: 'atk3c', name: 'Hill Giant', type_line: 'Creature — Giant', power: '3', toughness: '3' },
      },
      {
        id: 'wolf1',
        controller: 'p1',
        owner: 'p1',
        card: { id: 'wolf1c', name: 'Wolf', type_line: 'Creature — Wolf', power: '2', toughness: '2' },
      },
      {
        id: 'wolf2',
        controller: 'p1',
        owner: 'p1',
        card: { id: 'wolf2c', name: 'Wolf', type_line: 'Creature — Wolf', power: '2', toughness: '2' },
      },
      {
        id: 'wolf3',
        controller: 'p1',
        owner: 'p1',
        card: { id: 'wolf3c', name: 'Wolf', type_line: 'Creature — Wolf', power: '2', toughness: '2' },
      },
    ],
    commandZone: {},
    winner: null,
    status: 'playing',
  } as any;
}

describe('curse and day/night residual rewrites', () => {
  it('rewrites curse does-the-same and day/night dumps off residual grants', () => {
    for (const card of Object.values(LIVE)) {
      const steps = flattenSteps(stepsOf(card.oracle, card.name));
      expect(steps.some(residualDump), `${card.name} still residual`).toBe(false);
    }
    expect(flattenSteps(stepsOf(LIVE.opulence.oracle, LIVE.opulence.name)).some((step) => step.kind === 'repeat_for_attacking_opponents')).toBe(true);
    expect(flattenSteps(stepsOf(LIVE.intoTheNight.oracle, LIVE.intoTheNight.name)).some((step) => step.kind === 'set_day_night')).toBe(true);
  });

  it('Curse of Opulence creates Gold for the controller and each other attacking opponent', () => {
    const result = applyOracleIRStepsToGameState(
      makeState(),
      stepsOf(LIVE.opulence.oracle, LIVE.opulence.name),
      { controllerId: 'p1', sourceId: 'curse1', sourceName: 'Curse of Opulence', attackingPlayerId: 'p2' } as any,
    );
    const goldByController = (result.state.battlefield || []).filter((perm: any) => /gold/i.test(String(perm?.card?.name || perm?.name || '')));
    expect(goldByController.filter((perm: any) => perm.controller === 'p1')).toHaveLength(1);
    expect(goldByController.filter((perm: any) => perm.controller === 'p3')).toHaveLength(1);
    expect(goldByController.filter((perm: any) => perm.controller === 'p2')).toHaveLength(0);
  });

  it('Curse of Disturbance creates Zombies for the controller and each other attacking opponent', () => {
    const result = applyOracleIRStepsToGameState(
      makeState(),
      stepsOf(LIVE.disturbance.oracle, LIVE.disturbance.name),
      { controllerId: 'p1', sourceId: 'curse1', sourceName: 'Curse of Disturbance', attackingPlayerId: 'p2' } as any,
    );
    const zombies = (result.state.battlefield || []).filter((perm: any) => /zombie/i.test(String(perm?.card?.name || perm?.name || '')));
    expect(zombies.filter((perm: any) => perm.controller === 'p1')).toHaveLength(1);
    expect(zombies.filter((perm: any) => perm.controller === 'p3')).toHaveLength(1);
    expect(zombies.filter((perm: any) => perm.controller === 'p2')).toHaveLength(0);
  });

  it('Curse of Opulence is an applied no-op for other players when no opponent is attacking', () => {
    const state = makeState() as any;
    state.battlefield = (state.battlefield || []).map((perm: any) => {
      if (perm.id === 'atk1' || perm.id === 'atk3') {
        const next = { ...perm };
        delete next.attacking;
        return next;
      }
      return perm;
    });
    const result = applyOracleIRStepsToGameState(
      state,
      stepsOf(LIVE.opulence.oracle, LIVE.opulence.name),
      { controllerId: 'p1', sourceId: 'curse1', sourceName: 'Curse of Opulence', attackingPlayerId: 'p2' } as any,
    );
    expect((result.skippedSteps || []).length).toBe(0);
    const goldByController = (result.state.battlefield || []).filter((perm: any) => /gold/i.test(String(perm?.card?.name || perm?.name || '')));
    expect(goldByController.filter((perm: any) => perm.controller === 'p1')).toHaveLength(1);
    expect(goldByController.filter((perm: any) => perm.controller === 'p3')).toHaveLength(0);
  });

  it('Curse of Verbosity lets each other attacking opponent draw', () => {
    const result = applyOracleIRStepsToGameState(
      makeState(),
      stepsOf(LIVE.verbosity.oracle, LIVE.verbosity.name),
      { controllerId: 'p1', sourceId: 'curse1', sourceName: 'Curse of Verbosity', attackingPlayerId: 'p2' } as any,
    );
    expect(((result.state.players[0] as any).hand || []).length).toBe(1);
    expect(((result.state.players[2] as any).hand || []).length).toBe(1);
    expect(((result.state.players[1] as any).hand || []).length).toBe(0);
  });

  it('Curse of Vitality lets each other attacking opponent gain 2 life', () => {
    const result = applyOracleIRStepsToGameState(
      makeState(),
      stepsOf(LIVE.vitality.oracle, LIVE.vitality.name),
      { controllerId: 'p1', sourceId: 'curse1', sourceName: 'Curse of Vitality', attackingPlayerId: 'p2' } as any,
    );
    expect((result.state.players[0] as any).life).toBe(42);
    expect((result.state.players[2] as any).life).toBe(42);
    expect((result.state.players[1] as any).life).toBe(40);
  });

  it('Into the Night sets night', () => {
    const result = applyOracleIRStepsToGameState(
      makeState(),
      stepsOf(LIVE.intoTheNight.oracle, LIVE.intoTheNight.name).filter((step) => step.kind === 'set_day_night'),
      { controllerId: 'p1', sourceName: 'Into the Night' } as any,
    );
    expect((result.state as any).dayNight).toBe('night');
    expect(result.replayMutations?.some((mutation) => mutation.kind === 'setDayNight' && mutation.to === 'night')).toBe(true);
  });

  it('Unnatural Moonrise sets night', () => {
    const result = applyOracleIRStepsToGameState(
      makeState(),
      stepsOf(LIVE.unnaturalMoonrise.oracle, LIVE.unnaturalMoonrise.name).filter((step) => step.kind === 'set_day_night'),
      { controllerId: 'p1', sourceName: 'Unnatural Moonrise' } as any,
    );
    expect((result.state as any).dayNight).toBe('night');
  });

  it('Tovolar becomes night when three Wolves are controlled', () => {
    const result = applyOracleIRStepsToGameState(
      makeState(),
      stepsMatching(LIVE.tovolar.oracle, LIVE.tovolar.name, /beginning of your upkeep/i),
      { controllerId: 'p1', sourceId: 'wolf1', sourceName: 'Tovolar, Dire Overlord' } as any,
    );
    expect((result.state as any).dayNight).toBe('night');
  });

  it("The Celestus becomes night from day and day from night", () => {
    const steps = stepsMatching(LIVE.celestus.oracle, LIVE.celestus.name, /If it's night, it becomes day/i);
    const fromDay = applyOracleIRStepsToGameState(
      { ...(makeState() as any), dayNight: 'day' } as GameState,
      steps,
      { controllerId: 'p1', sourceName: 'The Celestus' } as any,
    );
    expect((fromDay.state as any).dayNight).toBe('night');
    const fromNight = applyOracleIRStepsToGameState(
      { ...(makeState() as any), dayNight: 'night' } as GameState,
      steps,
      { controllerId: 'p1', sourceName: 'The Celestus' } as any,
    );
    expect((fromNight.state as any).dayNight).toBe('day');
  });
});
