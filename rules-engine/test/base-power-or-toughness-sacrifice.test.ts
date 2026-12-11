import { describe, expect, it } from 'vitest';

import type { PlayerID } from '../../shared/src';
import { buildSacrificeTargetSelectionOptions } from '../src/oracleIRExecutorBattlefieldSacrificeWhat';
import { applyOracleIRStepsToGameState } from '../src/oracleIRExecutor';
import { parseOracleTextToIR } from '../src/oracleIRParser';
import { asGameState } from './helpers/gameStateFixture';

const p1 = 'p1' as PlayerID;
const p2 = 'p2' as PlayerID;
const EFFECT = 'sacrifice any number of creatures each with base power or toughness 1 or less. Create that many 4/4 colorless Eldrazi Angel creature tokens with flying and vigilance.';

function creature(id: string, controller: PlayerID, name: string, power: string, toughness: string) {
  return {
    id,
    name,
    controller,
    basePower: Number(power),
    baseToughness: Number(toughness),
    card: { id: `${id}-card`, name, type_line: 'Creature — Test', power, toughness },
  };
}

function board() {
  return asGameState({
    players: [{ id: p1 }, { id: p2 }],
    battlefield: [
      creature('source', p1, 'Angelic Aberration', '4', '4'),
      creature('bears', p1, 'Grizzly Bears', '2', '2'),
      creature('small', p1, 'Memnite', '1', '1'),
      creature('tall', p1, 'Tall', '2', '1'),
      creature('giant', p2, 'Hill Giant', '3', '3'),
    ],
  });
}

describe('sacrifice creatures with base power or toughness 1 or less, then create that many', () => {
  const steps = parseOracleTextToIR(EFFECT, 'Angelic Aberration').abilities[0]?.steps || [];

  it('offers only creatures with base power or toughness 1 or less', () => {
    const sacrifice = steps.find((step) => step.kind === 'sacrifice');
    const built = buildSacrificeTargetSelectionOptions(board(), sacrifice as any, {
      controllerId: p1,
      sourceId: 'source',
    });
    expect(built?.options.map((option) => option.id).sort()).toEqual(['small', 'tall']);
    expect(built?.minTargets).toBe(0);
  });

  it('does not sacrifice the entering 4/4 just because it is bound, and asks instead', () => {
    const result = applyOracleIRStepsToGameState(board(), steps, {
      controllerId: p1,
      sourceId: 'source',
      sourceName: 'Angelic Aberration',
      targetPermanentId: 'source',
      interactivePlayerChoices: true,
    }, { haltOnPlayerChoiceRequired: true, allowOptional: true });

    expect((result.pendingContinuationSteps || []).map((step) => step.kind)).toEqual(['create_token']);
    expect((result.automationGaps || []).map((gap) => gap.reasonCode)).toEqual(['player_choice_required']);
    const names = ((result.state as any).battlefield as any[]).map((permanent) => permanent.card?.name);
    expect(names).toEqual(expect.arrayContaining(['Angelic Aberration', 'Grizzly Bears', 'Memnite', 'Tall', 'Hill Giant']));
  });

  it('sacrifices the chosen 1/1 and creates that many 4/4 Angels', () => {
    const result = applyOracleIRStepsToGameState(board(), steps, {
      controllerId: p1,
      sourceId: 'source',
      sourceName: 'Angelic Aberration',
      selectorContext: { chosenObjectIds: ['small'] },
      interactivePlayerChoices: false,
    }, { allowOptional: true });

    expect((result.automationGaps || []).map((gap) => `${gap.reasonCode}|${gap.raw}`)).toEqual([]);
    const names = ((result.state as any).battlefield as any[]).map((permanent) => permanent.card?.name || permanent.name);
    expect(names).toEqual(expect.arrayContaining(['Angelic Aberration', 'Grizzly Bears', 'Tall', 'Hill Giant']));
    expect(names).not.toContain('Memnite');
    const angel = ((result.state as any).battlefield as any[]).find((permanent) => (permanent.card?.name || permanent.name) === 'Angel');
    expect(angel?.power ?? angel?.basePower).toBe(4);
    expect(angel?.toughness ?? angel?.baseToughness).toBe(4);
    expect(String(angel?.card?.oracle_text || '')).toMatch(/flying/i);
    expect(String(angel?.card?.oracle_text || '')).toMatch(/vigilance/i);
  });
});
