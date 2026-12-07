import { beforeAll, describe, expect, it } from 'vitest';

import { createGameIfNotExists, deleteGame, initDb, truncateEventsForUndo } from '../src/db/index.js';
import { registerGameActions } from '../src/socket/game-actions.js';
import { registerInteractionHandlers } from '../src/socket/interaction.js';
import { registerResolutionHandlers } from '../src/socket/resolution.js';
import { games } from '../src/socket/socket.js';
import { ensureGame } from '../src/socket/util.js';
import { ResolutionQueueManager, ResolutionStepType } from '../src/state/resolution/index.js';
import { queueSelfETBTriggersForPermanent } from '../src/state/modules/triggerEtbEntryEffects.js';

// Modal ETB "choose one — • Return target creature card from your graveyard to your hand. • ...":
// after the mode is chosen, the per-mode target prompt must offer the graveyard cards the phrase
// allows (CR 115.1, 700.2), not battlefield creatures. Offering battlefield creatures let the
// player pick a permanent the move_zone then refused, leaving a player_choice_required gap.
// Live path: the real self-ETB queue, stack resolution, mode prompt and target prompt.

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

function pending(gameId: string): any[] {
  return ResolutionQueueManager.getStepsForPlayer(gameId, 'p1' as QueuePlayer) as unknown as any[];
}

function moveZoneGaps(state: any): string[] {
  return (state.oracleAutomationGaps || [])
    .filter((gap: any) => gap.stepKind === 'move_zone')
    .map((gap: any) => `${gap.reasonCode}|${gap.raw}`);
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

const MODAL = 'When this creature enters, choose one —\n• Return target creature card from your graveyard to your hand.\n• You gain 2 life.';
const bear = { id: 'gy_bear', name: 'Grizzly Bears', type_line: 'Creature — Bear', power: '2', toughness: '2', cmc: 2, zone: 'graveyard', owner: 'p1' };
const bolt = { id: 'gy_bolt', name: 'Lightning Bolt', type_line: 'Instant', cmc: 1, zone: 'graveyard', owner: 'p1' };
const otherBear = { id: 'p2_gy_bear', name: 'Grizzly Bears', type_line: 'Creature — Bear', power: '2', toughness: '2', cmc: 2, zone: 'graveyard', owner: 'p2' };
const ally = {
  id: 'ally_1', controller: 'p1', owner: 'p1', tapped: false, summoningSickness: false, counters: {},
  card: { id: 'ally_card', name: 'Ally Soldier', type_line: 'Creature — Human Soldier', power: '1', toughness: '1', oracle_text: '' },
};

function describeSteps(gameId: string): string {
  return JSON.stringify(pending(gameId).map((step) => ({ type: step.type, description: step.description })));
}

describe('Modal ETB graveyard-card mode targets graveyard cards (live)', () => {
  beforeAll(async () => {
    await initDb();
  });

  it('offers only matching cards from your graveyard and returns the chosen one', async () => {
    const gameId = 'test_modal_etb_gy_target';
    const { game, state, handlers } = await boot(gameId, MODAL, [ally]);
    state.zones.p1.graveyard = [{ ...bear }, { ...bolt }];
    state.zones.p1.graveyardCount = 2;
    state.zones.p2.graveyard = [{ ...otherBear }];
    state.zones.p2.graveyardCount = 1;
    queueSelfETBTriggersForPermanent(game, state.battlefield[0], 'p1' as never);
    if (state.stack.length > 0) game.resolveTopOfStack();

    const modeStep = pending(gameId).find((step) => step.type === ResolutionStepType.MODE_SELECTION);
    expect(modeStep, `expected the mode prompt; pending=${describeSteps(gameId)}`).toBeTruthy();
    const modes = (modeStep.modes || modeStep.options || []) as any[];
    const returnMode = modes.find((mode: any) => /return target creature card/i.test([mode.label, mode.text, mode.description].filter(Boolean).join(' ')));
    expect(returnMode, `expected the return mode; modes=${JSON.stringify(modes)}`).toBeTruthy();
    await handlers.submitResolutionResponse({ gameId, stepId: String(modeStep.id), selections: [String(returnMode.id)] });

    const targetStep = pending(gameId).find((step) => step.type === ResolutionStepType.TARGET_SELECTION);
    expect(targetStep, `expected the target prompt; pending=${describeSteps(gameId)}`).toBeTruthy();
    expect((targetStep.validTargets || []).map((target: any) => target.id)).toEqual(['gy_bear']);
    await handlers.submitResolutionResponse({ gameId, stepId: String(targetStep.id), selections: ['gy_bear'] });

    // The Effect Program commits a new state object onto the game.
    const live = game.state;
    expect(live.zones.p1.hand.map((card: any) => card.id)).toContain('gy_bear');
    expect(live.zones.p1.graveyard.map((card: any) => card.id)).toEqual(['gy_bolt']);
    expect(live.zones.p2.graveyard.map((card: any) => card.id)).toEqual(['p2_gy_bear']);
    expect(live.battlefield.map((perm: any) => perm.id)).toContain('ally_1');
    expect(moveZoneGaps(live)).toEqual([]);
    await resetGame(gameId);
  });
});
