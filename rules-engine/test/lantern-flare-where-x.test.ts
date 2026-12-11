import { describe, expect, it } from 'vitest';

import { getMarkedDamage } from '../../shared/src/markedDamage.js';
import { applyOracleIRStepsToGameState, buildOracleIRExecutionContext } from '../src/oracleIRExecutor.js';
import { parseOracleTextToIR } from '../src/oracleIRParser.js';

const ORACLE =
  'Cleave {X}{R}{W} (You may cast this spell for its cleave cost. If you do, remove the words in square brackets.)\nLantern Flare deals X damage to target creature or planeswalker and you gain X life. [X is the number of creatures you control.]';

describe('Lantern Flare unpaid cleave defines X', () => {
  it('deals and gains life equal to the number of creatures you control', () => {
    const ir = parseOracleTextToIR(ORACLE, 'Lantern Flare');
    const spell = ir.abilities.find((ability) => ability.type === 'spell');
    expect(spell?.steps?.map((step) => step.kind)).toEqual(['deal_damage', 'gain_life']);
    expect(spell?.steps?.every((step) => (step as { whereX?: { raw?: string } }).whereX?.raw === 'the number of creatures you control')).toBe(true);
    expect(ir.abilities.some((ability) => /x is the number/i.test(String((ability as { effectText?: string }).effectText || '')))).toBe(false);

    const state = {
      id: 'lantern',
      players: [
        { id: 'p1', life: 40, hand: [], library: [], graveyard: [], exile: [] },
        { id: 'p2', life: 40, hand: [], library: [], graveyard: [], exile: [] },
      ],
      battlefield: [
        { id: 'bear', controller: 'p1', owner: 'p1', type_line: 'Creature — Bear', card: { name: 'Grizzly Bears', type_line: 'Creature — Bear' } },
        { id: 'memnite', controller: 'p1', owner: 'p1', type_line: 'Artifact Creature — Construct', card: { name: 'Memnite', type_line: 'Artifact Creature — Construct' } },
        { id: 'giant', controller: 'p2', owner: 'p2', toughness: 4, type_line: 'Creature — Giant', card: { name: 'Hill Giant', type_line: 'Creature — Giant', toughness: '4' } },
      ],
      stack: [],
    } as any;
    const result = applyOracleIRStepsToGameState(
      state,
      spell?.steps || [],
      buildOracleIRExecutionContext(
        { controllerId: 'p1', sourceName: 'Lantern Flare', targetCreatureId: 'giant', targetPermanentId: 'giant' },
        { targetCreatureId: 'giant', targetPermanentId: 'giant' },
      ),
    );
    expect((result.automationGaps || []).map((gap) => gap.reasonCode)).toEqual([]);
    expect((result.state.players || []).find((player) => player.id === 'p1')?.life).toBe(42);
    const marked = (id: string) => getMarkedDamage(
      (result.state.battlefield || []).find((perm) => perm.id === id),
    );
    expect({ bear: marked('bear'), memnite: marked('memnite'), giant: marked('giant') }).toEqual({
      bear: 0,
      memnite: 0,
      giant: 2,
    });
  });
});
