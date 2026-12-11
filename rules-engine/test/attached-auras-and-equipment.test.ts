import { describe, expect, it } from 'vitest';

import { applyOracleIRStepsToGameState, buildOracleIRExecutionContext } from '../src/oracleIRExecutor.js';
import { parseOracleTextToIR } from '../src/oracleIRParser.js';

const p1 = 'p1';
const p2 = 'p2';

describe('destroy all Auras and Equipment attached to target creature', () => {
  it('removes the chosen creature\'s aura and equipment and leaves another creature\'s aura', () => {
    const ir = parseOracleTextToIR('Destroy all Auras and Equipment attached to target creature.', 'Strip Bare');
    const steps = (ir.abilities || []).flatMap((ability) => ability.steps || []);
    expect(steps.map((step) => step.kind)).toEqual(['destroy']);
    expect(String((steps[0] as { target?: { text?: string } }).target?.text || '')).toMatch(/auras and equipment/i);

    const state = {
      id: 'strip-bare',
      players: [
        { id: p1, life: 40, hand: [], library: [], graveyard: [], exile: [] },
        { id: p2, life: 40, hand: [], library: [], graveyard: [], exile: [] },
      ],
      battlefield: [
        { id: 'bear', controller: p1, owner: p1, type_line: 'Creature — Bear', card: { id: 'bear-card', name: 'Grizzly Bears', type_line: 'Creature — Bear' } },
        {
          id: 'aura',
          controller: p1,
          owner: p1,
          attachedTo: 'bear',
          type_line: 'Enchantment — Aura',
          card: { id: 'aura-card', name: 'Sweep Aura', type_line: 'Enchantment — Aura' },
        },
        {
          id: 'blade',
          controller: p1,
          owner: p1,
          attachedTo: 'bear',
          type_line: 'Artifact — Equipment',
          card: { id: 'blade-card', name: 'Sweep Blade', type_line: 'Artifact — Equipment' },
        },
        { id: 'giant', controller: p2, owner: p2, type_line: 'Creature — Giant', card: { id: 'giant-card', name: 'Hill Giant', type_line: 'Creature — Giant' } },
        {
          id: 'other-aura',
          controller: p2,
          owner: p2,
          attachedTo: 'giant',
          type_line: 'Enchantment — Aura',
          card: { id: 'other-aura-card', name: 'Other Aura', type_line: 'Enchantment — Aura' },
        },
      ],
      stack: [],
    } as any;
    const result = applyOracleIRStepsToGameState(
      state,
      steps,
      buildOracleIRExecutionContext({ controllerId: p1, sourceName: 'Strip Bare' }, { targetCreatureId: 'bear' }),
    );
    expect((result.automationGaps || []).map((gap) => gap.reasonCode)).toEqual([]);
    const ids = (result.state.battlefield || []).map((perm) => perm.id).sort();
    expect(ids).toEqual(['bear', 'giant', 'other-aura']);
  });
});
