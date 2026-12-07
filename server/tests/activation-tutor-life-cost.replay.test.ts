import { describe, expect, it } from 'vitest';

import { createInitialGameState } from '../src/state/gameState.js';
import type { PlayerID } from '../../shared/src';

describe('activateTutorAbility replay pays the recorded life cost', () => {
  it('"{1}, {T}, Pay 2 life: Search your library ..." replays with the mana, the tap and the 2 life', () => {
    const game = createInitialGameState('t_activate_tutor_life_replay');
    const p1 = 'p1' as PlayerID;
    game.applyEvent({ type: 'join', playerId: p1, name: 'P1' } as any);
    (game.state as any).life = { [p1]: 40 };
    (game.state as any).manaPool = { [p1]: { white: 0, blue: 0, black: 0, red: 0, green: 0, colorless: 2 } };
    (game.state as any).battlefield = [{
      id: 'tutor_1', controller: p1, owner: p1, tapped: false, counters: {},
      card: {
        id: 'tutor_card_1', name: 'Life Relay', type_line: 'Artifact', zone: 'battlefield',
        oracle_text: '{1}, {T}, Pay 2 life: Search your library for a creature card, reveal it, put it into your hand, then shuffle.',
      },
    }];

    game.applyEvent({
      type: 'activateTutorAbility', playerId: p1, permanentId: 'tutor_1', abilityId: 'tutor_1-ability-0',
      cardName: 'Life Relay', stackId: 'tutor_life_stack_1', searchOnResolution: true, lifePaidForCost: 2,
    } as any);

    expect((game.state as any).life[p1]).toBe(38);
    expect((game.state as any).lifeLostThisTurn?.[p1]).toBe(2);
    expect((game.state as any).manaPool[p1].colorless).toBe(1);
    expect((game.state as any).battlefield[0].tapped).toBe(true);
    expect(((game.state as any).stack || []).map((item: any) => item.id)).toEqual(['tutor_life_stack_1']);
  });

  it('an event without a recorded life cost leaves life alone', () => {
    const game = createInitialGameState('t_activate_tutor_nolife_replay');
    const p1 = 'p1' as PlayerID;
    game.applyEvent({ type: 'join', playerId: p1, name: 'P1' } as any);
    (game.state as any).life = { [p1]: 40 };
    (game.state as any).manaPool = { [p1]: { white: 0, blue: 0, black: 0, red: 0, green: 0, colorless: 2 } };
    (game.state as any).battlefield = [{
      id: 'tutor_1', controller: p1, owner: p1, tapped: false, counters: {},
      card: { id: 'tutor_card_1', name: 'Plain Relay', type_line: 'Artifact', zone: 'battlefield', oracle_text: '{1}, {T}: Search your library for a creature card, reveal it, put it into your hand, then shuffle.' },
    }];
    game.applyEvent({ type: 'activateTutorAbility', playerId: p1, permanentId: 'tutor_1', abilityId: 'tutor_1-ability-0', cardName: 'Plain Relay', stackId: 'tutor_plain_stack_1', searchOnResolution: true } as any);
    expect((game.state as any).life[p1]).toBe(40);
  });
});
