/**
 * Oracle IR deal_damage recipients (p326): "itself" means the damage source (Stuffy Doll, Psionic Entity),
 * color unions ("white and/or blue"), "that player controls", "non-<word>", outlaws, "except for creatures you
 * control with <keyword>", "each other player", and "each player who controls a <selector>".
 */
import { describe, expect, it } from 'vitest';
import { parseOracleTextToIR } from '../../rules-engine/src/oracleIRParser';
import { applyOracleIRStepsToGameState } from '../../rules-engine/src/oracleIRExecutor';

function creature(id: string, controller: string, typeLine: string, colors: string[], extra: Record<string, unknown> = {}) {
  return {
    id,
    controller,
    owner: controller,
    basePower: 2,
    baseToughness: 6,
    power: 2,
    toughness: 6,
    damage: 0,
    colors,
    ...extra,
    card: { id: `${id}_card`, name: id, type_line: typeLine, colors, power: '2', toughness: '6', oracle_text: '' },
  };
}

function makeState(battlefield: any[], playerIds: string[] = ['p1', 'p2']) {
  return {
    id: 'g',
    players: playerIds.map((id) => ({ id, life: 40, library: [], hand: [], graveyard: [], exile: [] })),
    battlefield,
    stack: [],
  } as any;
}

function damageStepsFor(text: string, name: string, rawIncludes: string) {
  const ir = parseOracleTextToIR(text, name);
  const ability = ir.abilities.find((a: any) => JSON.stringify(a.steps).includes(rawIncludes));
  expect(ability, `ability containing "${rawIncludes}"`).toBeTruthy();
  return (ability as any).steps;
}

function damageOf(state: any, id: string): number {
  const perm = (state.battlefield || []).find((p: any) => p.id === id);
  return Number(perm?.damage ?? perm?.markedDamage ?? 0);
}

describe('Oracle IR deal_damage recipients (p326)', () => {
  it('Stuffy Doll: "{T}: This creature deals 1 damage to itself" damages the Doll, not a bound target', () => {
    const steps = damageStepsFor('{T}: This creature deals 1 damage to itself.', 'Stuffy Doll', 'itself');
    const state = makeState([creature('doll', 'p1', 'Artifact Creature — Construct', []), creature('other', 'p2', 'Creature — Bear', ['G'])]);
    const r: any = applyOracleIRStepsToGameState(state, steps, { controllerId: 'p1', sourceId: 'doll', sourceName: 'Stuffy Doll', targetPermanentId: 'other', targetCreatureId: 'other' } as any);
    expect(damageOf(r.state, 'doll')).toBe(1);
    expect(damageOf(r.state, 'other')).toBe(0);
  });

  it('Psionic Entity: 2 damage to the chosen target and 3 damage to itself', () => {
    const steps = damageStepsFor('{T}: This creature deals 2 damage to any target and 3 damage to itself.', 'Psionic Entity', 'itself');
    const state = makeState([creature('entity', 'p1', 'Creature — Illusion', ['U']), creature('victim', 'p2', 'Creature — Bear', ['G'])]);
    const r: any = applyOracleIRStepsToGameState(state, steps, { controllerId: 'p1', sourceId: 'entity', sourceName: 'Psionic Entity', targetPermanentId: 'victim', targetCreatureId: 'victim' } as any);
    expect(damageOf(r.state, 'victim')).toBe(2);
    expect(damageOf(r.state, 'entity')).toBe(3);
  });

  it('Ember Gale: 1 damage to each white and/or blue creature that player controls', () => {
    const steps = damageStepsFor(
      "Creatures target player controls can't block this turn. Ember Gale deals 1 damage to each white and/or blue creature that player controls.",
      'Ember Gale',
      'white and/or blue',
    );
    const state = makeState([
      creature('w', 'p2', 'Creature — Human', ['W']),
      creature('u', 'p2', 'Creature — Merfolk', ['U']),
      creature('g', 'p2', 'Creature — Bear', ['G']),
      creature('mineW', 'p1', 'Creature — Human', ['W']),
    ]);
    const r: any = applyOracleIRStepsToGameState(state, steps, { controllerId: 'p1', sourceId: 'spell', sourceName: 'Ember Gale', targetPlayerId: 'p2', selectorContext: { targetPlayerId: 'p2' } } as any);
    expect(damageOf(r.state, 'w')).toBe(1);
    expect(damageOf(r.state, 'u')).toBe(1);
    expect(damageOf(r.state, 'g')).toBe(0);
    expect(damageOf(r.state, 'mineW')).toBe(0);
  });

  it('Disorder: each white creature and each player who controls a white creature', () => {
    const steps = damageStepsFor('Disorder deals 2 damage to each white creature and each player who controls a white creature.', 'Disorder', 'white creature');
    const state = makeState([creature('w', 'p2', 'Creature — Human', ['W']), creature('g', 'p1', 'Creature — Bear', ['G'])]);
    const r: any = applyOracleIRStepsToGameState(state, steps, { controllerId: 'p1', sourceId: 'spell', sourceName: 'Disorder' } as any);
    expect(damageOf(r.state, 'w')).toBe(2);
    expect(damageOf(r.state, 'g')).toBe(0);
    expect(r.state.players.map((p: any) => p.life)).toEqual([40, 38]);
  });

  it('Flame Sweep: spares only creatures you control with flying', () => {
    const steps = damageStepsFor('Flame Sweep deals 2 damage to each creature except for creatures you control with flying.', 'Flame Sweep', 'except for');
    const state = makeState([
      creature('myFlyer', 'p1', 'Creature — Bird', ['W'], { keywords: ['Flying'] }),
      creature('myBear', 'p1', 'Creature — Bear', ['G']),
      creature('theirFlyer', 'p2', 'Creature — Bird', ['W'], { keywords: ['Flying'] }),
    ]);
    state.battlefield[0].card.oracle_text = 'Flying';
    state.battlefield[2].card.oracle_text = 'Flying';
    const r: any = applyOracleIRStepsToGameState(state, steps, { controllerId: 'p1', sourceId: 'spell', sourceName: 'Flame Sweep' } as any);
    expect(damageOf(r.state, 'myFlyer')).toBe(0);
    expect(damageOf(r.state, 'myBear')).toBe(2);
    expect(damageOf(r.state, 'theirFlyer')).toBe(2);
  });

  it('Caught in the Crossfire: each outlaw creature (Assassin, Mercenary, Pirate, Rogue, Warlock)', () => {
    const steps = damageStepsFor('Caught in the Crossfire deals 2 damage to each outlaw creature.', 'Caught in the Crossfire', 'outlaw');
    const state = makeState([
      creature('rogue', 'p2', 'Creature — Human Rogue', ['B']),
      creature('pirate', 'p1', 'Creature — Orc Pirate', ['R']),
      creature('bear', 'p2', 'Creature — Bear', ['G']),
    ]);
    const r: any = applyOracleIRStepsToGameState(state, steps, { controllerId: 'p1', sourceId: 'spell', sourceName: 'Caught in the Crossfire' } as any);
    expect(damageOf(r.state, 'rogue')).toBe(2);
    expect(damageOf(r.state, 'pirate')).toBe(2);
    expect(damageOf(r.state, 'bear')).toBe(0);
  });

  it('Syphon Soul: 2 damage to each other player and gain that much life', () => {
    const steps = damageStepsFor('Syphon Soul deals 2 damage to each other player. You gain life equal to the damage dealt this way.', 'Syphon Soul', 'each other player');
    const state = makeState([], ['p1', 'p2', 'p3']);
    const r: any = applyOracleIRStepsToGameState(state, steps, { controllerId: 'p1', sourceId: 'spell', sourceName: 'Syphon Soul' } as any);
    expect(r.state.players.map((p: any) => p.life)).toEqual([44, 38, 38]);
  });

  it('non-<word> selector excludes the named subtype', () => {
    const steps = damageStepsFor('This spell deals 1 damage to each non-Human creature.', 'Test Pyre', 'non-Human');
    const state = makeState([creature('human', 'p2', 'Creature — Human Soldier', ['W']), creature('elf', 'p2', 'Creature — Elf', ['G'])]);
    const r: any = applyOracleIRStepsToGameState(state, steps, { controllerId: 'p1', sourceId: 'spell', sourceName: 'Test Pyre' } as any);
    expect(damageOf(r.state, 'human')).toBe(0);
    expect(damageOf(r.state, 'elf')).toBe(1);
  });
});
