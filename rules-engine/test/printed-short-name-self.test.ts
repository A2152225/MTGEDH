import { describe, expect, it } from 'vitest';
import type { GameState, PlayerID } from '../../shared/src';
import { applyOracleIRStepsToGameState } from '../src/oracleIRExecutor';
import { parseOracleTextToIR } from '../src/oracleIRParser';
import { normalizeOracleTextSelfReferences } from '../src/oracleTextParserPreprocess';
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

  it('does not treat a rules word in a two-word name as this object', () => {
    const blast = counterSteps('Counter target spell with mana value 2.', 'Spell Snare');
    expect(String(blast[0]?.raw || '')).toMatch(/target spell/i);
    expect(String(blast[0]?.raw || '')).not.toMatch(/this permanent/i);
    const burst = counterSteps('Target player gains 4 life, then gains 4 life for each card named Life Burst in each graveyard.', 'Life Burst');
    const burstText = String(burst.map((step) => step.raw).join(' '));
    expect(burstText).toMatch(/gains 4 life/i);
    expect(burstText).toMatch(/named Life Burst/i);
    expect(burstText).not.toMatch(/this permanent/i);
  });

  it('does not treat a number word in a two-word name as this object', () => {
    expect(normalizeOracleTextSelfReferences('Target player discards three cards.', 'Three Tragedies'))
      .toBe('Target player discards three cards.');
    expect(normalizeOracleTextSelfReferences(
      'A deck can have up to seven cards named Seven Dwarves.',
      'Seven Dwarves',
    )).toBe('A deck can have up to seven cards named Seven Dwarves.');
    const discard = counterSteps('Target player discards three cards.', 'Three Tragedies')
      .find((step) => step.kind === 'discard') as { amount?: { kind?: string; value?: number }; raw?: string } | undefined;
    expect(discard?.raw).toMatch(/discards three cards/i);
    expect(discard?.amount).toEqual({ kind: 'number', value: 3 });
    const wishes = counterSteps(
      "Exile the top three cards of your library face down. Until your next turn, you may play those cards.",
      'Three Wishes',
    ).find((step) => step.kind === 'impulse_exile_top') as { amount?: { kind?: string; value?: number }; raw?: string } | undefined;
    expect(wishes?.raw || '').not.toMatch(/this permanent/i);
    expect(wishes?.amount).toEqual({ kind: 'number', value: 3 });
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
