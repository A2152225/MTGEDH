/**
 * Combat keywords that only exist once attackers or blockers are declared.
 * Each row declares attackers (and blockers, when the keyword is a block
 * restriction), then resolves the trigger or the choice that keyword produces.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { PlayerID } from '../../shared/src/index.js';
import GameManager from '../src/GameManager.js';
import { createGameIfNotExists, deleteGame, initDb } from '../src/db/index.js';
import { registerCombatHandlers } from '../src/socket/combat.js';
import { registerInteractionHandlers } from '../src/socket/interaction.js';
import { registerResolutionHandlers } from '../src/socket/resolution.js';
import { games } from '../src/socket/socket.js';
import { ensureGame, getEffectivePower } from '../src/socket/util.js';
import { ResolutionQueueManager, ResolutionStepType } from '../src/state/resolution/index.js';

async function resetGame(gameId: string) {
  ResolutionQueueManager.removeQueue(gameId);
  GameManager.deleteGame(gameId);
  games.delete(gameId as any);
  await deleteGame(gameId);
}

function createMockIo(emitted: Array<{ room?: string; event: string; payload: any }>, sockets: any[] = []) {
  return {
    to: (room: string) => ({
      emit: (event: string, payload: any) => emitted.push({ room, event, payload }),
    }),
    emit: (event: string, payload: any) => emitted.push({ event, payload }),
    sockets: { sockets: new Map(sockets.map((socket, index) => [`s_${index}`, socket])) },
  } as any;
}

function createMockSocket(playerId: string, emitted: Array<{ room?: string; event: string; payload: any }>, gameId: string) {
  const handlers: Record<string, Function> = {};
  const socket = {
    data: { playerId, spectator: false, gameId },
    rooms: new Set<string>([gameId]),
    on: (event: string, handler: Function) => { handlers[event] = handler; },
    emit: (event: string, payload: any) => { emitted.push({ event, payload }); },
  } as any;
  return { socket, handlers };
}

function errorCodes(emitted: Array<{ event: string; payload: any }>): string[] {
  return emitted.filter((entry) => entry.event === 'error').map((entry) => String(entry.payload?.code || ''));
}

function seedCombatGame(gameId: string, playerIds: string[]) {
  createGameIfNotExists(gameId, 'commander', 40);
  const game = ensureGame(gameId);
  if (!game) throw new Error('ensureGame returned undefined');
  (game as any).gameId = gameId;
  (game.state as any).players = playerIds.map((id, index) => ({
    id,
    name: `P${index + 1}`,
    spectator: false,
    life: 40,
  }));
  (game.state as any).life = Object.fromEntries(playerIds.map((id) => [id, 40]));
  (game.state as any).turnPlayer = playerIds[0];
  (game.state as any).activePlayer = playerIds[0];
  (game.state as any).priority = playerIds[0];
  (game.state as any).phase = 'combat';
  (game.state as any).step = 'declareAttackers';
  (game.state as any).turn = 1;
  (game.state as any).turnNumber = 1;
  (game.state as any).stack = [];
  (game.state as any).battlefield = [];
  (game.state as any).zones = Object.fromEntries(playerIds.map((id) => [id, {
    hand: [], handCount: 0, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0, library: [], libraryCount: 0,
  }]));
  (game.state as any).manaPool = Object.fromEntries(playerIds.map((id) => [id, {
    white: 0, blue: 0, black: 0, red: 1, green: 0, colorless: 0,
  }]));
  return game;
}

function createCreature(
  id: string,
  controller: string,
  name: string,
  oracleText: string,
  basePower: number,
  baseToughness: number,
  extra: Record<string, unknown> = {},
) {
  const { colors, type_line, ...rest } = extra as any;
  return {
    id,
    controller,
    owner: controller,
    tapped: false,
    summoningSickness: false,
    counters: {},
    basePower,
    baseToughness,
    ...rest,
    card: {
      id: `${id}_card`,
      name,
      type_line: type_line || 'Creature — Soldier',
      oracle_text: oracleText,
      power: String(basePower),
      toughness: String(baseToughness),
      ...(colors ? { colors } : {}),
    },
  };
}

function perm(game: any, id: string) {
  return ((game.state as any).battlefield || []).find((entry: any) => entry.id === id);
}

describe('keyword combat declaration board', () => {
  const trackedGameIds = new Set<string>();
  const createGameId = () => `keyword_combat_decl_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

  beforeAll(async () => {
    await initDb();
  });

  beforeEach(async () => {
    for (const gameId of trackedGameIds) await resetGame(gameId);
    trackedGameIds.clear();
  });

  afterEach(async () => {
    for (const gameId of trackedGameIds) await resetGame(gameId);
    trackedGameIds.clear();
  });

  async function declareAttack(gameId: string, battlefield: any[], attackerIds: string[], players = ['p1', 'p2']) {
    const game = seedCombatGame(gameId, players);
    (game.state as any).battlefield = battlefield;
    const emitted: Array<{ room?: string; event: string; payload: any }> = [];
    const attackerSocket = createMockSocket('p1', emitted, gameId);
    const defenderSocket = createMockSocket('p2', emitted, gameId);
    const io = createMockIo(emitted, [attackerSocket.socket, defenderSocket.socket]);
    registerCombatHandlers(io as any, attackerSocket.socket as any);
    registerCombatHandlers(io as any, defenderSocket.socket as any);
    registerResolutionHandlers(io as any, attackerSocket.socket as any);
    registerInteractionHandlers(io as any, attackerSocket.socket as any);
    if (attackerIds.length > 0) {
      await attackerSocket.handlers.declareAttackers({
        gameId,
        attackers: attackerIds.map((creatureId) => ({ creatureId, targetPlayerId: 'p2' })),
      });
    }
    return { game, emitted, attackerSocket, defenderSocket };
  }

  it('exalted gives the lone attacker +1/+1 until end of turn', async () => {
    const gameId = createGameId();
    trackedGameIds.add(gameId);
    const { game } = await declareAttack(gameId, [
      createCreature('exalted', 'p1', 'Exalted Attacker', 'Exalted (Whenever a creature you control attacks alone, that creature gets +1/+1 until end of turn.)', 2, 2),
    ], ['exalted']);
    const triggers = ((game.state as any).stack || []).filter((item: any) => item?.triggerType === 'exalted');
    expect(triggers).toHaveLength(1);
    game.applyEvent({ type: 'resolveTopOfStack' } as any);
    expect(perm(game, 'exalted')?.temporaryPowerBoost).toBe(1);
    expect(perm(game, 'exalted')?.temporaryToughnessBoost).toBe(1);
  });

  it('exalted does nothing when a second creature attacks', async () => {
    const gameId = createGameId();
    trackedGameIds.add(gameId);
    const { game } = await declareAttack(gameId, [
      createCreature('exalted', 'p1', 'Exalted Attacker', 'Exalted (Whenever a creature you control attacks alone, that creature gets +1/+1 until end of turn.)', 2, 2),
      createCreature('friend', 'p1', 'Friend', '', 2, 2),
    ], ['exalted', 'friend']);
    const triggers = ((game.state as any).stack || []).filter((item: any) => item?.triggerType === 'exalted');
    for (let i = 0; i < triggers.length; i += 1) game.applyEvent({ type: 'resolveTopOfStack' } as any);
    expect(perm(game, 'exalted')?.temporaryPowerBoost || 0).toBe(0);
  });

  it('mentor puts a +1/+1 counter on the chosen smaller attacker', async () => {
    const gameId = createGameId();
    trackedGameIds.add(gameId);
    const { game, attackerSocket } = await declareAttack(gameId, [
      createCreature('mentor', 'p1', 'Mentor Attacker', 'Mentor (Whenever this creature attacks, put a +1/+1 counter on target attacking creature with power less than this creature\'s power.)', 3, 3),
      createCreature('small', 'p1', 'Small Attacker', '', 1, 1),
    ], ['mentor', 'small']);
    const trigger = ((game.state as any).stack || []).find((item: any) => item?.triggerType === 'mentor');
    expect(trigger).toBeTruthy();
    game.applyEvent({ type: 'resolveTopOfStack' } as any);
    const step = ResolutionQueueManager.getQueue(gameId).steps.find((entry) => entry.type === ResolutionStepType.MENTOR_TARGET);
    expect(step, 'mentor choice').toBeTruthy();
    expect((step as any).targets?.map((target: any) => target.id)).toContain('small');
    expect((step as any).targets?.map((target: any) => target.id)).not.toContain('mentor');
    await attackerSocket.handlers.submitResolutionResponse({
      gameId,
      stepId: String(step!.id),
      selections: ['small'],
    });
    expect(perm(game, 'small')?.counters?.['+1/+1']).toBe(1);
    expect(perm(game, 'mentor')?.counters?.['+1/+1'] || 0).toBe(0);
  });

  it('training puts a +1/+1 counter on the smaller attacker and not when it attacks alone', async () => {
    const gameId = createGameId();
    trackedGameIds.add(gameId);
    const trainingText = 'Training (Whenever this creature attacks with another creature with greater power, put a +1/+1 counter on this creature.)';
    const withAlly = await declareAttack(gameId, [
      createCreature('trainee', 'p1', 'Trainee', trainingText, 2, 2),
      createCreature('larger', 'p1', 'Larger', '', 4, 4),
    ], ['trainee', 'larger']);
    expect(((withAlly.game.state as any).stack || []).filter((item: any) => item?.triggerType === 'training')).toHaveLength(1);
    withAlly.game.applyEvent({ type: 'resolveTopOfStack' } as any);
    expect(perm(withAlly.game, 'trainee')?.counters?.['+1/+1']).toBe(1);

    const aloneId = createGameId();
    trackedGameIds.add(aloneId);
    const alone = await declareAttack(aloneId, [
      createCreature('trainee', 'p1', 'Trainee', trainingText, 2, 2),
    ], ['trainee']);
    const aloneTriggers = ((alone.game.state as any).stack || []).filter((item: any) => item?.triggerType === 'training');
    for (let index = 0; index < aloneTriggers.length; index += 1) {
      alone.game.applyEvent({ type: 'resolveTopOfStack' } as any);
    }
    expect(perm(alone.game, 'trainee')?.counters?.['+1/+1'] || 0).toBe(0);
  });

  it('myriad creates a tapped token attacking each other opponent', async () => {
    const gameId = createGameId();
    trackedGameIds.add(gameId);
    const { game, attackerSocket } = await declareAttack(gameId, [
      createCreature('myriad', 'p1', 'Myriad Attacker', 'Myriad (Whenever this creature attacks, for each opponent other than defending player, you may create a token that\'s a copy of this creature that\'s tapped and attacking that player or a planeswalker they control. If one or more tokens are created this way, exile the tokens at end of combat.)', 2, 2),
    ], ['myriad'], ['p1', 'p2', 'p3']);
    const trigger = ((game.state as any).stack || []).find((item: any) => item?.triggerType === 'myriad');
    expect(trigger).toBeTruthy();
    game.applyEvent({ type: 'resolveTopOfStack' } as any);
    const step = ResolutionQueueManager.getQueue(gameId).steps.find((entry) => (entry as any).myriadChoice === true);
    expect(step, 'myriad choice').toBeTruthy();
    expect((step as any).options?.map((option: any) => option.id)).toContain('p3');
    await attackerSocket.handlers.submitResolutionResponse({
      gameId,
      stepId: String(step!.id),
      selections: ['p3'],
    });
    const token = ((game.state as any).battlefield || []).find((entry: any) => entry?.isToken && entry?.copiedFromPermanentId === 'myriad');
    expect(token, 'myriad token').toBeTruthy();
    expect(token.tapped).toBe(true);
    expect(token.attacking).toBe('p3');
    expect((game.state as any).pendingExileAtEndOfCombat?.some((entry: any) => entry?.permanentId === token.id)).toBe(true);
  });

  it('boast is refused until the creature has attacked, then pumps it', async () => {
    const gameId = createGameId();
    trackedGameIds.add(gameId);
    const oracle = 'Boast — {R}: This creature gets +1/+1 until end of turn.';
    const { game, emitted, attackerSocket } = await declareAttack(gameId, [
      createCreature('boast', 'p1', 'Boaster', oracle, 2, 2),
    ], []);
    await attackerSocket.handlers.activateBattlefieldAbility({
      gameId,
      permanentId: 'boast',
      abilityId: 'boast_card-boast-0',
    });
    expect(errorCodes(emitted)).toContain('ACTIVATION_CONDITION_NOT_MET');

    emitted.length = 0;
    await attackerSocket.handlers.declareAttackers({
      gameId,
      attackers: [{ creatureId: 'boast', targetPlayerId: 'p2' }],
    });
    await attackerSocket.handlers.activateBattlefieldAbility({
      gameId,
      permanentId: 'boast',
      abilityId: 'boast_card-boast-0',
    });
    expect(errorCodes(emitted), errorCodes(emitted).join(',')).toEqual([]);
    while (((game.state as any).stack || []).length > 0) {
      game.applyEvent({ type: 'resolveTopOfStack' } as any);
    }
    const creature = perm(game, 'boast');
    expect(getEffectivePower(creature), JSON.stringify(creature?.modifiers || [])).toBe(3);
    emitted.length = 0;
    await attackerSocket.handlers.activateBattlefieldAbility({
      gameId,
      permanentId: 'boast',
      abilityId: 'boast_card-boast-0',
    });
    expect(errorCodes(emitted)).toContain('ABILITY_ALREADY_USED');
  });

  it('fear can be blocked only by an artifact or a black creature', async () => {
    const gameId = createGameId();
    trackedGameIds.add(gameId);
    const fear = createCreature('fear', 'p1', 'Fear Attacker', 'Fear', 2, 2);
    const { game, emitted, defenderSocket } = await declareAttack(gameId, [
      fear,
      createCreature('vanilla', 'p2', 'Vanilla', '', 2, 2),
    ], ['fear']);
    (game.state as any).step = 'declareBlockers';
    await defenderSocket.handlers.declareBlockers({
      gameId,
      blockers: [{ blockerId: 'vanilla', attackerId: 'fear' }],
    });
    expect(errorCodes(emitted)).toContain('CANT_BLOCK_FEAR');
    expect(perm(game, 'vanilla')?.blocking || []).toEqual([]);

    const legalId = createGameId();
    trackedGameIds.add(legalId);
    const legal = await declareAttack(legalId, [
      createCreature('fear', 'p1', 'Fear Attacker', 'Fear', 2, 2),
      createCreature('black', 'p2', 'Black Blocker', '', 2, 2, { colors: ['B'] }),
      createCreature('golem', 'p2', 'Golem', '', 2, 2, { type_line: 'Artifact Creature — Golem' }),
    ], ['fear']);
    (legal.game.state as any).step = 'declareBlockers';
    await legal.defenderSocket.handlers.declareBlockers({
      gameId: legalId,
      blockers: [{ blockerId: 'black', attackerId: 'fear' }],
    });
    expect(errorCodes(legal.emitted), errorCodes(legal.emitted).join(',')).toEqual([]);
    expect(perm(legal.game, 'black')?.blocking).toContain('fear');

    const golemId = createGameId();
    trackedGameIds.add(golemId);
    const golem = await declareAttack(golemId, [
      createCreature('fear', 'p1', 'Fear Attacker', 'Fear', 2, 2),
      createCreature('golem', 'p2', 'Golem', '', 2, 2, { type_line: 'Artifact Creature — Golem' }),
    ], ['fear']);
    (golem.game.state as any).step = 'declareBlockers';
    await golem.defenderSocket.handlers.declareBlockers({
      gameId: golemId,
      blockers: [{ blockerId: 'golem', attackerId: 'fear' }],
    });
    expect(errorCodes(golem.emitted), errorCodes(golem.emitted).join(',')).toEqual([]);
    expect(perm(golem.game, 'golem')?.blocking).toContain('fear');
  });

  it('intimidate can be blocked only by an artifact or a creature that shares a color', async () => {
    const gameId = createGameId();
    trackedGameIds.add(gameId);
    const { game, emitted, defenderSocket } = await declareAttack(gameId, [
      createCreature('intimidate', 'p1', 'Intimidate Attacker', 'Intimidate', 2, 2, { colors: ['R'] }),
      createCreature('green', 'p2', 'Green Blocker', '', 2, 2, { colors: ['G'] }),
    ], ['intimidate']);
    (game.state as any).step = 'declareBlockers';
    await defenderSocket.handlers.declareBlockers({
      gameId,
      blockers: [{ blockerId: 'green', attackerId: 'intimidate' }],
    });
    expect(errorCodes(emitted)).toContain('CANT_BLOCK_INTIMIDATE');

    const sharedId = createGameId();
    trackedGameIds.add(sharedId);
    const shared = await declareAttack(sharedId, [
      createCreature('intimidate', 'p1', 'Intimidate Attacker', 'Intimidate', 2, 2, { colors: ['R'] }),
      createCreature('red', 'p2', 'Red Blocker', '', 2, 2, { colors: ['R'] }),
    ], ['intimidate']);
    (shared.game.state as any).step = 'declareBlockers';
    await shared.defenderSocket.handlers.declareBlockers({
      gameId: sharedId,
      blockers: [{ blockerId: 'red', attackerId: 'intimidate' }],
    });
    expect(errorCodes(shared.emitted), errorCodes(shared.emitted).join(',')).toEqual([]);
    expect(perm(shared.game, 'red')?.blocking).toContain('intimidate');
  });

  it('skulk cannot be blocked by a creature with greater power', async () => {
    const gameId = createGameId();
    trackedGameIds.add(gameId);
    const { game, emitted, defenderSocket } = await declareAttack(gameId, [
      createCreature('skulk', 'p1', 'Skulk Attacker', 'Skulk', 2, 2),
      createCreature('bigger', 'p2', 'Bigger', '', 3, 3),
    ], ['skulk']);
    (game.state as any).step = 'declareBlockers';
    await defenderSocket.handlers.declareBlockers({
      gameId,
      blockers: [{ blockerId: 'bigger', attackerId: 'skulk' }],
    });
    expect(errorCodes(emitted)).toContain('CANT_BLOCK_SKULK');

    const equalId = createGameId();
    trackedGameIds.add(equalId);
    const equal = await declareAttack(equalId, [
      createCreature('skulk', 'p1', 'Skulk Attacker', 'Skulk', 2, 2),
      createCreature('peer', 'p2', 'Peer', '', 2, 2),
    ], ['skulk']);
    (equal.game.state as any).step = 'declareBlockers';
    await equal.defenderSocket.handlers.declareBlockers({
      gameId: equalId,
      blockers: [{ blockerId: 'peer', attackerId: 'skulk' }],
    });
    expect(errorCodes(equal.emitted), errorCodes(equal.emitted).join(',')).toEqual([]);
    expect(perm(equal.game, 'peer')?.blocking).toContain('skulk');
  });

  it('menace requires two blockers', async () => {
    const gameId = createGameId();
    trackedGameIds.add(gameId);
    const { game, emitted, defenderSocket } = await declareAttack(gameId, [
      createCreature('menace', 'p1', 'Menace Attacker', 'Menace', 2, 2),
      createCreature('one', 'p2', 'One', '', 2, 2),
      createCreature('two', 'p2', 'Two', '', 2, 2),
    ], ['menace']);
    (game.state as any).step = 'declareBlockers';
    await defenderSocket.handlers.declareBlockers({
      gameId,
      blockers: [{ blockerId: 'one', attackerId: 'menace' }],
    });
    expect(errorCodes(emitted)).toContain('TOO_FEW_BLOCKERS');

    emitted.length = 0;
    await defenderSocket.handlers.declareBlockers({
      gameId,
      blockers: [
        { blockerId: 'one', attackerId: 'menace' },
        { blockerId: 'two', attackerId: 'menace' },
      ],
    });
    expect(errorCodes(emitted), errorCodes(emitted).join(',')).toEqual([]);
    expect(perm(game, 'one')?.blocking).toContain('menace');
    expect(perm(game, 'two')?.blocking).toContain('menace');
  });
});
