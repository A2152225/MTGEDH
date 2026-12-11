import { describe, expect, it } from 'vitest';

import { applyOracleIRStepsToGameState } from '../src/oracleIRExecutor';
import { parseOracleTextToIR } from '../src/oracleIRParser';

function stackState() {
  return {
    players: [
      { id: 'p1', name: 'P1', seat: 0, life: 40, library: [], hand: [], graveyard: [], exile: [] },
      { id: 'p2', name: 'P2', seat: 1, life: 40, library: [], hand: [], graveyard: [], exile: [] },
    ],
    battlefield: [],
    stack: [
      {
        id: 'red-spell',
        type: 'spell',
        controller: 'p2',
        owner: 'p2',
        card: { id: 'red-card', name: 'Shock', type_line: 'Instant', mana_cost: '{R}', cmc: 1 },
      },
      {
        id: 'green-spell',
        type: 'spell',
        controller: 'p2',
        owner: 'p2',
        card: { id: 'green-card', name: 'Growth', type_line: 'Instant', mana_cost: '{G}', cmc: 1 },
      },
      {
        id: 'colorless-spell',
        type: 'spell',
        controller: 'p2',
        owner: 'p2',
        card: { id: 'relic-card', name: 'Relic', type_line: 'Instant', mana_cost: '{1}', cmc: 1 },
      },
      {
        id: 'gold-spell',
        type: 'spell',
        controller: 'p2',
        owner: 'p2',
        card: { id: 'gold-card', name: 'Gold', type_line: 'Instant', mana_cost: '{W}{U}', cmc: 2 },
      },
      {
        id: 'spirit-spell',
        type: 'spell',
        controller: 'p2',
        owner: 'p2',
        card: { id: 'spirit-card', name: 'Kami', type_line: 'Instant — Spirit', mana_cost: '{W}', cmc: 1 },
      },
    ],
  } as any;
}

function counter(text: string) {
  const ir = parseOracleTextToIR(text, 'Qualifier');
  return applyOracleIRStepsToGameState(stackState(), ir.abilities[0]?.steps ?? [], {
    controllerId: 'p1',
    sourceName: 'Qualifier',
    sourceId: 'qualifier-spell',
  });
}

describe('qualified counter spells', () => {
  it('counters the green spell and leaves the others', () => {
    const result = counter('Counter target green spell.');
    const stackIds = (result.state.stack || []).map((item: any) => item.id);
    const graveyard = result.state.players.find((player: any) => player.id === 'p2').graveyard;
    expect(result.automationGaps).toEqual([]);
    expect(stackIds).toEqual(['red-spell', 'colorless-spell', 'gold-spell', 'spirit-spell']);
    expect(graveyard.map((card: any) => card.id)).toEqual(['green-card']);
  });

  it('does not pick between a red spell and a green spell', () => {
    const result = counter('Counter target red or green spell.');
    const stackIds = (result.state.stack || []).map((item: any) => item.id);
    expect(result.automationGaps.map((gap: any) => gap.reasonCode)).toContain('player_choice_required');
    expect(stackIds).toContain('red-spell');
    expect(stackIds).toContain('green-spell');
  });

  it('counters the colorless spell and leaves colored spells', () => {
    const result = counter('Counter target colorless spell.');
    const stackIds = (result.state.stack || []).map((item: any) => item.id);
    const graveyard = result.state.players.find((player: any) => player.id === 'p2').graveyard;
    expect(result.automationGaps).toEqual([]);
    expect(stackIds).toEqual(['red-spell', 'green-spell', 'gold-spell', 'spirit-spell']);
    expect(graveyard.map((card: any) => card.id)).toEqual(['relic-card']);
  });

  it('counters only a multicolored spell', () => {
    const result = counter('Counter target multicolored spell.');
    const stackIds = (result.state.stack || []).map((item: any) => item.id);
    expect(result.automationGaps).toEqual([]);
    expect(stackIds).not.toContain('gold-spell');
    expect(stackIds).toEqual(['red-spell', 'green-spell', 'colorless-spell', 'spirit-spell']);
  });

  it('counters each spell that player does not control', () => {
    const start = stackState();
    start.stack.push({
      id: 'own-spell',
      type: 'spell',
      controller: 'p1',
      owner: 'p1',
      card: { id: 'own-card', name: 'Opt', type_line: 'Instant', mana_cost: '{U}', cmc: 1 },
    });
    const ir = parseOracleTextToIR("Counter each spell you don't control.", 'Counterflux');
    const result = applyOracleIRStepsToGameState(start, ir.abilities[0]?.steps ?? [], {
      controllerId: 'p1',
      sourceName: 'Counterflux',
      sourceId: 'counterflux',
    });
    const stackIds = (result.state.stack || []).map((item: any) => item.id);
    expect(result.automationGaps).toEqual([]);
    expect(stackIds).toEqual(['own-spell']);
  });

  function oneSpell(typeLine: string) {
    return {
      players: [
        { id: 'p1', life: 40, hand: [], library: [], graveyard: [], exile: [] },
        { id: 'p2', life: 40, hand: [], library: [], graveyard: [], exile: [] },
      ],
      battlefield: [{ id: 'bear', controller: 'p1', name: 'Bear', type_line: 'Creature — Bear' }],
      stack: [
        {
          id: 'spell-1',
          type: 'spell',
          controller: 'p2',
          owner: 'p2',
          card: { id: 'card-1', name: 'Quarry', type_line: typeLine, mana_cost: '{1}', cmc: 1 },
        },
      ],
    } as any;
  }

  function runSpell(text: string, name: string, typeLine: string) {
    const ir = parseOracleTextToIR(text, name);
    const steps = (ir.abilities || []).find((ability: any) =>
      (ability.steps || []).some((step: any) => step.kind === 'counter_spell'),
    )?.steps ?? [];
    return applyOracleIRStepsToGameState(oneSpell(typeLine), steps, {
      controllerId: 'p1',
      sourceName: name,
      sourceId: 'src',
      targetSpellId: 'spell-1',
    });
  }

  it('counters a spell that has no color or type adjective', () => {
    const result = runSpell('Counter target spell.', 'Cancel', 'Instant');
    const graveyard = result.state.players.find((player: any) => player.id === 'p2').graveyard;
    expect(result.automationGaps).toEqual([]);
    expect(graveyard.map((card: any) => card.id)).toEqual(['card-1']);
  });

  it('exiles the countered spell with time counters and suspend', () => {
    const result = runSpell(
      "Counter target spell. If the spell is countered this way, exile it with three time counters on it instead of putting it into its owner's graveyard. If it doesn't have suspend, it gains suspend.",
      'Delay',
      'Instant',
    );
    const opponent = result.state.players.find((player: any) => player.id === 'p2');
    expect(result.automationGaps).toEqual([]);
    expect(opponent.graveyard).toEqual([]);
    expect(opponent.exile.map((card: any) => card.id)).toEqual(['card-1']);
    expect(opponent.exile[0].counters.time).toBe(3);
    expect(opponent.exile[0].keywords).toContain('suspend');
    expect(result.state.battlefield.map((perm: any) => perm.id)).toEqual(['bear']);
  });

  it('puts a countered creature onto the battlefield and leaves an instant in the graveyard', () => {
    const text = "Counter target spell. If an artifact or creature spell is countered this way, put that card onto the battlefield under your control instead of into its owner's graveyard.";
    const instant = runSpell(text, 'Desertion', 'Instant');
    const creature = runSpell(text, 'Desertion', 'Creature — Bear');
    expect(instant.automationGaps).toEqual([]);
    expect(instant.state.players.find((player: any) => player.id === 'p2').graveyard.map((card: any) => card.id)).toEqual(['card-1']);
    expect(creature.automationGaps).toEqual([]);
    expect(creature.state.players.find((player: any) => player.id === 'p2').graveyard).toEqual([]);
    expect(creature.state.battlefield.some((perm: any) => String(perm?.card?.id || perm?.id || '').includes('card-1'))).toBe(true);
  });

  it('exiles every card that shares the countered spell name', () => {
    const start = oneSpell('Instant');
    const opponent = start.players.find((player: any) => player.id === 'p2');
    opponent.hand.push({ id: 'hand-shock', name: 'Quarry', type_line: 'Instant' });
    opponent.library.push(
      { id: 'lib-shock', name: 'Quarry', type_line: 'Instant' },
      { id: 'lib-other', name: 'Other', type_line: 'Instant' },
    );
    const text = "Counter target spell. Search its controller's graveyard, hand, and library for all cards with the same name as that spell and exile them. Then that player shuffles.";
    const ir = parseOracleTextToIR(text, 'Counterbore');
    const steps = (ir.abilities || []).find((ability: any) =>
      (ability.steps || []).some((step: any) => step.kind === 'counter_spell'),
    )?.steps ?? [];
    const result = applyOracleIRStepsToGameState(start, steps, {
      controllerId: 'p1',
      sourceName: 'Counterbore',
      sourceId: 'src',
      targetSpellId: 'spell-1',
    });
    const after = result.state.players.find((player: any) => player.id === 'p2');
    const exiled = after.exile.map((card: any) => card.id).sort();
    expect(result.automationGaps).toEqual([]);
    expect(exiled).toEqual(['card-1', 'hand-shock', 'lib-shock']);
    expect(after.library.map((card: any) => card.id)).toEqual(['lib-other']);
    expect(after.hand).toEqual([]);
    expect(after.graveyard).toEqual([]);
  });

  it('counters only a Spirit spell', () => {
    const result = counter('Counter target Spirit or Arcane spell.');
    const stackIds = (result.state.stack || []).map((item: any) => item.id);
    expect(result.automationGaps).toEqual([]);
    expect(stackIds).not.toContain('spirit-spell');
    expect(stackIds).toContain('red-spell');
    expect(stackIds).toContain('gold-spell');
  });
});
