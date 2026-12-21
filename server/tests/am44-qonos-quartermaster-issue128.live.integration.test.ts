import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { PlayerID } from '../../shared/src/index.js';
import { createGameIfNotExists, deleteGame, getEvents, initDb } from '../src/db/index.js';
import { ensureLocalCardLookupIndexSync, lookupLocalCardByNameSync } from '../src/services/localCardLookup.js';
import { registerCombatHandlers } from '../src/socket/combat.js';
import { registerGameActions } from '../src/socket/game-actions.js';
import { registerResolutionHandlers } from '../src/socket/resolution.js';
import { games } from '../src/socket/socket.js';
import { ensureGame } from '../src/socket/util.js';
import { nextStep } from '../src/state/modules/turn.js';
import { resolveTopOfStack } from '../src/state/modules/stackResolveTopOfStackUtils.js';
import '../src/state/modules/priority.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';

// Issue #128: Qo'noS Quartermaster attack trigger mana ("Until end of turn, you don't lose this
// mana as steps and phases end") and duplicate targeting popups during declare-attackers triggers.

type Handler = (payload: Record<string, unknown>) => unknown;
type Emitted = { event: string; payload: any };

function createIo() {
  return { to: () => ({ emit: () => undefined }), emit: () => undefined, sockets: { sockets: new Map() } };
}
function createSocket(playerId: string, gameId: string, emitted: Emitted[]) {
  const handlers: Record<string, Handler> = {};
  const socket = {
    data: { spectator: false, playerId, gameId },
    rooms: new Set<string>([gameId]),
    on: (ev: string, fn: Handler) => { handlers[ev] = fn; },
    emit: (event: string, payload: any) => { emitted.push({ event, payload }); },
  };
  return { socket, handlers };
}
function liveCard(name: string, id: string) {
  const card = lookupLocalCardByNameSync(name) as any;
  if (!card) throw new Error('Missing local card ' + name);
  const oracle = String(card.oracle_text || '').trim()
    || (card.card_faces || []).map((f: any) => String(f?.oracle_text || '').trim()).filter(Boolean).join('\n');
  return { ...card, id, oracle_text: oracle };
}
function perm(id: string, name: string, controller: string) {
  return { id, controller, owner: controller, tapped: false, summoningSickness: false, counters: {}, card: liveCard(name, id + '-card') };
}
function queueSteps(gameId: string) {
  return (ResolutionQueueManager.getQueue(gameId).steps as any[]).filter((s) => s.status !== 'completed');
}

describe.each([['legacy', '0'], ['IR primary', '1']] as const)('AM-44 issue #128 Qo\'noS Quartermaster (live, %s)', (_label, primary) => {
  let gameSeq = 0;
  let gameId = 'test_am44_issue128';
  const p1 = 'p1' as PlayerID;
  const p2 = 'p2' as PlayerID;

  beforeAll(async () => { await initDb(); ensureLocalCardLookupIndexSync(); });
  beforeEach(async () => {
    if (primary === '1') {
      process.env.ORACLE_IR_SPELL_PRIMARY = '1'; process.env.ORACLE_IR_TRIGGER_PRIMARY = '1';
      delete process.env.ORACLE_IR_SPELL_LEGACY; delete process.env.ORACLE_IR_TRIGGER_LEGACY;
    } else {
      delete process.env.ORACLE_IR_SPELL_PRIMARY; delete process.env.ORACLE_IR_TRIGGER_PRIMARY;
      process.env.ORACLE_IR_SPELL_LEGACY = '1'; process.env.ORACLE_IR_TRIGGER_LEGACY = '1';
    }
    gameSeq += 1;
    gameId = 'test_am44_issue128_' + primary + '_' + gameSeq;
    ResolutionQueueManager.removeQueue(gameId);
    games.delete(gameId as any);
    try { await deleteGame(gameId); } catch { /* test cleanup */ }
  });
  afterEach(async () => {
    ResolutionQueueManager.removeQueue(gameId);
    games.delete(gameId as any);
    try { await deleteGame(gameId); } catch { /* test cleanup */ }
  });

  function boot() {
    createGameIfNotExists(gameId, 'commander', 40, undefined, p1);
    const game = ensureGame(gameId) as any;
    games.set(gameId as any, game);
    const empty = () => ({ white: 0, blue: 0, black: 0, red: 0, green: 0, colorless: 0 });
    Object.assign(game.state as any, {
      players: [
        { id: p1, name: 'P1', spectator: false, life: 40, hand: [], library: [], graveyard: [], exile: [] },
        { id: p2, name: 'P2', spectator: false, life: 40, hand: [], library: [], graveyard: [], exile: [] },
      ],
      life: { [p1]: 40, [p2]: 40 },
      turnPlayer: p1, activePlayer: p1, priority: p1,
      phase: 'combat', step: 'DECLARE_ATTACKERS', turn: 8, turnNumber: 8,
      battlefield: [
        perm('fc_1', 'Ferocious Colonist', p1),
        perm('qm_1', "Qo'noS Quartermaster", p1),
        perm('dh_1', "Duelist's Heritage", p1),
      ],
      stack: [],
      manaPool: { [p1]: empty(), [p2]: empty() },
      zones: {
        [p1]: { hand: [], handCount: 0, library: [], libraryCount: 0, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
        [p2]: { hand: [], handCount: 0, library: [], libraryCount: 0, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
      },
    });
    const io = createIo();
    const emitted: Record<string, Emitted[]> = { p1: [], p2: [] };
    const sockets = { p1: createSocket(p1, gameId, emitted.p1), p2: createSocket(p2, gameId, emitted.p2) };
    for (const entry of Object.values(sockets)) {
      registerCombatHandlers(io as never, entry.socket as never);
      registerResolutionHandlers(io as never, entry.socket as never);
      registerGameActions(io as never, entry.socket as never);
    }
    Object.assign((game as any).ctx, { io, gameId });
    return { game, sockets, emitted };
  }

  async function passAll(sockets: any) {
    for (const who of [p1, p2, p1, p2]) await sockets[who].handlers.passPriority?.({ gameId });
  }

  async function answer(sockets: any, step: any, selections: any) {
    const who = String(step.playerId) === p2 ? p2 : p1;
    await sockets[who].handlers.submitResolutionResponse({ gameId, stepId: String(step.id), selections, cancelled: false });
  }

  function advanceTo(game: any, phase: string, step?: string) {
    for (let i = 0; i < 10; i += 1) {
      if (game.state.phase === phase && (!step || game.state.step === step)) return;
      if (Number(game.state.turnNumber) > 8) return;
      nextStep(game);
    }
  }

  const red = (game: any) => Number(game.state.manaPool?.[p1]?.red || 0);

  async function declareAndOpenHeritage(sockets: any) {
    await sockets.p1.handlers.declareAttackers({ gameId, attackers: [
      { creatureId: 'fc_1', targetPlayerId: p2 },
      { creatureId: 'qm_1', targetPlayerId: p2 },
    ] });
    await passAll(sockets);
    const target = queueSteps(gameId).find((s) => s.type === 'target_selection');
    expect(target, 'Duelist\'s Heritage target prompt').toBeTruthy();
    return target;
  }

  it('Bug A: retained mana survives a later Effect Program "you may" answer and lasts until end of turn', async () => {
    const { game, sockets } = boot();
    const target = await declareAndOpenHeritage(sockets);
    // Test-only: lift the open Heritage target prompt out of the queue, resolve Qo'noS underneath
    // it, then put the prompt back, so the prompts interleave the way they did in game_mxwnbqet.
    const queue = ResolutionQueueManager.getQueue(gameId) as any;
    const parked = queue.steps.splice(0, queue.steps.length);
    const parkedActive = queue.activeStep;
    queue.activeStep = undefined;
    try { resolveTopOfStack(game); } finally {
      queue.steps.unshift(...parked);
      if (parkedActive) queue.activeStep = parkedActive;
    }
    await answer(sockets, target, ['fc_1']);
    const may = queueSteps(gameId).find((s) => s.type === 'option_choice');
    expect(may, 'Duelist\'s Heritage may prompt').toBeTruthy();
    const mana = queueSteps(gameId).find((s) => s.type === 'mana_color_selection');
    expect(mana, 'Qo\'noS mana color prompt').toBeTruthy();
    await answer(sockets, mana, 'red');
    expect(red(game)).toBe(1);
    expect(game.state.temporaryRetainedMana?.[p1]?.untilEndTurn?.red).toBe(1);

    await answer(sockets, may, ['yes']);
    expect(red(game)).toBe(1);
    expect(game.state.temporaryRetainedMana?.[p1]?.untilEndTurn?.red, 'retention survives the later may answer').toBe(1);

    await passAll(sockets);
    advanceTo(game, 'postcombatMain');
    expect(game.state.phase).toBe('postcombatMain');
    expect(red(game), 'retained through combat -> MAIN2').toBe(1);
    advanceTo(game, 'ending');
    expect(red(game), 'retained through MAIN2 -> end step').toBe(1);
    for (let i = 0; i < 10 && Number(game.state.turnNumber) === 8; i += 1) nextStep(game);
    expect(Number(game.state.turnNumber)).toBeGreaterThan(8);
    expect(red(game), 'emptied when the turn ends').toBe(0);
  });

  it('Bug A control: normal order (may answered before mana) keeps mana until end of turn', async () => {
    const { game, sockets } = boot();
    const target = await declareAndOpenHeritage(sockets);
    await answer(sockets, target, ['fc_1']);
    const may = queueSteps(gameId).find((s) => s.type === 'option_choice');
    expect(may).toBeTruthy();
    await answer(sockets, may, ['yes']);
    await passAll(sockets);
    const mana = queueSteps(gameId).find((s) => s.type === 'mana_color_selection');
    expect(mana).toBeTruthy();
    await answer(sockets, mana, 'red');
    await passAll(sockets);
    advanceTo(game, 'postcombatMain');
    expect(red(game)).toBe(1);
  });

  it('Bug B: the stack does not resolve further while the Heritage target prompt is open (no interleaved prompts)', async () => {
    const { game, sockets, emitted } = boot();
    await declareAndOpenHeritage(sockets);
    const stackBefore = (game.state.stack || []).map((i: any) => String(i.sourceName));
    expect(stackBefore).toContain("Qo'noS Quartermaster");

    // Auto-pass attempts while the prompt is open must not resolve the stack.
    await passAll(sockets);
    resolveTopOfStack(game);
    resolveTopOfStack(game);

    const pending = queueSteps(gameId);
    expect(pending.map((s) => s.type)).toEqual(['target_selection']);
    expect((game.state.stack || []).map((i: any) => String(i.sourceName))).toEqual(stackBefore);
    const targetPrompts = emitted.p1.filter((e) => e.event === 'resolutionStepPrompt' && e.payload?.step?.type === 'target_selection');
    expect(targetPrompts.length).toBe(1);

    await answer(sockets, pending[0], ['fc_1']);
    // After targeting, Heritage asks its own "you may" question; Qo'noS must wait its turn.
    expect(queueSteps(gameId).map((s) => s.type)).toEqual(['option_choice']);
    const queuedTargetPrompts = getEvents(gameId).filter((e: any) => e.type === 'resolveTopOfStackPrompt'
      && (e.payload?.queuedResolutionStep?.type === 'target_selection'));
    expect(queuedTargetPrompts.length).toBe(1);
  });
});
