import { beforeAll, describe, expect, it } from 'vitest';

import { createGameIfNotExists, deleteGame, initDb, truncateEventsForUndo } from '../src/db/index.js';
import { registerGameActions } from '../src/socket/game-actions.js';
import { registerInteractionHandlers } from '../src/socket/interaction.js';
import { registerResolutionHandlers } from '../src/socket/resolution.js';
import { games } from '../src/socket/socket.js';
import { ensureGame } from '../src/socket/util.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';

// Context-bound "draw a card for each ..." counts that stayed draw|unknown_amount gaps: cards
// exiled from that player's hand this way (named-card exile), other creatures sharing a creature
// type with the source, permanents of the chosen type, and experience counters (none recorded = 0).
// Live paths: activated abilities and ETB triggers resolved from the stack.

type Handler = (payload: Record<string, unknown>) => unknown;
type GameKey = Parameters<typeof games.delete>[0];
type QueuePlayer = Parameters<typeof ResolutionQueueManager.getStepsForPlayer>[1];
type Card = { id: string; name: string; type_line: string; zone: string };

function createIo() {
  return {
    to: () => ({ emit: () => undefined }),
    emit: () => undefined,
    sockets: { sockets: new Map() },
  };
}

function createSocket(playerId: string, gameId: string) {
  const handlers: Record<string, Handler> = {};
  const socket = {
    data: { spectator: false, playerId, gameId },
    rooms: new Set<string>([gameId]),
    on: (ev: string, fn: Handler) => {
      handlers[ev] = fn;
    },
    emit: () => undefined,
  };
  return { socket, handlers };
}

async function resetGame(gameId: string) {
  ResolutionQueueManager.removeQueue(gameId);
  games.delete(gameId as GameKey);
  try {
    truncateEventsForUndo(gameId, 0);
  } catch {
    // fresh game
  }
  await deleteGame(gameId);
}

function pending(gameId: string, pid = 'p1'): any[] {
  return ResolutionQueueManager.getStepsForPlayer(gameId, pid as QueuePlayer) as unknown as any[];
}

function drawGaps(state: any): string[] {
  return (state.oracleAutomationGaps || [])
    .filter((gap: any) => gap.stepKind === 'draw')
    .map((gap: any) => `${gap.reasonCode}|${gap.raw}`);
}

function handIds(game: any): string[] {
  return game.state.zones.p1.hand.map((card: any) => card.id);
}

async function boot(gameId: string, sourceText: string, extraBattlefield: any[] = []) {
  await resetGame(gameId);
  createGameIfNotExists(gameId, 'commander', 40, undefined, 'p1');
  const game = ensureGame(gameId) as any;
  if (!game) throw new Error('ensureGame returned undefined');
  const state = game.state;
  state.players = ['p1', 'p2'].map((id) => ({ id, name: id, spectator: false, life: 40, library: [], hand: [] }));
  state.life = { p1: 40, p2: 40 };
  const hand: Card[] = ['x', 'y'].map((s) => ({ id: `p1_hand_${s}`, name: `Hand ${s}`, type_line: 'Sorcery', zone: 'hand' }));
  const library: Card[] = ['a', 'b', 'c', 'd'].map((s) => ({ id: `p1_lib_${s}`, name: `Lib ${s}`, type_line: 'Instant', zone: 'library' }));
  state.zones = {
    p1: { hand, handCount: 2, library: library.map((c) => ({ ...c })), libraryCount: 4, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
    p2: { hand: [], handCount: 0, library: [], libraryCount: 0, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
  };
  state.players[0].library = library.map((c) => ({ ...c }));
  game.libraries = new Map([['p1', library.map((c) => ({ ...c }))]]);
  state.battlefield = [{
    id: 'src_1', controller: 'p1', owner: 'p1', tapped: false, summoningSickness: false, counters: {},
    card: { id: 'src_card', name: 'Test Augur', type_line: 'Artifact Creature — Construct', power: '1', toughness: '1', oracle_text: sourceText },
  }, ...extraBattlefield];
  state.stack = [];
  state.turnPlayer = 'p1';
  state.priority = 'p1';
  state.activePlayer = 'p1';
  state.phase = 'precombatMain';
  state.step = 'MAIN1';
  const { socket, handlers } = createSocket('p1', gameId);
  const io = createIo();
  registerGameActions(io as never, socket as never);
  registerResolutionHandlers(io as never, socket as never);
  registerInteractionHandlers(io as never, socket as never);
  return { game, state, handlers };
}

function stackTrigger(game: any, effect: string, targets: string[], subject: string | undefined = 'src_1') {
  game.state.stack = [{
    id: 'trigger_ctx_1', type: 'triggered_ability', controller: 'p1', source: 'src_1', permanentId: 'src_1',
    sourceName: 'Test Augur', description: effect, effect, triggerType: 'etb', mandatory: true,
    ...(subject ? { interveningIfSubjectPermanentId: subject } : {}), targets,
  }];
}

function typed(id: string, controller: string, typeLine: string, name = `Perm ${id}`) {
  return {
    id, controller, owner: controller, tapped: false, summoningSickness: false, counters: {},
    card: { id: `${id}_card`, name, type_line: typeLine, power: '2', toughness: '2', oracle_text: '' },
  };
}

describe('context-bound draw "for each" counts (live)', () => {
  beforeAll(async () => {
    await initDb();
  });

  it('"draws a card for each card exiled from their hand this way" counts that player\'s hand exiles', async () => {
    const gameId = 'test_draw_for_each_exiled_from_hand';
    const effect = 'choose a card name. Search target opponent\'s graveyard, hand, and library for up to four cards with that name and exile them. That player shuffles, then draws a card for each card exiled from their hand this way.';
    const { game, handlers } = await boot(gameId, `When this creature enters, ${effect}`);
    const bear = (id: string, zone: string) => ({ id, name: 'Grizzly Bears', type_line: 'Creature — Bear', zone, owner: 'p2' });
    const other = (id: string, zone: string) => ({ id, name: `Other ${id}`, type_line: 'Instant', zone, owner: 'p2' });
    const p2Hand = [bear('p2_h_bear1', 'hand'), bear('p2_h_bear2', 'hand'), other('p2_h_o', 'hand')];
    const p2Lib = [bear('p2_l_bear', 'library'), other('p2_l_a', 'library'), other('p2_l_b', 'library'), other('p2_l_c', 'library')];
    game.state.zones.p2 = { ...game.state.zones.p2, hand: p2Hand, handCount: 3, library: p2Lib.map((c) => ({ ...c })), libraryCount: 4 };
    game.state.players[1].library = p2Lib.map((c) => ({ ...c }));
    game.libraries.set('p2', p2Lib.map((c) => ({ ...c })));
    stackTrigger(game, effect, ['p2'], undefined);
    game.resolveTopOfStack();
    const nameStep = pending(gameId).find((step: any) => String(step.type) === 'card_name_choice');
    expect(nameStep).toBeTruthy();
    // The test env has no card-lookup index, so name the legal candidate on the queued prompt.
    const queued = ResolutionQueueManager.getQueue(gameId).steps.find((step: any) => step.id === nameStep.id) as any;
    queued.candidateNames = ['Grizzly Bears'];
    await handlers.submitResolutionResponse({ gameId, stepId: nameStep.id, selections: 'Grizzly Bears' });
    const hand = game.state.zones.p2.hand.map((card: any) => card.name);
    expect(hand).toHaveLength(3);
    expect(hand).not.toContain('Grizzly Bears');
    // Exiled cards land in the canonical zones[pid].exile list, mirrored on the player record.
    const p2 = game.state.players.find((player: any) => player.id === 'p2');
    expect(game.state.zones.p2.exile.map((card: any) => card.id).sort()).toEqual(['p2_h_bear1', 'p2_h_bear2', 'p2_l_bear']);
    expect(game.state.zones.p2.exileCount).toBe(3);
    expect((p2?.exile || []).map((card: any) => card.id).sort()).toEqual(['p2_h_bear1', 'p2_h_bear2', 'p2_l_bear']);
    expect(game.state.zones.p2.library.map((card: any) => card.name)).not.toContain('Grizzly Bears');
    expect(drawGaps(game.state)).toEqual([]);
    await resetGame(gameId);
  });

  it('"for each other creature you control that shares a creature type with it" counts shared types', async () => {
    const gameId = 'test_draw_for_each_shares_type';
    const effect = 'draw a card for each other creature you control that shares a creature type with it.';
    const { game } = await boot(gameId, `When this creature enters, ${effect}`, [
      typed('share_a', 'p1', 'Creature — Construct Soldier'), typed('share_b', 'p1', 'Artifact Creature — Construct'),
      typed('no_share', 'p1', 'Creature — Elf'), typed('opp_construct', 'p2', 'Creature — Construct'),
    ]);
    stackTrigger(game, effect, []);
    game.resolveTopOfStack();
    expect(handIds(game).sort()).toEqual(['p1_hand_x', 'p1_hand_y', 'p1_lib_a', 'p1_lib_b']);
    expect(drawGaps(game.state)).toEqual([]);
    await resetGame(gameId);
  });

  it('"for each permanent you control of the chosen type" uses the source\'s chosen type', async () => {
    const gameId = 'test_draw_for_each_chosen_type';
    const { game, handlers } = await boot(gameId, '{T}: Draw a card for each permanent you control of the chosen type.', [
      typed('elf_a', 'p1', 'Creature — Elf Druid'), typed('elf_b', 'p1', 'Creature — Elf'), typed('elf_c', 'p1', 'Creature — Elf'),
      typed('gob', 'p1', 'Creature — Goblin'), typed('opp_elf', 'p2', 'Creature — Elf'),
    ]);
    game.state.battlefield[0].chosenCreatureType = 'Elf';
    await handlers.activateBattlefieldAbility({ gameId, permanentId: 'src_1', abilityId: 'src_card-ability-0' });
    game.resolveTopOfStack();
    expect(handIds(game)).toHaveLength(5);
    expect(drawGaps(game.state)).toEqual([]);
    await resetGame(gameId);
  });

  it('"for each experience counter you have" draws none without counters and N with them', async () => {
    const gameId = 'test_draw_for_each_experience';
    const text = '{T}: Draw a card for each experience counter you have.';
    const first = await boot(gameId, text);
    await first.handlers.activateBattlefieldAbility({ gameId, permanentId: 'src_1', abilityId: 'src_card-ability-0' });
    first.game.resolveTopOfStack();
    expect(handIds(first.game)).toHaveLength(2);
    expect(drawGaps(first.game.state)).toEqual([]);
    const second = await boot(gameId, text);
    second.game.state.players[0].experienceCounters = 2;
    await second.handlers.activateBattlefieldAbility({ gameId, permanentId: 'src_1', abilityId: 'src_card-ability-0' });
    second.game.resolveTopOfStack();
    expect(handIds(second.game)).toHaveLength(4);
    expect(drawGaps(second.game.state)).toEqual([]);
    await resetGame(gameId);
  });
});
