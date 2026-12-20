import { describe, expect, it } from 'vitest';
import type { GameState, PlayerID } from '../../shared/src';
import { parseOracleTextToIR } from '../src/oracleIRParser';
import { applyOracleIRStepsToGameState } from '../src/oracleIRExecutor';
import { previewPreventedDamage } from '../src/oracleIRDamagePrevention';

const LIVE = {
  seraph: {
    name: 'Guardian Seraph',
    oracle: 'Flying\nIf a source an opponent controls would deal damage to you, prevent 1 of that damage.',
  },
  radiate: {
    name: 'Radiate',
    oracle: 'Choose target instant or sorcery spell that targets only a single permanent or player. Copy that spell for each other permanent or player the spell could target. Each copy targets a different one of those permanents and players.',
  },
  smoke: {
    name: 'Smoke Teller',
    oracle: '{1}{U}: Look at target face-down creature.',
  },
  quarry: {
    name: 'Quarry Hauler',
    oracle: 'When this creature enters, for each kind of counter on target permanent, put another counter of that kind on it or remove one from it.',
  },
  rowen: {
    name: 'Rowen',
    oracle: 'Reveal the first card you draw each turn. Whenever you reveal a basic land card this way, draw a card.',
  },
};

function flatten(steps: readonly any[]): any[] {
  const out: any[] = [];
  for (const step of steps || []) {
    out.push(step);
    if (Array.isArray(step.steps)) out.push(...flatten(step.steps));
    if (Array.isArray(step.elseSteps)) out.push(...flatten(step.elseSteps));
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

describe('next live residual rewrites', () => {
  it('rewrites leftover live dumps off residual grants', () => {
    expect(residualDumps(LIVE.seraph.name, LIVE.seraph.oracle)).toEqual([]);
    expect(residualDumps(LIVE.radiate.name, LIVE.radiate.oracle)).toEqual([]);
    expect(residualDumps(LIVE.smoke.name, LIVE.smoke.oracle)).toEqual([]);
    expect(residualDumps(LIVE.quarry.name, LIVE.quarry.oracle)).toEqual([]);
    expect(residualDumps(LIVE.rowen.name, LIVE.rowen.oracle)).toEqual([]);
  });

  it('prevents 1 damage from an opponent source to Guardian Seraph\'s controller', () => {
    const state = {
      players: [{ id: 'p1', life: 40 }, { id: 'p2', life: 40 }],
      life: { p1: 40, p2: 40 },
      battlefield: [
        {
          id: 'seraph1',
          controller: 'p1',
          card: { name: LIVE.seraph.name, type_line: 'Creature — Angel', oracle_text: LIVE.seraph.oracle },
        },
        {
          id: 'bear1',
          controller: 'p2',
          card: { name: 'Grizzly Bears', type_line: 'Creature — Bear', oracle_text: '' },
        },
      ],
    } as unknown as GameState;
    const hit = previewPreventedDamage(state, 3, 'bear1', { targetPlayerId: 'p1' as PlayerID });
    expect(hit.prevented).toBe(1);
    expect(hit.remainingDamage).toBe(2);
    const own = previewPreventedDamage(state, 3, 'seraph1', { targetPlayerId: 'p1' as PlayerID });
    expect(own.prevented).toBe(0);
  });

  it('looks at a face-down creature for Smoke Teller', () => {
    const steps = flatten(parseOracleTextToIR(LIVE.smoke.oracle, LIVE.smoke.name).abilities.flatMap((ability) => ability.steps || []))
      .filter((step) => step.kind === 'look_permanent');
    expect(steps).toHaveLength(1);
    const state = {
      players: [{ id: 'p1', life: 40 }, { id: 'p2', life: 40 }],
      battlefield: [{
        id: 'fd1',
        controller: 'p2',
        faceDown: true,
        card: { name: 'Secret Bear', type_line: 'Creature — Bear', oracle_text: 'Hidden text' },
      }],
    } as unknown as GameState;
    const result = applyOracleIRStepsToGameState(state, steps, {
      controllerId: 'p1' as PlayerID,
      sourceName: LIVE.smoke.name,
      targetPermanentId: 'fd1',
    } as any);
    expect(result.appliedSteps.map((step) => step.kind)).toContain('look_permanent');
    expect((result.state as any).lookedAtFaceDownByPlayer?.p1?.name).toBe('Secret Bear');
  });

  it('adds or removes each counter kind on Quarry Hauler\'s target', () => {
    const steps = flatten(parseOracleTextToIR(LIVE.quarry.oracle, LIVE.quarry.name).abilities.flatMap((ability) => ability.steps || []))
      .filter((step) => step.kind === 'targeted_player_action');
    expect(steps[0]?.action).toBe('add_or_remove_each_counter_kind');
    const state = {
      players: [{ id: 'p1', life: 40 }, { id: 'p2', life: 40 }],
      battlefield: [{
        id: 'perm1',
        controller: 'p2',
        counters: { '+1/+1': 2, charge: 1 },
        card: { name: 'Walking Ballista', type_line: 'Artifact Creature — Construct' },
      }],
    } as unknown as GameState;
    const halted = applyOracleIRStepsToGameState(state, steps, {
      controllerId: 'p1' as PlayerID,
      sourceName: LIVE.quarry.name,
      targetPermanentId: 'perm1',
    } as any);
    expect((halted.automationGaps || []).some((gap) => gap.reasonCode === 'player_choice_required' || (gap as any).classification === 'player_choice')).toBe(true);

    const applied = applyOracleIRStepsToGameState(state, steps, {
      controllerId: 'p1' as PlayerID,
      sourceName: LIVE.quarry.name,
      targetPermanentId: 'perm1',
      selectorContext: { chosenObjectIds: ['add:+1/+1', 'remove:charge'] },
    } as any);
    const perm = (applied.state.battlefield || []).find((entry: any) => entry.id === 'perm1') as any;
    expect(Number(perm?.counters?.['+1/+1'] || 0)).toBe(3);
    expect(Number(perm?.counters?.charge || 0)).toBe(0);
  });

  it('stamps Radiate copy count and folds the distinct-target rider', () => {
    const steps = flatten(parseOracleTextToIR(LIVE.radiate.oracle, LIVE.radiate.name).abilities.flatMap((ability) => ability.steps || []));
    const copy = steps.find((step) => step.kind === 'copy_spell');
    expect(copy?.copies?.kind).toBe('reference_amount');
    expect(String(copy?.raw || '')).toMatch(/each copy targets a different/i);
    expect(copy?.allowNewTargets).toBe(true);
  });
});
