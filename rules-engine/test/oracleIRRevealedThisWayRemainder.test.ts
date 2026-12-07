import { describe, expect, it } from 'vitest';
import { parseOracleTextToIR } from '../src/oracleIRParser';

// "Then put all cards revealed this way that weren't put onto the battlefield <destination>":
// "onto the battlefield" is part of the relative clause; the destination is the trailing zone.

function remainderStep(text: string, name: string): any {
  const ir = parseOracleTextToIR(text, name);
  const steps = (ir.abilities || []).flatMap((ability: any) => ability.steps || []);
  return steps.find((step: any) => step.kind === 'move_zone' && /revealed this way/i.test(String(step.raw || '')));
}

const KNICKKNACK = "When this creature enters, reveal the top X cards of your library. You may put any number of Aura cards with mana value X or less from among them onto the battlefield. Then put all cards revealed this way that weren't put onto the battlefield on the bottom of your library in a random order.";
const SAHEELI = "Improvise\nReveal the top X cards of your library. You may put any number of artifact cards with mana value X or less from among them onto the battlefield. Then put all cards revealed this way that weren't put onto the battlefield into your graveyard.";

describe('revealed-this-way remainder destination', () => {
  it("Knickknack Ouphe: the rest go to the bottom of the library, not the battlefield", () => {
    const step = remainderStep(KNICKKNACK, 'Knickknack Ouphe');
    expect(step?.what?.text).toBe("all cards revealed this way that weren't put onto the battlefield");
    expect(step?.to).toBe('library');
  });

  it("Saheeli's Directive: the rest go to the graveyard, not the battlefield", () => {
    const step = remainderStep(SAHEELI, "Saheeli's Directive");
    expect(step?.what?.text).toBe("all cards revealed this way that weren't put onto the battlefield");
    expect(step?.to).toBe('graveyard');
  });

  it('curly apostrophe parses the same', () => {
    const step = remainderStep(SAHEELI.replace(/'/g, '\u2019'), "Saheeli's Directive");
    expect(step?.to).toBe('graveyard');
  });
});
