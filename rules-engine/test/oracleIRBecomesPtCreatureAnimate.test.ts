import { describe, expect, it } from 'vitest';
import { parseOracleTextToIR } from '../src/oracleIRParser';

// "Until end of turn, X becomes a N/M <types> creature ..." must parse to a clean animate step:
// the subject without the duration prefix, real card types (no "with"/"trample"/"still" words),
// keywords as abilities, and an end-of-turn duration.

function firstStep(text: string, name: string): any {
  const ir = parseOracleTextToIR(text, name);
  return (ir.abilities || []).flatMap((ability: any) => ability.steps || [])[0];
}

describe('becomes N/M creature animation parse', () => {
  it('Xanthic Statue: this artifact becomes an 8/8 Golem artifact creature with trample until end of turn', () => {
    const step = firstStep('{5}: Until end of turn, this artifact becomes an 8/8 Golem artifact creature with trample.', 'Xanthic Statue');
    expect(step.kind).toBe('animate_permanent');
    expect(step.target?.text ?? step.target?.raw ?? '').not.toMatch(/until end of turn/i);
    expect(step.addTypes).toEqual(['Golem', 'Artifact', 'Creature']);
    expect(step.abilities).toEqual(['trample']);
    expect(step.power).toBe(8);
    expect(step.toughness).toBe(8);
    expect(step.duration).toBe('end_of_turn');
  });

  it("Animate Land: target land becomes a 3/3 creature that's still a land until end of turn", () => {
    const step = firstStep("Until end of turn, target land becomes a 3/3 creature that's still a land.", 'Animate Land');
    expect(step.kind).toBe('animate_permanent');
    expect(step.addTypes).toEqual(['Creature']);
    expect(step.duration).toBe('end_of_turn');
    expect(JSON.stringify(step.target)).toMatch(/target land/i);
    expect(JSON.stringify(step.target)).not.toMatch(/until end of turn/i);
  });

  it('The Mechanist: target artifact token you control becomes a 3/1 Construct artifact creature with flying', () => {
    const step = firstStep('{T}: Until end of turn, target artifact token you control becomes a 3/1 Construct artifact creature with flying.', 'The Mechanist, Aerial Artisan');
    expect(step.kind).toBe('animate_permanent');
    expect(step.addTypes).toEqual(['Construct', 'Artifact', 'Creature']);
    expect(step.abilities).toEqual(['flying']);
    expect(step.duration).toBe('end_of_turn');
  });

  it('a quoted granted ability is not claimed as a clean animation (Genju of the Fens)', () => {
    const step = firstStep('{2}: Until end of turn, enchanted Swamp becomes a 2/2 black Spirit creature with "{B}: This creature gets +1/+1 until end of turn." It\'s still a land.', 'Genju of the Fens');
    if (step.kind === 'animate_permanent') {
      expect(step.addTypes || []).not.toContain('with');
      expect(step.addTypes || []).not.toContain('still');
    }
  });
});
