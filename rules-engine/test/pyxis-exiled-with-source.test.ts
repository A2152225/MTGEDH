import { describe, expect, it } from 'vitest';
import type { GameState } from '../../shared/src';
import { parseOracleTextToIR } from '../src/oracleIRParser';
import { applyOracleIRStepsToGameState, buildOracleIRExecutionContext } from '../src/oracleIRExecutor';

function stepsOf(text: string) {
  return (parseOracleTextToIR(text, 'Pyxis of Pandemonium').abilities || []).flatMap((ability) => ability.steps || []);
}

function board(): GameState {
  const land = { id: 'forest', name: 'Forest', type_line: 'Basic Land — Forest' };
  const bolt = { id: 'bolt', name: 'Lightning Bolt', type_line: 'Instant' };
  return {
    id: 'pyxis',
    format: 'commander',
    players: [
      { id: 'p1', name: 'P1', seat: 0, life: 40, library: [land], hand: [], graveyard: [], exile: [] },
      { id: 'p2', name: 'P2', seat: 1, life: 40, library: [bolt], hand: [], graveyard: [], exile: [] },
    ],
    startingLife: 40,
    life: { p1: 40, p2: 40 },
    turnPlayer: 'p1',
    priority: 'p1',
    stack: [],
    battlefield: [{ id: 'pyxis', controller: 'p1', owner: 'p1', card: { name: 'Pyxis of Pandemonium' } }],
    commandZone: {},
    phase: 'precombatMain',
    active: true,
  } as any;
}

describe('face-down exile is exiled with its source', () => {
  it('puts permanent cards exiled face down with Pyxis onto the battlefield', () => {
    const exile = stepsOf('Each player exiles the top card of their library face down.');
    const exiled = applyOracleIRStepsToGameState(
      board(),
      exile,
      buildOracleIRExecutionContext({ controllerId: 'p1', sourceId: 'pyxis', sourceName: 'Pyxis of Pandemonium' }),
    );
    const p1Exile = (exiled.state.players.find((player) => player.id === 'p1') as any).exile;
    const p2Exile = (exiled.state.players.find((player) => player.id === 'p2') as any).exile;
    expect(p1Exile.map((card: any) => card.exiledWithSourceId)).toEqual(['pyxis']);
    expect(p2Exile.map((card: any) => card.exiledWithSourceId)).toEqual(['pyxis']);

    const reveal = stepsOf('Each player turns face up all cards they own exiled with this artifact, then puts all permanent cards among them onto the battlefield.');
    const entered = applyOracleIRStepsToGameState(
      exiled.state,
      reveal,
      buildOracleIRExecutionContext({ controllerId: 'p1', sourceId: 'pyxis', sourceName: 'Pyxis of Pandemonium' }),
    );
    const names = ((entered.state as any).battlefield || []).map((perm: any) => perm?.card?.name || perm?.name);
    expect(names).toContain('Forest');
    expect(names).not.toContain('Lightning Bolt');
    const boltStillExiled = (entered.state.players.find((player) => player.id === 'p2') as any).exile
      .some((card: any) => card.name === 'Lightning Bolt');
    expect(boltStillExiled).toBe(true);
  });
});
