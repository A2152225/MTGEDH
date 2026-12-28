import { describe, it, expect } from 'vitest';
import { parseOracleTextToIR } from '../../rules-engine/src/oracleIRParser.js';
import { applyOracleIRStepsToGameState } from '../../rules-engine/src/oracleIRExecutor.js';

function makeBaseState(overrides: Record<string, any> = {}): any {
  return {
    id: 'test-w2',
    format: 'commander',
    turnNumber: 1,
    activePlayer: 'p1',
    turnPlayer: 'p1',
    priority: 'p1',
    phase: 'precombatMain',
    step: 'MAIN1',
    players: [
      { id: 'p1', name: 'P1', life: 40, hand: [], library: [], graveyard: [], exile: [], manaPool: {} },
      { id: 'p2', name: 'P2', life: 40, hand: [], library: [], graveyard: [], exile: [], manaPool: {} },
    ],
    battlefield: [],
    stack: [],
    commandZone: {},
    ...overrides,
  };
}

describe('AM-58 Wave 2: weak-only generic engine fixes', () => {
  it('Galloping Lizrog puts twice as many +1/+1 counters as removed', () => {
    const oracle = 'Trample\nWhen this creature enters, you may remove any number of +1/+1 counters from among creatures you control. If you do, put twice that many +1/+1 counters on this creature.';
    const ir = parseOracleTextToIR(oracle, 'Galloping Lizrog');
    const etb = ir.abilities.find((a) => a.type === 'triggered')!;
    const state = makeBaseState({
      battlefield: [
        { id: 'liz', controller: 'p1', owner: 'p1', name: 'Galloping Lizrog', card: { id: 'lc', name: 'Galloping Lizrog', type_line: 'Creature — Frog Lizard' }, counters: {} },
        { id: 'ally', controller: 'p1', owner: 'p1', name: 'Bear', card: { id: 'ac', name: 'Bear', type_line: 'Creature — Bear' }, counters: { '+1/+1': 2 } },
      ],
    });
    const res = applyOracleIRStepsToGameState(state, etb.steps, {
      controllerId: 'p1',
      sourceId: 'liz',
      sourceName: 'Galloping Lizrog',
    }, { allowOptional: true });
    expect(res.automationGaps).toHaveLength(0);
    expect(res.state.battlefield.find((b: any) => b.id === 'liz')!.counters?.['+1/+1']).toBe(4);
  });

  it('Tinybones, Trinket Thief resolves cleanly with 0 matching opponents (no unsupported_player_selector)', () => {
    const oracle = '{4}{B}{B}: Each opponent with no cards in hand loses 10 life.';
    const ir = parseOracleTextToIR(oracle, 'Tinybones, Trinket Thief');
    const act = ir.abilities.find((a) => a.type === 'activated')!;
    const state = makeBaseState({
      players: [
        { id: 'p1', name: 'P1', life: 40, hand: [], library: [], graveyard: [], exile: [], manaPool: {} },
        { id: 'p2', name: 'P2', life: 40, hand: [{ id: 'h1', name: 'Forest', type_line: 'Basic Land — Forest' }], library: [], graveyard: [], exile: [], manaPool: {} },
      ],
    });
    const res = applyOracleIRStepsToGameState(state, act.steps, { controllerId: 'p1', sourceName: 'Tinybones, Trinket Thief' });
    expect(res.automationGaps).toHaveLength(0);
    expect(res.state.players.find((p: any) => p.id === 'p2')!.life).toBe(40);
  });

  it('Powerful Broker adds one of each existing counter kind on target permanent', () => {
    const oracle = '{T}: For each kind of counter on target permanent or player, give that permanent or player another counter of that kind.';
    const ir = parseOracleTextToIR(oracle, 'Powerful Broker');
    const act = ir.abilities.find((a) => a.type === 'activated')!;
    const state = makeBaseState({
      battlefield: [
        { id: 'pw1', controller: 'p1', owner: 'p1', name: 'Walker', card: { id: 'pwc', name: 'Walker', type_line: 'Planeswalker' }, counters: { loyalty: 3, '+1/+1': 2 } },
      ],
    });
    const res = applyOracleIRStepsToGameState(state, act.steps, {
      controllerId: 'p1',
      sourceName: 'Powerful Broker',
      targetPermanentId: 'pw1',
    });
    expect(res.automationGaps).toHaveLength(0);
    const pw = res.state.battlefield.find((b: any) => b.id === 'pw1')!;
    expect(pw.counters.loyalty).toBe(4);
    expect(pw.counters['+1/+1']).toBe(3);
  });

  it('Watchers of the Dead keeps two cards in each opponent graveyard and exiles the rest', () => {
    const oracle = 'Exile this creature: Each opponent chooses two cards in their graveyard and exiles the rest.';
    const ir = parseOracleTextToIR(oracle, 'Watchers of the Dead');
    const act = ir.abilities.find((a) => a.type === 'activated')!;
    const state = makeBaseState({
      players: [
        { id: 'p1', name: 'P1', life: 40, hand: [], library: [], graveyard: [], exile: [], manaPool: {} },
        {
          id: 'p2', name: 'P2', life: 40, hand: [], library: [],
          graveyard: [
            { id: 'g1', name: 'A', type_line: 'Instant' },
            { id: 'g2', name: 'B', type_line: 'Sorcery' },
            { id: 'g3', name: 'C', type_line: 'Creature' },
            { id: 'g4', name: 'D', type_line: 'Artifact' },
          ],
          exile: [], manaPool: {},
        },
      ],
    });
    const res = applyOracleIRStepsToGameState(state, act.steps, { controllerId: 'p1', sourceName: 'Watchers of the Dead' });
    expect(res.automationGaps).toHaveLength(0);
    const p2 = res.state.players.find((p: any) => p.id === 'p2')!;
    expect(p2.graveyard).toHaveLength(2);
    expect(p2.exile).toHaveLength(2);
  });

  it('Appetite for Brains exiles a card with mana value 4 or greater from target opponent hand', () => {
    const oracle = 'Target opponent reveals their hand. You choose a card from it with mana value 4 or greater and exile that card.';
    const ir = parseOracleTextToIR(oracle, 'Appetite for Brains');
    const spell = ir.abilities.find((a) => a.type === 'spell')!;
    const state = makeBaseState({
      players: [
        { id: 'p1', name: 'P1', life: 40, hand: [], library: [], graveyard: [], exile: [], manaPool: {} },
        {
          id: 'p2', name: 'P2', life: 40,
          hand: [
            { id: 'small', name: 'Opt', type_line: 'Instant', cmc: 1 },
            { id: 'big', name: 'Wrath', type_line: 'Sorcery', cmc: 4 },
          ],
          library: [], graveyard: [], exile: [], manaPool: {},
        },
      ],
    });
    const res = applyOracleIRStepsToGameState(state, spell.steps, {
      controllerId: 'p1',
      sourceName: 'Appetite for Brains',
      targetPlayerId: 'p2',
    });
    expect(res.automationGaps).toHaveLength(0);
    const p2 = res.state.players.find((p: any) => p.id === 'p2')!;
    expect(p2.exile.some((c: any) => c.id === 'big')).toBe(true);
    expect(p2.hand.some((c: any) => c.id === 'small')).toBe(true);
  });

  it('Bamboozle puts two revealed top cards into target player graveyard and rest on top', () => {
    const oracle = "Target player reveals the top four cards of their library. You choose two of those cards and put them into that player's graveyard. Put the rest on top of their library in any order.";
    const ir = parseOracleTextToIR(oracle, 'Bamboozle');
    const spell = ir.abilities.find((a) => a.type === 'spell')!;
    const state = makeBaseState({
      players: [
        { id: 'p1', name: 'P1', life: 40, hand: [], library: [], graveyard: [], exile: [], manaPool: {} },
        {
          id: 'p2', name: 'P2', life: 40, hand: [],
          library: [
            { id: 'l1', name: 'C1', type_line: 'Instant' },
            { id: 'l2', name: 'C2', type_line: 'Sorcery' },
            { id: 'l3', name: 'C3', type_line: 'Creature' },
            { id: 'l4', name: 'C4', type_line: 'Artifact' },
          ],
          graveyard: [], exile: [], manaPool: {},
        },
      ],
    });
    const res = applyOracleIRStepsToGameState(state, spell.steps, {
      controllerId: 'p1',
      sourceName: 'Bamboozle',
      targetPlayerId: 'p2',
    });
    expect(res.automationGaps).toHaveLength(0);
    const p2 = res.state.players.find((p: any) => p.id === 'p2')!;
    expect(p2.graveyard).toHaveLength(2);
    expect(p2.library).toHaveLength(2);
  });

  it('Eye of Doom puts a doom counter on a nonland permanent for each player', () => {
    const oracle = 'When this artifact enters, each player chooses a nonland permanent and puts a doom counter on it.';
    const ir = parseOracleTextToIR(oracle, 'Eye of Doom');
    const etb = ir.abilities.find((a) => a.type === 'triggered')!;
    const state = makeBaseState({
      battlefield: [
        { id: 'eod', controller: 'p1', owner: 'p1', name: 'Eye of Doom', card: { id: 'eodc', name: 'Eye of Doom', type_line: 'Artifact' }, counters: {} },
        { id: 'c2', controller: 'p2', owner: 'p2', name: 'Bear', card: { id: 'c2c', name: 'Bear', type_line: 'Creature — Bear' }, counters: {} },
      ],
    });
    const res = applyOracleIRStepsToGameState(state, etb.steps, { controllerId: 'p1', sourceId: 'eod', sourceName: 'Eye of Doom' });
    expect(res.automationGaps).toHaveLength(0);
    const totalDoom = res.state.battlefield.reduce((s: number, b: any) => s + Number(b.counters?.doom || 0), 0);
    expect(totalDoom).toBe(2);
  });

  it("Patriarch's Bidding returns creature cards of chosen types from graveyards to battlefield", () => {
    const oracle = 'Each player chooses a creature type. Each player returns all creature cards of a type chosen this way from their graveyard to the battlefield.';
    const ir = parseOracleTextToIR(oracle, "Patriarch's Bidding");
    const spell = ir.abilities.find((a) => a.type === 'spell')!;
    const state = makeBaseState({
      players: [
        { id: 'p1', name: 'P1', life: 40, hand: [], library: [], graveyard: [{ id: 'z1', name: 'Zombie', type_line: 'Creature — Zombie' }], exile: [], manaPool: {} },
        { id: 'p2', name: 'P2', life: 40, hand: [], library: [], graveyard: [{ id: 'e1', name: 'Elf', type_line: 'Creature — Elf' }], exile: [], manaPool: {} },
      ],
    });
    const res = applyOracleIRStepsToGameState(state, spell.steps, { controllerId: 'p1', sourceName: "Patriarch's Bidding" });
    expect(res.automationGaps).toHaveLength(0);
    expect(res.state.battlefield.length).toBeGreaterThanOrEqual(2);
  });

  it('Harsh Mercy destroys creatures not of a chosen creature type', () => {
    const oracle = "Each player chooses a creature type. Destroy all creatures that aren't of a type chosen this way. They can't be regenerated.";
    const ir = parseOracleTextToIR(oracle, 'Harsh Mercy');
    const spellSteps = ir.abilities.filter((a) => a.type === 'spell').flatMap((a) => a.steps);
    const state = makeBaseState({
      battlefield: [
        { id: 'b1', controller: 'p1', owner: 'p1', name: 'Bear 1', card: { id: 'b1c', name: 'Bear 1', type_line: 'Creature — Bear' }, counters: {} },
        { id: 'b2', controller: 'p1', owner: 'p1', name: 'Bear 2', card: { id: 'b2c', name: 'Bear 2', type_line: 'Creature — Bear' }, counters: {} },
        { id: 'g1', controller: 'p1', owner: 'p1', name: 'Goblin', card: { id: 'g1c', name: 'Goblin', type_line: 'Creature — Goblin' }, counters: {} },
        { id: 'e1', controller: 'p2', owner: 'p2', name: 'Elf', card: { id: 'e1c', name: 'Elf', type_line: 'Creature — Elf' }, counters: {} },
      ],
    });
    const res = applyOracleIRStepsToGameState(state, spellSteps, { controllerId: 'p1', sourceName: 'Harsh Mercy' });
    expect(res.automationGaps).toHaveLength(0);
    // p1 chooses Bear, p2 chooses Elf -> Goblin destroyed, Bears and Elf survive
    expect(res.state.battlefield.some((b: any) => b.id === 'g1')).toBe(false);
    expect(res.state.battlefield.some((b: any) => b.id === 'b1')).toBe(true);
    expect(res.state.battlefield.some((b: any) => b.id === 'e1')).toBe(true);
  });

  it("Fell Beast's Shriek taps and goads each opponent's chosen creature", () => {
    const oracle = 'Each opponent chooses a creature they control. Tap and goad the chosen creatures.';
    const ir = parseOracleTextToIR(oracle, "Fell Beast's Shriek");
    const spellSteps = ir.abilities.filter((a) => a.type === 'spell').flatMap((a) => a.steps);
    const state = makeBaseState({
      battlefield: [
        { id: 'c2', controller: 'p2', owner: 'p2', name: 'Bear', tapped: false, card: { id: 'c2c', name: 'Bear', type_line: 'Creature — Bear' }, counters: {} },
      ],
    });
    const res = applyOracleIRStepsToGameState(state, spellSteps, { controllerId: 'p1', sourceName: "Fell Beast's Shriek" });
    expect(res.automationGaps).toHaveLength(0);
    const c2 = res.state.battlefield.find((b: any) => b.id === 'c2')!;
    expect(c2.tapped).toBe(true);
  });

  it('Call to the Void destroys creatures chosen by each player', () => {
    const oracle = "Each player secretly chooses a creature they control and a creature they don't control. Then those choices are revealed. Destroy each creature chosen this way.";
    const ir = parseOracleTextToIR(oracle, 'Call to the Void');
    const spellSteps = ir.abilities.filter((a) => a.type === 'spell').flatMap((a) => a.steps);
    const state = makeBaseState({
      battlefield: [
        { id: 'c1', controller: 'p1', owner: 'p1', name: 'Bear', card: { id: 'c1c', name: 'Bear', type_line: 'Creature — Bear' }, counters: {} },
        { id: 'c2', controller: 'p2', owner: 'p2', name: 'Elf', card: { id: 'c2c', name: 'Elf', type_line: 'Creature — Elf' }, counters: {} },
      ],
    });
    const res = applyOracleIRStepsToGameState(state, spellSteps, { controllerId: 'p1', sourceName: 'Call to the Void' });
    expect(res.automationGaps).toHaveLength(0);
    expect(res.state.battlefield).toHaveLength(0);
  });

  it('Order of Succession transfers control of chosen creatures', () => {
    const oracle = 'Choose left or right. Starting with you and proceeding in the chosen direction, each player chooses a creature controlled by the next player in that direction. Each player gains control of the creature they chose.';
    const ir = parseOracleTextToIR(oracle, 'Order of Succession');
    const spell = ir.abilities.find((a) => a.type === 'spell')!;
    const state = makeBaseState({
      battlefield: [
        { id: 'c1', controller: 'p1', owner: 'p1', name: 'Bear', card: { id: 'c1c', name: 'Bear', type_line: 'Creature — Bear' }, counters: {} },
        { id: 'c2', controller: 'p2', owner: 'p2', name: 'Elf', card: { id: 'c2c', name: 'Elf', type_line: 'Creature — Elf' }, counters: {} },
      ],
    });
    const res = applyOracleIRStepsToGameState(state, spell.steps, { controllerId: 'p1', sourceName: 'Order of Succession' });
    expect(res.automationGaps).toHaveLength(0);
    expect(res.state.battlefield.find((b: any) => b.id === 'c1')!.controller).toBe('p2');
    expect(res.state.battlefield.find((b: any) => b.id === 'c2')!.controller).toBe('p1');
  });
});
