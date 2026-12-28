import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { PlayerID } from '../../shared/src/index.js';
import { createGameIfNotExists, deleteGame, initDb } from '../src/db/index.js';
import { ensureLocalCardLookupIndexSync, lookupLocalCardByNameSync } from '../src/services/localCardLookup.js';
import { registerGameActions } from '../src/socket/game-actions.js';
import { registerInteractionHandlers } from '../src/socket/interaction.js';
import { registerResolutionHandlers } from '../src/socket/resolution.js';
import { games } from '../src/socket/socket.js';
import { ensureGame } from '../src/socket/util.js';
import { chooseAIXValueSelection } from '../src/socket/ai.js';
import { chooseAIAnnouncedX } from '../src/socket/interaction-handlers/activationAIAnnouncedX.js';
import '../src/state/modules/priority.js';
import { ResolutionQueueManager, ResolutionStepType } from '../src/state/resolution/index.js';

type Handler = (payload: Record<string, unknown>) => unknown;

function createIo() {
  return {
    to: () => ({ emit: () => undefined }),
    emit: () => undefined,
    sockets: { sockets: new Map() },
  };
}

function createSocket(playerId: string, gameId: string) {
  const handlers: Record<string, Handler> = {};
  const emitted: Array<{ event: string; payload: any }> = [];
  const socket = {
    data: { spectator: false, playerId, gameId },
    rooms: new Set<string>([gameId]),
    on: (ev: string, fn: Handler) => {
      handlers[ev] = fn;
    },
    emit: (event: string, payload: unknown) => {
      emitted.push({ event, payload });
    },
  };
  return { socket, handlers, emitted };
}

function liveCard(name: string) {
  const card = lookupLocalCardByNameSync(name) as Record<string, unknown> | null;
  if (!card || !String(card.oracle_text || '').trim()) {
    throw new Error('Missing live oracle text for ' + name);
  }
  return card;
}

function pending(gameId: string) {
  return (ResolutionQueueManager.getQueue(gameId).steps as any[]).filter((step) => step.status !== 'completed');
}

function makeCard(id: string, name: string, typeLine: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    name,
    type_line: typeLine,
    oracle_text: '',
    mana_cost: '',
    cmc: 0,
    colors: [],
    ...extra,
  };
}

function makePerm(id: string, controller: string, card: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  return {
    id,
    controller,
    owner: controller,
    tapped: false,
    counters: {},
    summoningSickness: false,
    card: { ...card, zone: 'battlefield' },
    ...extra,
  };
}

describe('Throw clusters Wave 3: multi-target activation review, MV=X graveyard targeting, Spree legal modes', () => {
  const createdIds: string[] = [];

  beforeAll(async () => {
    await initDb();
    ensureLocalCardLookupIndexSync();
  });

  beforeEach(() => {
    createdIds.length = 0;
  });

  afterEach(async () => {
    for (const id of createdIds) {
      ResolutionQueueManager.removeQueue(id);
      games.delete(id);
      await deleteGame(id);
    }
  });

  function setupTable(tag: string) {
    const gameId = `w3_${tag}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    createdIds.push(gameId);
    createGameIfNotExists(gameId, 'commander', 40);
    const game = ensureGame(gameId)!;
    const p1 = 'p1' as PlayerID;
    const p2 = 'p2' as PlayerID;
    (game.state as any).players = [
      { id: p1, name: 'P1', seat: 0, life: 40, spectator: false },
      { id: p2, name: 'P2', seat: 1, life: 40, spectator: false },
    ];
    (game.state as any).startingLife = 40;
    (game.state as any).life = { [p1]: 40, [p2]: 40 };
    (game.state as any).turnPlayer = p1;
    (game.state as any).activePlayer = p1;
    (game.state as any).priority = p1;
    (game.state as any).phase = 'precombatMain';
    (game.state as any).step = 'MAIN1';
    (game.state as any).stack = [];
    (game.state as any).battlefield = [];
    (game.state as any).energy = { [p1]: 6, [p2]: 0 };
    (game.state as any).manaPool = {
      [p1]: { white: 10, blue: 10, black: 10, red: 10, green: 10, colorless: 10 },
      [p2]: { white: 0, blue: 0, black: 0, red: 0, green: 0, colorless: 0 },
    };
    (game.state as any).zones = {
      [p1]: { hand: [], handCount: 0, library: [], libraryCount: 0, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
      [p2]: { hand: [], handCount: 0, library: [], libraryCount: 0, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
    };

    const io = createIo();
    const s1 = createSocket(p1, gameId);
    registerGameActions(io as any, s1.socket as any);
    registerInteractionHandlers(io as any, s1.socket as any);
    registerResolutionHandlers(io as any, s1.socket as any);
    return { gameId, game, p1, p2, handlers: s1.handlers, emitted: s1.emitted };
  }

  it('Oko, Thief of Crowns -5 activates without NO_VALID_TARGETS when both sides have legal permanents', async () => {
    const { gameId, game, p1, p2, handlers, emitted } = setupTable('oko');
    const okoCard = liveCard('Oko, Thief of Crowns');
    (game.state as any).battlefield.push(
      makePerm('perm_oko', p1, { ...okoCard, id: 'c_oko' }, { loyalty: 6, counters: { loyalty: 6 } }),
      makePerm('perm_my_art', p1, makeCard('c_art', 'Sol Ring', 'Artifact', { mana_cost: '{1}', cmc: 1 })),
      makePerm('perm_opp_bear', p2, makeCard('c_bear', 'Grizzly Bears', 'Creature — Bear', { power: '2', toughness: '2' }), { basePower: 2, baseToughness: 2 }),
    );

    await handlers.activateBattlefieldAbility({ gameId, permanentId: 'perm_oko', abilityId: 'pw-ability-2' });
    expect(emitted.filter((e) => e.event === 'error')).toEqual([]);
  });

  it('Rikku, Resourceful Guardian activates without NO_VALID_TARGETS when both sides have creatures', async () => {
    const { gameId, game, p1, p2, handlers, emitted } = setupTable('rikku');
    const rikkuCard = liveCard('Rikku, Resourceful Guardian');
    (game.state as any).battlefield.push(
      makePerm('perm_rikku', p1, { ...rikkuCard, id: 'c_rikku' }, { basePower: 2, baseToughness: 3 }),
      makePerm('perm_opp_bear', p2, makeCard('c_bear', 'Grizzly Bears', 'Creature — Bear', { power: '2', toughness: '2' }), { basePower: 2, baseToughness: 2, counters: { '+1/+1': 1 } }),
    );

    await handlers.activateBattlefieldAbility({ gameId, permanentId: 'perm_rikku', abilityId: 'perm_rikku-ability-0' });
    expect(emitted.filter((e) => e.event === 'error')).toEqual([]);
  });

  it('Postmortem Lunge AI X selection picks a legal graveyard creature mana value (2) instead of max mana', async () => {
    const { gameId, game, p1, handlers, emitted } = setupTable('postmortem');
    const spell = { ...liveCard('Postmortem Lunge'), id: 'spell_pm', zone: 'hand' };
    (game.state as any).zones[p1].hand.push(spell);
    (game.state as any).zones[p1].handCount = 1;
    (game.state as any).zones[p1].graveyard.push(
      makeCard('gy_bear', 'Grizzly Bears', 'Creature — Bear', { mana_cost: '{1}{G}', cmc: 2, power: '2', toughness: '2', zone: 'graveyard' }),
    );
    (game.state as any).zones[p1].graveyardCount = 1;

    await handlers.requestCastSpell({ gameId, cardId: spell.id });
    const xStep = pending(gameId).find((s) => s.type === ResolutionStepType.X_VALUE_SELECTION);
    expect(xStep).toBeDefined();
    const chosenX = chooseAIXValueSelection(game, p1, xStep);
    expect(chosenX).toBe(2);

    await handlers.submitResolutionResponse({ gameId, stepId: xStep.id, selections: chosenX });
    expect(emitted.filter((e) => e.event === 'error')).toEqual([]);
    const tStep = pending(gameId).find((s) => s.type === ResolutionStepType.TARGET_SELECTION);
    expect(tStep).toBeDefined();
    expect((tStep.validTargets || []).map((t: any) => t.id)).toContain('gy_bear');
  });

  it('Chthonian Nightmare AI X selection picks a legal graveyard creature mana value (2)', async () => {
    const { gameId, game, p1, handlers, emitted } = setupTable('chthonian');
    const card = liveCard('Chthonian Nightmare');
    (game.state as any).battlefield.push(
      makePerm('perm_cn', p1, { ...card, id: 'c_cn' }),
      makePerm('perm_bear', p1, makeCard('c_bear', 'Grizzly Bears', 'Creature — Bear', { power: '2', toughness: '2' }), { basePower: 2, baseToughness: 2 }),
    );
    (game.state as any).zones[p1].graveyard.push(
      makeCard('gy_bear', 'Grizzly Bears', 'Creature — Bear', { mana_cost: '{1}{G}', cmc: 2, power: '2', toughness: '2', zone: 'graveyard' }),
    );
    (game.state as any).zones[p1].graveyardCount = 1;

    await handlers.activateBattlefieldAbility({ gameId, permanentId: 'perm_cn', abilityId: 'perm_cn-ability-0' });
    const xStep = pending(gameId).find((s) => s.type === ResolutionStepType.X_VALUE_SELECTION);
    expect(xStep).toBeDefined();
    const chosenX = chooseAIXValueSelection(game, p1, xStep);
    expect(chosenX).toBe(2);

    await handlers.submitResolutionResponse({ gameId, stepId: xStep.id, selections: chosenX });
    expect(emitted.filter((e) => e.event === 'error')).toEqual([]);
  });

  it('Sorin, Vengeful Bloodlord -X AI X selection picks a legal graveyard creature mana value (2)', async () => {
    const { gameId, game, p1, handlers, emitted } = setupTable('sorin');
    const card = liveCard('Sorin, Vengeful Bloodlord');
    (game.state as any).battlefield.push(
      makePerm('perm_sorin', p1, { ...card, id: 'c_sorin' }, { loyalty: 4, counters: { loyalty: 4 } }),
    );
    (game.state as any).zones[p1].graveyard.push(
      makeCard('gy_bear', 'Grizzly Bears', 'Creature — Bear', { mana_cost: '{1}{G}', cmc: 2, power: '2', toughness: '2', zone: 'graveyard' }),
    );
    (game.state as any).zones[p1].graveyardCount = 1;

    await handlers.activateBattlefieldAbility({ gameId, permanentId: 'perm_sorin', abilityId: 'pw-ability-1' });
    const xStep = pending(gameId).find((s) => s.type === ResolutionStepType.X_VALUE_SELECTION);
    expect(xStep).toBeDefined();
    const chosenX = chooseAIXValueSelection(game, p1, xStep);
    expect(chosenX).toBe(2);

    await handlers.submitResolutionResponse({ gameId, stepId: xStep.id, selections: chosenX });
    expect(emitted.filter((e) => e.event === 'error')).toEqual([]);
  });

  it('Geth, Lord of the Vault chooseAIAnnouncedX picks opponent graveyard target mana value (2)', () => {
    const { game, p1, p2 } = setupTable('geth');
    const card = liveCard('Geth, Lord of the Vault');
    const perm = makePerm('perm_geth', p1, { ...card, id: 'c_geth' });
    (game.state as any).battlefield.push(perm);
    (game.state as any).zones[p2].graveyard.push(
      makeCard('gy_bear', 'Grizzly Bears', 'Creature — Bear', { mana_cost: '{1}{G}', cmc: 2, power: '2', toughness: '2', zone: 'graveyard' }),
    );
    (game.state as any).zones[p2].graveyardCount = 1;

    const chosenX = chooseAIAnnouncedX(
      game,
      p1,
      perm,
      '{X}{B}',
      "Put target artifact or creature card with mana value X from an opponent's graveyard onto the battlefield tapped under your control. Then that player mills X cards.",
    );
    expect(chosenX).toBe(2);
  });

  it('One Last Job restricts Spree MODE_SELECTION to modes with legal graveyard targets', async () => {
    const { gameId, game, p1, handlers, emitted } = setupTable('one_last_job');
    const spell = { ...liveCard('One Last Job'), id: 'spell_olj', zone: 'hand' };
    (game.state as any).zones[p1].hand.push(spell);
    (game.state as any).zones[p1].handCount = 1;
    (game.state as any).zones[p1].graveyard.push(
      makeCard('gy_bear', 'Grizzly Bears', 'Creature — Bear', { mana_cost: '{1}{G}', cmc: 2, power: '2', toughness: '2', zone: 'graveyard' }),
    );
    (game.state as any).zones[p1].graveyardCount = 1;

    await handlers.requestCastSpell({ gameId, cardId: spell.id });
    expect(emitted.filter((e) => e.event === 'error')).toEqual([]);
    const modeStep = pending(gameId).find((s) => s.type === ResolutionStepType.MODE_SELECTION);
    expect(modeStep).toBeDefined();
    expect((modeStep.modes || []).length).toBe(1);
    expect(String(modeStep.modes[0].description || '')).toMatch(/creature card/i);
  });
});
