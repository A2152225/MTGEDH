import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { parseOracleTextToIR } from '../../rules-engine/src/oracleIRParser.js';
import { createGameIfNotExists, deleteGame, initDb, truncateEventsForUndo } from '../src/db/index.js';
import { registerGameActions } from '../src/socket/game-actions.js';
import { registerInteractionHandlers } from '../src/socket/interaction.js';
import { initializePriorityResolutionHandler, registerResolutionHandlers } from '../src/socket/resolution.js';
import { games } from '../src/socket/socket.js';
import { ensureGame, getEffectivePower } from '../src/socket/util.js';
import '../src/state/modules/priority.js';
import { ResolutionQueueManager, ResolutionStepType } from '../src/state/resolution/index.js';
import GameManager from '../src/GameManager.js';

type Handler = (payload: Record<string, unknown>) => unknown;
type GameKey = Parameters<typeof games.delete>[0];
type Card = { id: string; name: string; type_line: string; zone: string };
type QueuePlayer = Parameters<typeof ResolutionQueueManager.getStepsForPlayer>[1];

const SPRY_TEXT =
  "Choose exactly two creatures you control. You draw X cards and the chosen creatures get +X/+X and gain trample until end of turn, where X is the difference between the chosen creatures' powers.";

function createIo() {
  return {
    to: () => ({ emit: () => undefined }),
    emit: () => undefined,
    sockets: { sockets: new Map() },
  };
}

function createSocket(playerId: string, gameId: string, errors: Array<{ event: string; payload: unknown }>) {
  const handlers: Record<string, Handler> = {};
  const socket = {
    data: { spectator: false, playerId, gameId },
    rooms: new Set<string>([gameId]),
    on: (ev: string, fn: Handler) => {
      handlers[ev] = fn;
    },
    emit: (event: string, payload: unknown) => {
      if (event === 'error') errors.push({ event, payload });
    },
  };
  return { socket, handlers };
}

async function resetGame(gameId: string) {
  ResolutionQueueManager.removeQueue(gameId);
  GameManager.deleteGame(gameId);
  games.delete(gameId as GameKey);
  try {
    truncateEventsForUndo(gameId, 0);
  } catch {
    // fresh game
  }
  await deleteGame(gameId);
}

function gaps(state: any): string[] {
  return (state.oracleAutomationGaps || []).map((gap: any) => `${gap.stepKind}|${gap.reasonCode}|${gap.raw}`);
}

function pendingSteps(gameId: string): any[] {
  return ResolutionQueueManager.getStepsForPlayer(gameId, 'p1' as QueuePlayer) as any[];
}

function hasTrample(perm: any): boolean {
  const granted = [
    ...(Array.isArray(perm?.grantedAbilities) ? perm.grantedAbilities : []),
    ...(Array.isArray(perm?.temporaryAbilities)
      ? perm.temporaryAbilities.map((entry: any) => entry?.ability || entry?.keyword || entry)
      : []),
    ...(Array.isArray(perm?.keywords) ? perm.keywords : []),
  ]
    .map((entry) => String(entry || '').toLowerCase())
    .join(' ');
  return /\btrample\b/.test(granted);
}

function creature(id: string, name: string, controller: string, power: string, toughness: string) {
  return {
    id,
    controller,
    owner: controller,
    tapped: false,
    counters: {},
    power: Number(power),
    toughness: Number(toughness),
    card: {
      id: `${id}_card`,
      name,
      type_line: 'Creature — Beast',
      power,
      toughness,
      oracle_text: '',
    },
  };
}

async function boot(gameId: string, errors: Array<{ event: string; payload: unknown }>) {
  await resetGame(gameId);
  createGameIfNotExists(gameId, 'commander', 40, undefined, 'p1');
  const game = ensureGame(gameId) as any;
  if (!game) throw new Error('ensureGame returned undefined');
  game.gameId = gameId;
  games.set(gameId as GameKey, game);
  const state = game.state;
  const library: Card[] = ['a', 'b', 'c', 'd', 'e', 'f'].map((s) => ({
    id: `p1_lib_${s}`,
    name: `Lib ${s}`,
    type_line: 'Instant',
    zone: 'library',
  }));
  state.players = ['p1', 'p2'].map((id, seat) => ({
    id, name: id, spectator: false, life: 40, library: [], hand: [], seat,
  }));
  state.life = { p1: 40, p2: 40 };
  state.zones = {
    p1: { hand: [], handCount: 0, library: library.map((c) => ({ ...c })), libraryCount: 6, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
    p2: { hand: [], handCount: 0, library: [], libraryCount: 0, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
  };
  state.players[0].library = state.zones.p1.library;
  state.players[0].hand = state.zones.p1.hand;
  game.libraries = new Map([['p1', state.zones.p1.library], ['p2', []]]);
  state.battlefield = [
    creature('bear', 'Grizzly Bears', 'p1', '2', '2'),
    creature('giant', 'Hill Giant', 'p1', '5', '3'),
    creature('elf', 'Llanowar Elves', 'p1', '1', '1'),
    creature('ox', 'Hurloon Minotaur', 'p2', '6', '6'),
  ];
  state.stack = [{
    id: 'spell_spry',
    type: 'spell',
    controller: 'p1',
    owner: 'p1',
    targets: [],
    card: {
      id: 'spry_card',
      name: 'Spry and Mighty',
      type_line: 'Sorcery',
      oracle_text: SPRY_TEXT,
    },
  }];
  state.turnPlayer = 'p1';
  state.priority = 'p1';
  state.activePlayer = 'p1';
  state.phase = 'precombatMain';
  state.step = 'MAIN1';
  const io = createIo();
  const { socket, handlers } = createSocket('p1', gameId, errors);
  registerGameActions(io as never, socket as never);
  registerResolutionHandlers(io as never, socket as never);
  registerInteractionHandlers(io as never, socket as never);
  return { game, state, handlers };
}

describe.each([
  ['legacy', '0'],
  ['IR primary', '1'],
] as const)('Spry and Mighty choose-two power-difference (live, %s)', (_mode, primary) => {
  beforeAll(async () => {
    await initDb();
    initializePriorityResolutionHandler(createIo() as never);
  });
  beforeEach(() => {
    process.env.ORACLE_IR_SPELL_PRIMARY = primary;
    process.env.ORACLE_IR_TRIGGER_PRIMARY = primary;
  });

  it('parses choose-exactly-two, shared where-X draw, pump, and trample', () => {
    const ir = parseOracleTextToIR(SPRY_TEXT, 'Spry and Mighty');
    const steps = ir.abilities.flatMap((ability: any) => ability.steps || []);
    expect(steps.some((step: any) => step.kind === 'player_choice' && /exactly two creatures you control/i.test(String(step.raw || '')))).toBe(true);
    const draw = steps.find((step: any) => step.kind === 'draw');
    const modify = steps.find((step: any) => step.kind === 'modify_pt');
    expect(draw?.whereX?.raw).toMatch(/difference between the chosen creatures'? powers/i);
    expect(modify?.powerUsesX).toBe(true);
    expect(modify?.whereX?.raw).toBe(draw?.whereX?.raw);
  });

  it('answered choose-two draws the power difference and pumps both with trample', async () => {
    const gameId = `test_spry_choose_two_${primary}`;
    const errors: Array<{ event: string; payload: unknown }> = [];
    const { game, handlers } = await boot(gameId, errors);
    const fn = handlers.submitResolutionResponse;
    if (!fn) throw new Error('missing submitResolutionResponse');
    game.resolveTopOfStack();

    const prompt = pendingSteps(gameId).find((step) =>
      step.type === ResolutionStepType.TARGET_SELECTION
      || /exactly two creatures you control/i.test(String(step.description || step.effectText || '')),
    );
    expect(prompt, `missing choose-two prompt; pending=${JSON.stringify(pendingSteps(gameId))}; gaps=${gaps(game.state).join(';')}`).toBeTruthy();
    const optionIds = ((prompt as any).validTargets || (prompt as any).options || (prompt as any).targets || [])
      .map((entry: any) => String(entry?.id || entry?.permanentId || entry))
      .filter(Boolean);
    expect(optionIds.sort()).toEqual(['bear', 'elf', 'giant']);
    await fn({
      gameId,
      stepId: String(prompt.id),
      playerId: 'p1',
      selections: ['bear', 'giant'],
      cancelled: false,
    });
    for (let i = 0; i < 4; i++) {
      if (game.state.stack?.length && pendingSteps(gameId).length === 0) game.resolveTopOfStack();
      await Promise.resolve();
    }

    expect(errors, `socket errors: ${JSON.stringify(errors)}`).toEqual([]);
    expect(
      gaps(game.state).filter((gap) => /^(player_choice|draw|modify_pt|grant_temporary_ability)\|/.test(gap)),
      `gaps: ${gaps(game.state).join(';')}`,
    ).toEqual([]);
    const hand = (game.state.zones.p1.hand || []).map((card: any) => card.id);
    expect(hand).toHaveLength(3);
    expect(hand.every((id: string) => id.startsWith('p1_lib_'))).toBe(true);
    const bear = game.state.battlefield.find((perm: any) => perm.id === 'bear');
    const giant = game.state.battlefield.find((perm: any) => perm.id === 'giant');
    const elf = game.state.battlefield.find((perm: any) => perm.id === 'elf');
    expect(getEffectivePower(bear, game.state)).toBe(5);
    expect(getEffectivePower(giant, game.state)).toBe(8);
    expect(getEffectivePower(elf, game.state)).toBe(1);
    expect(hasTrample(bear), `bear: ${JSON.stringify(bear)}`).toBe(true);
    expect(hasTrample(giant), `giant: ${JSON.stringify(giant)}`).toBe(true);
    expect(hasTrample(elf)).toBe(false);
    await resetGame(gameId);
  });
});
