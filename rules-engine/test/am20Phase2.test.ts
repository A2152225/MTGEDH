import { describe, expect, it } from 'vitest';
import { parseOracleTextToIR } from '../src/oracleIRParser';
import { applyOracleIRStepsToGameState } from '../src/oracleIRExecutor';

// AM-20 phase 2: per-target damage amounts, division among qualified targets, the reflexive
// "when you discard ... this way" parse, the any_player_may damage punisher and "a source of your choice"
// prevention, all through the parser and the executor.
function stepsOf(text: string, name?: string): any[] {
  return parseOracleTextToIR(text, name).abilities.flatMap((ability: any) => ability.steps);
}

function creature(id: string, controller: string, subtype: string, extra: any = {}): any {
  const typeLine = 'Creature — ' + subtype;
  return {
    id, name: id, controller, owner: controller, type_line: typeLine, counters: {}, damage: 0,
    basePower: 2, baseToughness: 9, power: 2, toughness: 9, ...extra,
    card: { name: id, type_line: typeLine, ...(extra.card || {}) },
  };
}

function makeState(): any {
  const card = (id: string) => ({ id, name: id, type_line: 'Instant' });
  return {
    players: ['p1', 'p2'].map(id => ({ id, name: id, life: 20, hand: [], graveyard: [], exile: [], library: [card(id + 'a'), card(id + 'b'), card(id + 'c'), card(id + 'd')], counters: {}, manaPool: {} })),
    battlefield: [
      creature('flyer', 'p2', 'Bird', { keywords: ['Flying'], attacking: 'p1', card: { colors: ['U'], keywords: ['Flying'] } }),
      creature('attacker', 'p2', 'Goblin', { card: { colors: ['R'] }, attacking: 'p1', blockedBy: ['blocker'] }),
      creature('blocker', 'p1', 'Human', { card: { colors: ['B'] }, blocking: ['attacker'] }),
      creature('dragon', 'p2', 'Dragon', { card: { colors: ['R'] } }),
    ],
    turnOrder: ['p1', 'p2'],
    activePlayer: 'p1',
    turnNumber: 2,
  };
}

const damageOf = (state: any, id: string) => Number(state.battlefield.find((p: any) => p.id === id)?.damage || 0);
const baseCtx = { controllerId: 'p1', sourceId: 'src', sourceName: 'Source' } as any;

describe('AM-20 phase 2 (rules-engine)', () => {
  it('deals per-target amounts to the targets in the order chosen (Cone of Flame)', () => {
    const r = applyOracleIRStepsToGameState(makeState(), stepsOf('Cone of Flame deals 1 damage to any target, 2 damage to another target, and 3 damage to a third target.', 'Cone of Flame'),
      { ...baseCtx, selectorContext: { chosenObjectIds: ['attacker', 'blocker', 'flyer'] } });
    expect(['attacker', 'blocker', 'flyer'].map((id) => damageOf(r.state, id))).toEqual([1, 2, 3]);
  });

  it('splits X evenly among the chosen qualified targets when no division was recorded (Rock Slide)', () => {
    const r = applyOracleIRStepsToGameState(makeState(), stepsOf('Rock Slide deals X damage divided as you choose among any number of target attacking or blocking creatures without flying.', 'Rock Slide'),
      { ...baseCtx, xValue: 3, selectorContext: { chosenObjectIds: ['attacker', 'blocker', 'flyer'] } });
    expect(['attacker', 'blocker', 'flyer'].map((id) => damageOf(r.state, id))).toEqual([2, 1, 0]);
  });

  it('parses "When you discard one or more cards this way, ... target creature" as a reflexive trigger', () => {
    const steps = stepsOf('Whenever Borborygmos and Fblthp enters or attacks, draw a card, then you may discard any number of land cards. When you discard one or more cards this way, Borborygmos and Fblthp deals twice that much damage to target creature.', 'Borborygmos and Fblthp');
    const conditional = steps.find((s: any) => s.kind === 'conditional');
    expect(conditional?.steps?.[0]).toMatchObject({ kind: 'schedule_delayed_trigger', timing: 'on_event', reflexiveThisWay: true });
    expect(String(conditional.steps[0].effect)).toMatch(/twice that much damage to target creature/i);
  });

  it('parses a damage punisher onto any_player_may and runs the effect only when nobody takes the damage (Browbeat)', () => {
    const steps = stepsOf('Any player may have Browbeat deal 5 damage to them. If no one does, target player draws three cards.', 'Browbeat');
    expect(steps).toHaveLength(1);
    expect(steps[0]).toMatchObject({ kind: 'any_player_may', payment: { kind: 'damage', amount: 5 }, nestedWhen: 'nobody_pays', payerScope: 'any' });
    const ctx = { ...baseCtx, targetPlayerId: 'p1', selectorContext: { targetPlayerId: 'p1' } };
    const pending = applyOracleIRStepsToGameState(makeState(), steps, ctx);
    expect(pending.automationGaps.map((g: any) => g.reasonCode)).toEqual(['player_choice_required']);
    const paid = applyOracleIRStepsToGameState(makeState(), steps, { ...ctx, selectorContext: { ...ctx.selectorContext, anyPlayerMayChoice: 'pay', anyPlayerMayPayerId: 'p2' } });
    expect(paid.state.players.map((p: any) => p.life)).toEqual([20, 15]);
    expect(paid.state.players[0].hand).toHaveLength(0);
    const allDeclined = applyOracleIRStepsToGameState(makeState(), steps, { ...ctx, selectorContext: { ...ctx.selectorContext, anyPlayerMayChoice: 'decline', anyPlayerMayPayerId: 'p1', anyPlayerMayDeclinedPlayerIds: ['p2', 'p1'] } });
    expect(allDeclined.state.players.map((p: any) => p.life)).toEqual([20, 20]);
    expect(allDeclined.state.players[0].hand).toHaveLength(3);
  });

  it('only the target opponent may take the damage (Risk Factor)', () => {
    const steps = stepsOf("Target opponent may have Risk Factor deal 4 damage to them. If that player doesn't, you draw three cards.", 'Risk Factor');
    const pending = applyOracleIRStepsToGameState(makeState(), steps, { ...baseCtx, targetPlayerId: 'p2', selectorContext: { targetPlayerId: 'p2' } });
    const gap = pending.automationGaps.find((g: any) => g.reasonCode === 'player_choice_required') as any;
    expect(gap?.metadata?.candidatePlayerIds).toEqual(['p2']);
  });

  it('asks for "a red source of your choice" and then shields against the chosen source all turn', () => {
    const steps = stepsOf('Prevent all damage a red source of your choice would deal this turn.', 'Burrenton Forge-Tender');
    const pending = applyOracleIRStepsToGameState(makeState(), steps, baseCtx);
    expect(pending.automationGaps.map((g: any) => g.reasonCode)).toEqual(['player_choice_required']);
    const chosen = applyOracleIRStepsToGameState(makeState(), steps, { ...baseCtx, selectorContext: { chosenObjectIds: ['dragon'] } });
    expect((chosen.state as any).damagePreventionEffects).toEqual([
      expect.objectContaining({ targetSourceId: 'dragon', consumeOnUse: false, colors: ['R'] }),
    ]);
  });

  it('shields the enchanted creature once against the chosen source (Kithkin Armor)', () => {
    const state = makeState();
    state.battlefield.push({ id: 'armor', name: 'Kithkin Armor', controller: 'p1', owner: 'p1', type_line: 'Enchantment — Aura', attachedTo: 'blocker', counters: {}, card: { name: 'Kithkin Armor', type_line: 'Enchantment — Aura' } });
    const steps = stepsOf('The next time a source of your choice would deal damage to enchanted creature this turn, prevent that damage.', 'Kithkin Armor');
    const r = applyOracleIRStepsToGameState(state, steps, { ...baseCtx, sourceId: 'armor', sourceName: 'Kithkin Armor', selectorContext: { chosenObjectIds: ['attacker'] } });
    expect((r.state as any).damagePreventionEffects).toEqual([
      expect.objectContaining({ targetSourceId: 'attacker', targetPermanentId: 'blocker', consumeOnUse: true }),
    ]);
  });

  it('finds the enchanted creature from the sacrificed Aura snapshot (Kithkin Armor sacrificed as a cost)', () => {
    const steps = stepsOf('The next time a source of your choice would deal damage to enchanted creature this turn, prevent that damage.', 'Kithkin Armor');
    const r = applyOracleIRStepsToGameState(makeState(), steps, { ...baseCtx, sourceId: 'armor', sourceName: 'Kithkin Armor', lastSacrificedPermanents: [{ id: 'armor', attachedTo: 'blocker' }], selectorContext: { chosenObjectIds: ['attacker'] } });
    expect((r.state as any).damagePreventionEffects).toEqual([
      expect.objectContaining({ targetSourceId: 'attacker', targetPermanentId: 'blocker', consumeOnUse: true }),
    ]);
  });
});
