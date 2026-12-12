import { describe, expect, it } from 'vitest';

import type { PlayerID } from '../../shared/src';
import { applyOracleIRStepsToGameState } from '../src/oracleIRExecutor.js';
import { parseOracleTextToIR } from '../src/oracleIRParser.js';
import { asGameState } from './helpers/gameStateFixture';

const p1 = 'p1' as PlayerID;

const ECOLOGICAL = 'Search your library and graveyard for up to four creature cards with different names that each have mana value X or less and reveal them. An opponent chooses two of those cards. Shuffle the chosen cards into your library and put the rest onto the battlefield. Exile Ecological Appreciation.';
const GIFTS = 'Search your library for up to four cards with different names and reveal them. Target opponent chooses two of those cards. Put the chosen cards into your graveyard and the rest into your hand. Then shuffle.';

function card(id: string, name: string, typeLine: string, cmc: number, manaCost: string) {
  return { id, name, type_line: typeLine, cmc, mana_cost: manaCost, power: '2', toughness: '2' };
}

function stateWith(library: any[], graveyard: any[] = []) {
  return asGameState({
    players: [{ id: p1, library, hand: [], graveyard, exile: [] }],
    battlefield: [],
  });
}

function searchStep(text: string) {
  const steps = parseOracleTextToIR(text, 'Probe').abilities.flatMap((ability) => ability.steps);
  return steps.find((step) => step.kind === 'search_library') as any;
}

describe('opponent chooses two of the searched cards', () => {
  it('parses Ecological Appreciation as one search of the library and graveyard', () => {
    const step = searchStep(ECOLOGICAL);
    expect(step.opponentChoosesTwo).toMatchObject({
      zones: ['library', 'graveyard'],
      maxResults: 4,
      chosenTo: 'library',
      restTo: 'battlefield',
    });
    expect(step.criteria.text).toBe('creature cards with different names that each have mana value X or less');
    const raws = parseOracleTextToIR(ECOLOGICAL, 'Ecological Appreciation').abilities
      .flatMap((ability) => ability.steps)
      .map((step) => String(step.raw || ''));
    expect(raws.some((raw) => /shuffle the chosen cards into your library/i.test(raw) && !/search your library/i.test(raw))).toBe(false);
  });

  it('shuffles the only cheap graveyard creature into the library', () => {
    const parsed = parseOracleTextToIR(ECOLOGICAL, 'Ecological Appreciation');
    const steps = parsed.abilities.flatMap((ability) => ability.steps).filter((step) => step.kind === 'search_library');
    expect(parsed.abilities.flatMap((ability) => ability.steps).some((step) => step.kind === 'exile' && (step as any).target?.text === 'this spell')).toBe(true);
    const result = applyOracleIRStepsToGameState(stateWith(
      [card('bear', 'Grizzly Bears', 'Creature — Bear', 2, '{1}{G}'), card('forest', 'Forest', 'Basic Land — Forest', 0, '')],
      [card('memnite', 'Memnite', 'Artifact Creature — Construct', 0, '{0}')],
    ), steps, {
      controllerId: p1,
      sourceId: 'spell',
      xValue: 1,
      interactivePlayerChoices: false,
    });
    expect(result.automationGaps || []).toEqual([]);
    const player = result.state?.players.find((entry) => entry.id === p1) as any;
    expect(player.graveyard.map((entry: any) => entry.name)).toEqual([]);
    expect(player.library.map((entry: any) => entry.name).sort()).toEqual(['Forest', 'Grizzly Bears', 'Memnite']);
    expect(result.state?.battlefield || []).toEqual([]);
  });

  it('puts the cards the opponent did not choose onto the battlefield', () => {
    const parsed = parseOracleTextToIR(ECOLOGICAL, 'Ecological Appreciation');
    const steps = parsed.abilities.flatMap((ability) => ability.steps).filter((step) => step.kind === 'search_library');
    const result = applyOracleIRStepsToGameState(stateWith([
      card('bear', 'Grizzly Bears', 'Creature — Bear', 2, '{1}{G}'),
      card('elf', 'Llanowar Elves', 'Creature — Elf', 1, '{G}'),
      card('goblin', 'Raging Goblin', 'Creature — Goblin', 1, '{R}'),
    ]), steps, {
      controllerId: p1,
      sourceId: 'spell',
      xValue: 2,
      interactivePlayerChoices: false,
    });
    expect(result.automationGaps || []).toEqual([]);
    const names = (result.state?.battlefield || []).map((perm: any) => perm.card?.name || perm.name);
    expect(names).toEqual(['Raging Goblin']);
    const library = ((result.state?.players.find((entry) => entry.id === p1) as any).library || []).map((entry: any) => entry.name);
    expect(library.sort()).toEqual(['Grizzly Bears', 'Llanowar Elves']);
  });

  it('records exile this spell as the resolving spell leaving for exile', () => {
    const step = {
      kind: 'exile' as const,
      target: { kind: 'raw' as const, text: 'this spell' },
      raw: 'Exile this spell',
    };
    const result = applyOracleIRStepsToGameState(stateWith([]), [step], {
      controllerId: p1,
      sourceId: 'spell-1',
      sourceName: 'Ecological Appreciation',
      sourceObjectType: 'spell',
      interactivePlayerChoices: false,
    });
    expect(result.automationGaps || []).toEqual([]);
    expect((result.state as any)?.resolvingSpellSelfMove).toMatchObject({
      sourceId: 'spell-1',
      destination: 'exile',
    });
  });

  it('does not fail when nothing matches', () => {
    const steps = parseOracleTextToIR(ECOLOGICAL, 'Ecological Appreciation').abilities.flatMap((ability) => ability.steps)
      .filter((step) => step.kind === 'search_library');
    const result = applyOracleIRStepsToGameState(stateWith(
      [card('bear', 'Grizzly Bears', 'Creature — Bear', 2, '{1}{G}')],
    ), steps, {
      controllerId: p1,
      sourceId: 'spell',
      xValue: 0,
      interactivePlayerChoices: false,
    });
    expect(result.automationGaps || []).toEqual([]);
    expect(result.skippedSteps || []).toEqual([]);
    expect(result.state?.battlefield || []).toEqual([]);
  });

  it('parses Gifts Ungiven as the opponent taking two and the caster keeping the rest', () => {
    const step = searchStep(GIFTS);
    expect(step.opponentChoosesTwo).toMatchObject({
      zones: ['library'],
      chosenTo: 'graveyard',
      restTo: 'hand',
      shuffleLibrary: true,
    });
    const result = applyOracleIRStepsToGameState(stateWith([
      card('a', 'Alpha', 'Creature — Elf', 1, '{G}'),
      card('b', 'Beta', 'Instant', 1, '{U}'),
      card('c', 'Gamma', 'Sorcery', 2, '{1}{R}'),
    ]), [step], {
      controllerId: p1,
      sourceId: 'gifts',
      interactivePlayerChoices: false,
    });
    expect(result.automationGaps || []).toEqual([]);
    const player = result.state?.players.find((entry) => entry.id === p1) as any;
    expect(player.graveyard.map((entry: any) => entry.name).sort()).toEqual(['Alpha', 'Beta']);
    expect(player.hand.map((entry: any) => entry.name)).toEqual(['Gamma']);
    expect(player.library).toEqual([]);
  });
});
