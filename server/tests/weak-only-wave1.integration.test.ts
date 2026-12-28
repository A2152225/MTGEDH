import { describe, it, expect } from 'vitest';
import { parseOracleTextToIR } from '../../rules-engine/src/oracleIRParser.js';
import { applyOracleIRStepsToGameState } from '../../rules-engine/src/oracleIRExecutor.js';
import { resolveOracleIrSetPowerToughness } from '../src/state/modules/oracleIrSetPowerToughness.js';

function makeBaseState(overrides: Record<string, any> = {}): any {
  return {
    id: 'test-game',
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

describe('AM-58 Wave 1: weak-only newly_broken generic engine fixes', () => {
  it('Evra, Halcyon Witness exchanges controller life total with power', () => {
    const oracle = "Lifelink\n{4}: Exchange your life total with Evra's power.";
    const ir = parseOracleTextToIR(oracle, 'Evra, Halcyon Witness');
    const activated = ir.abilities.find((a) => a.type === 'activated')!;
    const state = makeBaseState({
      battlefield: [
        {
          id: 'evra-1',
          controller: 'p1',
          owner: 'p1',
          name: 'Evra, Halcyon Witness',
          basePower: 4,
          baseToughness: 4,
          card: { id: 'evra-c', name: 'Evra, Halcyon Witness', type_line: 'Legendary Creature — Avatar', power: '4', toughness: '4' },
          counters: {},
          modifiers: [],
        },
      ],
    });
    const res = applyOracleIRStepsToGameState(state, activated.steps, {
      controllerId: 'p1',
      sourceId: 'evra-1',
      sourceName: 'Evra, Halcyon Witness',
    });
    expect(res.automationGaps).toHaveLength(0);
    const p1 = res.state.players.find((p: any) => p.id === 'p1')!;
    expect(p1.life).toBe(4);
    const evra = res.state.battlefield.find((b: any) => b.id === 'evra-1')!;
    expect(resolveOracleIrSetPowerToughness(evra)?.power).toBe(40);
  });

  it('Tree of Perdition exchanges target opponent life total with toughness', () => {
    const oracle = "Defender\n{T}: Exchange target opponent's life total with this creature's toughness.";
    const ir = parseOracleTextToIR(oracle, 'Tree of Perdition');
    const activated = ir.abilities.find((a) => a.type === 'activated')!;
    const state = makeBaseState({
      battlefield: [
        {
          id: 'tree-1',
          controller: 'p1',
          owner: 'p1',
          name: 'Tree of Perdition',
          basePower: 0,
          baseToughness: 13,
          card: { id: 'tree-c', name: 'Tree of Perdition', type_line: 'Creature — Plant', power: '0', toughness: '13' },
          counters: {},
          modifiers: [],
        },
      ],
    });
    const res = applyOracleIRStepsToGameState(state, activated.steps, {
      controllerId: 'p1',
      sourceId: 'tree-1',
      sourceName: 'Tree of Perdition',
      targetPlayerId: 'p2',
    });
    expect(res.automationGaps).toHaveLength(0);
    const p2 = res.state.players.find((p: any) => p.id === 'p2')!;
    expect(p2.life).toBe(13);
    const tree = res.state.battlefield.find((b: any) => b.id === 'tree-1')!;
    expect(resolveOracleIrSetPowerToughness(tree)?.toughness).toBe(40);
  });

  it('Tree of Redemption exchanges controller life total with toughness', () => {
    const oracle = "Defender\n{T}: Exchange your life total with this creature's toughness.";
    const ir = parseOracleTextToIR(oracle, 'Tree of Redemption');
    const activated = ir.abilities.find((a) => a.type === 'activated')!;
    const state = makeBaseState({
      battlefield: [
        {
          id: 'tree-2',
          controller: 'p1',
          owner: 'p1',
          name: 'Tree of Redemption',
          basePower: 0,
          baseToughness: 13,
          card: { id: 'tree-2c', name: 'Tree of Redemption', type_line: 'Creature — Plant', power: '0', toughness: '13' },
          counters: {},
          modifiers: [],
        },
      ],
    });
    const res = applyOracleIRStepsToGameState(state, activated.steps, {
      controllerId: 'p1',
      sourceId: 'tree-2',
      sourceName: 'Tree of Redemption',
    });
    expect(res.automationGaps).toHaveLength(0);
    const p1 = res.state.players.find((p: any) => p.id === 'p1')!;
    expect(p1.life).toBe(13);
    const tree = res.state.battlefield.find((b: any) => b.id === 'tree-2')!;
    expect(resolveOracleIrSetPowerToughness(tree)?.toughness).toBe(40);
  });

  it('Aether Snap removes all counters from all permanents and exiles all tokens', () => {
    const oracle = 'Remove all counters from all permanents and exile all tokens.';
    const ir = parseOracleTextToIR(oracle, 'Aether Snap');
    const spell = ir.abilities.find((a) => a.type === 'spell')!;
    const state = makeBaseState({
      battlefield: [
        {
          id: 'pw-1',
          controller: 'p2',
          owner: 'p2',
          name: 'Sweep Walker',
          card: { id: 'pw-c', name: 'Sweep Walker', type_line: 'Planeswalker' },
          counters: { loyalty: 4 },
        },
        {
          id: 'tok-1',
          controller: 'p2',
          owner: 'p2',
          name: 'Goblin',
          isToken: true,
          card: { id: 'tok-c', name: 'Goblin', type_line: 'Token Creature — Goblin' },
          counters: {},
        },
      ],
    });
    const res = applyOracleIRStepsToGameState(state, spell.steps, {
      controllerId: 'p1',
      sourceName: 'Aether Snap',
    });
    expect(res.automationGaps).toHaveLength(0);
    const pw = res.state.battlefield.find((b: any) => b.id === 'pw-1')!;
    expect(pw.counters?.loyalty ?? 0).toBe(0);
    expect(res.state.battlefield.some((b: any) => b.id === 'tok-1')).toBe(false);
  });

  it('Leech Bonder moves a counter from target creature onto a second target creature', () => {
    const oracle = 'This creature enters with two -1/-1 counters on it.\n{U}, {Q}: Move a counter from target creature onto a second target creature.';
    const ir = parseOracleTextToIR(oracle, 'Leech Bonder');
    const activated = ir.abilities.find((a) => a.type === 'activated')!;
    const state = makeBaseState({
      battlefield: [
        { id: 'c1', controller: 'p1', owner: 'p1', name: 'Leech Bonder', card: { id: 'c1c', name: 'Leech Bonder', type_line: 'Creature — Merfolk Soldier' }, counters: { '-1/-1': 2 } },
        { id: 'c2', controller: 'p2', owner: 'p2', name: 'Bear', card: { id: 'c2c', name: 'Bear', type_line: 'Creature — Bear' }, counters: {} },
      ],
    });
    const res = applyOracleIRStepsToGameState(state, activated.steps, {
      controllerId: 'p1',
      sourceId: 'c1',
      sourceName: 'Leech Bonder',
      selectorContext: { chosenObjectIds: ['c1', 'c2'] },
    });
    expect(res.automationGaps).toHaveLength(0);
    expect(res.state.battlefield.find((b: any) => b.id === 'c1')!.counters['-1/-1']).toBe(1);
    expect(res.state.battlefield.find((b: any) => b.id === 'c2')!.counters['-1/-1']).toBe(1);
  });

  it('Resourceful Defense moves any number of counters between permanents you control', () => {
    const oracle = '{4}{W}: Move any number of counters from target permanent you control onto a second target permanent you control.';
    const ir = parseOracleTextToIR(oracle, 'Resourceful Defense');
    const activated = ir.abilities.find((a) => a.type === 'activated')!;
    const state = makeBaseState({
      battlefield: [
        { id: 'p1-a', controller: 'p1', owner: 'p1', name: 'Walker', card: { id: 'a', name: 'Walker', type_line: 'Planeswalker' }, counters: { loyalty: 3, '+1/+1': 1 } },
        { id: 'p1-b', controller: 'p1', owner: 'p1', name: 'Bear', card: { id: 'b', name: 'Bear', type_line: 'Creature' }, counters: {} },
      ],
    });
    const res = applyOracleIRStepsToGameState(state, activated.steps, {
      controllerId: 'p1',
      sourceName: 'Resourceful Defense',
      selectorContext: { chosenObjectIds: ['p1-a', 'p1-b'] },
    });
    expect(res.automationGaps).toHaveLength(0);
    expect(res.state.battlefield.find((b: any) => b.id === 'p1-a')!.counters?.loyalty ?? 0).toBe(0);
    expect(res.state.battlefield.find((b: any) => b.id === 'p1-b')!.counters?.loyalty).toBe(3);
    expect(res.state.battlefield.find((b: any) => b.id === 'p1-b')!.counters?.['+1/+1']).toBe(1);
  });

  it('Azra Bladeseeker resolves "each player on your team" cleanly', () => {
    const oracle = 'When this creature enters, each player on your team may discard a card, then each player who discarded a card this way draws a card.';
    const ir = parseOracleTextToIR(oracle, 'Azra Bladeseeker');
    const triggered = ir.abilities.find((a) => a.type === 'triggered')!;
    const state = makeBaseState({
      players: [
        {
          id: 'p1', name: 'P1', life: 40,
          hand: [{ id: 'h1', name: 'Forest', type_line: 'Basic Land — Forest' }],
          library: [{ id: 'l1', name: 'Mountain', type_line: 'Basic Land — Mountain' }],
          graveyard: [], exile: [], manaPool: {},
        },
        { id: 'p2', name: 'P2', life: 40, hand: [], library: [], graveyard: [], exile: [], manaPool: {} },
      ],
    });
    const res = applyOracleIRStepsToGameState(state, triggered.steps, {
      controllerId: 'p1',
      sourceName: 'Azra Bladeseeker',
    }, { allowOptional: true });
    expect(res.automationGaps).toHaveLength(0);
    const p1 = res.state.players.find((p: any) => p.id === 'p1')!;
    expect(p1.graveyard.some((c: any) => c.id === 'h1')).toBe(true);
    expect(p1.hand.some((c: any) => c.id === 'l1')).toBe(true);
  });

  it('Scroll of Fate manifests a card from your hand onto the battlefield face down', () => {
    const oracle = '{T}: Manifest a card from your hand.';
    const ir = parseOracleTextToIR(oracle, 'Scroll of Fate');
    const activated = ir.abilities.find((a) => a.type === 'activated')!;
    const state = makeBaseState({
      players: [
        {
          id: 'p1', name: 'P1', life: 40,
          hand: [{ id: 'h1', name: 'Grizzly Bears', type_line: 'Creature — Bear', power: '2', toughness: '2' }],
          library: [], graveyard: [], exile: [], manaPool: {},
        },
        { id: 'p2', name: 'P2', life: 40, hand: [], library: [], graveyard: [], exile: [], manaPool: {} },
      ],
    });
    const res = applyOracleIRStepsToGameState(state, activated.steps, {
      controllerId: 'p1',
      sourceName: 'Scroll of Fate',
    });
    expect(res.automationGaps).toHaveLength(0);
    const p1 = res.state.players.find((p: any) => p.id === 'p1')!;
    expect(p1.hand).toHaveLength(0);
    expect(res.state.battlefield).toHaveLength(1);
    expect(Boolean((res.state.battlefield[0] as any).isFaceDown || (res.state.battlefield[0] as any).faceDown)).toBe(true);
  });

  it('Atraxa, Grand Unifier puts up to one card of each card type from revealed top 10 into hand and rest on bottom', () => {
    const oracle = 'Flying, vigilance, deathtouch, lifelink\nWhen Atraxa enters, reveal the top ten cards of your library. For each card type, you may put a card of that type from among the revealed cards into your hand. Put the rest on the bottom of your library in a random order.';
    const ir = parseOracleTextToIR(oracle, 'Atraxa, Grand Unifier');
    const triggered = ir.abilities.find((a) => a.type === 'triggered')!;
    const library = [
      { id: 'c1', name: 'Forest', type_line: 'Basic Land — Forest' },
      { id: 'c2', name: 'Plains', type_line: 'Basic Land — Plains' },
      { id: 'c3', name: 'Grizzly Bears', type_line: 'Creature — Bear' },
      { id: 'c4', name: 'Sol Ring', type_line: 'Artifact' },
      { id: 'c5', name: 'Opt', type_line: 'Instant' },
      { id: 'c6', name: 'Ponder', type_line: 'Sorcery' },
    ];
    const state = makeBaseState({
      players: [
        { id: 'p1', name: 'P1', life: 40, hand: [], library, graveyard: [], exile: [], manaPool: {} },
        { id: 'p2', name: 'P2', life: 40, hand: [], library: [], graveyard: [], exile: [], manaPool: {} },
      ],
    });
    const res = applyOracleIRStepsToGameState(state, triggered.steps, {
      controllerId: 'p1',
      sourceName: 'Atraxa, Grand Unifier',
    }, { allowOptional: true });
    expect(res.automationGaps).toHaveLength(0);
    const p1 = res.state.players.find((p: any) => p.id === 'p1')!;
    // 5 distinct card types: Land, Creature, Artifact, Instant, Sorcery -> 5 into hand, 1 (Plains) to bottom
    expect(p1.hand.length).toBe(5);
    expect(p1.library.length).toBe(1);
  });
});

