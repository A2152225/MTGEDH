import { describe, expect, it } from 'vitest';
import type { GameState, PlayerID } from '../../shared/src';
import { parseOracleTextToIR } from '../src/oracleIRParser';
import { applyOracleIRStepsToGameState } from '../src/oracleIRExecutor';
import { previewPreventedDamage } from '../src/oracleIRDamagePrevention';
import { resolveCopySpellCount } from '../src/oracleIRExecutorCopySpellSupport';

const LIVE = {
  sphere: {
    name: 'Sphere of Law',
    oracle: 'If a red source would deal damage to you, prevent 2 of that damage.',
  },
  armor: {
    name: "Urza's Armor",
    oracle: 'If a source would deal damage to you, prevent 1 of that damage.',
  },
  sanctuary: {
    name: 'Personal Sanctuary',
    oracle: 'During your turn, prevent all damage that would be dealt to you.',
  },
  glory: {
    name: 'Glory of Warfare',
    oracle: 'During your turn, creatures you control get +2/+0.\nDuring turns other than yours, creatures you control get +0/+2.',
  },
  allure: {
    name: 'Allure of the Unknown',
    oracle: 'Reveal the top six cards of your library. An opponent exiles a nonland card from among them, then you put the rest into your hand. That opponent may cast the exiled card without paying its mana cost.',
  },
  bane: {
    name: "Bane's Contingency",
    oracle: 'Counter target spell. If that spell targets a commander you control, instead counter that spell, scry 2, then draw a card.',
  },
  precursor: {
    name: 'Precursor Golem',
    oracle: 'When this creature enters, create two 3/3 colorless Golem artifact creature tokens.\nWhenever a player casts an instant or sorcery spell that targets only a single Golem, that player copies that spell for each other Golem that spell could target. Each copy targets a different one of those Golems.',
  },
  supplicant: {
    name: 'Dark Supplicant',
    oracle: '{T}, Sacrifice three Clerics: Search your graveyard, hand, and/or library for a card named Scion of Darkness and put it onto the battlefield. If you search your library this way, shuffle.',
  },
  worldpurge: {
    name: 'Worldpurge',
    oracle: "Return all permanents to their owners' hands. Each player chooses up to seven cards in their hand, then shuffles the rest into their library. Each player loses all unspent mana.",
  },
  crowd: {
    name: 'Crowd of True Believers',
    oracle: "{T}: Target creature you control that's attacking alone gets +1/+0 until end of turn. You gain 1 life.",
  },
  pike: {
    name: 'Fleet Captain Christopher Pike',
    oracle: 'Yes — {1}, {T}: Untap two other target creatures.\nNo — {2}, {T}: Tap two other target creatures.',
  },
};

function flatten(steps: readonly any[]): any[] {
  const out: any[] = [];
  for (const step of steps || []) {
    out.push(step);
    if (Array.isArray(step.steps)) out.push(...flatten(step.steps));
    if (Array.isArray(step.elseSteps)) out.push(...flatten(step.elseSteps));
  }
  return out;
}

function residualDumps(name: string, oracle: string): any[] {
  return flatten(parseOracleTextToIR(oracle, name).abilities.flatMap((ability) => ability.steps || []))
    .filter((step) => {
      if (step.kind === 'unknown') return true;
      if (step.kind !== 'grant_static_ability') return false;
      return /residual/i.test(String(step.target?.text || step.target?.raw || ''));
    });
}

describe('follow live residual rewrites', () => {
  it('rewrites leftover live dumps off residual grants', () => {
    expect(residualDumps(LIVE.sphere.name, LIVE.sphere.oracle)).toEqual([]);
    expect(residualDumps(LIVE.armor.name, LIVE.armor.oracle)).toEqual([]);
    expect(residualDumps(LIVE.sanctuary.name, LIVE.sanctuary.oracle)).toEqual([]);
    expect(residualDumps(LIVE.glory.name, LIVE.glory.oracle)).toEqual([]);
    expect(residualDumps(LIVE.allure.name, LIVE.allure.oracle)).toEqual([]);
    expect(residualDumps(LIVE.bane.name, LIVE.bane.oracle)).toEqual([]);
    expect(residualDumps(LIVE.precursor.name, LIVE.precursor.oracle)).toEqual([]);
    expect(residualDumps(LIVE.supplicant.name, LIVE.supplicant.oracle)).toEqual([]);
    expect(residualDumps(LIVE.worldpurge.name, LIVE.worldpurge.oracle)).toEqual([]);
    expect(residualDumps(LIVE.crowd.name, LIVE.crowd.oracle)).toEqual([]);
    expect(residualDumps(LIVE.pike.name, LIVE.pike.oracle)).toEqual([]);
  });

  it('prevents 2 damage from a red source to Sphere of Law\'s controller', () => {
    const state = {
      players: [{ id: 'p1', life: 40 }, { id: 'p2', life: 40 }],
      life: { p1: 40, p2: 40 },
      turnPlayer: 'p2',
      battlefield: [
        {
          id: 'sphere1',
          controller: 'p1',
          card: { name: LIVE.sphere.name, type_line: 'Enchantment', oracle_text: LIVE.sphere.oracle },
        },
        {
          id: 'shock1',
          controller: 'p2',
          card: { name: 'Shock', type_line: 'Instant', colors: ['R'], oracle_text: 'Shock deals 2 damage to any target.' },
        },
        {
          id: 'bear1',
          controller: 'p2',
          card: { name: 'Grizzly Bears', type_line: 'Creature — Bear', colors: ['G'], oracle_text: '' },
        },
      ],
    } as unknown as GameState;
    expect(previewPreventedDamage(state, 3, 'shock1', { targetPlayerId: 'p1' as PlayerID }).remainingDamage).toBe(1);
    expect(previewPreventedDamage(state, 3, 'bear1', { targetPlayerId: 'p1' as PlayerID }).remainingDamage).toBe(3);
  });

  it('prevents all damage to Personal Sanctuary\'s controller during their turn', () => {
    const state = {
      players: [{ id: 'p1', life: 40 }, { id: 'p2', life: 40 }],
      life: { p1: 40, p2: 40 },
      turnPlayer: 'p1',
      battlefield: [
        {
          id: 'sanct1',
          controller: 'p1',
          card: { name: LIVE.sanctuary.name, type_line: 'Enchantment', oracle_text: LIVE.sanctuary.oracle },
        },
        {
          id: 'bear1',
          controller: 'p2',
          card: { name: 'Grizzly Bears', type_line: 'Creature — Bear', colors: ['G'] },
        },
      ],
    } as unknown as GameState;
    expect(previewPreventedDamage(state, 4, 'bear1', { targetPlayerId: 'p1' as PlayerID }).remainingDamage).toBe(0);
    (state as any).turnPlayer = 'p2';
    expect(previewPreventedDamage(state, 4, 'bear1', { targetPlayerId: 'p1' as PlayerID }).remainingDamage).toBe(4);
  });

  it('lets an opponent exile a nonland from Allure and puts the rest into hand', () => {
    const steps = flatten(parseOracleTextToIR(LIVE.allure.oracle, LIVE.allure.name).abilities.flatMap((ability) => ability.steps || []));
    const choose = steps.find((step) => step.kind === 'look_choose_from_top');
    expect(choose?.destination).toBe('exile');
    expect(choose?.nonMatchRest).toBe('hand');
    const library = [
      { id: 'c1', name: 'Forest', type_line: 'Basic Land — Forest' },
      { id: 'c2', name: 'Shock', type_line: 'Instant' },
      { id: 'c3', name: 'Island', type_line: 'Basic Land — Island' },
      { id: 'c4', name: 'Bear', type_line: 'Creature — Bear' },
      { id: 'c5', name: 'Mountain', type_line: 'Basic Land — Mountain' },
      { id: 'c6', name: 'Plains', type_line: 'Basic Land — Plains' },
    ];
    const state = {
      players: [
        { id: 'p1', life: 40, hand: [], library, graveyard: [], exile: [] },
        { id: 'p2', life: 40, hand: [], library: [], graveyard: [], exile: [] },
      ],
      battlefield: [],
    } as unknown as GameState;
    const result = applyOracleIRStepsToGameState(state, [choose], {
      controllerId: 'p1' as PlayerID,
      sourceName: LIVE.allure.name,
      targetOpponentId: 'p2' as PlayerID,
      selectorContext: { chosenObjectIds: ['c2'], targetOpponentId: 'p2' },
    } as any);
    const p1 = (result.state.players || []).find((player: any) => player.id === 'p1') as any;
    expect((p1.exile || []).some((card: any) => card.id === 'c2')).toBe(true);
    expect((p1.hand || []).map((card: any) => card.id).sort()).toEqual(['c1', 'c3', 'c4', 'c5', 'c6']);
  });

  it('puts Dark Supplicant\'s named card onto the battlefield from the graveyard', () => {
    const steps = flatten(parseOracleTextToIR(LIVE.supplicant.oracle, LIVE.supplicant.name).abilities.flatMap((ability) => ability.steps || []))
      .filter((step) => step.kind === 'search_named_card_from_zones');
    expect(steps).toHaveLength(1);
    const state = {
      players: [{
        id: 'p1',
        life: 40,
        hand: [],
        library: [],
        graveyard: [{ id: 'scion1', name: 'Scion of Darkness', type_line: 'Creature — Avatar' }],
        exile: [],
      }],
      battlefield: [],
    } as unknown as GameState;
    const result = applyOracleIRStepsToGameState(state, steps, {
      controllerId: 'p1' as PlayerID,
      sourceName: LIVE.supplicant.name,
    } as any);
    expect((result.state.battlefield || []).some((perm: any) => String(perm?.card?.name || perm?.name) === 'Scion of Darkness')).toBe(true);
    const p1 = (result.state.players || []).find((player: any) => player.id === 'p1') as any;
    expect((p1.graveyard || []).some((card: any) => card.id === 'scion1')).toBe(false);
  });

  it('empties each player\'s unspent mana for Worldpurge', () => {
    const steps = flatten(parseOracleTextToIR(LIVE.worldpurge.oracle, LIVE.worldpurge.name).abilities.flatMap((ability) => ability.steps || []))
      .filter((step) => step.kind === 'lose_unspent_mana');
    expect(steps).toHaveLength(1);
    const state = {
      players: [
        { id: 'p1', life: 40, manaPool: { white: 2, blue: 0, black: 0, red: 0, green: 0, colorless: 1 } },
        { id: 'p2', life: 40, manaPool: { white: 0, blue: 1, black: 0, red: 0, green: 0, colorless: 0 } },
      ],
      manaPool: {
        p1: { white: 2, blue: 0, black: 0, red: 0, green: 0, colorless: 1 },
        p2: { white: 0, blue: 1, black: 0, red: 0, green: 0, colorless: 0 },
      },
      battlefield: [],
    } as unknown as GameState;
    const result = applyOracleIRStepsToGameState(state, steps, {
      controllerId: 'p1' as PlayerID,
      sourceName: LIVE.worldpurge.name,
    } as any);
    expect(Number((result.state as any).manaPool?.p1?.white || 0)).toBe(0);
    expect(Number((result.state as any).manaPool?.p2?.blue || 0)).toBe(0);
  });

  it('stamps Precursor Golem copy count and folds the distinct Golem rider', () => {
    const steps = flatten(parseOracleTextToIR(LIVE.precursor.oracle, LIVE.precursor.name).abilities.flatMap((ability) => ability.steps || []));
    const copy = steps.find((step) => step.kind === 'copy_spell');
    expect(copy?.copies?.kind).toBe('reference_amount');
    expect(String(copy?.raw || '')).toMatch(/each copy targets a different one of those Golems/i);
    expect(copy?.allowNewTargets).toBe(true);
    const state = {
      players: [{ id: 'p1', life: 40 }, { id: 'p2', life: 40 }],
      stack: [{
        id: 'spell1',
        type: 'spell',
        controller: 'p2',
        targets: ['golem1'],
        card: { name: 'Lightning Bolt', type_line: 'Instant' },
      }],
      battlefield: [
        { id: 'golem1', controller: 'p1', card: { name: 'Precursor Golem', type_line: 'Artifact Creature — Golem' } },
        { id: 'golem2', controller: 'p1', card: { name: 'Golem', type_line: 'Artifact Creature — Golem' } },
        { id: 'golem3', controller: 'p2', card: { name: 'Golem', type_line: 'Artifact Creature — Golem' } },
      ],
    } as unknown as GameState;
    expect(resolveCopySpellCount(state, 'p2' as PlayerID, copy, {
      controllerId: 'p2' as PlayerID,
      targetSpellId: 'spell1',
    } as any)).toBe(2);
  });
});
