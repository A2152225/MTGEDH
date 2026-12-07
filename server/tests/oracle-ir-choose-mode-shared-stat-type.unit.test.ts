import { describe, expect, it } from 'vitest';

import { parseOracleTextToIR } from '../../rules-engine/src/oracleIRParser.js';

const WILD_SHAPE_ORACLE =
  'Choose one. Until end of turn, target creature you control has that base power and toughness, becomes that creature type, and gains that ability.\n• 1/3 Turtle with hexproof.\n• 1/5 Spider with reach.\n• 3/3 Elephant with trample.';

describe('shared that-P/T/type/ability choose_mode parse', () => {
  it('expands Wild Shape bullets into per-mode until-EOT effect steps', () => {
    const ir = parseOracleTextToIR(WILD_SHAPE_ORACLE, 'Wild Shape');
    const choose = ir.abilities.flatMap((ability) => ability.steps || []).find((step) => step.kind === 'choose_mode') as any;
    expect(choose).toBeTruthy();
    expect(choose.modes).toHaveLength(3);
    expect(choose.minModes).toBe(1);
    expect(choose.maxModes).toBe(1);
    const turtle = String(JSON.stringify(choose.modes[0]));
    expect(turtle).toMatch(/1\/3/);
    expect(turtle).toMatch(/Turtle/i);
    expect(turtle).toMatch(/hexproof/i);
    const turtleStep = (choose.modes[0].steps || [])[0] as any;
    expect(turtleStep?.kind).toBe('animate_permanent');
    expect(String(turtleStep?.target?.text || '')).toMatch(/target creature you control/i);
    expect(turtleStep?.power).toBe(1);
    expect(turtleStep?.toughness).toBe(3);
    expect(turtleStep?.duration).toBe('end_of_turn');
    expect(JSON.stringify(turtleStep?.addTypes || [])).toMatch(/Turtle/i);
    expect(JSON.stringify(turtleStep?.abilities || [])).toMatch(/hexproof/i);
    const elephant = String(JSON.stringify(choose.modes[2]));
    expect(elephant).toMatch(/3\/3/);
    expect(elephant).toMatch(/Elephant/i);
    expect(elephant).toMatch(/trample/i);
  });
});
