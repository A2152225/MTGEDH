import { describe, expect, it } from 'vitest';

import type { GameState, PlayerID } from '../../shared/src';
import { applyOracleIRStepsToGameState, buildOracleIRExecutionContext } from '../src/oracleIRExecutor.js';
import { detectCastTrigger } from '../src/cards/castTriggers.js';
import { collectOracleEffectSteps, collectSpellResolutionEffectSteps } from '../../server/src/state/modules/trigger-runtime-wiring.js';

describe('copy of an already chosen target', () => {
  const p1 = 'p1' as PlayerID;

  it('copies the chosen graveyard creature card, not a creature on the battlefield', () => {
    const effectText = "Create a token that's a copy of target creature card in your graveyard, except it's an artifact in addition to its other types.";
    const steps = collectOracleEffectSteps(effectText, 'Feldon of the Third Path');
    const state = {
      players: [
        {
          id: p1,
          graveyard: [{ id: 'wurm', name: 'Craw Wurm', type_line: 'Creature — Wurm', power: '6', toughness: '4' }],
        },
        { id: 'p2', graveyard: [] },
      ],
      battlefield: [
        { id: 'bears', controller: p1, card: { id: 'bears-card', name: 'Grizzly Bears', type_line: 'Creature — Bear', power: '2', toughness: '2' } },
        { id: 'memnite', controller: p1, card: { id: 'memnite-card', name: 'Memnite', type_line: 'Artifact Creature — Construct', power: '1', toughness: '1' } },
      ],
    } as GameState;

    const ctx = buildOracleIRExecutionContext({
      controllerId: p1,
      sourceId: 'feldon',
      sourceName: 'Feldon of the Third Path',
      sourceObjectType: 'ability',
      selectorContext: { chosenObjectIds: ['wurm'] },
    });

    const result = applyOracleIRStepsToGameState(state, steps, ctx, { allowOptional: true });
    const token = (result.state as GameState).battlefield?.find((perm) => perm.isToken);
    const choiceGap = (result.automationGaps || []).some((gap) => gap.reasonCode === 'player_choice_required' && gap.stepKind === 'create_token');

    expect(token?.card?.name).toBe('Craw Wurm');
    expect(choiceGap).toBe(false);
  });

  it('copies the chosen permanent when several permanents you control would otherwise match', () => {
    const effectText = "Demonstrate (When you cast this spell, you may copy it. If you do, choose an opponent to also copy it. Players may choose new targets for their copies.)\nCreate a token that's a copy of target permanent you control.";
    const steps = collectSpellResolutionEffectSteps(effectText, 'Replication Technique');
    const state = {
      players: [{ id: p1 }, { id: 'p2' }],
      battlefield: [
        { id: 'bears', controller: p1, card: { name: 'Grizzly Bears', type_line: 'Creature — Bear', power: '2', toughness: '2' } },
        { id: 'plains', controller: p1, card: { name: 'Plains', type_line: 'Basic Land — Plains' } },
      ],
    } as GameState;

    const ctx = buildOracleIRExecutionContext({
      controllerId: p1,
      sourceId: 'spell',
      sourceName: 'Replication Technique',
      sourceObjectType: 'spell',
      targetPermanentId: 'plains',
      selectorContext: { targetPermanentId: 'plains', chosenObjectIds: ['plains'] },
    });

    const result = applyOracleIRStepsToGameState(state, steps, ctx, { allowOptional: true });
    const token = (result.state as GameState).battlefield?.find((perm) => perm.isToken);

    expect(steps.some((step) => step.kind === 'create_token')).toBe(true);
    expect(token?.card?.name).toBe('Plains');
    expect((result.automationGaps || []).some((gap) => gap.stepKind === 'create_token')).toBe(false);
  });

  it('gives the chosen player a token copy of the chosen creature you control', () => {
    const effectText = "Target player creates a token that's a copy of target creature you control.";
    const steps = collectSpellResolutionEffectSteps(effectText, 'Echocasting Symposium');
    const state = {
      players: [{ id: p1 }, { id: 'p2' }],
      battlefield: [
        { id: 'bear', controller: p1, card: { name: 'Grizzly Bears', type_line: 'Creature — Bear', power: '2', toughness: '2' } },
        { id: 'memnite', controller: p1, card: { name: 'Memnite', type_line: 'Artifact Creature — Construct', power: '1', toughness: '1' } },
        { id: 'giant', controller: 'p2', card: { name: 'Hill Giant', type_line: 'Creature — Giant', power: '3', toughness: '3' } },
      ],
    } as GameState;

    const ctx = buildOracleIRExecutionContext({
      controllerId: p1,
      sourceName: 'Echocasting Symposium',
      sourceObjectType: 'spell',
      targetPlayerId: 'p2' as PlayerID,
      selectorContext: { targetPlayerId: 'p2', chosenObjectIds: ['p2', 'bear'] },
    });

    const result = applyOracleIRStepsToGameState(state, steps, ctx, { allowOptional: true });
    const token = (result.state as GameState).battlefield?.find((perm) => perm.isToken);

    expect(token?.card?.name).toBe('Grizzly Bears');
    expect(token?.controller).toBe('p2');
    expect((result.automationGaps || []).some((gap) => gap.reasonCode === 'player_choice_required')).toBe(false);
  });

  it('does not treat the demonstrate reminder as a cast trigger', () => {
    const info = detectCastTrigger(
      "Demonstrate (When you cast this spell, you may copy it. If you do, choose an opponent to also copy it. Players may choose new targets for their copies.)\nCreate a token that's a copy of target permanent you control.",
    );
    expect(info.hasCastTrigger).toBe(false);
  });

  it('does not ask again when a copied spell kept a target the new controller does not control', () => {
    const effectText = "Create a token that's a copy of target permanent you control.";
    const steps = collectOracleEffectSteps(effectText, 'Replication Technique');
    const state = {
      players: [{ id: p1 }, { id: 'p2' }],
      battlefield: [
        { id: 'memnite', controller: p1, card: { name: 'Memnite', type_line: 'Artifact Creature — Construct', power: '1', toughness: '1' } },
        { id: 'bears', controller: 'p2', card: { name: 'Grizzly Bears', type_line: 'Creature — Bear', power: '2', toughness: '2' } },
        { id: 'giant', controller: 'p2', card: { name: 'Hill Giant', type_line: 'Creature — Giant', power: '3', toughness: '3' } },
      ],
    } as GameState;

    const ctx = buildOracleIRExecutionContext({
      controllerId: 'p2' as PlayerID,
      sourceId: 'copy',
      sourceName: 'Replication Technique',
      sourceObjectType: 'spell',
      targetPermanentId: 'memnite',
      selectorContext: { targetPermanentId: 'memnite', chosenObjectIds: ['memnite'] },
    });

    const result = applyOracleIRStepsToGameState(state, steps, ctx, { allowOptional: true });
    const created = (result.state as GameState).battlefield?.filter((perm) => perm.isToken) || [];

    expect(created).toHaveLength(0);
    expect((result.automationGaps || []).some((gap) => gap.reasonCode === 'player_choice_required')).toBe(false);
  });

  it('copies the one creature card exiled with the source', () => {
    const effectText = "Create a token that's a copy of target creature card exiled with this artifact, except it's a 6/6 green Dinosaur creature with trample.";
    const steps = collectOracleEffectSteps(effectText, 'Dino DNA');
    const state = {
      players: [
        {
          id: p1,
          exile: [{ id: 'rex', name: 'Regisaur Alpha', type_line: 'Creature — Dinosaur', power: '4', toughness: '4', exiledWith: 'dna' }],
        },
      ],
      battlefield: [
        { id: 'dna', controller: p1, card: { name: 'Dino DNA', type_line: 'Artifact' } },
        { id: 'bears', controller: p1, card: { name: 'Grizzly Bears', type_line: 'Creature — Bear' } },
      ],
    } as GameState;

    const ctx = buildOracleIRExecutionContext({
      controllerId: p1,
      sourceId: 'dna',
      sourceName: 'Dino DNA',
      sourceObjectType: 'ability',
      selectorContext: { chosenObjectIds: ['rex'] },
    });

    const result = applyOracleIRStepsToGameState(state, steps, ctx, { allowOptional: true });
    const token = (result.state as GameState).battlefield?.find((perm) => perm.isToken);

    expect(token?.card?.name).toBe('Regisaur Alpha');
    expect((result.automationGaps || []).some((gap) => gap.stepKind === 'create_token' && gap.reasonCode === 'player_choice_required')).toBe(false);
  });
});
