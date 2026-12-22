import { describe, expect, it } from 'vitest';
import { buildAttackLineUnits, buildBlockLineUnits } from './combatAttackLines';
import { lineWidthForCount } from './combatAttackLineLayout';

const players = [{ id: 'p1' }, { id: 'p2' }, { id: 'p3' }];
const merfolk = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  controller: 'p1',
  isToken: true,
  card: { name: 'Merfolk', type_line: 'Token Creature — Merfolk' },
  ...extra,
});

describe('buildAttackLineUnits', () => {
  it('splits one grouped token pile across two defenders with per-defender counts', () => {
    const ids = Array.from({ length: 15 }, (_, i) => `m${i}`);
    const battlefield = [
      { ...merfolk('group_m0'), isGroupedTokens: true, tokenCount: 15, groupedTokenIds: ids },
    ] as any[];
    const previewTargets: Record<string, string> = {};
    ids.forEach((id, i) => {
      previewTargets[id] = i < 9 ? 'p2' : 'p3';
    });

    const units = buildAttackLineUnits({ battlefield, players, previewTargets });

    expect(units.map((u) => [u.rowId, u.target.id, u.count])).toEqual([
      ['group_m0', 'p2', 9],
      ['group_m0', 'p3', 6],
    ]);
    expect(units[0].memberIds).toHaveLength(9);
  });

  it('uses declared attackers when there is no live preview', () => {
    const battlefield = [
      merfolk('a', { attacking: 'p2' }),
      merfolk('b', { attacking: 'p2' }),
      merfolk('c'),
    ] as any[];

    const units = buildAttackLineUnits({ battlefield, players, previewTargets: {} });

    expect(units.map((u) => [u.rowId, u.target.id, u.count])).toEqual([
      ['a', 'p2', 1],
      ['b', 'p2', 1],
    ]);
  });

  it('prefers the live preview over stale declared state', () => {
    const battlefield = [merfolk('a', { attacking: 'p2' }), merfolk('b')] as any[];
    const units = buildAttackLineUnits({ battlefield, players, previewTargets: { b: 'p3' } });
    expect(units.map((u) => [u.rowId, u.target.id])).toEqual([['b', 'p3']]);
  });

  it('points at a planeswalker and remembers its controller', () => {
    const battlefield = [
      merfolk('a', { attacking: 'pw' }),
      { id: 'pw', controller: 'p3', card: { name: 'Jace', type_line: 'Legendary Planeswalker — Jace' } },
    ] as any[];
    const [unit] = buildAttackLineUnits({ battlefield, players, previewTargets: null });
    expect(unit.target).toEqual({ id: 'pw', kind: 'permanent', controllerId: 'p3' });
  });

  it('ignores unknown creatures and unknown targets', () => {
    const battlefield = [merfolk('a')] as any[];
    expect(
      buildAttackLineUnits({ battlefield, players, previewTargets: { ghost: 'p2', a: 'nobody' } }),
    ).toEqual([]);
  });
});

describe('buildBlockLineUnits', () => {
  it('draws one block line per blocker -> blocked attacker, including a double block', () => {
    const battlefield = [
      merfolk('atk1', { controller: 'p1', attacking: 'p2' }),
      merfolk('atk2', { controller: 'p1', attacking: 'p2' }),
      { id: 'b1', controller: 'p2', card: { name: 'Wall' }, blocking: ['atk1'] },
      { id: 'b2', controller: 'p2', card: { name: 'Bear' }, blocking: ['atk1', 'atk2'] },
      { id: 'idle', controller: 'p2', card: { name: 'Idle' }, blocking: [] },
    ] as any[];

    const units = buildBlockLineUnits({ battlefield });

    expect(units.map((u) => [u.kind, u.rowId, u.target.id, u.target.controllerId])).toEqual([
      ['block', 'b1', 'atk1', 'p1'],
      ['block', 'b2', 'atk1', 'p1'],
      ['block', 'b2', 'atk2', 'p1'],
    ]);
  });

  it('skips blocks of creatures that are no longer on the battlefield', () => {
    const battlefield = [{ id: 'b1', controller: 'p2', card: { name: 'Wall' }, blocking: ['gone'] }] as any[];
    expect(buildBlockLineUnits({ battlefield })).toEqual([]);
  });
});

describe('lineWidthForCount', () => {
  it('gets thicker with pile size and stays capped', () => {
    const one = lineWidthForCount(1);
    const two = lineWidthForCount(2);
    const fifteen = lineWidthForCount(15);
    expect(one).toBeLessThan(two);
    expect(two).toBeLessThan(fifteen);
    expect(lineWidthForCount(100000)).toBeLessThanOrEqual(12);
  });
});
