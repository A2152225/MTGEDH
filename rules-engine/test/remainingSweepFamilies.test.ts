import { describe, expect, it } from 'vitest';
import type { GameState, PlayerID } from '../../shared/src';
import { applyOracleIRStepsToGameState, buildOracleIRExecutionContext } from '../src/oracleIRExecutor';
import { parseOracleTextToIR } from '../src/oracleIRParser';
import { asGameState } from './helpers/gameStateFixture';

const p1 = 'p1' as PlayerID;
const p2 = 'p2' as PlayerID;

function stepsOf(text: string, name: string) {
  return parseOracleTextToIR(text, name).abilities.flatMap((ability) => ability.steps || []);
}

describe('splice-name discard, die-roll counters, any target, tempting offer', () => {
  it('discards nothing when no card was spliced onto the countered spell', () => {
    const steps = stepsOf(
      "That spell's controller discards each card with the same name as a card spliced onto that spell.",
      "Minamo's Meddling",
    );
    const result = applyOracleIRStepsToGameState(
      asGameState({
        players: [
          { id: p1, life: 40, hand: [], library: [], graveyard: [], exile: [] },
          {
            id: p2,
            life: 40,
            hand: [{ id: 'bolt', name: 'Lightning Bolt', type_line: 'Instant' }],
            library: [],
            graveyard: [],
            exile: [],
          },
        ],
      }),
      steps,
      buildOracleIRExecutionContext({
        controllerId: p1,
        sourceId: 'meddling',
        targetSpellId: 'cub',
        lastMovedCards: [{ id: 'cub', name: 'Sweep Cub', controller: p2, controllerId: p2 }],
      } as any),
    );
    expect(steps.some((step) => step.kind === 'discard')).toBe(true);
    expect(result.automationGaps || []).toHaveLength(0);
    const hand = ((result.state as GameState).players.find((player) => player.id === p2) as any)?.hand || [];
    expect(hand.map((card: any) => card.name)).toEqual(['Lightning Bolt']);
  });

  it('discards the hand card whose name was spliced onto that spell', () => {
    const steps = stepsOf(
      "That spell's controller discards each card with the same name as a card spliced onto that spell.",
      "Minamo's Meddling",
    );
    const result = applyOracleIRStepsToGameState(
      asGameState({
        players: [
          { id: p1, life: 40, hand: [], library: [], graveyard: [], exile: [] },
          {
            id: p2,
            life: 40,
            hand: [
              { id: 'evermind', name: 'Evermind', type_line: 'Instant — Arcane' },
              { id: 'bolt', name: 'Lightning Bolt', type_line: 'Instant' },
            ],
            library: [],
            graveyard: [],
            exile: [],
          },
        ],
      }),
      steps,
      buildOracleIRExecutionContext({
        controllerId: p1,
        sourceId: 'meddling',
        targetSpellId: 'cub',
        lastMovedCards: [{
          id: 'cub',
          name: 'Sweep Cub',
          controller: p2,
          splicedCardNames: ['Evermind'],
        }],
      } as any),
    );
    expect(result.automationGaps || []).toHaveLength(0);
    const hand = ((result.state as GameState).players.find((player) => player.id === p2) as any)?.hand || [];
    expect(hand.map((card: any) => card.id)).toEqual(['bolt']);
  });

  it('puts that many +1/+1 counters from the die roll that just happened', () => {
    const steps = stepsOf('Put that many +1/+1 counters on this creature.', 'Atomwheel Acrobats');
    const result = applyOracleIRStepsToGameState(
      asGameState({
        players: [{ id: p1, life: 40, hand: [], library: [], graveyard: [], exile: [] }],
        battlefield: [{
          id: 'acrobat',
          controller: p1,
          type_line: 'Creature — Monkey Performer',
          card: { name: 'Atomwheel Acrobats', type_line: 'Creature — Monkey Performer' },
        }],
        lastDieRoll: { playerId: p1, result: 2 },
        lastDieRollByPlayer: { p1: { result: 2 } },
      } as any),
      steps,
      buildOracleIRExecutionContext({ controllerId: p1, sourceId: 'acrobat', sourceName: 'Atomwheel Acrobats' }),
    );
    expect(result.automationGaps || []).toHaveLength(0);
    const acrobat = ((result.state as GameState).battlefield || []).find((perm: any) => perm.id === 'acrobat') as any;
    expect(Number(acrobat?.counters?.['+1/+1'] || 0)).toBe(2);
  });

  it('deals X to each chosen any-target', () => {
    const steps = stepsOf(
      'Choose any target. Comet Storm deals X damage to each of them.',
      'Comet Storm',
    );
    const result = applyOracleIRStepsToGameState(
      asGameState({
        players: [
          { id: p1, life: 40, hand: [], library: [], graveyard: [], exile: [] },
          { id: p2, life: 40, hand: [], library: [], graveyard: [], exile: [] },
        ],
        life: { p1: 40, p2: 40 },
      } as any),
      steps,
      buildOracleIRExecutionContext({
        controllerId: p1,
        sourceId: 'storm',
        sourceName: 'Comet Storm',
        xValue: 3,
        targetPlayerId: p2,
        selectorContext: { chosenObjectIds: [p2], targetPlayerId: p2 },
      }),
    );
    expect(result.automationGaps || []).toHaveLength(0);
    const life = (result.state as any).life?.p2 ?? (result.state as GameState).players.find((player) => player.id === p2)?.life;
    expect(life).toBe(37);
  });

  it('keeps a tempting offer as one choice instead of a leftover copy', () => {
    const text = [
      'Tempting offer — Choose target instant or sorcery spell.',
      'Each opponent may copy that spell and may choose new targets for the copy they control.',
      'You copy that spell once plus an additional time for each opponent who copied the spell this way.',
      'You may choose new targets for the copies you control.',
    ].join('\n');
    const steps = stepsOf(text, 'Tempt with Mayhem');
    expect(steps.some((step) => step.kind === 'unknown')).toBe(false);
    expect(steps.filter((step) => step.kind === 'tempting_offer')).toHaveLength(1);
    expect(steps.some((step) => step.kind === 'copy_spell')).toBe(false);
  });

  it('makes the chosen spell uncounterable or colorless', () => {
    const state = asGameState({
      players: [
        { id: p1, life: 40, hand: [], library: [], graveyard: [], exile: [] },
        { id: p2, life: 40, hand: [], library: [], graveyard: [], exile: [] },
      ],
    }) as any;
    state.stack = [{
      id: 'spark',
      type: 'spell',
      controller: p2,
      canBeCountered: true,
      card: { id: 'spark_card', name: 'Shock', type_line: 'Instant', mana_cost: '{R}', colors: ['R'] },
    }];
    const uncounterable = applyOracleIRStepsToGameState(
      state,
      stepsOf("{R/G}: Target spell can't be countered.", 'Vexing Shusher'),
      buildOracleIRExecutionContext({ controllerId: p1, sourceId: 'shusher', targetSpellId: 'spark' } as any),
    );
    expect(uncounterable.automationGaps || []).toHaveLength(0);
    expect((uncounterable.state as any).stack[0].canBeCountered).toBe(false);

    state.stack[0].canBeCountered = true;
    const colorless = applyOracleIRStepsToGameState(
      state,
      stepsOf('{T}: Target spell becomes colorless.', 'Ersatz Gnomes'),
      buildOracleIRExecutionContext({ controllerId: p1, sourceId: 'gnomes', targetSpellId: 'spark' } as any),
    );
    expect(colorless.automationGaps || []).toHaveLength(0);
    expect((colorless.state as any).stack[0].card.colors).toEqual([]);
  });

  it('asks for a color, then paints the chosen spell that color', () => {
    const steps = stepsOf('{T}: Target instant or sorcery spell becomes the color of your choice.', 'Vodalian Mystic');
    expect(steps.map((step) => step.kind)).toEqual(['choose_color', 'grant_static_ability']);
    const state = asGameState({
      players: [
        { id: p1, life: 40, hand: [], library: [], graveyard: [], exile: [] },
        { id: p2, life: 40, hand: [], library: [], graveyard: [], exile: [] },
      ],
    }) as any;
    state.stack = [{
      id: 'spark',
      type: 'spell',
      controller: p2,
      card: { id: 'spark_card', name: 'Shock', type_line: 'Instant', mana_cost: '{R}', colors: ['R'] },
    }];
    const painted = applyOracleIRStepsToGameState(
      state,
      steps.filter((step) => step.kind === 'grant_static_ability'),
      buildOracleIRExecutionContext({
        controllerId: p1,
        sourceId: 'mystic',
        targetSpellId: 'spark',
        selectorContext: { chosenMana: '{U}' },
      } as any),
    );
    expect(painted.automationGaps || []).toHaveLength(0);
    expect((painted.state as any).stack[0].card.colors).toEqual(['U']);
  });

  it('harnesses the permanent when the effect names that card', () => {
    const steps = stepsOf('{5}{W}, {T}: Harness The Mind Stone. (Once harnessed, its infinity ability is active.)', 'The Mind Stone');
    expect(steps.map((step) => step.kind)).toEqual(['harness']);
    const result = applyOracleIRStepsToGameState(
      asGameState({
        battlefield: [
          { id: 'stone', controller: p1, card: { id: 'stone_card', name: 'The Mind Stone', type_line: 'Legendary Artifact' } },
        ],
      } as any),
      steps,
      buildOracleIRExecutionContext({ controllerId: p1, sourceId: 'stone' } as any),
    );
    expect(result.automationGaps || []).toHaveLength(0);
    const stone = (result.state.battlefield || []).find((perm: any) => perm.id === 'stone');
    expect(stone?.harnessed).toBe(true);
  });

  it('animates the land an Aura enchants', () => {
    const text = '{2}: Until end of turn, enchanted Swamp becomes a 2/2 black Spirit creature with "{B}: This creature gets +1/+1 until end of turn." It\'s still a land.';
    const steps = stepsOf(text, 'Genju of the Fens').filter((step) => step.kind === 'animate_permanent');
    const result = applyOracleIRStepsToGameState(
      asGameState({
        battlefield: [
          { id: 'swamp', controller: p1, card: { id: 'swamp_card', name: 'Swamp', type_line: 'Basic Land — Swamp' } },
          { id: 'genju', controller: p1, attachedTo: 'swamp', card: { id: 'genju_card', name: 'Genju of the Fens', type_line: 'Enchantment — Aura', oracle_text: 'Enchant Swamp' } },
        ],
      } as any),
      steps,
      buildOracleIRExecutionContext({ controllerId: p1, sourceId: 'genju' } as any),
    );
    expect(result.automationGaps || []).toHaveLength(0);
    const swamp = (result.state.battlefield || []).find((perm: any) => perm.id === 'swamp');
    expect(String(swamp?.card?.type_line || '').toLowerCase()).toContain('creature');
    expect(String(swamp?.card?.type_line || '').toLowerCase()).toContain('land');
  });
});
