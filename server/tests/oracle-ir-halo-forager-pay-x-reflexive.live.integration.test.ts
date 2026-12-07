import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createGameIfNotExists, deleteGame, initDb, truncateEventsForUndo } from '../src/db/index.js';
import { initializePriorityResolutionHandler, registerResolutionHandlers } from '../src/socket/resolution.js';
import { games } from '../src/socket/socket.js';
import { ensureGame } from '../src/socket/util.js';
import '../src/state/modules/priority.js';
import { resolveTopOfStack } from '../src/state/modules/stackResolveTopOfStackUtils.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';
import GameManager from '../src/GameManager.js';

// CR 603.12 / Halo Forager rulings (Scryfall, 2026-12-06): the ETB goes on the
// stack without a target; if you pay {X} (X can be 0) the reflexive ability
// triggers and its target (an instant or sorcery card with mana value X in any
// graveyard) is chosen then, based on the X you paid.
const HALO_TEXT =
  'Flying\nWhen this creature enters, you may pay {X}. When you do, you may cast target instant or sorcery card with mana value X from a graveyard without paying its mana cost. If that spell would be put into a graveyard, exile it instead.';
const HALO_EFFECT =
  'you may pay {X}. When you do, you may cast target instant or sorcery card with mana value X from a graveyard without paying its mana cost. If that spell would be put into a graveyard, exile it instead.';

type GameKey = Parameters<typeof games.delete>[0];
const io: any = { to: () => ({ emit: () => {} }), emit: () => {}, sockets: { sockets: new Map() } };

function createSocket(playerId: string, gameId: string) {
  const handlers: Record<string, (...args: any[]) => any> = {};
  const socket = {
    data: { spectator: false, playerId, gameId },
    rooms: new Set<string>([gameId]),
    on: (ev: string, fn: (...args: any[]) => any) => {
      handlers[ev] = fn;
    },
    emit: () => undefined,
  };
  return { socket, handlers };
}

function pendingSteps(gameId: string): any[] {
  return ((ResolutionQueueManager.getQueue(gameId)?.steps || []) as any[])
    .filter((step) => !(step.completed === true || step.resolved === true || String(step.status || '') === 'completed'));
}

function optionIds(step: any): string[] {
  const raw = [...(step.options || []), ...(step.validTargets || []), ...(step.validChoices || [])];
  return raw.map((entry: any) => String(entry?.id ?? entry?.value ?? entry ?? ''));
}

function permanent(id: string, name: string, typeLine: string, controller: string, power: number, toughness: number, extra: Record<string, unknown> = {}) {
  return {
    id,
    name,
    type_line: typeLine,
    zone: 'battlefield',
    controller,
    owner: controller,
    tapped: false,
    power,
    toughness,
    ...extra,
    card: { id, name, type_line: typeLine, power: String(power), toughness: String(toughness), ...((extra as any).card || {}) },
  };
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

function gyCard(id: string, name: string, typeLine: string, owner: string, manaCost: string, cmc: number) {
  return { id, name, type_line: typeLine, owner, mana_cost: manaCost, cmc, zone: 'graveyard', oracle_text: '' };
}

async function setupHalo(gameId: string, colorless: number) {
  await resetGame(gameId);
  createGameIfNotExists(gameId, 'commander', 40, undefined, 'p1');
  const g: any = ensureGame(gameId);
  g.gameId = gameId;
  games.set(gameId as GameKey, g);
  const p1Gy = [
    gyCard('p1_bolt', 'Lightning Bolt', 'Instant', 'p1', '{R}', 1),
    gyCard('p1_divination', 'Divination', 'Sorcery', 'p1', '{2}{U}', 3),
  ];
  const p2Gy = [
    gyCard('p2_divination', 'Divination', 'Sorcery', 'p2', '{2}{U}', 3),
    gyCard('p2_counterspell', 'Counterspell', 'Instant', 'p2', '{U}{U}', 2),
    gyCard('p2_giant_card', 'Hill Giant', 'Creature — Giant', 'p2', '{3}{R}', 4),
    gyCard('p2_vision', 'Ancestral Vision', 'Sorcery', 'p2', '', 0),
  ];
  g.state.players = [
    { id: 'p1', name: 'P1', life: 40, library: [], hand: [], graveyard: [], seat: 0 },
    { id: 'p2', name: 'P2', life: 40, library: [], hand: [], graveyard: [], seat: 1 },
  ];
  g.state.life = { p1: 40, p2: 40 };
  g.state.battlefield = [{
    id: 'halo', name: 'Halo Forager', type_line: 'Creature — Faerie Rogue', zone: 'battlefield',
    controller: 'p1', owner: 'p1', tapped: false, power: 3, toughness: 1,
    card: { id: 'halo', name: 'Halo Forager', type_line: 'Creature — Faerie Rogue', mana_cost: '{1}{U}{B}', power: '3', toughness: '1', oracle_text: HALO_TEXT },
  }];
  g.state.zones = {
    p1: { hand: [], handCount: 0, library: [], libraryCount: 0, graveyard: p1Gy, graveyardCount: p1Gy.length, exile: [], exileCount: 0 },
    p2: { hand: [], handCount: 0, library: [], libraryCount: 0, graveyard: p2Gy, graveyardCount: p2Gy.length, exile: [], exileCount: 0 },
  };
  g.state.manaPool = {
    p1: { white: 0, blue: 0, black: 0, red: 0, green: 0, colorless },
    p2: { white: 0, blue: 0, black: 0, red: 0, green: 0, colorless: 0 },
  };
  g.state.turnPlayer = 'p1';
  g.state.priority = 'p1';
  g.state.activePlayer = 'p1';
  g.state.phase = 'precombatMain';
  g.state.step = 'MAIN1';
  g.state.oracleAutomationGaps = [];
  g.state.stack = [{
    id: 'st_halo_etb',
    type: 'triggered_ability',
    controller: 'p1',
    source: 'halo',
    sourceId: 'halo',
    permanentId: 'halo',
    sourceName: 'Halo Forager',
    name: 'Halo Forager',
    triggerType: 'etb',
    effect: HALO_EFFECT,
    description: HALO_EFFECT,
    targets: [],
  }];
  return g;
}

function gyIds(g: any, playerId: string): string[] {
  return ((g.state.zones?.[playerId]?.graveyard || []) as any[]).map((card: any) => String(card?.id || ''));
}

/** Drive prompts: pay `pay` (option id), pick `pick` in the reflexive graveyard target prompt, decline the cast itself. */
async function drive(g: any, gameId: string, handlers: any, pay: string, pick: string | null) {
  const seen: string[] = [];
  let payOptions: string[] | null = null;
  let gyTargets: string[] | null = null;
  let freeCastStep: any = null;
  for (let guard = 0; guard < 10; guard += 1) {
    if ((g.state.stack || []).length > 0 && pendingSteps(gameId).length === 0) resolveTopOfStack(g);
    const step = pendingSteps(gameId)[0];
    if (!step) break;
    const type = String(step.type || '');
    seen.push(type);
    const ids = optionIds(step);
    let selections: string[];
    if ((step as any).castFromGraveyardCardId) {
      freeCastStep = step;
      break;
    } else if (type === 'graveyard_selection' || type === 'target_selection') {
      gyTargets = ids;
      selections = pick ? [pick] : [];
    } else if (ids.some((id) => /^pay_\d+$/.test(id))) {
      payOptions = ids;
      selections = [pay];
    } else if (ids.includes('yes')) {
      selections = [pay === 'decline' ? 'no' : 'yes'];
    } else {
      throw new Error(`unexpected prompt ${type} options=${JSON.stringify(ids)} seen=${JSON.stringify(seen)}`);
    }
    await handlers.submitResolutionResponse({ gameId, stepId: String(step.id), playerId: String(step.playerId || 'p1'), selections, cancelled: false });
  }
  return { seen, payOptions, gyTargets, freeCastStep };
}

describe.each([
  ['legacy', '0'],
  ['IR primary', '1'],
] as const)('Halo Forager: pay {X}, when you do cast target MV X instant/sorcery from a graveyard (live, %s)', (_mode, primary) => {
  beforeAll(async () => {
    await initDb();
    initializePriorityResolutionHandler(io);
  });
  beforeEach(() => {
    process.env.ORACLE_IR_SPELL_PRIMARY = primary;
    process.env.ORACLE_IR_TRIGGER_PRIMARY = primary;
  });

  it('pay X=3: target prompt offers only mana value 3 instants/sorceries from every graveyard; the chosen card is cast for free; 3 mana spent', async () => {
    const gameId = `test_halo_forager_x3_${primary}`;
    const g = await setupHalo(gameId, 3);
    const { socket, handlers } = createSocket('p1', gameId);
    registerResolutionHandlers(io, socket as any);
    resolveTopOfStack(g);
    const r = await drive(g, gameId, handlers, 'pay_3', 'p1_divination');
    const debug = `seen=${JSON.stringify(r)} gaps=${JSON.stringify(g.state.oracleAutomationGaps || [])}`;
    expect(r.payOptions, debug).toContain('pay_0');
    expect(r.payOptions, debug).toContain('pay_3');
    expect([...(r.gyTargets || [])].sort(), debug).toEqual(['p1_divination', 'p2_divination']);
    expect(Number(g.state.manaPool?.p1?.colorless ?? -1), debug).toBe(0);
    expect(r.freeCastStep, debug).toBeTruthy();
    expect(r.freeCastStep.castFromGraveyardCardId).toBe('p1_divination');
    expect(r.freeCastStep.castFromGraveyardWithoutPayingManaCost, debug).toBe(true);
    await handlers.submitResolutionResponse({ gameId, stepId: String(r.freeCastStep.id), playerId: 'p1', selections: ['cast'], cancelled: false });
    // Normal cast flow: a zero-cost payment step ("without paying its mana cost") the caster confirms.
    const paymentStep = pendingSteps(gameId).find((step: any) => step.type === 'mana_payment_choice' && step.spellPaymentRequired === true);
    expect(paymentStep, `pending=${JSON.stringify(pendingSteps(gameId))}`).toBeTruthy();
    expect(String(paymentStep.manaCost || '{0}')).toContain('0');
    await handlers.submitResolutionResponse({ gameId, stepId: String(paymentStep.id), playerId: 'p1', selections: { payment: [] }, cancelled: false });
    await new Promise((resolve) => setTimeout(resolve, 0));
    const stackCardIds = ((g.state.stack || []) as any[]).map((item: any) => String(item?.card?.id || item?.cardId || ''));
    expect(stackCardIds, `stack=${JSON.stringify(g.state.stack)}`).toContain('p1_divination');
    expect(gyIds(g, 'p1')).not.toContain('p1_divination');
    // "If that spell would be put into a graveyard, exile it instead."
    resolveTopOfStack(g);
    expect(((g.state.zones?.p1?.exile || []) as any[]).map((card: any) => String(card?.id || ''))).toContain('p1_divination');
    expect(gyIds(g, 'p1')).not.toContain('p1_divination');
    await resetGame(gameId);
  });

  it('pay X=3 choosing an opponent\'s graveyard card casts it for free; the owner keeps it and it is exiled (owner\'s exile) instead of going to a graveyard', async () => {
    const gameId = `test_halo_forager_opp_gy_${primary}`;
    const g = await setupHalo(gameId, 3);
    const { socket, handlers } = createSocket('p1', gameId);
    registerResolutionHandlers(io, socket as any);
    resolveTopOfStack(g);
    const r = await drive(g, gameId, handlers, 'pay_3', 'p2_divination');
    const debug = `seen=${JSON.stringify(r)} gaps=${JSON.stringify(g.state.oracleAutomationGaps || [])}`;
    expect(r.freeCastStep?.castFromGraveyardCardId, debug).toBe('p2_divination');
    expect(r.freeCastStep.castFromGraveyardWithoutPayingManaCost, debug).toBe(true);
    await handlers.submitResolutionResponse({ gameId, stepId: String(r.freeCastStep.id), playerId: 'p1', selections: ['cast'], cancelled: false });
    const paymentStep = pendingSteps(gameId).find((step: any) => step.type === 'mana_payment_choice' && step.spellPaymentRequired === true);
    expect(paymentStep, `pending=${JSON.stringify(pendingSteps(gameId))}`).toBeTruthy();
    await handlers.submitResolutionResponse({ gameId, stepId: String(paymentStep.id), playerId: 'p1', selections: { payment: [] }, cancelled: false });
    await new Promise((resolve) => setTimeout(resolve, 0));

    const spell = ((g.state.stack || []) as any[]).find((item: any) => String(item?.card?.id || '') === 'p2_divination');
    expect(spell, `stack=${JSON.stringify(g.state.stack)}`).toBeTruthy();
    expect(String(spell.controller)).toBe('p1');
    expect(String(spell.card?.owner || '')).toBe('p2');
    expect(gyIds(g, 'p2')).not.toContain('p2_divination');

    resolveTopOfStack(g);
    const exileIds = (playerId: string) => ((g.state.zones?.[playerId]?.exile || []) as any[]).map((card: any) => String(card?.id || ''));
    expect(exileIds('p2'), `zones=${JSON.stringify(g.state.zones)}`).toContain('p2_divination');
    expect(exileIds('p1')).not.toContain('p2_divination');
    expect(gyIds(g, 'p1')).not.toContain('p2_divination');
    expect(gyIds(g, 'p2')).not.toContain('p2_divination');
    await resetGame(gameId);
  });

  it('pay X=0 is allowed: only mana value 0 instants/sorceries are offered', async () => {
    const gameId = `test_halo_forager_x0_${primary}`;
    const g = await setupHalo(gameId, 0);
    const { socket, handlers } = createSocket('p1', gameId);
    registerResolutionHandlers(io, socket as any);
    resolveTopOfStack(g);
    const r = await drive(g, gameId, handlers, 'pay_0', 'p2_vision');
    const debug = `seen=${JSON.stringify(r)} gaps=${JSON.stringify(g.state.oracleAutomationGaps || [])}`;
    expect(r.gyTargets, debug).toEqual(['p2_vision']);
    expect(r.freeCastStep?.castFromGraveyardCardId, debug).toBe('p2_vision');
    await resetGame(gameId);
  });

  it('declining to pay: the reflexive ability never triggers (no graveyard target prompt, nothing spent)', async () => {
    const gameId = `test_halo_forager_decline_${primary}`;
    const g = await setupHalo(gameId, 3);
    const { socket, handlers } = createSocket('p1', gameId);
    registerResolutionHandlers(io, socket as any);
    resolveTopOfStack(g);
    const r = await drive(g, gameId, handlers, 'decline', null);
    const debug = `seen=${JSON.stringify(r)}`;
    expect(r.gyTargets, debug).toBeNull();
    expect(r.freeCastStep, debug).toBeNull();
    expect(Number(g.state.manaPool?.p1?.colorless ?? -1)).toBe(3);
    expect(gyIds(g, 'p2')).toContain('p2_divination');
    await resetGame(gameId);
  });

  it('pay X=5 with no mana value 5 instant/sorcery in any graveyard: the reflexive ability has no legal target and does nothing (CR 603.3d), no gap', async () => {
    const gameId = `test_halo_forager_x5_none_${primary}`;
    const g = await setupHalo(gameId, 5);
    const { socket, handlers } = createSocket('p1', gameId);
    registerResolutionHandlers(io, socket as any);
    resolveTopOfStack(g);
    const r = await drive(g, gameId, handlers, 'pay_5', null);
    if ((g.state.stack || []).length > 0 && pendingSteps(gameId).length === 0) resolveTopOfStack(g);
    const debug = `seen=${JSON.stringify(r)} stack=${JSON.stringify(g.state.stack)} pending=${JSON.stringify(pendingSteps(gameId))} gaps=${JSON.stringify(g.state.oracleAutomationGaps || [])}`;
    expect(r.payOptions, debug).toContain('pay_5');
    expect(r.gyTargets, debug).toBeNull();
    expect(r.freeCastStep, debug).toBeNull();
    expect(Number(g.state.manaPool?.p1?.colorless ?? -1), debug).toBe(0);
    expect(g.state.stack || [], debug).toEqual([]);
    expect(pendingSteps(gameId), debug).toEqual([]);
    expect(g.state.oracleAutomationGaps || [], debug).toEqual([]);
    expect(gyIds(g, 'p2'), debug).toContain('p2_divination');
    await resetGame(gameId);
  });
});
