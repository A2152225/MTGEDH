import { describe, expect, it } from 'vitest';
import type { GameState, PlayerID } from '../../shared/src';
import { parseOracleTextToIR } from '../src/oracleIRParser';
import { applyOracleIRStepsToGameState } from '../src/oracleIRExecutor';

const LIVE = {
  winota: {
    name: 'Winota, Joiner of Forces',
    oracle: 'Whenever a non-Human creature you control attacks, look at the top six cards of your library. You may put a Human creature card from among them onto the battlefield tapped and attacking. It gains indestructible until end of turn. Put the rest of the cards on the bottom of your library in a random order.',
  },
  plow: {
    name: 'Plow Under',
    oracle: "Put two target lands on top of their owners' libraries.",
  },
  harmonic: {
    name: 'Harmonic Convergence',
    oracle: "Put all enchantments on top of their owners' libraries.",
  },
  reality: {
    name: 'Reality Shift',
    oracle: "Exile target creature. Its controller manifests the top card of their library. (That player puts the top card of their library onto the battlefield face down as a 2/2 creature. If it's a creature card, it can be turned face up any time for its mana cost.)",
  },
  experiment: {
    name: 'Experiment Twelve',
    oracle: 'Trample\nWhenever this creature or another creature you control is turned face up, put +1/+1 counters on that creature equal to its power.\nDisguise {4}{G} (You may cast this card face down for {3} as a 2/2 creature with ward {2}. Turn it face up any time for its disguise cost.)',
  },
  turtle: {
    name: 'Dragon Turtle',
    oracle: "Flash\nDrag Below — When this creature enters, tap it and up to one target creature an opponent controls. They don't untap during their controllers' next untap steps.",
  },
  sivriss: {
    name: 'Sivriss, Nightmare Speaker',
    oracle: '{T}, Sacrifice another creature or an artifact: For each opponent, you mill a card, then return that card from your graveyard to your hand unless that player pays 3 life. (To mill a card, put the top card of your library into your graveyard.)\nChoose a Background (You can have a Background as a second commander.)',
  },
  ventifact: {
    name: 'Ventifact Bottle',
    oracle: '{X}{1}, {T}: Put X charge counters on this artifact. Activate only as a sorcery.\nAt the beginning of your first main phase, if this artifact has a charge counter on it, tap it and remove all charge counters from it. Add {C} for each charge counter removed this way.',
  },
  gomazoa: {
    name: 'Gomazoa',
    oracle: "Defender, flying\n{T}: Put this creature and each creature it's blocking on top of their owners' libraries, then those players shuffle.",
  },
  stalker: {
    name: 'Void Stalker',
    oracle: "{2}{U}, {T}: Put this creature and target creature on top of their owners' libraries, then those players shuffle their libraries.",
  },
  kheru: {
    name: 'Kheru Lich Lord',
    oracle: 'At the beginning of your upkeep, you may pay {2}{B}. If you do, return a creature card at random from your graveyard to the battlefield. It gains flying, trample, and haste. Exile that card at the beginning of your next end step. If it would leave the battlefield, exile it instead of putting it anywhere else.',
  },
  savage: {
    name: 'Savage Order',
    oracle: 'As an additional cost to cast this spell, sacrifice a creature with power 4 or greater.\nSearch your library for a Dinosaur creature card, put it onto the battlefield, then shuffle. It gains indestructible until your next turn.',
  },
  reflection: {
    name: 'Mana Reflection',
    oracle: 'If you tap a permanent for mana, it produces twice as much of that mana instead.',
  },
  boots: {
    name: 'Swiftfoot Boots',
    oracle: 'Equipped creature has hexproof and haste. (It can\'t be the target of spells or abilities your opponents control. It can attack and {T} no matter when it came under your control.)\nEquip {1} ({1}: Attach to target creature you control. Equip only as a sorcery.)',
  },
  ds9: {
    name: 'Deep Space 9',
    oracle: 'When Deep Space 9 enters and at the beginning of your upkeep, exile the top four cards of your library. Put all permanent cards exiled this way onto the battlefield.\nStation (Tap another creature you control: Put charge counters equal to its power on this Spacecraft. Station only as a sorcery.)\n9+ | Creatures you control get +3/+3.',
  },
  gather: {
    name: 'Gather Specimens',
    oracle: "If a creature would enter the battlefield under an opponent's control this turn, it enters under your control instead.",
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

describe('later follow residual rewrites', () => {
  it('rewrites leftover live dumps off residual grants', () => {
    for (const card of Object.values(LIVE)) {
      expect(residualDumps(card.name, card.oracle), card.name).toEqual([]);
    }
  });

  it('puts Winota rest cards on the bottom of the library', () => {
    const steps = stepsOf(LIVE.winota.name, LIVE.winota.oracle)
      .filter((step) => step.kind === 'look_top' || step.kind === 'move_zone' || step.kind === 'put_on_bottom');
    expect(steps.some((step) => step.kind === 'put_on_bottom')).toBe(true);
    const library = [
      { id: 'h1', name: 'Elite Vanguard', type_line: 'Creature — Human Soldier', power: '2', toughness: '1' },
      { id: 'c2', name: 'Forest', type_line: 'Basic Land — Forest' },
      { id: 'c3', name: 'Island', type_line: 'Basic Land — Island' },
      { id: 'c4', name: 'Mountain', type_line: 'Basic Land — Mountain' },
      { id: 'c5', name: 'Plains', type_line: 'Basic Land — Plains' },
      { id: 'c6', name: 'Swamp', type_line: 'Basic Land — Swamp' },
      { id: 'c7', name: 'Wastes', type_line: 'Basic Land' },
    ];
    const state = {
      players: [{ id: 'p1', library: [...library], hand: [], graveyard: [] }],
      battlefield: [],
    } as unknown as GameState;
    const result = applyOracleIRStepsToGameState(state, steps, {
      controllerId: 'p1' as PlayerID,
      sourceName: LIVE.winota.name,
      selectorContext: { chosenObjectIds: ['h1'] },
      chosenObjectIds: ['h1'],
    } as any, { allowOptional: true });
    const nextLibrary = ((result.state.players || [])[0] as any)?.library || [];
    expect(nextLibrary.map((card: any) => card.id)).toContain('c7');
    expect(((result.state.battlefield || []) as any[]).some((perm) => String(perm?.card?.id || perm?.id) === 'h1' || String(perm?.card?.name) === 'Elite Vanguard')).toBe(true);
    expect(nextLibrary.slice(0, 1).map((card: any) => card.id)).toEqual(['c7']);
  });

  it('puts two targeted lands on top of their owners\' libraries', () => {
    const steps = stepsOf(LIVE.plow.name, LIVE.plow.oracle).filter((step) => step.kind === 'move_zone');
    expect(steps).toHaveLength(1);
    const state = {
      players: [
        { id: 'p1', library: [{ id: 'p1lib', name: 'Forest', type_line: 'Basic Land — Forest' }], hand: [], graveyard: [] },
        { id: 'p2', library: [{ id: 'p2lib', name: 'Island', type_line: 'Basic Land — Island' }], hand: [], graveyard: [] },
      ],
      battlefield: [
        { id: 'land1', controller: 'p1', owner: 'p1', card: { id: 'land1', name: 'Forest', type_line: 'Basic Land — Forest' } },
        { id: 'land2', controller: 'p2', owner: 'p2', card: { id: 'land2', name: 'Island', type_line: 'Basic Land — Island' } },
      ],
    } as unknown as GameState;
    const result = applyOracleIRStepsToGameState(state, steps, {
      controllerId: 'p1' as PlayerID,
      sourceName: LIVE.plow.name,
      selectorContext: { chosenObjectIds: ['land1', 'land2'] },
      chosenObjectIds: ['land1', 'land2'],
    } as any);
    expect((result.state.battlefield || []).some((perm: any) => perm.id === 'land1' || perm.id === 'land2')).toBe(false);
    expect((((result.state.players || [])[0] as any).library || [])[0]?.id).toBe('land1');
    expect((((result.state.players || [])[1] as any).library || [])[0]?.id).toBe('land2');
  });

  it('puts all enchantments on top of their owners\' libraries', () => {
    const steps = stepsOf(LIVE.harmonic.name, LIVE.harmonic.oracle).filter((step) => step.kind === 'move_zone');
    const state = {
      players: [
        { id: 'p1', library: [{ id: 'p1lib', name: 'Forest', type_line: 'Basic Land — Forest' }] },
        { id: 'p2', library: [{ id: 'p2lib', name: 'Island', type_line: 'Basic Land — Island' }] },
      ],
      battlefield: [
        { id: 'ench1', controller: 'p1', owner: 'p1', card: { id: 'ench1', name: 'Pacifism', type_line: 'Enchantment — Aura' } },
        { id: 'bear1', controller: 'p2', owner: 'p2', card: { id: 'bear1', name: 'Grizzly Bears', type_line: 'Creature — Bear' } },
      ],
    } as unknown as GameState;
    const result = applyOracleIRStepsToGameState(state, steps, {
      controllerId: 'p1' as PlayerID,
      sourceName: LIVE.harmonic.name,
    } as any);
    expect((result.state.battlefield || []).some((perm: any) => perm.id === 'ench1')).toBe(false);
    expect((result.state.battlefield || []).some((perm: any) => perm.id === 'bear1')).toBe(true);
    expect((((result.state.players || [])[0] as any).library || [])[0]?.id).toBe('ench1');
  });

  it('manifests the top card of the exiled creature\'s controller', () => {
    const steps = stepsOf(LIVE.reality.name, LIVE.reality.oracle)
      .filter((step) => step.kind === 'exile' || step.kind === 'move_zone');
    const state = {
      players: [
        { id: 'p1', library: [], graveyard: [], exile: [] },
        { id: 'p2', library: [{ id: 'top2', name: 'Runeclaw Bear', type_line: 'Creature — Bear', power: '2', toughness: '2' }], graveyard: [], exile: [] },
      ],
      battlefield: [
        { id: 'bear2', controller: 'p2', owner: 'p2', card: { id: 'bear2', name: 'Grizzly Bears', type_line: 'Creature — Bear', power: '2', toughness: '2' } },
      ],
    } as unknown as GameState;
    const result = applyOracleIRStepsToGameState(state, steps, {
      controllerId: 'p1' as PlayerID,
      sourceName: LIVE.reality.name,
      targetCreatureId: 'bear2',
      selectorContext: { chosenObjectIds: ['bear2'], targetCreatureId: 'bear2' },
    } as any);
    const manifested = ((result.state.battlefield || []) as any[]).find((perm) => String(perm?.card?.id || perm?.id) === 'top2' || String(perm?.card?.name) === 'Runeclaw Bear');
    expect(manifested).toBeTruthy();
    expect(String(manifested?.controller || '')).toBe('p2');
    expect(Boolean(manifested?.faceDown || manifested?.isFaceDown)).toBe(true);
  });

  it('puts +1/+1 counters equal to Experiment Twelve power', () => {
    const steps = stepsOf(LIVE.experiment.name, LIVE.experiment.oracle).filter((step) => step.kind === 'add_counter');
    expect(steps).toHaveLength(1);
    const state = {
      players: [{ id: 'p1' }],
      battlefield: [
        { id: 'bear1', controller: 'p1', card: { name: 'Grizzly Bears', type_line: 'Creature — Bear', power: '2', toughness: '2' }, basePower: 2, baseToughness: 2 },
      ],
    } as unknown as GameState;
    const result = applyOracleIRStepsToGameState(state, steps, {
      controllerId: 'p1' as PlayerID,
      sourceName: LIVE.experiment.name,
      targetCreatureId: 'bear1',
      selectorContext: { chosenObjectIds: ['bear1'], targetCreatureId: 'bear1' },
    } as any);
    const bear = ((result.state.battlefield || []) as any[]).find((perm) => perm.id === 'bear1');
    expect(Number(bear?.counters?.['+1/+1'] || 0)).toBe(2);
  });

  it('taps Dragon Turtle and an opposing creature', () => {
    const steps = stepsOf(LIVE.turtle.name, LIVE.turtle.oracle).filter((step) => step.kind === 'tap_or_untap');
    expect(steps.length).toBeGreaterThanOrEqual(2);
    const state = {
      players: [{ id: 'p1' }, { id: 'p2' }],
      battlefield: [
        { id: 'turtle1', controller: 'p1', card: { name: 'Dragon Turtle', type_line: 'Creature — Dragon Turtle' } },
        { id: 'bear2', controller: 'p2', card: { name: 'Grizzly Bears', type_line: 'Creature — Bear' } },
      ],
    } as unknown as GameState;
    const result = applyOracleIRStepsToGameState(state, steps, {
      controllerId: 'p1' as PlayerID,
      sourceId: 'turtle1',
      sourceName: LIVE.turtle.name,
      targetCreatureId: 'bear2',
      selectorContext: { chosenObjectIds: ['bear2'], targetCreatureId: 'bear2' },
    } as any, { allowOptional: true });
    const turtle = ((result.state.battlefield || []) as any[]).find((perm) => perm.id === 'turtle1');
    const bear = ((result.state.battlefield || []) as any[]).find((perm) => perm.id === 'bear2');
    expect(Boolean(turtle?.tapped)).toBe(true);
    expect(Boolean(bear?.tapped)).toBe(true);
  });

  it('mills one card per opponent for Sivriss', () => {
    const steps = stepsOf(LIVE.sivriss.name, LIVE.sivriss.oracle).filter((step) => step.kind === 'mill');
    expect(steps).toHaveLength(1);
    const state = {
      players: [
        { id: 'p1', library: [{ id: 'm1', name: 'Forest' }, { id: 'm2', name: 'Island' }], graveyard: [] },
        { id: 'p2', library: [], graveyard: [] },
      ],
      battlefield: [],
    } as unknown as GameState;
    const result = applyOracleIRStepsToGameState(state, steps, {
      controllerId: 'p1' as PlayerID,
      sourceName: LIVE.sivriss.name,
    } as any);
    expect((((result.state.players || [])[0] as any).graveyard || []).length).toBe(1);
  });
});
