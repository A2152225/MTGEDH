import { describe, expect, it } from 'vitest';
import { parseOracleTextToIR } from '../src/oracleIRParser';
import { applyOracleIRStepsToGameState } from '../src/oracleIRExecutor';

/**
 * AM-24: parsing and executor paths behind the self zone-move fixes (server live coverage is in
 * server/tests/am24-zone-moves.live.integration.test.ts).
 */
const card = (id: string, name: string, type_line: string, extra: any = {}) => ({ id, name, type_line, oracle_text: '', mana_cost: '{2}', cmc: 2, ...extra });
const stepsOf = (text: string, name: string) => ((parseOracleTextToIR(text, name) as any).abilities || []).flatMap((a: any) => a.steps || []);
const kinds = (steps: any[]): string[] => steps.flatMap((s: any) => [s.kind, ...kinds(s.steps || []), ...kinds(s.elseSteps || [])]);

describe('AM-24 zone-move parsing', () => {
  it('folds "A if C. Otherwise, B." into one conditional with an else branch (Bogardan Phoenix)', () => {
    const steps = stepsOf('exile it if it had a death counter on it. otherwise, return it to the battlefield under your control and put a death counter on it.', 'Bogardan Phoenix');
    expect(steps).toHaveLength(1);
    expect(steps[0].kind).toBe('conditional');
    expect(steps[0].condition.raw).toBe('it had a death counter on it');
    expect(steps[0].steps.map((s: any) => s.kind)).toEqual(['exile']);
    expect(steps[0].elseSteps.map((s: any) => s.kind)).toEqual(['move_zone', 'add_counter']);
    expect(steps[0].elseSteps[0].to).toBe('battlefield');
  });

  it('lowers a leading "at the beginning of the next end step, ..." clause to one delayed trigger (Brood of Cockroaches)', () => {
    const steps = stepsOf('at the beginning of the next end step, you lose 1 life and return this card to your hand', 'Brood of Cockroaches');
    expect(steps).toHaveLength(1);
    expect(steps[0].kind).toBe('schedule_delayed_trigger');
    expect(steps[0].timing).toBe('next_end_step');
    expect(steps[0].steps.map((s: any) => s.kind)).toEqual(['lose_life', 'move_zone']);
  });

  it('keeps a trailing-timing token copy delayed, with no immediate create_token (Ochre Jelly)', () => {
    const steps = stepsOf("if it had two or more +1/+1 counters on it, create a token that's a copy of it at the beginning of the next end step. the token enters with half that many +1/+1 counters on it, rounded down.", 'Ochre Jelly');
    const all = kinds(steps);
    expect(all).toContain('schedule_delayed_trigger');
    expect(all).not.toContain('create_token');
  });
});

describe('AM-24 zone-move execution', () => {
  const reshaper = "When this creature dies, reveal the top card of your library. You may put that card onto the battlefield if it's a permanent card with mana value 3 or less. Otherwise, put that card into your hand.";
  const reshaperState = (top: any) => ({
    id: 'g', stack: [], battlefield: [],
    players: [
      { id: 'p1', life: 40, library: [top, card('l2', 'Island', 'Basic Land — Island', { cmc: 0 })], hand: [], graveyard: [card('src', 'Matter Reshaper', 'Creature — Eldrazi', { cmc: 3 })], exile: [] },
      { id: 'p2', life: 40, library: [], hand: [], graveyard: [], exile: [] },
    ],
  } as any);
  const runReshaper = (top: any) => applyOracleIRStepsToGameState(reshaperState(top), (parseOracleTextToIR(reshaper, 'Matter Reshaper') as any).abilities[0].steps,
    { controllerId: 'p1', sourceId: 'src', sourceName: 'Matter Reshaper' } as any, { allowOptional: true } as any) as any;

  it('"if it\'s a permanent card with mana value 3 or less" puts a qualifying card onto the battlefield', () => {
    const result = runReshaper(card('t1', 'Grizzly Bears', 'Creature — Bear', { cmc: 2, mana_cost: '{1}{G}' }));
    expect(result.state.battlefield.map((p: any) => p.card?.name)).toContain('Grizzly Bears');
    expect(result.state.players[0].hand).toEqual([]);
  });

  it('the mana value bound sends a too-expensive permanent card to hand', () => {
    const result = runReshaper(card('t1', 'Hill Giant', 'Creature — Giant', { cmc: 4, mana_cost: '{3}{R}' }));
    expect(result.state.battlefield).toEqual([]);
    expect(result.state.players[0].hand.map((c: any) => c.name)).toEqual(['Hill Giant']);
  });

  it('a nonpermanent card goes to hand', () => {
    const result = runReshaper(card('t1', 'Shock', 'Instant', { cmc: 1, mana_cost: '{R}' }));
    expect(result.state.battlefield).toEqual([]);
    expect(result.state.players[0].hand.map((c: any) => c.name)).toEqual(['Shock']);
  });

  const libraryState = () => ({
    stack: [],
    players: [
      { id: 'p1', life: 40, hand: [card('h1', 'Hand Card', 'Land')], library: ['A', 'B'].map((n) => card('l' + n, n, 'Land')), graveyard: [], exile: [] },
      { id: 'p2', life: 40, hand: [], library: ['E', 'F', 'G'].map((n) => card('o' + n, n, 'Land')), graveyard: [], exile: [] },
    ],
    battlefield: [
      { id: 'src', controller: 'p1', owner: 'p1', card: card('src_card', 'Src', 'Creature — X'), counters: {} },
      { id: 'b2', controller: 'p2', owner: 'p2', card: card('b2c', 'Grizzly Bears', 'Creature — Bear'), counters: {} },
    ],
  } as any);

  it('"into its owner\'s library second from the top" settles the card at depth two (Commit)', () => {
    const steps = stepsOf("Put target spell or nonland permanent into its owner's library second from the top.", 'Commit // Memory');
    const result: any = applyOracleIRStepsToGameState(libraryState(), steps, { controllerId: 'p1', sourceId: 'src', sourceName: 'Commit // Memory', targetPermanentId: 'b2' } as any);
    expect(result.state.players[1].library.map((c: any) => c.name)).toEqual(['E', 'Grizzly Bears', 'F', 'G']);
    expect(result.state.battlefield.map((p: any) => p.id)).toEqual(['src']);
  });

  it('the "(Then put Timetwister into its owner\'s graveyard.)" reminder is done by the resolving spell itself', () => {
    const steps = stepsOf("Each player shuffles their hand and graveyard into their library, then draws seven cards. (Then put Timetwister into its owner's graveyard.)", 'Timetwister');
    const state = libraryState();
    state.battlefield = state.battlefield.filter((p: any) => p.id !== 'src');
    state.stack = [{ id: 'tw', type: 'spell', controller: 'p1', card: card('tw', 'Timetwister', 'Sorcery') }];
    const result: any = applyOracleIRStepsToGameState(state, steps, { controllerId: 'p1', sourceId: 'tw', sourceName: 'Timetwister', sourceObjectType: 'spell' } as any);
    expect(result.log.join('\n')).not.toMatch(/Skipped move zone/);
    expect(result.log.join('\n')).toMatch(/Timetwister goes to its graveyard as it finishes resolving/);
    expect(result.state.players[0].hand).toHaveLength(3);
  });
});
