import { describe, expect, it } from 'vitest';
import type { GameState, PlayerID } from '../../shared/src';
import { applyOracleIRStepsToGameState } from '../src/oracleIRExecutor';
import { parseOracleTextToIR } from '../src/oracleIRParser';
import { asGameState } from './helpers/gameStateFixture';

const controllerId = 'p1' as PlayerID;

function sourceState(id: string, name: string): GameState {
  return asGameState({
    players: [{ id: controllerId, library: [], hand: [], graveyard: [] }],
    battlefield: [
      {
        id,
        name,
        controller: controllerId,
        owner: controllerId,
        type_line: 'Legendary Creature',
        card: { id: `${id}-card`, name, type_line: 'Legendary Creature' },
      },
    ],
  });
}

function counterSteps(text: string, name: string) {
  return parseOracleTextToIR(text, name).abilities.flatMap((ability) => ability.steps || []);
}

describe('printed short names mean this object', () => {
  it('puts a +1/+1 counter on Ashling when the text says Ashling', () => {
    const name = 'Ashling the Pilgrim';
    const steps = counterSteps('Put a +1/+1 counter on Ashling.', name);
    const counter = steps.find((step) => step.kind === 'add_counter');
    expect(String((counter as any)?.target?.text || '')).toMatch(/this permanent/i);
    const result = applyOracleIRStepsToGameState(sourceState('ashling', name), steps, {
      controllerId,
      sourceId: 'ashling',
      sourceName: name,
    });
    const ashling = (result.state?.battlefield || []).find((perm: any) => perm.id === 'ashling') as any;
    expect(Number(ashling?.counters?.['+1/+1'] || 0)).toBe(1);
  });

  it('puts two +1/+1 counters on Loki when the text says Loki', () => {
    const name = 'Loki Laufeyson';
    const steps = counterSteps('Put two +1/+1 counters on Loki.', name);
    const result = applyOracleIRStepsToGameState(sourceState('loki', name), steps, {
      controllerId,
      sourceId: 'loki',
      sourceName: name,
    });
    const loki = (result.state?.battlefield || []).find((perm: any) => perm.id === 'loki') as any;
    expect(Number(loki?.counters?.['+1/+1'] || 0)).toBe(2);
  });

  it('does not treat a creature type in the name as this object', () => {
    const steps = counterSteps('Put a +1/+1 counter on Goblin.', 'Goblin Grenade');
    const counter = steps.find((step) => step.kind === 'add_counter');
    expect(String((counter as any)?.target?.text || '')).not.toMatch(/this permanent/i);
  });

  it('keeps target nontoken Rebel as the creature type on Rebel Informer', () => {
    const steps = counterSteps(
      "Put target nontoken Rebel on the bottom of its owner's library.",
      'Rebel Informer',
    );
    const move = steps.find((step) => step.kind === 'move_zone');
    const what = String((move as any)?.what?.text || (move as any)?.raw || '');
    expect(what).toMatch(/rebel/i);
    expect(what).not.toMatch(/this permanent/i);
    const state = asGameState({
      players: [
        { id: controllerId, library: [{ id: 'filler', name: 'Forest' }], hand: [], graveyard: [] },
        { id: 'p2', library: [{ id: 'p2-filler', name: 'Island' }], hand: [], graveyard: [] },
      ],
      battlefield: [
        {
          id: 'rebel',
          name: 'Aven Trooper',
          controller: 'p2',
          owner: 'p2',
          type_line: 'Creature — Rebel',
          card: { id: 'rebel-card', name: 'Aven Trooper', type_line: 'Creature — Rebel' },
        },
        {
          id: 'bear',
          name: 'Grizzly Bears',
          controller: controllerId,
          owner: controllerId,
          type_line: 'Creature — Bear',
          card: { id: 'bear-card', name: 'Grizzly Bears', type_line: 'Creature — Bear' },
        },
      ],
    });
    const result = applyOracleIRStepsToGameState(state, steps, {
      controllerId,
      sourceName: 'Rebel Informer',
      targetCreatureId: 'rebel',
    });
    const battlefield = (result.state?.battlefield || []) as Array<{ id?: string }>;
    expect(battlefield.some((perm) => perm.id === 'rebel')).toBe(false);
    expect(battlefield.some((perm) => perm.id === 'bear')).toBe(true);
    const owner = (result.state?.players || []).find((player) => player.id === 'p2') as { library?: Array<{ id?: string }> } | undefined;
    const library = owner?.library || [];
    expect(library[library.length - 1]?.id).toBe('rebel-card');
    expect(library[0]?.id).toBe('p2-filler');
    const self = counterSteps('Put a +1/+1 counter on Rebel Informer.', 'Rebel Informer');
    const counter = self.find((step) => step.kind === 'add_counter');
    expect(String((counter as any)?.target?.text || '')).toMatch(/this permanent/i);
  });
});
