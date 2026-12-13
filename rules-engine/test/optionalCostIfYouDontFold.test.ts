import { describe, expect, it } from 'vitest';
import { parseOracleTextToIR } from '../src/oracleIRParser';

// "You may <action cost>. If you don't, <effect>" folds into the unless-action-cost conditional
// (condition "not (you <cost>)", nested steps = the "if you don't" effect) so the executor can offer
// the pay-or-decline choice; non-action costs and non-cost optional steps keep their original shape.

const firstSteps = (text: string): any[] => (parseOracleTextToIR(text, 'Test Card') as any).abilities[0].steps;

describe("optional cost 'if you don't' fold", () => {
  it('folds a discard cost with a sacrifice-and-draw effect', () => {
    const steps = firstSteps("At the beginning of your upkeep, you may discard a card. If you don't, sacrifice this creature and draw a card.");
    expect(steps).toHaveLength(1);
    expect(steps[0].kind).toBe('conditional');
    expect(steps[0].condition.raw).toBe('not (you discard a card)');
    expect(steps[0].steps.map((s: any) => s.kind)).toEqual(['sacrifice', 'draw']);
  });

  it('folds a return-a-land cost with "sacrifice it"', () => {
    const steps = firstSteps("When this land enters, you may return an untapped Plains you control to its owner's hand. If you don't, sacrifice it.");
    expect(steps).toHaveLength(1);
    expect(steps[0].condition.raw).toBe("not (you return an untapped Plains you control to its owner's hand)");
    expect(steps[0].steps.map((s: any) => s.kind)).toEqual(['sacrifice']);
  });

  it('folds a sacrifice cost with a damage effect', () => {
    const steps = firstSteps("At the beginning of your upkeep, you may sacrifice an artifact. If you don't, this creature deals 2 damage to you.");
    expect(steps).toHaveLength(1);
    expect(steps[0].condition.raw).toBe('not (you sacrifice an artifact)');
    expect(steps[0].steps.map((s: any) => s.kind)).toEqual(['deal_damage']);
  });

  it('leaves a non-cost optional step unfolded', () => {
    const steps = firstSteps("When this creature enters, you may draw a card. If you don't, you gain 2 life.");
    expect(steps.some((s: any) => /^not \(/.test(String(s?.condition?.raw || '')))).toBe(false);
  });
});
