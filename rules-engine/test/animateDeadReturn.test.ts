import { describe, expect, it } from 'vitest';

import { applyOracleIRStepsToGameState } from '../src/oracleIRExecutor';

function state() {
  return {
    players: [
      { id: 'p1', name: 'P1', seat: 0, life: 40, library: [], hand: [], graveyard: [], exile: [] },
      {
        id: 'p2',
        name: 'P2',
        seat: 1,
        life: 40,
        library: [],
        hand: [],
        graveyard: [
          { id: 'bears', name: 'Grizzly Bears', type_line: 'Creature — Bear', owner: 'p2', power: '2', toughness: '2' },
        ],
        exile: [],
      },
    ],
    battlefield: [
      {
        id: 'aura',
        controller: 'p1',
        owner: 'p1',
        enchantedGraveyardCardId: 'bears',
        card: {
          id: 'aura-card',
          name: 'Animate Dead',
          type_line: 'Enchantment — Aura',
          owner: 'p1',
        },
      },
    ],
    stack: [],
  } as any;
}

describe('Animate Dead returns the enchanted graveyard creature', () => {
  it('changes the enchant ability and returns that creature attached', () => {
    const result = applyOracleIRStepsToGameState(state(), [
      {
        kind: 'unknown',
        raw: 'it loses "enchant creature card in a graveyard" and gains "enchant creature put onto the battlefield with this Aura."',
      },
      {
        kind: 'move_zone',
        what: { kind: 'raw', text: 'enchanted creature card' },
        to: 'battlefield',
        toRaw: 'the battlefield under your control',
        raw: 'Return enchanted creature card to the battlefield under your control and attach this Aura to it',
      },
    ] as any, {
      controllerId: 'p1',
      sourceId: 'aura',
      sourceName: 'Animate Dead',
    });

    const battlefield = result.state.battlefield as any[];
    const aura = battlefield.find((perm) => perm.id === 'aura');
    const bears = battlefield.find((perm) => perm.id === 'bears');
    const graveyard = result.state.players.find((player: any) => player.id === 'p2').graveyard;
    expect(result.automationGaps).toEqual([]);
    expect(aura.enchantAbility).toBe('enchant creature put onto the battlefield with this Aura');
    expect(aura.attachedTo).toBe('bears');
    expect(bears.controller).toBe('p1');
    expect(bears.tapped).toBe(false);
    expect(graveyard).toEqual([]);
  });

  it('puts Dance of the Dead\'s creature onto the battlefield tapped', () => {
    const result = applyOracleIRStepsToGameState(state(), [
      {
        kind: 'move_zone',
        what: { kind: 'raw', text: 'enchanted creature card' },
        to: 'battlefield',
        toRaw: 'the battlefield tapped under your control',
        raw: 'Put enchanted creature card onto the battlefield tapped under your control and attach this Aura to it',
      },
    ] as any, {
      controllerId: 'p1',
      sourceId: 'aura',
      sourceName: 'Dance of the Dead',
    });

    const bears = (result.state.battlefield as any[]).find((perm) => perm.id === 'bears');
    expect(result.automationGaps).toEqual([]);
    expect(bears.tapped).toBe(true);
    expect(bears.controller).toBe('p1');
  });
});
