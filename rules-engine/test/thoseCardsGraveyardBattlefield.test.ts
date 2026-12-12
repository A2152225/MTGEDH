import { describe, expect, it } from 'vitest';
import { parseOracleTextToIR } from '../src/oracleIRParser';
import { applyOracleIRStepsToGameState } from '../src/oracleIRExecutor';

function stepsOf(text: string, name: string) {
  return parseOracleTextToIR(text, name).abilities.flatMap((ability) => ability.steps || []);
}

describe('put those graveyard cards onto the battlefield', () => {
  it('keeps the per-player graveyard choice instead of dropping it', () => {
    const ghouls = stepsOf(
      "For each player, choose a creature card in that player's graveyard. Put those cards onto the battlefield under your control.",
      "Ghouls' Night Out",
    );
    expect(ghouls.map((step) => step.kind)).toEqual(['choose_target_creature', 'move_zone']);
    expect(String((ghouls[0] as { target?: { text?: string } }).target?.text || '')).toBe(
      "target creature card in that player's graveyard",
    );

    const dredge = stepsOf(
      'Each opponent chooses a creature card in their graveyard. Put those cards onto the battlefield under your control.',
      'Dredge the Mire',
    );
    expect(dredge[0]?.kind).toBe('choose_target_creature');
    expect(String((dredge[0] as { target?: { text?: string } }).target?.text || '')).toBe(
      "target creature card in an opponent's graveyard",
    );
  });

  it('puts the chosen graveyard cards onto the battlefield under your control', () => {
    const steps = stepsOf(
      "For each player, choose a creature card in that player's graveyard. Put those cards onto the battlefield under your control.",
      "Ghouls' Night Out",
    );
    const card = (id: string, name: string, type: string) => ({ id, name, type_line: type });
    const state = {
      players: [
        { id: 'p1', life: 40, library: [], hand: [], graveyard: [] },
        { id: 'p2', life: 40, library: [], hand: [], graveyard: [] },
      ],
      zones: {
        p1: { graveyard: [card('g1', 'Grizzly Bears', 'Creature — Bear')], library: [], hand: [] },
        p2: { graveyard: [card('g2', 'Memnite', 'Artifact Creature — Construct')], library: [], hand: [] },
      },
      battlefield: [],
      stack: [],
    } as any;
    const result = applyOracleIRStepsToGameState(state, steps, {
      controllerId: 'p1',
      sourceId: 'spell',
      sourceName: "Ghouls' Night Out",
      sourceObjectType: 'spell',
      selectorContext: { chosenObjectIds: ['g1', 'g2'] },
    } as any);
    expect(result.skippedSteps.map((step) => step.kind)).toEqual([]);
    expect((result.state.battlefield || []).map((perm: any) => perm.card?.name || perm.name).sort()).toEqual([
      'Grizzly Bears',
      'Memnite',
    ]);
    const controllers = (result.state.battlefield || []).map((perm: any) => perm.controller);
    expect(controllers).toEqual(['p1', 'p1']);
  });
});
