import { afterEach, describe, expect, it } from 'vitest';

import type { PlayerID } from '../../shared/src/index.js';
import { createInitialGameState } from '../src/state/gameState.js';
import { executeTriggerEffect } from '../src/state/modules/stackExecuteTriggerEffectUtils.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';

const createdGames: string[] = [];

afterEach(() => {
  while (createdGames.length > 0) {
    ResolutionQueueManager.removeQueue(createdGames.pop()!);
  }
});

function card(id: string, name: string, typeLine: string, zone: string) {
  return { id, name, type_line: typeLine, zone };
}

function setup(gameId: string, hands: Record<string, any[]>, libraries: Record<string, any[]> = {}) {
  createdGames.push(gameId);
  const game: any = createInitialGameState(gameId);
  const ids = ['p1', 'p2', 'p3'];
  for (const id of ids) game.applyEvent({ type: 'join', playerId: id, name: id.toUpperCase() });
  const state = game.state as any;
  state.zones = state.zones || {};
  game.libraries = new Map<string, any[]>();
  for (const id of ids) {
    const player = state.players.find((entry: any) => entry.id === id);
    player.hand = (hands[id] || []).map((entry) => ({ ...entry }));
    player.library = (libraries[id] || [
      card(id + '_lib1', 'Island', 'Basic Land \u2014 Island', 'library'),
      card(id + '_lib2', 'Mountain', 'Basic Land \u2014 Mountain', 'library'),
    ]).map((entry) => ({ ...entry }));
    player.graveyard = [];
    state.zones[id] = {
      hand: player.hand,
      handCount: player.hand.length,
      graveyard: [],
      graveyardCount: 0,
      library: player.library,
      libraryCount: player.library.length,
      exile: [],
      exileCount: 0,
    };
    game.libraries.set(id, player.library.map((entry: any) => ({ ...entry })));
  }
  game.gameId = gameId;
  ResolutionQueueManager.removeQueue(gameId);
  return game;
}

function runTrigger(game: any, gameId: string, sourceName: string, effectText: string) {
  executeTriggerEffect(game, 'p1' as PlayerID, sourceName, effectText, {
    id: gameId + '_trigger',
    source: gameId + '_source',
    permanentId: gameId + '_source',
    sourceName,
    controller: 'p1',
    gameId,
  });
  return (ResolutionQueueManager.getQueue(gameId).steps || []).filter(
    (step: any) => step.status !== 'completed' && step.status !== 'cancelled',
  );
}

function choiceRaw(step: any): string {
  try {
    const parsed = JSON.parse(String(step.oracleIrChoiceStepJson || '[]'));
    return String(parsed?.[0]?.raw || '');
  } catch {
    return '';
  }
}

function describeQueue(steps: any[]): string {
  return steps.map((step) => step.type + ':' + step.playerId + ':' + String(step.description || '')).join(' | ');
}

const mixedHand = (p: string) => [
  card(p + '_forest', 'Forest', 'Basic Land \u2014 Forest', 'hand'),
  card(p + '_bear', 'Grizzly Bears', 'Creature \u2014 Bear', 'hand'),
];

const topLibrary = (p: string) => [
  card(p + '_l1', 'Forest', 'Basic Land \u2014 Forest', 'library'),
  card(p + '_l2', 'Grizzly Bears', 'Creature \u2014 Bear', 'library'),
  card(p + '_l3', 'Island', 'Basic Land \u2014 Island', 'library'),
  card(p + '_l4', 'Shock', 'Instant', 'library'),
  card(p + '_l5', 'Sol Ring', 'Artifact', 'library'),
  card(p + '_l6', 'Mountain', 'Basic Land \u2014 Mountain', 'library'),
];

describe('Oracle IR prompt claimed-step guard', () => {
  it('Kynaios and Tiro of Meletis end-step trigger queues one KYNAIOS_CHOICE per player and no overlapping prompt', () => {
    const gameId = 'am69_kynaios_single_prompt';
    const game = setup(gameId, { p1: mixedHand('p1'), p2: mixedHand('p2'), p3: mixedHand('p3') });
    const steps = runTrigger(
      game,
      gameId,
      'Kynaios and Tiro of Meletis',
      "At the beginning of your end step, draw a card. Each player may put a land card from their hand onto the battlefield, then each opponent who didn't draws a card.",
    );
    const kynaios = steps.filter((step: any) => step.type === 'kynaios_choice');
    expect(kynaios.map((step: any) => step.playerId).sort(), describeQueue(steps)).toEqual(['p1', 'p2', 'p3']);
    const overlapping = steps.filter((step: any) => step.type !== 'kynaios_choice');
    expect(overlapping, describeQueue(steps)).toHaveLength(0);
  });

  it('Satyr Wayfinder queues only the looked-card selection, not a second optional may prompt for the same IR step', () => {
    const gameId = 'am69_satyr_single_prompt';
    const game = setup(gameId, { p1: [], p2: [], p3: [] }, { p1: topLibrary('p1') });
    const steps = runTrigger(
      game,
      gameId,
      'Satyr Wayfinder',
      'reveal the top four cards of your library. You may put a land card from among them into your hand. Put the rest into your graveyard.',
    );
    const forStep = steps.filter((step: any) => /put a land card from among them into your hand/i.test(choiceRaw(step) || String(step.description || '')));
    expect(forStep.length, describeQueue(steps)).toBe(1);
    expect(steps.filter((step: any) => step.type === 'option_choice' && (step as any).oracleIrOptionalMayChoice === true), describeQueue(steps)).toHaveLength(0);
  });

  it('Elvish Rejuvenator queues only the looked-card selection, not a second optional may prompt for the same IR step', () => {
    const gameId = 'am69_elvish_single_prompt';
    const game = setup(gameId, { p1: [], p2: [], p3: [] }, { p1: topLibrary('p1') });
    const steps = runTrigger(
      game,
      gameId,
      'Elvish Rejuvenator',
      'look at the top five cards of your library. You may put a land card from among them onto the battlefield tapped. Put the rest on the bottom of your library in a random order.',
    );
    const forStep = steps.filter((step: any) => /put a land card from among them onto the battlefield/i.test(choiceRaw(step) || String(step.description || '')));
    expect(forStep.length, describeQueue(steps)).toBe(1);
    expect(steps.filter((step: any) => step.type === 'option_choice' && (step as any).oracleIrOptionalMayChoice === true), describeQueue(steps)).toHaveLength(0);
  });

  it('Show and Tell still queues one hand-put prompt per player', () => {
    const gameId = 'am69_show_and_tell_prompts';
    const game = setup(gameId, { p1: mixedHand('p1'), p2: mixedHand('p2'), p3: mixedHand('p3') });
    const steps = runTrigger(
      game,
      gameId,
      'Show and Tell',
      'Each player may put an artifact, creature, enchantment, or land card from their hand onto the battlefield.',
    );
    expect(steps.map((step: any) => step.playerId).sort(), describeQueue(steps)).toEqual(['p1', 'p2', 'p3']);
  });

  // AM-70: GRAVEYARD_SELECTION pickers reused for non-graveyard zones carry accurate zone metadata.
  it('Satyr Wayfinder looked-card selection is labelled as looked-at cards, not graveyard', () => {
    const gameId = 'am70_satyr_zone_label';
    const game = setup(gameId, { p1: [], p2: [], p3: [] }, { p1: topLibrary('p1') });
    const steps = runTrigger(
      game,
      gameId,
      'Satyr Wayfinder',
      'reveal the top four cards of your library. You may put a land card from among them into your hand. Put the rest into your graveyard.',
    );
    const picks = steps.filter((step: any) => step.type === 'graveyard_selection');
    expect(picks.length, describeQueue(steps)).toBe(1);
    const pick: any = picks[0];
    expect(pick.title, describeQueue(steps)).toBe('Satyr Wayfinder \u2014 Select from looked-at cards');
    expect(pick.title).not.toMatch(/graveyard/i);
    expect(pick.zoneLabel).toBe('looked-at cards');
    expect(pick.emptyMessage).toBe('No valid cards among the looked-at cards.');
    expect(pick.searchZone).toBe('graveyard');
  });

  it('Emeria, the Sky Ruin real graveyard selection keeps its graveyard labels', () => {
    const gameId = 'am70_emeria_zone_label';
    const game = setup(gameId, { p1: [], p2: [], p3: [] });
    const gy = [card('emeria_gy1', 'Llanowar Elves', 'Creature \u2014 Elf Druid', 'graveyard')];
    const p1 = game.state.players.find((entry: any) => entry.id === 'p1');
    p1.graveyard = gy.map((entry) => ({ ...entry }));
    game.state.zones.p1.graveyard = gy.map((entry) => ({ ...entry }));
    game.state.zones.p1.graveyardCount = gy.length;
    const steps = runTrigger(
      game,
      gameId,
      'Emeria, the Sky Ruin',
      'you may return target creature card from your graveyard to the battlefield.',
    );
    const picks = steps.filter((step: any) => step.type === 'graveyard_selection');
    expect(picks.length, describeQueue(steps)).toBe(1);
    const pick: any = picks[0];
    expect(pick.title, describeQueue(steps)).toBe('Emeria, the Sky Ruin \u2014 Select from graveyard');
    expect(pick.zoneLabel).toBe('graveyard');
    expect(pick.emptyMessage).toBe('No valid cards in graveyard.');
    expect(pick.searchZone).toBe('graveyard');
  });

  it('Show and Tell hand-put prompts are labelled as hand selections', () => {
    const gameId = 'am70_show_and_tell_zone_label';
    const game = setup(gameId, { p1: mixedHand('p1'), p2: mixedHand('p2'), p3: mixedHand('p3') });
    const steps = runTrigger(
      game,
      gameId,
      'Show and Tell',
      'Each player may put an artifact, creature, enchantment, or land card from their hand onto the battlefield.',
    );
    const picks = steps.filter((step: any) => step.type === 'graveyard_selection');
    expect(picks.map((step: any) => step.playerId).sort(), describeQueue(steps)).toEqual(['p1', 'p2', 'p3']);
    for (const pick of picks as any[]) {
      expect(pick.title, describeQueue(steps)).toBe('Show and Tell \u2014 Select from hand');
      expect(pick.zoneLabel).toBe('hand');
      expect(pick.emptyMessage).toBe('No valid cards in hand.');
    }
  });
});

