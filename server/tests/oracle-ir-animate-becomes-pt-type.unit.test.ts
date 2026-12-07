import { describe, expect, it } from 'vitest';

import { parseOracleTextToIR } from '../../rules-engine/src/oracleIRParser.js';

const HUNTED_TEXT =
  "Choose up to four target creatures you don't control. For each of them, that creature's controller faces a villainous choice — That creature becomes a 1/1 white Human creature and loses all abilities, or you create a token that's a copy of it.";

describe('indefinite becomes N/M type creature parse', () => {
  it('parses the Hunted 1/1 Human branch as a static animate_permanent', () => {
    const ir = parseOracleTextToIR(HUNTED_TEXT, 'Hunted by The Family');
    const choose = ir.abilities.flatMap((ability) => ability.steps || []).find((step) => step.kind === 'choose_mode') as any;
    const human = (choose?.modes || []).find((mode: any) => /1\/1/.test(String(mode?.label || mode?.raw || '')));
    expect(human, `modes=${JSON.stringify(choose?.modes || [])}`).toBeTruthy();
    const animate = (human.steps || []).find((step: any) => step.kind === 'animate_permanent');
    expect(animate, `steps=${JSON.stringify(human.steps || [])}`).toBeTruthy();
    expect(animate.power).toBe(1);
    expect(animate.toughness).toBe(1);
    expect(animate.duration).toBe('static');
    const types = (animate.addTypes || []).map((type: string) => String(type).toLowerCase());
    expect(types).toContain('human');
    expect(types).toContain('creature');
    const colors = (animate.colors || []).map((color: string) => String(color).toUpperCase());
    expect(colors).toContain('W');
  });
});
