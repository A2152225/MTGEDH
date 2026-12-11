import { describe, expect, it } from 'vitest';

import type { GameState, PlayerID } from '../../shared/src';
import { applyOracleIRStepsToGameState, buildOracleIRExecutionContext } from '../src/oracleIRExecutor.js';
import { previewPreventedDamage } from '../src/oracleIRDamagePrevention.js';
import { collectOracleEffectSteps } from '../../server/src/state/modules/trigger-runtime-wiring.js';

const p1 = 'p1' as PlayerID;
const p2 = 'p2' as PlayerID;

function lifeOf(state: GameState, id: PlayerID): number {
  return Number((state.players || []).find((player) => player.id === id)?.life);
}

function board(extra: Partial<GameState> = {}): GameState {
  return {
    id: 'printed-life',
    turnNumber: 1,
    players: [
      { id: p1, life: 40, hand: [], graveyard: [], exile: [] },
      { id: p2, life: 20, hand: [], graveyard: [], exile: [] },
    ],
    battlefield: [
      { id: 'elf', controller: p1, card: { name: 'Llanowar Elves', type_line: 'Creature — Elf', colors: ['G'], power: '1', toughness: '1' } },
      { id: 'bear', controller: p2, card: { name: 'Grizzly Bears', type_line: 'Creature — Bear', colors: ['G'], power: '2', toughness: '2' } },
      { id: 'soldier', controller: p1, card: { name: 'Soldier', type_line: 'Creature — Soldier', colors: ['W'], power: '1', toughness: '1' } },
    ],
    stack: [],
    ...extra,
  } as unknown as GameState;
}

describe('printed life, fight reminder, and spell-damage redirect', () => {
  it('gains X plus 1 life, where X is the number of green creatures on the battlefield', () => {
    const steps = collectOracleEffectSteps(
      'You gain X plus 1 life, where X is the number of green creatures on the battlefield.',
      'An-Havva Inn',
    );
    const result = applyOracleIRStepsToGameState(
      board(),
      steps,
      buildOracleIRExecutionContext({ controllerId: p1, sourceName: 'An-Havva Inn' }),
    );
    expect((result.automationGaps || []).map((gap) => gap.reasonCode)).toEqual([]);
    expect(lifeOf(result.state, p1)).toBe(43);
  });

  it('gains 2 life for each black and/or red creature the target opponent controls', () => {
    const steps = collectOracleEffectSteps(
      'When this creature enters, you gain 2 life for each black and/or red creature target opponent controls.',
      'Honorable Scout',
    );
    const colored = (id: string, colors: string[]) => ({
      id,
      controller: p2,
      owner: p2,
      card: { name: id, type_line: 'Creature — Test', colors, power: '2', toughness: '2' },
    });
    const gain = (battlefield: unknown[]) => applyOracleIRStepsToGameState(
      board({ battlefield: battlefield as GameState['battlefield'] }),
      steps,
      buildOracleIRExecutionContext({ controllerId: p1, sourceName: 'Honorable Scout' }, { targetOpponentId: p2 }),
    );
    const mixed = gain([
      colored('red', ['R']),
      colored('black', ['B']),
      colored('both', ['B', 'R']),
      colored('green', ['G']),
      colored('white', ['W']),
    ]);
    expect((mixed.automationGaps || []).map((gap) => gap.reasonCode)).toEqual([]);
    expect(lifeOf(mixed.state, p1)).toBe(46);
    const onlyGreen = gain([colored('green', ['G'])]);
    expect((onlyGreen.automationGaps || []).map((gap) => gap.reasonCode)).toEqual([]);
    expect(lifeOf(onlyGreen.state, p1)).toBe(40);
    const bothColors = collectOracleEffectSteps(
      'You gain 1 life for each red and white creature target opponent controls.',
      'Honor Test',
    );
    const boros = applyOracleIRStepsToGameState(
      board({
        battlefield: [
          colored('boros', ['R', 'W']),
          colored('mono', ['R']),
        ] as unknown as GameState['battlefield'],
      }),
      bothColors,
      buildOracleIRExecutionContext({ controllerId: p1, sourceName: 'Honor Test' }, { targetOpponentId: p2 }),
    );
    expect((boros.automationGaps || []).map((gap) => gap.reasonCode)).toEqual([]);
    expect(lifeOf(boros.state, p1)).toBe(41);
  });

  it('two target players exchange life totals', () => {
    const steps = collectOracleEffectSteps('{6}, {T}: Two target players exchange life totals.', 'Soul Conduit');
    const result = applyOracleIRStepsToGameState(
      board(),
      steps,
      buildOracleIRExecutionContext({ controllerId: p1, sourceName: 'Soul Conduit' }),
    );
    expect((result.automationGaps || []).map((gap) => gap.reasonCode)).toEqual([]);
    expect(lifeOf(result.state, p1)).toBe(20);
    expect(lifeOf(result.state, p2)).toBe(40);
  });

  it('a fight reminder parenthetical is not a damage step', () => {
    const steps = collectOracleEffectSteps(
      "if it was bargained, it fights up to one target creature you don't control. (Each deals damage equal to its power to the other.).",
      "Agatha's Champion",
    );
    const raws = steps.map((step) => String((step as { raw?: string }).raw || ''));
    expect(raws.some((raw) => raw.trim().startsWith('('))).toBe(false);
    const reminder = applyOracleIRStepsToGameState(
      board(),
      [{ kind: 'deal_damage', amount: { kind: 'unknown', raw: 'that' }, target: { kind: 'raw', text: 'the other' }, raw: '(Each deals damage equal to its power to the other' } as any],
      buildOracleIRExecutionContext({ controllerId: p1, sourceId: 'agatha', sourceName: "Agatha's Champion" }),
    );
    expect((reminder.automationGaps || []).map((gap) => gap.reasonCode)).toEqual([]);
    expect(lifeOf(reminder.state, p1)).toBe(40);
  });

  it('the next instant or sorcery that would damage you damages its controller instead', () => {
    const steps = collectOracleEffectSteps(
      '{1}: The next time an instant or sorcery spell would deal damage to you this turn, that spell deals that damage to its controller instead.',
      'Aegis of Honor',
    );
    expect(steps.map((step) => step.kind)).toEqual(['prevent_damage']);
    const shielded = applyOracleIRStepsToGameState(
      board(),
      steps,
      buildOracleIRExecutionContext({ controllerId: p1, sourceId: 'aegis', sourceName: 'Aegis of Honor' }),
    );
    expect((shielded.automationGaps || []).map((gap) => gap.reasonCode)).toEqual([]);
    const withBolt = {
      ...shielded.state,
      stack: [{ id: 'bolt', type: 'spell', controller: p2, card: { name: 'Lightning Bolt', type_line: 'Instant', colors: ['R'] } }],
    } as unknown as GameState;
    const redirected = previewPreventedDamage(withBolt, 3, 'bolt', { targetPlayerId: p1 });
    expect(redirected.remainingDamage).toBe(0);
    expect(lifeOf(redirected.state || withBolt, p1)).toBe(40);
    expect(lifeOf(redirected.state || withBolt, p2)).toBe(17);
    const creatureSource = {
      ...shielded.state,
      battlefield: [
        ...(shielded.state.battlefield || []),
        { id: 'beast', controller: p2, card: { name: 'Beast', type_line: 'Creature — Beast', colors: ['G'] } },
      ],
    } as unknown as GameState;
    const notRedirected = previewPreventedDamage(creatureSource, 3, 'beast', { targetPlayerId: p1 });
    expect(notRedirected.remainingDamage).toBe(3);
    expect(lifeOf(notRedirected.state || creatureSource, p2)).toBe(20);
  });
});
