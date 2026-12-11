import { describe, expect, it } from 'vitest';
import { applyOracleIRStepsToGameState } from '../src/oracleIRExecutor';
import { parseOracleTextToIR } from '../src/oracleIRParser';

const EFFECT =
  'target creature an opponent controls gets -X/-X until end of turn, where X is the number of creatures in your party. (Your party consists of up to one each of Cleric, Rogue, Warrior, and Wizard.).';

function steps() {
  return (parseOracleTextToIR(EFFECT, "Drana's Silencer").abilities || []).flatMap((ability) => ability.steps || []);
}

function perm(id: string, controller: string, typeLine: string) {
  return {
    id,
    controller,
    owner: controller,
    card: { name: id, type_line: typeLine, power: '2', toughness: '2' },
  };
}

function run(battlefield: any[]) {
  return applyOracleIRStepsToGameState(
    { id: 'g', players: [{ id: 'p1', life: 40 }, { id: 'p2', life: 40 }], battlefield, zones: {} } as any,
    steps(),
    { controllerId: 'p1', sourceId: 'src', sourceName: "Drana's Silencer", chosenObjectIds: ['bear'] } as any,
  );
}

describe('where X is the number of creatures in your party', () => {
  it('counts one of each party class and ignores the reminder text', () => {
    const result = run([
      perm('src', 'p1', 'Creature — Vampire Rogue'),
      perm('cleric', 'p1', 'Creature — Human Cleric'),
      perm('extra', 'p1', 'Creature — Goblin Rogue'),
      perm('bear', 'p2', 'Creature — Bear'),
    ]);
    const bear = (result.state.battlefield || []).find((p: any) => p.id === 'bear') as any;
    const mod = (bear.modifiers || []).find((m: any) => m.type === 'powerToughness');
    expect(result.automationGaps || []).toEqual([]);
    expect(result.appliedSteps.map((step) => step.kind)).toEqual(['modify_pt']);
    expect(mod.power).toBe(-2);
    expect(mod.toughness).toBe(-2);

    const dirty = steps().map((step) => ({
      ...step,
      condition: {
        kind: 'where' as const,
        raw: 'x is the number of creatures in your party. (Your party consists of up to one each of Cleric, Rogue, Warrior, and Wizard',
      },
    }));
    const again = applyOracleIRStepsToGameState(
      { id: 'g', players: [{ id: 'p1', life: 40 }, { id: 'p2', life: 40 }], battlefield: [
        perm('src', 'p1', 'Creature — Vampire Rogue'),
        perm('cleric', 'p1', 'Creature — Human Cleric'),
        perm('bear', 'p2', 'Creature — Bear'),
      ], zones: {} } as any,
      dirty as any,
      { controllerId: 'p1', sourceId: 'src', sourceName: "Drana's Silencer", chosenObjectIds: ['bear'] } as any,
    );
    const againBear = (again.state.battlefield || []).find((p: any) => p.id === 'bear') as any;
    const againMod = (againBear.modifiers || []).find((m: any) => m.type === 'powerToughness');
    expect(again.automationGaps || []).toEqual([]);
    expect(againMod.power).toBe(-2);
  });

  it('is zero when you control no Cleric, Rogue, Warrior, or Wizard', () => {
    const result = run([
      perm('src', 'p1', 'Creature — Vampire'),
      perm('bear', 'p2', 'Creature — Bear'),
    ]);
    const bear = (result.state.battlefield || []).find((p: any) => p.id === 'bear') as any;
    const mod = (bear.modifiers || []).find((m: any) => m.type === 'powerToughness');
    expect(result.automationGaps || []).toEqual([]);
    expect(mod.power === 0 && mod.toughness === 0).toBe(true);
  });
});
