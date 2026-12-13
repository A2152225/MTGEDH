import { describe, it, expect } from 'vitest';
import { parseOracleTextToIR } from '../src/oracleIRParser';

// A "Choose <thing>." setup sentence and the sentences that read its answer stay one ability (Winding Way, Abundant
// Harvest), while modal "Choose one \u2014" bullets keep their own structure.
describe('choice setup sentence merge', () => {
  it('keeps "Choose creature or land. Reveal ..." as one spell ability with the choice first', () => {
    const ir = parseOracleTextToIR('Choose creature or land. Reveal the top four cards of your library. Put all cards of the chosen type revealed this way into your hand and the rest into your graveyard.', 'Winding Way');
    expect(ir.abilities.length).toBe(1);
    expect(String((ir.abilities[0].steps[0] as any).kind)).toBe('player_choice');
    expect(ir.abilities[0].steps.length).toBeGreaterThan(1);
  });

  it('keeps "Choose land or nonland. Reveal ..." as one spell ability', () => {
    const ir = parseOracleTextToIR('Choose land or nonland. Reveal cards from the top of your library until you reveal a card of the chosen kind. Put that card into your hand and the rest on the bottom of your library in a random order.', 'Abundant Harvest');
    expect(ir.abilities.length).toBe(1);
  });

  it('leaves a "Choose target creature." sentence to the target parse (Drown in Filth keeps a numeric mill)', () => {
    const ir = parseOracleTextToIR('Choose target creature. Mill four cards, then that creature gets -1/-1 until end of turn for each land card in your graveyard.', 'Drown in Filth');
    const steps = ir.abilities.flatMap((a: any) => a.steps);
    expect(steps.map((s: any) => s.kind)).toEqual(['choose_target_creature', 'mill', 'modify_pt']);
    expect(JSON.stringify(ir.abilities)).not.toContain('"unknown"');
  });

  it('does not merge across a modal "Choose one" header', () => {
    const ir = parseOracleTextToIR('Choose one \u2014\n\u2022 Draw a card.\n\u2022 You gain 3 life.', 'Modal');
    const modal = JSON.stringify(ir.abilities);
    expect(modal).toContain('Draw a card');
    expect(modal).toContain('gain 3 life');
  });
});
