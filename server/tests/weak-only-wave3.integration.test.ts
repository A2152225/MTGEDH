import { describe, it, expect } from 'vitest';
import { parseOracleTextToIR } from '../../rules-engine/src/oracleIRParser.js';
import { applyOracleIRStepsToGameState } from '../../rules-engine/src/oracleIRExecutor.js';

function makeBaseState(overrides: Record<string, any> = {}): any {
  return {
    id: 'test-w3',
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

describe('AM-58 Wave 3: weak-only generic engine fixes', () => {
  it("Fell Beast's Shriek taps AND goads each opponent's chosen creature", () => {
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
    expect(Array.isArray((c2 as any).goadedBy) ? (c2 as any).goadedBy.includes('p1') : Boolean((c2 as any).goaded)).toBe(true);
  });

  it('Killing Wave sacrifices creatures when controllers decline to pay X life', () => {
    const oracle = 'For each creature, its controller sacrifices it unless they pay X life.';
    const ir = parseOracleTextToIR(oracle, 'Killing Wave');
    const spellSteps = ir.abilities.filter((a) => a.type === 'spell').flatMap((a) => a.steps);
    const state = makeBaseState({
      battlefield: [
        { id: 'c1', controller: 'p1', owner: 'p1', name: 'Bear', card: { id: 'c1c', name: 'Bear', type_line: 'Creature — Bear' }, counters: {} },
        { id: 'c2', controller: 'p2', owner: 'p2', name: 'Elf', card: { id: 'c2c', name: 'Elf', type_line: 'Creature — Elf' }, counters: {} },
      ],
    });
    const res = applyOracleIRStepsToGameState(state, spellSteps, {
      controllerId: 'p1',
      sourceName: 'Killing Wave',
      xValue: 3,
    });
    expect(res.automationGaps).toHaveLength(0);
    expect(res.state.battlefield).toHaveLength(0);
  });

  it('Enslaved Horror lets each other player return a creature card from their graveyard to the battlefield', () => {
    const oracle = 'When this creature enters, each other player may return a creature card from their graveyard to the battlefield.';
    const ir = parseOracleTextToIR(oracle, 'Enslaved Horror');
    const etb = ir.abilities.find((a) => a.type === 'triggered')!;
    const state = makeBaseState({
      players: [
        { id: 'p1', name: 'P1', life: 40, hand: [], library: [], graveyard: [], exile: [], manaPool: {} },
        { id: 'p2', name: 'P2', life: 40, hand: [], library: [], graveyard: [{ id: 'g2', name: 'Elf', type_line: 'Creature — Elf' }], exile: [], manaPool: {} },
      ],
    });
    const res = applyOracleIRStepsToGameState(state, etb.steps, { controllerId: 'p1', sourceName: 'Enslaved Horror' }, { allowOptional: true });
    expect(res.automationGaps).toHaveLength(0);
    expect(res.state.battlefield.some((b: any) => b.controller === 'p2' && b.card?.name === 'Elf')).toBe(true);
  });

  it('Deliver Unto Evil puts non-chosen graveyard cards into hand', () => {
    const oracle = 'Choose up to four target cards in your graveyard. If you control a Bolas planeswalker, return those cards to your hand. Otherwise, an opponent chooses two of them. Leave the chosen cards in your graveyard and put the rest into your hand.';
    const ir = parseOracleTextToIR(oracle, 'Deliver Unto Evil');
    const spellSteps = ir.abilities.filter((a) => a.type === 'spell').flatMap((a) => a.steps);
    const state = makeBaseState({
      players: [
        {
          id: 'p1', name: 'P1', life: 40, hand: [], library: [],
          graveyard: [
            { id: 'g1', name: 'A', type_line: 'Instant' },
            { id: 'g2', name: 'B', type_line: 'Sorcery' },
            { id: 'g3', name: 'C', type_line: 'Creature' },
            { id: 'g4', name: 'D', type_line: 'Artifact' },
          ],
          exile: [], manaPool: {},
        },
        { id: 'p2', name: 'P2', life: 40, hand: [], library: [], graveyard: [], exile: [], manaPool: {} },
      ],
    });
    const res = applyOracleIRStepsToGameState(state, spellSteps, { controllerId: 'p1', sourceName: 'Deliver Unto Evil' }, { allowOptional: true });
    expect(res.automationGaps).toHaveLength(0);
    const p1 = res.state.players.find((p: any) => p.id === 'p1')!;
    expect(p1.hand.length).toBe(2);
    expect(p1.graveyard.length).toBe(2);
  });

  it('Livio, Oathsworn Sentinel exiles target creature with an aegis counter on it', () => {
    const oracle = '{1}{W}: Choose another target creature. Its controller may exile it with an aegis counter on it.';
    const ir = parseOracleTextToIR(oracle, 'Livio, Oathsworn Sentinel');
    const act = ir.abilities.find((a) => a.type === 'activated')!;
    const state = makeBaseState({
      battlefield: [
        { id: 'livio', controller: 'p1', owner: 'p1', name: 'Livio, Oathsworn Sentinel', card: { id: 'lc', name: 'Livio, Oathsworn Sentinel', type_line: 'Legendary Creature — Human Knight' }, counters: {} },
        { id: 'ally', controller: 'p1', owner: 'p1', name: 'Bear', card: { id: 'ac', name: 'Bear', type_line: 'Creature — Bear' }, counters: {} },
      ],
    });
    const res = applyOracleIRStepsToGameState(state, act.steps, {
      controllerId: 'p1',
      sourceId: 'livio',
      sourceName: 'Livio, Oathsworn Sentinel',
      targetCreatureId: 'ally',
    }, { allowOptional: true });
    expect(res.automationGaps).toHaveLength(0);
    expect(res.state.battlefield.some((b: any) => b.id === 'ally')).toBe(false);
    const p1 = res.state.players.find((p: any) => p.id === 'p1')!;
    expect(p1.exile.some((c: any) => c.counters?.aegis === 1)).toBe(true);
  });

  it('Quarantine Field exiles up to N nonland permanents opponents control based on isolation counters', () => {
    const oracle = 'This enchantment enters with X isolation counters on it.\nWhen this enchantment enters, for each isolation counter on it, exile up to one target nonland permanent an opponent controls until this enchantment leaves the battlefield.';
    const ir = parseOracleTextToIR(oracle, 'Quarantine Field');
    const etb = ir.abilities.find((a) => a.type === 'triggered')!;
    const state = makeBaseState({
      battlefield: [
        { id: 'qf', controller: 'p1', owner: 'p1', name: 'Quarantine Field', card: { id: 'qfc', name: 'Quarantine Field', type_line: 'Enchantment' }, counters: { isolation: 2 } },
        { id: 'o1', controller: 'p2', owner: 'p2', name: 'Bear', card: { id: 'o1c', name: 'Bear', type_line: 'Creature — Bear' }, counters: {} },
        { id: 'o2', controller: 'p2', owner: 'p2', name: 'Ring', card: { id: 'o2c', name: 'Ring', type_line: 'Artifact' }, counters: {} },
      ],
    });
    const res = applyOracleIRStepsToGameState(state, etb.steps, {
      controllerId: 'p1',
      sourceId: 'qf',
      sourceName: 'Quarantine Field',
    });
    expect(res.automationGaps).toHaveLength(0);
    expect(res.state.battlefield.filter((b: any) => b.controller === 'p2')).toHaveLength(0);
  });

  it('Stronghold Gambit resolves hand card choice and puts lowest-MV creature onto battlefield', () => {
    const oracle = 'Each player chooses a card in their hand. Then each player reveals their chosen card. The owner of each creature card revealed this way with the lowest mana value puts it onto the battlefield.';
    const ir = parseOracleTextToIR(oracle, 'Stronghold Gambit');
    const spellSteps = ir.abilities.filter((a) => a.type === 'spell').flatMap((a) => a.steps);
    const state = makeBaseState({
      players: [
        { id: 'p1', name: 'P1', life: 40, hand: [{ id: 'c1', name: 'Elf', type_line: 'Creature — Elf', cmc: 1 }], library: [], graveyard: [], exile: [], manaPool: {} },
        { id: 'p2', name: 'P2', life: 40, hand: [{ id: 'c2', name: 'Dragon', type_line: 'Creature — Dragon', cmc: 6 }], library: [], graveyard: [], exile: [], manaPool: {} },
      ],
    });
    const res = applyOracleIRStepsToGameState(state, spellSteps, { controllerId: 'p1', sourceName: 'Stronghold Gambit' });
    expect(res.automationGaps).toHaveLength(0);
    expect(res.state.battlefield.some((b: any) => b.card?.name === 'Elf')).toBe(true);
  });
});
