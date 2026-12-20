import { describe, expect, it } from 'vitest';
import { parseOracleTextToIR } from '../src/oracleIRParser';

describe('end the turn IR parse', () => {
  it('parses Sundial of the Infinite with reminder text stripped', () => {
    const ir = parseOracleTextToIR(
      '{1}, {T}: End the turn. Activate only during your turn. (Exile all spells and abilities from the stack. Discard down to your maximum hand size. Damage wears off, and "this turn" and "until end of turn" effects end.)',
      'Sundial of the Infinite',
    );
    const steps = (ir.abilities || []).flatMap((ability) => ability.steps || []);
    expect(steps.map((step) => step.kind)).toEqual(['end_turn']);
  });

  it('parses Time Stop as end_turn', () => {
    const ir = parseOracleTextToIR(
      'End the turn. (Exile all spells and abilities, including this spell. The player whose turn it is discards down to their maximum hand size. Damage heals and "this turn" and "until end of turn" effects end.)',
      'Time Stop',
    );
    const steps = (ir.abilities || []).flatMap((ability) => ability.steps || []);
    expect(steps[0]).toMatchObject({ kind: 'end_turn' });
    expect(steps.filter((step) => step.kind !== 'end_turn').map((step) => ({ kind: step.kind, raw: (step as any).raw }))).toEqual([]);
  });

  it('parses Obeka as optional end_turn', () => {
    const ir = parseOracleTextToIR(
      '{T}: The player whose turn it is may end the turn. (Exile all spells and abilities from the stack. The player whose turn it is discards down to their maximum hand size. Damage wears off, and "this turn" and "until end of turn" effects end.)',
      'Obeka, Brute Chronologist',
    );
    const steps = (ir.abilities || []).flatMap((ability) => ability.steps || []);
    expect(steps).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'end_turn', optional: true }),
    ]));
  });
});
