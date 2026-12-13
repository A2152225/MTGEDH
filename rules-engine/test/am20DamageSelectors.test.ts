import { describe, expect, it } from 'vitest';
import { parseOracleTextToIR } from '../src/oracleIRParser';
import { applyOracleIRStepsToGameState } from '../src/oracleIRExecutor';

// AM-20: qualified mass damage recipients, self-damage, and prevention selectors.
function stepsOf(text: string): any[] {
  return parseOracleTextToIR(text).abilities.flatMap((ability: any) => ability.steps);
}

function creature(id: string, controller: string, subtype: string, extra: any = {}): any {
  const typeLine = 'Creature — ' + subtype;
  return {
    id, name: id, controller, owner: controller, type_line: typeLine, counters: {}, damage: 0,
    basePower: 2, baseToughness: 5, power: 2, toughness: 5, ...extra,
    card: { name: id, type_line: typeLine, ...(extra.card || {}) },
  };
}

function makeState(): any {
  return {
    players: ['p1', 'p2'].map(id => ({ id, name: id, life: 20, hand: [], graveyard: [], exile: [], library: [], counters: {}, manaPool: {} })),
    battlefield: [
      creature('flyer', 'p2', 'Bird', { keywords: ['Flying'], card: { colors: ['U'], keywords: ['Flying'] } }),
      creature('attacker', 'p2', 'Goblin', { card: { colors: ['R'] }, attacking: 'p1', blockedBy: ['blocker'] }),
      creature('blocker', 'p1', 'Human', { card: { colors: ['B'] }, blocking: ['attacker'] }),
      creature('token', 'p1', 'Soldier', { isToken: true, card: { colors: ['W'] } }),
    ],
    turnOrder: ['p1', 'p2'],
  };
}

const ctx = { controllerId: 'p1', sourceId: 'src', sourceName: 'Source', xValue: 3 } as any;
const run = (text: string) => applyOracleIRStepsToGameState(makeState(), stepsOf(text), ctx);
const damageOf = (state: any, id: string) => Number(state.battlefield.find((p: any) => p.id === id)?.damage || 0);

describe('AM-20 damage selectors (rules-engine executor)', () => {
  it('limits mass damage to creatures with the named descriptor', () => {
    const r = run('Source deals 3 damage to each attacking or blocking creature.');
    expect(r.state.battlefield.map((p: any) => damageOf(r.state, p.id))).toEqual([0, 3, 3, 0]);
  });

  it('adds the "an additional N damage" rider to a creature group', () => {
    const r = run('Source deals 1 damage to each creature and an additional 1 damage to each creature with flying.');
    expect(damageOf(r.state, 'flyer')).toBe(2);
    expect(damageOf(r.state, 'attacker')).toBe(1);
  });

  it('leaves a recipient list it cannot read unresolved instead of guessing', () => {
    const r = run('Source deals 2 damage to each creature dealt damage this turn by a foe.');
    expect(r.state.battlefield.every((p: any) => damageOf(r.state, p.id) === 0)).toBe(true);
  });

  it('registers a shield for each creature and each player', () => {
    const r = run('Prevent the next 1 damage that would be dealt to each creature and each player this turn.');
    const effects = (r.state as any).damagePreventionEffects || [];
    expect(effects.filter((e: any) => e.targetPermanentId).length).toBe(4);
    expect(effects.filter((e: any) => e.targetPlayerId).map((e: any) => e.targetPlayerId).sort()).toEqual(['p1', 'p2']);
  });

  it('prevents damage from each listed color of source', () => {
    const r = run('Prevent all damage that black sources and red sources would deal this turn.');
    const effect = ((r.state as any).damagePreventionEffects || [])[0];
    expect(effect?.colors).toEqual(['B', 'R']);
    expect(effect?.targetSourceId).toBe('*');
  });

  it('uses the where-X count, not the announced X, for a shield amount', () => {
    const steps = stepsOf('Prevent the next X damage that would be dealt to target creature this turn, where X is the number of Humans on the battlefield.');
    const r = applyOracleIRStepsToGameState(makeState(), steps, { ...ctx, selectorContext: { chosenObjectIds: ['attacker'] }, targetPermanentId: 'attacker' } as any);
    const effect = ((r.state as any).damagePreventionEffects || [])[0];
    expect(effect?.remainingAmount).toBe(1);
  });

  it('counts creatures controlled by the targeted planeswalker\'s controller', () => {
    const state = makeState();
    state.battlefield.push({ id: 'pw', name: 'pw', controller: 'p2', owner: 'p2', type_line: 'Legendary Planeswalker — Jace', counters: { loyalty: 5 }, card: { type_line: 'Legendary Planeswalker — Jace' } });
    const steps = stepsOf("Source deals damage to you equal to the number of creatures that opponent or that planeswalker's controller controls.");
    const r = applyOracleIRStepsToGameState(state, steps, { ...ctx, selectorContext: { targetPermanentId: 'pw' }, targetPermanentId: 'pw' } as any);
    expect(r.state.players.find((p: any) => p.id === 'p1').life).toBe(18);
  });
});
