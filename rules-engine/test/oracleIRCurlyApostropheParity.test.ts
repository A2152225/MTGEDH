import { describe, expect, it } from 'vitest';
import { parseOracleTextToIR } from '../src/oracleIRParser';

// Oracle text uses the right single quotation mark (U+2019) as its apostrophe. Several residual
// guards, the "that's still a land" animation clause and the where-X aliases once held a broken
// copy of that character (U+FFFD or its mojibake), so the curly spelling could parse differently
// from the straight one. Each pair must parse to the same steps.

function stepShape(text: string, name: string): string[] {
  const ir = parseOracleTextToIR(text, name);
  return (ir.abilities || []).flatMap((ability: any) =>
    (ability.steps || []).map((step: any) => `${step.kind}${step.optional ? '?' : ''}`),
  );
}

const PAIRS: ReadonlyArray<readonly [string, string]> = [
  ['Terror', "Destroy target creature. It can't be regenerated."],
  ['Hallowed Burial', "Put all creatures on the bottom of their owners' libraries."],
  ['Thermokarst Test', "Target snow permanent isn't snow until end of turn."],
  ['Animate Test', "Until end of turn, target land you control becomes a 3/3 Elemental creature with haste that's still a land."],
  ['Mind Test', "Target creature gets +X/+0 until end of turn, where X is the number of cards in target opponent's hand."],
  ['Return Test', "That player returns a land they control to its owner's hand."],
];

describe('curly apostrophe (U+2019) parses like the straight apostrophe', () => {
  for (const [name, straight] of PAIRS) {
    it(name, () => {
      const curly = straight.replace(/'/g, '\u2019');
      expect(curly).not.toBe(straight);
      const expected = stepShape(straight, name);
      expect(expected.length).toBeGreaterThan(0);
      expect(stepShape(curly, name)).toEqual(expected);
    });
  }
});
