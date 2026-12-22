import { describe, expect, it } from 'vitest';
import { parseOracleTextToIR } from '../../rules-engine/src/oracleIRParser.js';
import { applyOracleIRStepsToGameState } from '../../rules-engine/src/oracleIRExecutor.js';
import type { GameState, PlayerID } from '../../shared/src/index.js';

function makeBaseState(): GameState {
  const p1 = { id: 'p1' as PlayerID, name: 'P1', life: 40, hand: [], graveyard: [], library: [], exile: [], battlefield: [] };
  const p2 = { id: 'p2' as PlayerID, name: 'P2', life: 40, hand: [], graveyard: [], library: [], exile: [], battlefield: [] };
  return {
    id: 'test-am55-w1',
    format: 'commander',
    players: [p1, p2],
    zones: {
      p1: { hand: p1.hand, graveyard: p1.graveyard, library: p1.library, exile: p1.exile },
      p2: { hand: p2.hand, graveyard: p2.graveyard, library: p2.library, exile: p2.exile },
    },
    battlefield: [],
    stack: [],
    turnPlayer: 'p1',
    activePlayerIndex: 0,
    phase: 'precombatMain',
    step: 'main1',
    turnNumber: 1,
    startingLife: 40,
    life: { p1: 40, p2: 40 },
  } as unknown as GameState;
}

describe('AM-55 Wave 1: full_1221 automation-gap regressions', () => {
  it('prunes deathtouch reminder text "destroy it" on Fetid Imp and Gilt-Leaf Ambush', () => {
    const fetid = parseOracleTextToIR(
      '{B}: Fetid Imp gains deathtouch until end of turn. (Any amount of damage this deals to a creature is enough to destroy it.)',
      'Fetid Imp',
    );
    const fetidSteps = fetid.abilities.flatMap((a) => a.steps);
    expect(fetidSteps.some((s) => s.kind === 'destroy')).toBe(false);

    const gilt = parseOracleTextToIR(
      'Create two 1/1 green Elf Warrior creature tokens. Clash with an opponent. If you win, those tokens gain deathtouch until end of turn. (Each clashing player reveals the top card of their library, then puts that card on their choice of the top or bottom. A player wins if their card had a greater mana value. Any amount of damage a creature with deathtouch deals to a creature is enough to destroy it.)',
      'Gilt-Leaf Ambush',
    );
    const giltSteps = gilt.abilities.flatMap((a) => a.steps);
    expect(giltSteps.some((s) => s.kind === 'destroy')).toBe(false);
  });

  it('prunes convoke-like activation cost modifier text on Heirloom Epic', () => {
    const ir = parseOracleTextToIR(
      "{4}, {T}: Draw a card. For each mana in this ability's activation cost, you may tap an untapped creature you control rather than pay that mana. Activate only as a sorcery.",
      'Heirloom Epic',
    );
    const activated = ir.abilities.find((a) => a.type === 'activated');
    expect(activated).toBeTruthy();
    expect(activated!.steps.some((s) => s.kind === 'player_choice')).toBe(false);
  });

  it('handles Arachnus Spinner search+attach without unsupported_selector gap when named card is absent', () => {
    const ir = parseOracleTextToIR(
      'Reach\nTap an untapped Spider you control: Search your graveyard and/or library for a card named Arachnus Web and put it onto the battlefield attached to target creature. If you search your library this way, shuffle.',
      'Arachnus Spinner',
    );
    const activated = ir.abilities.find((a) => a.type === 'activated')!;
    const state = makeBaseState();
    (state.battlefield as any[]).push({
      id: 'bear-1',
      controller: 'p1',
      owner: 'p1',
      card: { id: 'bear-1', name: 'Grizzly Bears', type_line: 'Creature — Bear', power: '2', toughness: '2' },
    });
    const res = applyOracleIRStepsToGameState(state, activated.steps, {
      controllerId: 'p1' as PlayerID,
      sourceId: 'spinner-1',
      sourceName: 'Arachnus Spinner',
      targetCreatureId: 'bear-1',
      selectorContext: { targetCreatureId: 'bear-1' },
    });
    expect(res.automationGaps.filter((g) => g.stepKind === 'attach')).toEqual([]);
  });

  it('handles Nahiri optional Equipment attach to created token (with and without controlled Equipment)', () => {
    const ir = parseOracleTextToIR(
      '+1: Create a 1/1 white Kor Warrior creature token. You may attach an Equipment you control to it.',
      'Nahiri, Heir of the Ancients',
    );
    const activated = ir.abilities.find((a) => a.type === 'activated')!;
    const stateWithEquip = makeBaseState();
    (stateWithEquip.battlefield as any[]).push({
      id: 'eq-1',
      controller: 'p1',
      owner: 'p1',
      card: { id: 'eq-1', name: 'Short Sword', type_line: 'Artifact — Equipment' },
    });
    const resWith = applyOracleIRStepsToGameState(stateWithEquip, activated.steps, {
      controllerId: 'p1' as PlayerID,
      sourceId: 'nahiri-1',
      sourceName: 'Nahiri, Heir of the Ancients',
    }, { allowOptional: true });
    expect(resWith.automationGaps).toEqual([]);
    const eqAfter = (resWith.state.battlefield as any[]).find((p) => p.id === 'eq-1');
    const tokenAfter = (resWith.state.battlefield as any[]).find((p) => p.isToken);
    expect(tokenAfter).toBeTruthy();
    expect(eqAfter?.attachedTo).toBe(tokenAfter.id);

    const stateNoEquip = makeBaseState();
    const resNo = applyOracleIRStepsToGameState(stateNoEquip, activated.steps, {
      controllerId: 'p1' as PlayerID,
      sourceId: 'nahiri-1',
      sourceName: 'Nahiri, Heir of the Ancients',
    }, { allowOptional: true });
    expect(resNo.automationGaps).toEqual([]);
  });

  it('handles Shatter the Sky conditional player draw (both matching and 0-matching players)', () => {
    const ir = parseOracleTextToIR(
      'Each player who controls a creature with power 4 or greater draws a card. Then destroy all creatures.',
      'Shatter the Sky',
    );
    const steps = ir.abilities[0].steps;
    const stateMatch = makeBaseState();
    (stateMatch.players[0] as any).library.push({ id: 'c1', name: 'Plains', type_line: 'Basic Land — Plains' });
    (stateMatch.players[1] as any).library.push({ id: 'c2', name: 'Island', type_line: 'Basic Land — Island' });
    (stateMatch.battlefield as any[]).push(
      { id: 'big-1', controller: 'p1', owner: 'p1', card: { id: 'big-1', name: 'Big', type_line: 'Creature — Beast', power: '4', toughness: '4' } },
      { id: 'small-2', controller: 'p2', owner: 'p2', card: { id: 'small-2', name: 'Small', type_line: 'Creature — Bear', power: '2', toughness: '2' } },
    );
    const resMatch = applyOracleIRStepsToGameState(stateMatch, steps, {
      controllerId: 'p1' as PlayerID,
      sourceId: 'shatter-1',
      sourceName: 'Shatter the Sky',
    });
    expect(resMatch.automationGaps).toEqual([]);
    expect((resMatch.state.players[0] as any).hand.length).toBe(1);
    expect((resMatch.state.players[1] as any).hand.length).toBe(0);

    const stateNone = makeBaseState();
    (stateNone.battlefield as any[]).push(
      { id: 'small-1', controller: 'p1', owner: 'p1', card: { id: 'small-1', name: 'Small', type_line: 'Creature — Bear', power: '2', toughness: '2' } },
    );
    const resNone = applyOracleIRStepsToGameState(stateNone, steps, {
      controllerId: 'p1' as PlayerID,
      sourceId: 'shatter-2',
      sourceName: 'Shatter the Sky',
    });
    expect(resNone.automationGaps).toEqual([]);
  });

  it('removes all counters from "that creature" (Blitz Leech) and X counters where X = exiled mana value (Cemetery Desecrator)', () => {
    const blitz = parseOracleTextToIR(
      'Flash\nWhen this creature enters, target creature an opponent controls gets -2/-2 until end of turn. Remove all counters from that creature.',
      'Blitz Leech',
    );
    const blitzRemoveStep = blitz.abilities.flatMap((a) => a.steps).find((s) => s.kind === 'remove_counter')!;
    expect(blitzRemoveStep).toBeTruthy();
    const stateBlitz = makeBaseState();
    (stateBlitz.battlefield as any[]).push({
      id: 'opp-c1',
      controller: 'p2',
      owner: 'p2',
      counters: { '+1/+1': 2 },
      card: { id: 'opp-c1', name: 'Hill Giant', type_line: 'Creature — Giant', power: '3', toughness: '3' },
    });
    const resBlitz = applyOracleIRStepsToGameState(stateBlitz, [blitzRemoveStep], {
      controllerId: 'p1' as PlayerID,
      sourceId: 'blitz-1',
      sourceName: 'Blitz Leech',
      targetCreatureId: 'opp-c1',
      selectorContext: { targetCreatureId: 'opp-c1' },
    });
    expect(resBlitz.automationGaps).toEqual([]);
    const oppAfter = (resBlitz.state.battlefield as any[]).find((p) => p.id === 'opp-c1');
    expect(oppAfter?.counters?.['+1/+1'] || 0).toBe(0);

    const cem = parseOracleTextToIR(
      'Menace\nWhen this creature enters or dies, exile another card from a graveyard. When you do, choose one —\n• Remove X counters from target permanent, where X is the mana value of the exiled card.\n• Target creature an opponent controls gets -X/-X until end of turn, where X is the mana value of the exiled card.',
      'Cemetery Desecrator',
    );
    const modeStep = cem.abilities.flatMap((a) => a.steps).find((s) => s.kind === 'choose_mode') as any;
    const cemRemoveStep = modeStep.modes[0].steps[0];
    const stateCem = makeBaseState();
    (stateCem.battlefield as any[]).push({
      id: 'perm-1',
      controller: 'p2',
      owner: 'p2',
      counters: { '+1/+1': 3 },
      card: { id: 'perm-1', name: 'Hill Giant', type_line: 'Creature — Giant', power: '3', toughness: '3' },
    });
    const resCem = applyOracleIRStepsToGameState(stateCem, [cemRemoveStep], {
      controllerId: 'p1' as PlayerID,
      sourceId: 'cem-1',
      sourceName: 'Cemetery Desecrator',
      targetPermanentId: 'perm-1',
      selectorContext: { targetPermanentId: 'perm-1' },
      lastMovedCards: [{ id: 'ex-1', name: 'Divination', cmc: 3, mana_cost: '{2}{U}', type_line: 'Sorcery' }],
    } as any);
    expect(resCem.automationGaps).toEqual([]);
    const permAfter = (resCem.state.battlefield as any[]).find((p) => p.id === 'perm-1');
    expect(permAfter?.counters?.['+1/+1'] || 0).toBe(0);
  });
});