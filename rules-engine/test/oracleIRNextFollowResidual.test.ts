import { describe, expect, it } from 'vitest';
import type { GameState, PlayerID } from '../../shared/src';
import { parseOracleTextToIR } from '../src/oracleIRParser';
import { applyOracleIRStepsToGameState } from '../src/oracleIRExecutor';

const LIVE = {
  faith: {
    name: "Faith's Reward",
    oracle: 'Return to the battlefield all permanent cards in your graveyard that were put there from the battlefield this turn.',
  },
  thrilling: {
    name: 'Thrilling Encore',
    oracle: 'Put onto the battlefield under your control all creature cards in all graveyards that were put there from the battlefield this turn.',
  },
  myojin: {
    name: 'Myojin of Grim Betrayal',
    oracle: 'Myojin of Grim Betrayal enters with an indestructible counter on it if you cast it from your hand.\nRemove an indestructible counter from Myojin of Grim Betrayal: Put onto the battlefield under your control all creature cards in all graveyards that were put there from anywhere this turn.',
  },
  engulf: {
    name: 'Engulf the Shore',
    oracle: "Return to their owners' hands all creatures with toughness less than or equal to the number of Islands you control.",
  },
  chekov: {
    name: 'Ensign Pavel Chekov',
    oracle: 'Strange new worlds — When Ensign Chekov enters, each opponent exiles the top X cards of their library, where X is the number of differently named lands you control. For each opponent, choose a land card that player owns exiled this way. You may play the chosen cards for as long as they remain exiled.',
  },
  finalAct: {
    name: 'Final Act',
    oracle: 'Choose one or more —\n• Destroy all creatures.\n• Destroy all planeswalkers.\n• Destroy all battles.\n• Exile all graveyards.\n• Each opponent loses all counters.',
  },
  feral: {
    name: 'Feral Ghoul',
    oracle: 'Menace\nWhenever another creature you control dies, put a +1/+1 counter on this creature.\nWhen this creature dies, each opponent gets a number of rad counters equal to its power.',
  },
  hydra: {
    name: 'HYDRA Troopers',
    oracle: 'When this creature enters, create a tapped 2/1 black Villain creature token with menace if there are two or more creature cards in your graveyard. Otherwise, mill two cards. (Put the top two cards of your library into your graveyard.)',
  },
  collision: {
    name: 'Collision of Realms',
    oracle: 'Each player shuffles all creatures they own into their library. Each player who shuffled a nontoken creature into their library this way reveals cards from the top of their library until they reveal a creature card, then puts that card onto the battlefield and the rest on the bottom of their library in a random order.',
  },
  shatter: {
    name: 'Shatter the Sky',
    oracle: 'Each player who controls a creature with power 4 or greater draws a card. Then destroy all creatures.',
  },
  archangel: {
    name: 'Resolute Archangel',
    oracle: 'Flying\nWhen this creature enters, if your life total is less than your starting life total, it becomes equal to your starting life total.',
  },
  armor: {
    name: 'Experimental Armor',
    oracle: "Equipped creature gets +1/+1 and has flying and haste. (It can't be blocked except by creatures with flying or reach. It can attack and {T} as soon as it comes under your control.)\nEquip {2} ({2}: Attach to target creature you control. Equip only as a sorcery.)",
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

function stepsOf(name: string, oracle: string): any[] {
  return flatten(parseOracleTextToIR(oracle, name).abilities.flatMap((ability) => ability.steps || []));
}

describe('next follow residual rewrites', () => {
  it('rewrites leftover live dumps off residual grants', () => {
    for (const card of Object.values(LIVE)) {
      expect(residualDumps(card.name, card.oracle), card.name).toEqual([]);
    }
  });

  it("returns Faith's Reward this-turn battlefield permanents", () => {
    const steps = stepsOf(LIVE.faith.name, LIVE.faith.oracle).filter((step) => step.kind === 'move_zone');
    expect(steps).toHaveLength(1);
    const state = {
      turnNumber: 3,
      players: [{
        id: 'p1',
        graveyard: [
          { id: 'gy1', name: 'Grizzly Bears', type_line: 'Creature — Bear', putIntoGraveyardTurn: 3, putIntoGraveyardFrom: 'battlefield' },
          { id: 'gy2', name: 'Forest', type_line: 'Basic Land — Forest', putIntoGraveyardTurn: 2, putIntoGraveyardFrom: 'battlefield' },
        ],
      }],
      battlefield: [],
    } as unknown as GameState;
    const result = applyOracleIRStepsToGameState(state, steps, {
      controllerId: 'p1' as PlayerID,
      sourceName: LIVE.faith.name,
    } as any);
    expect(((result.state.battlefield || []) as any[]).map((perm) => perm.card?.name || perm.name)).toEqual(['Grizzly Bears']);
  });

  it('bounces Engulf the Shore creatures with toughness at most Islands', () => {
    const steps = stepsOf(LIVE.engulf.name, LIVE.engulf.oracle).filter((step) => step.kind === 'move_zone');
    expect(steps).toHaveLength(1);
    const state = {
      players: [{ id: 'p1', hand: [] }, { id: 'p2', hand: [] }],
      battlefield: [
        { id: 'isl1', controller: 'p1', owner: 'p1', card: { name: 'Island', type_line: 'Basic Land — Island' } },
        { id: 'bear1', controller: 'p2', owner: 'p2', card: { name: 'Elite Vanguard', type_line: 'Creature — Human Soldier', toughness: '1' }, toughness: 1, baseToughness: 1 },
        { id: 'wurm1', controller: 'p2', owner: 'p2', card: { name: 'Craw Wurm', type_line: 'Creature — Wurm', toughness: '6' }, toughness: 6, baseToughness: 6 },
      ],
    } as unknown as GameState;
    const result = applyOracleIRStepsToGameState(state, steps, {
      controllerId: 'p1' as PlayerID,
      sourceName: LIVE.engulf.name,
    } as any);
    const ids = ((result.state.battlefield || []) as any[]).map((perm) => perm.id);
    expect(ids).toContain('wurm1');
    expect(ids).not.toContain('bear1');
  });

  it('exiles Chekov top cards for each opponent', () => {
    const steps = stepsOf(LIVE.chekov.name, LIVE.chekov.oracle).filter((step) => step.kind === 'exile_top');
    expect(steps).toHaveLength(1);
    const state = {
      players: [
        { id: 'p1', library: [] },
        { id: 'p2', library: [{ id: 'a', name: 'Plains' }, { id: 'b', name: 'Island' }, { id: 'c', name: 'Swamp' }], exile: [] },
      ],
      battlefield: [
        { id: 'l1', controller: 'p1', card: { name: 'Plains', type_line: 'Basic Land — Plains' } },
        { id: 'l2', controller: 'p1', card: { name: 'Island', type_line: 'Basic Land — Island' } },
      ],
    } as unknown as GameState;
    const result = applyOracleIRStepsToGameState(state, steps, {
      controllerId: 'p1' as PlayerID,
      sourceName: LIVE.chekov.name,
    } as any);
    expect((((result.state.players || [])[1] as any).exile || []).length).toBe(2);
  });

  it('clears Final Act opponent counters', () => {
    const steps = stepsOf(LIVE.finalAct.name, LIVE.finalAct.oracle).filter((step) => step.kind === 'targeted_player_action');
    expect(steps).toHaveLength(1);
    const state = {
      players: [
        { id: 'p1', counters: { energy: 2 } },
        { id: 'p2', counters: { poison: 3 } },
        { id: 'p3', counters: { experience: 1 } },
      ],
      battlefield: [],
    } as unknown as GameState;
    const result = applyOracleIRStepsToGameState(state, steps, {
      controllerId: 'p1' as PlayerID,
      sourceName: LIVE.finalAct.name,
    } as any);
    expect(((result.state.players || [])[1] as any).counters).toEqual({});
    expect(((result.state.players || [])[2] as any).counters).toEqual({});
    expect(((result.state.players || [])[0] as any).counters).toEqual({ energy: 2 });
  });

  it('gives Feral Ghoul rad counters equal to its power', () => {
    const steps = stepsOf(LIVE.feral.name, LIVE.feral.oracle).filter((step) => step.kind === 'add_player_counter');
    expect(steps).toHaveLength(1);
    const state = {
      players: [{ id: 'p1', counters: {} }, { id: 'p2', counters: {} }],
      battlefield: [],
    } as unknown as GameState;
    const result = applyOracleIRStepsToGameState(state, steps, {
      controllerId: 'p1' as PlayerID,
      sourceId: 'ghoul1',
      sourceName: LIVE.feral.name,
      sourceLastKnownPermanent: { id: 'ghoul1', power: 3, basePower: 3, card: { name: 'Feral Ghoul', power: '3' } },
    } as any);
    expect(Number(((result.state.players || [])[1] as any).counters?.rad || 0)).toBe(3);
  });

  it('mills two for HYDRA Troopers otherwise', () => {
    const steps = stepsOf(LIVE.hydra.name, LIVE.hydra.oracle).filter((step) => step.kind === 'mill' || step.kind === 'conditional');
    expect(steps.some((step) => step.kind === 'mill' || (step.elseSteps || []).some((entry: any) => entry.kind === 'mill'))).toBe(true);
    const mill = flatten(steps).find((step) => step.kind === 'mill');
    const state = {
      players: [{ id: 'p1', library: [{ id: 'm1', name: 'Forest' }, { id: 'm2', name: 'Island' }, { id: 'm3', name: 'Swamp' }], graveyard: [] }],
      battlefield: [],
    } as unknown as GameState;
    const result = applyOracleIRStepsToGameState(state, mill ? [mill] : [], {
      controllerId: 'p1' as PlayerID,
      sourceName: LIVE.hydra.name,
    } as any);
    expect((((result.state.players || [])[0] as any).graveyard || []).length).toBe(2);
  });

  it('shuffles Collision of Realms creatures into libraries', () => {
    const steps = stepsOf(LIVE.collision.name, LIVE.collision.oracle).filter((step) => step.kind === 'move_zone');
    expect(steps.some((step) => /all creatures they own/i.test(String(step.what?.text || '')))).toBe(true);
    const shuffle = steps.find((step) => /all creatures they own/i.test(String(step.what?.text || '')));
    const state = {
      players: [{ id: 'p1', library: [{ id: 'l1', name: 'Forest' }] }, { id: 'p2', library: [{ id: 'l2', name: 'Island' }] }],
      battlefield: [
        { id: 'c1', controller: 'p1', owner: 'p1', card: { id: 'c1', name: 'Grizzly Bears', type_line: 'Creature — Bear' } },
        { id: 'c2', controller: 'p2', owner: 'p2', card: { id: 'c2', name: 'Runeclaw Bear', type_line: 'Creature — Bear' } },
      ],
    } as unknown as GameState;
    const result = applyOracleIRStepsToGameState(state, shuffle ? [shuffle] : [], {
      controllerId: 'p1' as PlayerID,
      sourceName: LIVE.collision.name,
    } as any);
    expect((result.state.battlefield || []).length).toBe(0);
  });

  it('draws Shatter the Sky only for players with a 4-power creature', () => {
    const steps = stepsOf(LIVE.shatter.name, LIVE.shatter.oracle).filter((step) => step.kind === 'draw');
    expect(steps).toHaveLength(1);
    const state = {
      players: [
        { id: 'p1', library: [{ id: 'd1', name: 'Forest' }], hand: [] },
        { id: 'p2', library: [{ id: 'd2', name: 'Island' }], hand: [] },
      ],
      battlefield: [
        { id: 'big', controller: 'p1', card: { name: 'Craw Wurm', type_line: 'Creature — Wurm', power: '6' }, power: 6, basePower: 6 },
        { id: 'small', controller: 'p2', card: { name: 'Grizzly Bears', type_line: 'Creature — Bear', power: '2' }, power: 2, basePower: 2 },
      ],
    } as unknown as GameState;
    const result = applyOracleIRStepsToGameState(state, steps, {
      controllerId: 'p1' as PlayerID,
      sourceName: LIVE.shatter.name,
    } as any);
    expect((((result.state.players || [])[0] as any).hand || []).length).toBe(1);
    expect((((result.state.players || [])[1] as any).hand || []).length).toBe(0);
  });

  it('sets Resolute Archangel life to starting life', () => {
    const steps = stepsOf(LIVE.archangel.name, LIVE.archangel.oracle).filter((step) => step.kind === 'set_life' || step.kind === 'conditional');
    const setLife = flatten(steps).find((step) => step.kind === 'set_life');
    expect(setLife).toBeTruthy();
    const state = {
      startingLife: 40,
      life: { p1: 27 },
      players: [{ id: 'p1', life: 27 }],
      battlefield: [],
    } as unknown as GameState;
    const result = applyOracleIRStepsToGameState(state, setLife ? [setLife] : [], {
      controllerId: 'p1' as PlayerID,
      sourceName: LIVE.archangel.name,
    } as any);
    expect(Number(((result.state.players || [])[0] as any).life ?? (result.state as any).life?.p1)).toBe(40);
  });
});
