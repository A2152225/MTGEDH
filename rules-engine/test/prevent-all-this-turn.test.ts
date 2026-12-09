import { describe, it, expect } from 'vitest';
import { parseOracleTextToIR } from '../src/oracleIRParser';
import { applyOracleIRStepsToGameState } from '../src/oracleIRExecutor';
import { previewPreventedDamage } from '../src/oracleIRDamagePrevention';

function steps(text: string): any[] {
  return (parseOracleTextToIR(text, 'Fog').abilities[0] as any).steps;
}

function creature(id: string, controller: string, power: number, extra: any = {}): any {
  return {
    id, controller, owner: controller, name: id, power, toughness: power,
    type_line: extra.type_line || 'Creature — Beast',
    keywords: extra.keywords || [],
    counters: extra.counters,
    attacking: extra.attacking,
    card: { name: id, type_line: extra.type_line || 'Creature — Beast', power: String(power), toughness: String(power) },
  };
}

function board(permanents: any[]): any {
  return {
    players: [
      { id: 'p1', life: 40 },
      { id: 'p2', life: 40 },
    ],
    battlefield: permanents,
    stack: [],
  };
}

describe('prevent all damage this turn', () => {
  it('Fog of War prevents combat damage only from creatures with power 3 or less', () => {
    const text = 'Prevent all combat damage that would be dealt this turn by creatures with power 3 or less.';
    const r: any = applyOracleIRStepsToGameState(
      board([creature('small', 'p2', 2), creature('big', 'p2', 4)]),
      steps(text),
      { controllerId: 'p1' } as any,
    );
    expect(r.automationGaps || []).toHaveLength(0);
    const small = previewPreventedDamage(r.state, 2, 'small', { combatDamage: true, targetPlayerId: 'p1' });
    const big = previewPreventedDamage(r.state, 4, 'big', { combatDamage: true, targetPlayerId: 'p1' });
    const noncombat = previewPreventedDamage(r.state, 2, 'small', { combatDamage: false, targetPlayerId: 'p1' });
    expect(small.prevented).toBe(2);
    expect(big.prevented).toBe(0);
    expect(noncombat.prevented).toBe(0);
  });

  it('prevents damage from opposing creatures and not your own', () => {
    const text = 'Prevent all damage that would be dealt this turn by creatures your opponents control.';
    const r: any = applyOracleIRStepsToGameState(
      board([creature('mine', 'p1', 2), creature('theirs', 'p2', 2)]),
      steps(text),
      { controllerId: 'p1' } as any,
    );
    expect(r.automationGaps || []).toHaveLength(0);
    const mine = previewPreventedDamage(r.state, 2, 'mine', { targetPlayerId: 'p2' });
    const theirs = previewPreventedDamage(r.state, 2, 'theirs', { targetPlayerId: 'p1' });
    expect(mine.prevented).toBe(0);
    expect(theirs.prevented).toBe(2);
  });

  it('prevents damage dealt this turn to creatures you control', () => {
    const text = 'Prevent all damage that would be dealt this turn to creatures you control.';
    const r: any = applyOracleIRStepsToGameState(
      board([creature('mine', 'p1', 2), creature('theirs', 'p2', 2)]),
      steps(text),
      { controllerId: 'p1' } as any,
    );
    expect(r.automationGaps || []).toHaveLength(0);
    const mine = previewPreventedDamage(r.state, 3, 'theirs', { targetPermanentId: 'mine' });
    const theirs = previewPreventedDamage(r.state, 3, 'mine', { targetPermanentId: 'theirs' });
    expect(mine.prevented).toBe(3);
    expect(theirs.prevented).toBe(0);
  });

  it('puts the next 1 damage shield on this creature', () => {
    const text = 'Prevent the next 1 damage that would be dealt to this creature this turn.';
    const elder = creature('elder', 'p1', 2);
    const r: any = applyOracleIRStepsToGameState(
      board([elder]),
      steps(text),
      { controllerId: 'p1', sourceId: 'elder' } as any,
    );
    expect(r.automationGaps || []).toHaveLength(0);
    const hit = previewPreventedDamage(r.state, 3, 'other', { targetPermanentId: 'elder' });
    expect(hit.prevented).toBe(1);
    expect(hit.remainingDamage).toBe(2);
  });
});
