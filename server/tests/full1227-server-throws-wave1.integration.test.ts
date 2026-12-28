import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createGameIfNotExists, initDb } from '../src/db/index.js';
import { isActivatedManaAbilityText } from '../src/state/modules/ability-cost-adjustments.js';
import { tryHandleManaPaymentChoiceActivation } from '../src/socket/resolution-handlers/manaPaymentChoiceActivationHandlers.js';
import { ResolutionQueueManager, ResolutionStepType } from '../src/state/resolution/index.js';
import { applyStateBasedActions } from '../src/rules-engine/index.js';
import { propagateCastMetadataToEnteringPermanent } from '../src/state/modules/stackResolvePermanentCastMetadata.js';
import { registerInteractionHandlers } from '../src/socket/interaction.js';
import { games } from '../src/socket/socket.js';
import { ensureGame } from '../src/socket/util.js';

function createMockIo() {
  const emitted: Array<{ room?: string; event: string; payload: any }> = [];
  const io: any = {
    to: (room: string) => ({
      emit: (event: string, payload: any) => emitted.push({ room, event, payload }),
    }),
    emit: (event: string, payload: any) => emitted.push({ event, payload }),
    sockets: { sockets: new Map() },
  };
  return { io, emitted };
}

function createMockSocket(playerId: string, gameId: string) {
  const handlers: Record<string, Function> = {};
  const emitted: Array<{ event: string; payload: any }> = [];
  const socket: any = {
    id: `sock_${playerId}`,
    rooms: new Set([gameId]),
    data: { playerId, gameId, spectator: false },
    on: (ev: string, fn: Function) => { handlers[ev] = fn; },
    emit: (event: string, payload: any) => emitted.push({ event, payload }),
  };
  return { socket, handlers, emitted };
}

beforeAll(async () => { process.env.SQLITE_FILE = ':memory:'; await initDb(); });
const cleanupGameIds: string[] = [];
afterEach(() => {
  while (cleanupGameIds.length > 0) {
    const id = cleanupGameIds.pop()!;
    ResolutionQueueManager.removeQueue(id);
    games.delete(id);
  }
});

describe('full_1227 server throws Wave 1 (mana-ability misclassification, any-combination payment, Minas Tirith, Spellweaver Volute)', () => {
  it('does not misclassify token-creation abilities with quoted/reminder "add {c}" as mana abilities', () => {
    const eldraziSpawnText =
      'Create a 0/1 colorless Eldrazi Spawn creature token with "Sacrifice this token: Add {C}."';
    const powerstoneText =
      'Create a tapped Powerstone token. (It\'s an artifact with "{T}: Add {C}. This mana can\'t be spent to cast a nonartifact spell.")';
    const vibraniumText =
      'Create a tapped Vibranium token. (It\'s an artifact with indestructible and "{T}: Add {C}. This mana can\'t be spent to cast a nonartifact spell.")';

    expect(isActivatedManaAbilityText(eldraziSpawnText)).toBe(false);
    expect(isActivatedManaAbilityText(powerstoneText)).toBe(false);
    expect(isActivatedManaAbilityText(vibraniumText)).toBe(false);
    // Real mana abilities still return true
    expect(isActivatedManaAbilityText('{1}, {T}: Add {U}.')).toBe(true);
    expect(isActivatedManaAbilityText('{5}, {T}: Add five mana in any combination of colors.')).toBe(true);
  });

  it('Cascading Cataracts: completing mana_ability payment for "Add five mana in any combination of colors" queues MANA_COLOR_SELECTION for 5 mana', async () => {
    const gameId = 'am66_w1_cascading_cataracts';
    cleanupGameIds.push(gameId);
    ResolutionQueueManager.removeQueue(gameId);

    const { io } = createMockIo();
    const cataracts = {
      id: 'perm_cataracts',
      controller: 'p1',
      owner: 'p1',
      tapped: false,
      counters: {},
      card: {
        id: 'card_cataracts',
        name: 'Cascading Cataracts',
        type_line: 'Land',
        oracle_text: 'Indestructible\n{T}: Add {C}.\n{5}, {T}: Add five mana in any combination of colors.',
      },
    };
    const game: any = {
      gameId,
      seq: 1,
      bumpSeq: () => { game.seq += 1; },
      state: {
        players: [{ id: 'p1', name: 'P1', life: 40 }],
        battlefield: [cataracts],
        stack: [],
        manaPool: { p1: { white: 0, blue: 0, black: 0, red: 0, green: 0, colorless: 5 } },
        zones: { p1: { hand: [], graveyard: [], exile: [], library: [] } },
      },
    };

    const step: any = {
      id: 'step_pay_cataracts',
      type: ResolutionStepType.MANA_PAYMENT_CHOICE,
      playerId: 'p1',
      sourceId: 'perm_cataracts',
      sourceName: 'Cascading Cataracts',
      description: 'Choose how to pay {5} for Cascading Cataracts.',
      mandatory: true,
      activationPaymentChoice: true,
      activationPaymentContext: 'mana_ability',
      permanentId: 'perm_cataracts',
      abilityId: 'card_cataracts-ability-1',
      cardName: 'Cascading Cataracts',
      abilityText: 'Add five mana in any combination of colors.',
      activatedAbilityText: '{5}, {T}: Add five mana in any combination of colors.',
      manaCost: '{5}',
      requiresTap: true,
    };

    const handled = await tryHandleManaPaymentChoiceActivation(io, game, gameId, step, {
      stepId: step.id,
      playerId: 'p1',
      selections: { payment: [{ permanentId: '__pool__:colorless', mana: 'C', count: 5 }] },
      cancelled: false,
    } as any);

    expect(handled).toBe(true);
    const pending = ResolutionQueueManager.getStepsForPlayer(gameId, 'p1' as any);
    const colorStep = pending.find((s: any) => s.type === ResolutionStepType.MANA_COLOR_SELECTION) as any;
    expect(colorStep).toBeDefined();
    expect(Number(colorStep?.totalAmount ?? colorStep?.amount)).toBe(5);
  });

  it('Minas Tirith: activating ability 0 ({T}: Add {W}) succeeds with 0 attackers while ability 1 still requires 2 attackers', async () => {
    const gameId = 'am66_w1_minas_tirith';
    cleanupGameIds.push(gameId);
    ResolutionQueueManager.removeQueue(gameId);

    const { io } = createMockIo();
    const { socket, handlers, emitted } = createMockSocket('p1', gameId);
    io.sockets.sockets.set(socket.id, socket);

    const minas = {
      id: 'perm_minas',
      controller: 'p1',
      owner: 'p1',
      tapped: false,
      summoningSickness: false,
      counters: {},
      card: {
        id: 'card_minas',
        name: 'Minas Tirith',
        type_line: 'Legendary Land',
        oracle_text:
          'Minas Tirith enters tapped unless you control a legendary creature.\n{T}: Add {W}.\n{1}{W}, {T}: Draw a card. Activate only if you attacked with two or more creatures this turn.',
      },
    };
    const game: any = {
      gameId,
      seq: 1,
      bumpSeq: () => { game.seq += 1; },
      state: {
        phase: 'precombatMain',
        step: 'MAIN1',
        turnPlayer: 'p1',
        activePlayer: 'p1',
        priority: 'p1',
        players: [{ id: 'p1', name: 'P1', life: 40 }],
        battlefield: [minas],
        stack: [],
        manaPool: { p1: { white: 2, blue: 0, black: 0, red: 0, green: 0, colorless: 2 } },
        zones: { p1: { hand: [], graveyard: [], exile: [], library: [] } },
        creaturesAttackedThisTurn: { p1: 0 },
      },
    };
    createGameIfNotExists(gameId, "commander", 40);
    const managed = ensureGame(gameId)!;
    Object.assign(managed.state, game.state);
    game.state = managed.state;
    games.set(gameId, managed);
    registerInteractionHandlers(io, socket);

    await handlers['activateBattlefieldAbility']({
      gameId,
      permanentId: 'perm_minas',
      abilityId: 'card_minas-ability-0',
    });

    const condErr0 = emitted.find((e) => e.event === 'error' && e.payload?.code === 'ACTIVATION_CONDITION_NOT_MET');
    expect(condErr0).toBeUndefined();
    expect(emitted.filter((e) => e.event === "error")).toEqual([]);
    expect(game.state.manaPool.p1.white).toBeGreaterThanOrEqual(3);

    // Reset tap and try ability 1: must still reject with ACTIVATION_CONDITION_NOT_MET
    minas.tapped = false;
    emitted.length = 0;
    await handlers['activateBattlefieldAbility']({
      gameId,
      permanentId: 'perm_minas',
      abilityId: 'card_minas-ability-1',
    });
    const condErr1 = emitted.find((e) => e.event === 'error' && e.payload?.code === 'ACTIVATION_CONDITION_NOT_MET');
    expect(condErr1).toBeDefined();
  });

  it('Spellweaver Volute: sets enchantedGraveyardCardId on entry and survives Aura SBA while the instant card stays in the graveyard', () => {
    const instantCard = {
      id: 'gy_inst_1',
      name: 'Lightning Bolt',
      type_line: 'Instant',
      oracle_text: 'Lightning Bolt deals 3 damage to any target.',
    };
    const voluteCard = {
      id: 'card_volute',
      name: 'Spellweaver Volute',
      type_line: 'Enchantment — Aura',
      oracle_text:
        'Enchant instant card in a graveyard\nWhenever you cast a sorcery spell, copy the enchanted instant card. You may cast the copy without paying its mana cost. If you do, exile the enchanted card and attach Spellweaver Volute to another instant card in a graveyard.',
    };
    const volutePerm: any = {
      id: 'perm_volute',
      controller: 'p1',
      owner: 'p1',
      tapped: false,
      counters: {},
      card: { ...voluteCard },
    };
    propagateCastMetadataToEnteringPermanent({ id: 'stack_volute', targets: ['gy_inst_1'], card: voluteCard }, voluteCard, volutePerm, false);
    expect(volutePerm.enchantedGraveyardCardId).toBe('gy_inst_1');

    const state: any = {
      players: [{ id: 'p1', name: 'P1', life: 40 }],
      battlefield: [volutePerm],
      zones: {
        p1: { hand: [], graveyard: [instantCard], exile: [], library: [] },
      },
    };
    const sbaWhilePresent = applyStateBasedActions(state);
    expect(sbaWhilePresent.destroys).not.toContain('perm_volute');

    // Once the enchanted instant card leaves the graveyard, SBA should put Spellweaver Volute into its owner's graveyard
    state.zones.p1.graveyard = [];
    const sbaAfterRemoved = applyStateBasedActions(state);
    expect(sbaAfterRemoved.destroys).toContain('perm_volute');
  });
});
