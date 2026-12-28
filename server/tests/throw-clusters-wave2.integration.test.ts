import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { PlayerID } from '../../shared/src/index.js';
import { createGameIfNotExists, deleteGame, initDb } from '../src/db/index.js';
import { ensureLocalCardLookupIndexSync, lookupLocalCardByNameSync } from '../src/services/localCardLookup.js';
import { registerGameActions } from '../src/socket/game-actions.js';
import { registerInteractionHandlers } from '../src/socket/interaction.js';
import { registerResolutionHandlers } from '../src/socket/resolution.js';
import { games } from '../src/socket/socket.js';
import { ensureGame } from '../src/socket/util.js';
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

describe('Throw clusters Wave 2: target-parser and qualifier fixes', () => {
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
    const gameId = `w2_${tag}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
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

  it('Persist targets a nonlegendary creature card in your graveyard without NO_VALID_TARGETS', async () => {
    const { gameId, game, p1, handlers, emitted } = setupTable('persist');
    const spell = { ...liveCard('Persist'), id: 'spell_persist', zone: 'hand' };
    (game.state as any).zones[p1].hand.push(spell);
    (game.state as any).zones[p1].handCount = 1;
    (game.state as any).zones[p1].graveyard.push(
      makeCard('gy_bear', 'Grizzly Bears', 'Creature — Bear', { mana_cost: '{1}{G}', cmc: 2, power: '2', toughness: '2', zone: 'graveyard' }),
    );
    (game.state as any).zones[p1].graveyardCount = 1;

    await handlers.requestCastSpell({ gameId, cardId: spell.id });
    expect(emitted.filter((e) => e.event === 'error')).toEqual([]);
    const step = pending(gameId).find((s) => s.type === ResolutionStepType.TARGET_SELECTION);
    expect(step).toBeDefined();
    expect((step.validTargets || []).map((t: any) => t.id)).toContain('gy_bear');
  });

  it('Echoing Return targets a creature card in your graveyard despite same-name clause', async () => {
    const { gameId, game, p1, handlers, emitted } = setupTable('echoing');
    const spell = { ...liveCard('Echoing Return'), id: 'spell_echo', zone: 'hand' };
    (game.state as any).zones[p1].hand.push(spell);
    (game.state as any).zones[p1].handCount = 1;
    (game.state as any).zones[p1].graveyard.push(
      makeCard('gy_bear', 'Grizzly Bears', 'Creature — Bear', { mana_cost: '{1}{G}', cmc: 2, power: '2', toughness: '2', zone: 'graveyard' }),
    );
    (game.state as any).zones[p1].graveyardCount = 1;

    await handlers.requestCastSpell({ gameId, cardId: spell.id });
    expect(emitted.filter((e) => e.event === 'error')).toEqual([]);
    const step = pending(gameId).find((s) => s.type === ResolutionStepType.TARGET_SELECTION);
    expect(step).toBeDefined();
    expect((step.validTargets || []).map((t: any) => t.id)).toContain('gy_bear');
  });

  it('Command the Dreadhorde targets creature and planeswalker cards in graveyards', async () => {
    const { gameId, game, p1, p2, handlers, emitted } = setupTable('dreadhorde');
    const spell = { ...liveCard('Command the Dreadhorde'), id: 'spell_cmd', zone: 'hand' };
    (game.state as any).zones[p1].hand.push(spell);
    (game.state as any).zones[p1].handCount = 1;
    (game.state as any).zones[p2].graveyard.push(
      makeCard('gy_bear', 'Grizzly Bears', 'Creature — Bear', { mana_cost: '{1}{G}', cmc: 2, power: '2', toughness: '2', zone: 'graveyard' }),
    );
    (game.state as any).zones[p2].graveyardCount = 1;

    await handlers.requestCastSpell({ gameId, cardId: spell.id });
    expect(emitted.filter((e) => e.event === 'error')).toEqual([]);
    const step = pending(gameId).find((s) => s.type === ResolutionStepType.TARGET_SELECTION);
    expect(step).toBeDefined();
    expect((step.validTargets || []).map((t: any) => t.id)).toContain('gy_bear');
  });

  it('Sonar Strike treats attacking, blocking, or tapped as OR (matches a tapped non-attacking creature)', async () => {
    const { gameId, game, p1, p2, handlers, emitted } = setupTable('sonar');
    const spell = { ...liveCard('Sonar Strike'), id: 'spell_sonar', zone: 'hand' };
    (game.state as any).zones[p1].hand.push(spell);
    (game.state as any).zones[p1].handCount = 1;
    (game.state as any).battlefield.push(
      makePerm('perm_tapped_bear', p2, makeCard('c_bear', 'Grizzly Bears', 'Creature — Bear', { power: '2', toughness: '2' }), { tapped: true, basePower: 2, baseToughness: 2 }),
    );

    await handlers.requestCastSpell({ gameId, cardId: spell.id });
    expect(emitted.filter((e) => e.event === 'error')).toEqual([]);
    const step = pending(gameId).find((s) => s.type === ResolutionStepType.TARGET_SELECTION);
    expect(step).toBeDefined();
    expect((step.validTargets || []).map((t: any) => t.id)).toContain('perm_tapped_bear');
  });

  it('Lost to Legend targets a nonland historic permanent', async () => {
    const { gameId, game, p1, p2, handlers, emitted } = setupTable('lost_to_legend');
    const spell = { ...liveCard('Lost to Legend'), id: 'spell_ltl', zone: 'hand' };
    (game.state as any).zones[p1].hand.push(spell);
    (game.state as any).zones[p1].handCount = 1;
    (game.state as any).battlefield.push(
      makePerm('perm_art', p2, makeCard('c_art', 'Sol Ring', 'Artifact', { mana_cost: '{1}', cmc: 1 })),
    );

    await handlers.requestCastSpell({ gameId, cardId: spell.id });
    expect(emitted.filter((e) => e.event === 'error')).toEqual([]);
    const step = pending(gameId).find((s) => s.type === ResolutionStepType.TARGET_SELECTION);
    expect(step).toBeDefined();
    expect((step.validTargets || []).map((t: any) => t.id)).toContain('perm_art');
  });

  it('Reweave targets a permanent despite possessive phrasing', async () => {
    const { gameId, game, p1, p2, handlers, emitted } = setupTable('reweave');
    const spell = { ...liveCard('Reweave'), id: 'spell_reweave', zone: 'hand' };
    (game.state as any).zones[p1].hand.push(spell);
    (game.state as any).zones[p1].handCount = 1;
    (game.state as any).battlefield.push(
      makePerm('perm_bear', p2, makeCard('c_bear', 'Grizzly Bears', 'Creature — Bear', { power: '2', toughness: '2' }), { basePower: 2, baseToughness: 2 }),
    );

    await handlers.requestCastSpell({ gameId, cardId: spell.id });
    expect(emitted.filter((e) => e.event === 'error')).toEqual([]);
    const step = pending(gameId).find((s) => s.type === ResolutionStepType.TARGET_SELECTION);
    expect(step).toBeDefined();
    expect((step.validTargets || []).map((t: any) => t.id)).toContain('perm_bear');
  });

  it('Pull from Eternity targets a face-up exiled card', async () => {
    const { gameId, game, p1, p2, handlers, emitted } = setupTable('pull_eternity');
    const spell = { ...liveCard('Pull from Eternity'), id: 'spell_pfe', zone: 'hand' };
    (game.state as any).zones[p1].hand.push(spell);
    (game.state as any).zones[p1].handCount = 1;
    (game.state as any).zones[p2].exile.push(
      makeCard('ex_bear', 'Grizzly Bears', 'Creature — Bear', { zone: 'exile' }),
    );
    (game.state as any).zones[p2].exileCount = 1;

    await handlers.requestCastSpell({ gameId, cardId: spell.id });
    expect(emitted.filter((e) => e.event === 'error')).toEqual([]);
    const step = pending(gameId).find((s) => s.type === ResolutionStepType.TARGET_SELECTION);
    expect(step).toBeDefined();
    expect((step.validTargets || []).map((t: any) => t.id)).toContain('ex_bear');
  });

  it('Zur, Eternal Schemer activates targeting a non-Aura enchantment you control', async () => {
    const { gameId, game, p1, handlers, emitted } = setupTable('zur');
    const zurCard = liveCard('Zur, Eternal Schemer');
    (game.state as any).battlefield.push(
      makePerm('perm_zur', p1, { ...zurCard, id: 'c_zur' }, { basePower: 1, baseToughness: 4 }),
      makePerm('perm_ench', p1, makeCard('c_ench', 'Rhystic Study', 'Enchantment', { mana_cost: '{2}{U}', cmc: 3 })),
    );

    await handlers.activateBattlefieldAbility({ gameId, permanentId: 'perm_zur', abilityId: 'perm_zur-ability-0' });
    expect(emitted.filter((e) => e.event === 'error')).toEqual([]);
    const step = pending(gameId).find((s) => s.type === ResolutionStepType.TARGET_SELECTION);
    expect(step).toBeDefined();
    expect((step.validTargets || []).map((t: any) => t.id)).toContain('perm_ench');
  });

  it("Rats' Feast parses X target cards from a single graveyard", async () => {
    const { gameId, game, p1, p2, handlers, emitted } = setupTable('rats_feast');
    const spell = { ...liveCard("Rats' Feast"), id: 'spell_rats', zone: 'hand' };
    (game.state as any).zones[p1].hand.push(spell);
    (game.state as any).zones[p1].handCount = 1;
    (game.state as any).zones[p2].graveyard.push(
      makeCard('gy_1', 'Grizzly Bears', 'Creature — Bear', { zone: 'graveyard' }),
      makeCard('gy_2', 'Hill Giant', 'Creature — Giant', { zone: 'graveyard' }),
    );
    (game.state as any).zones[p2].graveyardCount = 2;

    await handlers.requestCastSpell({ gameId, cardId: spell.id });
    expect(emitted.filter((e) => e.event === 'error')).toEqual([]);
    const xStep = pending(gameId).find((s) => s.type === ResolutionStepType.X_VALUE_SELECTION);
    expect(xStep).toBeDefined();
    await handlers.submitResolutionResponse({ gameId, stepId: xStep.id, selections: 2 });
    expect(emitted.filter((e) => e.event === 'error')).toEqual([]);
    const step = pending(gameId).find((s) => s.type === ResolutionStepType.TARGET_SELECTION);
    expect(step).toBeDefined();
    expect((step.validTargets || []).map((t: any) => t.id)).toContain('gy_1');
  });

  it('Long Rest parses X target cards with different mana values from your graveyard', async () => {
    const { gameId, game, p1, handlers, emitted } = setupTable('long_rest');
    const spell = { ...liveCard('Long Rest'), id: 'spell_lr', zone: 'hand' };
    (game.state as any).zones[p1].hand.push(spell);
    (game.state as any).zones[p1].handCount = 1;
    (game.state as any).zones[p1].graveyard.push(
      makeCard('gy_1', 'Grizzly Bears', 'Creature — Bear', { cmc: 2, zone: 'graveyard' }),
      makeCard('gy_2', 'Hill Giant', 'Creature — Giant', { cmc: 4, zone: 'graveyard' }),
    );
    (game.state as any).zones[p1].graveyardCount = 2;

    await handlers.requestCastSpell({ gameId, cardId: spell.id });
    expect(emitted.filter((e) => e.event === 'error')).toEqual([]);
    const xStep = pending(gameId).find((s) => s.type === ResolutionStepType.X_VALUE_SELECTION);
    expect(xStep).toBeDefined();
    await handlers.submitResolutionResponse({ gameId, stepId: xStep.id, selections: 2 });
    expect(emitted.filter((e) => e.event === 'error')).toEqual([]);
    const step = pending(gameId).find((s) => s.type === ResolutionStepType.TARGET_SELECTION);
    expect(step).toBeDefined();
    expect((step.validTargets || []).map((t: any) => t.id)).toContain('gy_1');
  });
});
