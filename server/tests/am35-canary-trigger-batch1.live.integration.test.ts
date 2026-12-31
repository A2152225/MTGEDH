import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { PlayerID } from '../../shared/src/index.js';
import { createGameIfNotExists, deleteGame, getEvents, initDb } from '../src/db/index.js';
import { ensureLocalCardLookupIndexSync, lookupLocalCardByNameSync } from '../src/services/localCardLookup.js';
import { registerResolutionHandlers } from '../src/socket/resolution.js';
import { games } from '../src/socket/socket.js';
import { ensureGame } from '../src/socket/util.js';
import { executeTriggerEffect } from '../src/state/modules/stackExecuteTriggerEffectUtils.js';
import { queueSelfETBTriggersForPermanent } from '../src/state/modules/triggerEtbEntryEffects.js';
import { destroyPermanent } from '../src/state/modules/counters_tokens.js';
import { resolveTopOfStack } from '../src/state/modules/stackResolveTopOfStackUtils.js';
import { extractTriggerEffectAfterPrefix } from '../../rules-engine/src/triggerEffectTextExtraction.js';
import '../src/state/modules/priority.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';
import { isResolutionTimeOptionalChoice } from '../src/socket/resolution-handlers/resolutionTimeOptionalChoice.js';

type Handler = (payload: Record<string, unknown>) => unknown;

function createIo() {
  return { to: () => ({ emit: () => undefined }), emit: () => undefined, sockets: { sockets: new Map() } };
}

function createSocket(playerId: string, gameId: string) {
  const handlers: Record<string, Handler> = {};
  const socket = {
    data: { spectator: false, playerId, gameId },
    rooms: new Set<string>([gameId]),
    on: (ev: string, fn: Handler) => { handlers[ev] = fn; },
    emit: () => undefined,
  };
  return { socket, handlers };
}

function liveOracle(name: string): string {
  const card = lookupLocalCardByNameSync(name) as any;
  const text = String(card?.oracle_text || '').trim();
  if (text) return text;
  const joined = (card?.card_faces || []).map((f: any) => String(f?.oracle_text || '').trim()).filter(Boolean).join('\n');
  if (!joined) throw new Error('Missing live oracle text for ' + name);
  return joined;
}

function triggerEffect(name: string, needle: string): string {
  const text = liveOracle(name);
  const index = text.toLowerCase().indexOf(needle.toLowerCase());
  if (index < 0) throw new Error('Missing "' + needle + '" in ' + name);
  return extractTriggerEffectAfterPrefix(text, index);
}

function liveCard(name: string, id: string) {
  const card = lookupLocalCardByNameSync(name) as any;
  if (!card) throw new Error('Missing local card ' + name);
  return { ...card, id, oracle_text: liveOracle(name) };
}

function perm(id: string, name: string, controller: string, extra: Record<string, unknown> = {}) {
  const card = liveCard(name, id + '-card');
  return {
    id,
    controller,
    owner: controller,
    card,
    ...(card.power !== undefined ? { power: Number(card.power) || 0 } : {}),
    ...(card.toughness !== undefined ? { toughness: Number(card.toughness) || 0 } : {}),
    ...extra,
  };
}

function pending(gameId: string) {
  return (ResolutionQueueManager.getQueue(gameId).steps as any[]).filter((step) => step.status !== 'completed');
}

function bf(game: any, id: string) {
  return (game.state.battlefield || []).find((p: any) => String(p.id) === id);
}

function zoneOf(game: any, pid: string, zone: string): any[] {
  const a = game.state.zones?.[pid]?.[zone];
  const b = game.state.players.find((p: any) => p.id === pid)?.[zone];
  return Array.isArray(a) && a.length >= (Array.isArray(b) ? b.length : 0) ? a : (Array.isArray(b) ? b : []);
}

function energyOf(game: any, pid: string): number {
  const player = game.state.players.find((p: any) => p.id === pid) || {};
  return Number(player.energy ?? player.energyCounters ?? game.state.energy?.[pid] ?? game.state.players?.[pid]?.energy ?? 0) || 0;
}

function lifeOf(game: any, pid: string): number {
  return Number(game.state.life?.[pid] ?? game.state.players.find((p: any) => p.id === pid)?.life ?? 0);
}

describe.each([['legacy', '0'], ['IR primary', '1']] as const)('AM-35 canary trigger batch 1 (live, %s)', (_label, primary) => {
  let gameSeq = 0;
  let gameId = 'test_am35_canary_trigger_batch1';
  const p1 = 'p1' as PlayerID;
  const p2 = 'p2' as PlayerID;
  const previousSpellPrimary = process.env.ORACLE_IR_SPELL_PRIMARY;
  const previousTriggerPrimary = process.env.ORACLE_IR_TRIGGER_PRIMARY;
  const previousRandom = Math.random;

  beforeAll(async () => {
    await initDb();
    ensureLocalCardLookupIndexSync();
  });

  function setMode() {
    if (primary === '1') {
      process.env.ORACLE_IR_SPELL_PRIMARY = '1';
      process.env.ORACLE_IR_TRIGGER_PRIMARY = '1';
    } else {
      delete process.env.ORACLE_IR_SPELL_PRIMARY;
      delete process.env.ORACLE_IR_TRIGGER_PRIMARY;
      process.env.ORACLE_IR_SPELL_LEGACY = '1';
      process.env.ORACLE_IR_TRIGGER_LEGACY = '1';
    }
    if (primary === '1') {
      delete process.env.ORACLE_IR_SPELL_LEGACY;
      delete process.env.ORACLE_IR_TRIGGER_LEGACY;
    }
  }

  beforeEach(async () => {
    setMode();
    gameSeq += 1;
    gameId = 'test_am35_canary_trigger_batch1_' + primary + '_' + gameSeq;
    ResolutionQueueManager.removeQueue(gameId);
    games.delete(gameId as any);
    try { await deleteGame(gameId); } catch { /* test-only cleanup */ }
  });

  afterEach(async () => {
    Math.random = previousRandom;
    delete process.env.ORACLE_IR_SPELL_LEGACY;
    delete process.env.ORACLE_IR_TRIGGER_LEGACY;
    if (previousSpellPrimary === undefined) delete process.env.ORACLE_IR_SPELL_PRIMARY;
    else process.env.ORACLE_IR_SPELL_PRIMARY = previousSpellPrimary;
    if (previousTriggerPrimary === undefined) delete process.env.ORACLE_IR_TRIGGER_PRIMARY;
    else process.env.ORACLE_IR_TRIGGER_PRIMARY = previousTriggerPrimary;
    ResolutionQueueManager.removeQueue(gameId);
    games.delete(gameId as any);
    try { await deleteGame(gameId); } catch { /* test-only cleanup */ }
  });

  function boot(overrides: Record<string, unknown> = {}) {
    createGameIfNotExists(gameId, 'commander', 40, undefined, p1);
    const game = ensureGame(gameId) as any;
    if (!game) throw new Error('ensureGame returned undefined');
    games.set(gameId as any, game);
    const players = [
      { id: p1, name: 'P1', spectator: false, life: 40, hand: [], library: [], graveyard: [], exile: [] },
      { id: p2, name: 'P2', spectator: false, life: 40, hand: [], library: [], graveyard: [], exile: [] },
    ];
    Object.assign(game.state as any, {
      players,
      life: { [p1]: 40, [p2]: 40 },
      turnPlayer: p1,
      priority: p1,
      turnNumber: 3,
      battlefield: [],
      stack: [],
      zones: {
        [p1]: { hand: [], handCount: 0, library: [], libraryCount: 0, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
        [p2]: { hand: [], handCount: 0, library: [], libraryCount: 0, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
      },
      ...structuredClone(overrides),
    });
    (game as any).libraries = new Map([
      [p1, (game.state.players[0] as any).library || []],
      [p2, (game.state.players[1] as any).library || []],
    ]);
    const io = createIo();
    const sockets = { p1: createSocket(p1, gameId), p2: createSocket(p2, gameId) };
    for (const entry of Object.values(sockets)) {
      registerResolutionHandlers(io as never, entry.socket as never);
    }
    (game as any).ctx = { ...(game as any).ctx, io, gameId, state: game.state };
    return { game, sockets };
  }

  function setLibrary(game: any, pid: string, cards: any[]) {
    const player = game.state.players.find((p: any) => p.id === pid);
    player.library = cards;
    if (game.state.zones?.[pid]) {
      game.state.zones[pid].library = cards;
      game.state.zones[pid].libraryCount = cards.length;
    }
    (game as any).libraries?.set(pid, cards);
  }

  function setZone(game: any, pid: string, zone: string, cards: any[]) {
    const player = game.state.players.find((p: any) => p.id === pid);
    player[zone] = cards;
    if (game.state.zones?.[pid]) {
      game.state.zones[pid][zone] = cards;
      game.state.zones[pid][zone + 'Count'] = cards.length;
    }
  }

  async function drain(sockets: Record<string, { handlers: Record<string, Handler> }>, picks: string[], game?: any) {
    for (let guard = 0; guard < 14; guard += 1) {
      const prompt = pending(gameId)[0];
      if (!prompt) {
        if (game && Array.isArray(game.state?.stack) && game.state.stack.length > 0) {
          resolveTopOfStack(game);
          continue;
        }
        break;
      }
      const playerId = String(prompt.playerId) === p2 ? p2 : p1;
      const optionIds = ((prompt.availableCards || prompt.validTargets || prompt.options || prompt.modes || prompt.targets || []) as any[])
        .map((entry) => String(entry?.id || entry?.permanentId || entry?.label || entry))
        .filter(Boolean);
      console.log('DRAINPROMPT', JSON.stringify([prompt.type, prompt.playerId, prompt.description, optionIds, prompt.minTargets, prompt.maxTargets]));
      const wanted = picks.find((id) => optionIds.includes(id))
        || (optionIds.length === 0 ? picks.find((id) => /^(yes|no|accept|decline)$/i.test(id)) : undefined)
        || optionIds[0];
      if (!wanted) break;
      await sockets[playerId].handlers.submitResolutionResponse({ gameId, stepId: String(prompt.id), selections: [wanted], cancelled: false });
    }
  }

  async function drainDecline(sockets: Record<string, { handlers: Record<string, Handler> }>, game?: any) {
    for (let guard = 0; guard < 14; guard += 1) {
      const prompt = pending(gameId)[0];
      if (!prompt) {
        if (game && Array.isArray(game.state?.stack) && game.state.stack.length > 0) { resolveTopOfStack(game); continue; }
        break;
      }
      const playerId = String(prompt.playerId) === p2 ? p2 : p1;
      const options = ((prompt.options || prompt.availableCards || prompt.validTargets || prompt.targets || []) as any[]);
      const decline = options.find((o) => /\b(no|decline|don't|dont|skip)\b/i.test(String(o?.id || '') + ' ' + String(o?.label || '')));
      const wanted = decline ? String(decline.id) : 'no';
      console.log('DECLINEPROMPT', JSON.stringify([prompt.type, prompt.description, options.map((o) => [o?.id, o?.label]), Object.keys(prompt), prompt.minTargets, prompt.maxTargets, prompt.oracleIrChoiceStepJson, String(prompt.oracleIrResumeStepsJson).slice(0, 600)]));
      await sockets[playerId].handlers.submitResolutionResponse({ gameId, stepId: String(prompt.id), selections: decline ? [wanted] : [], cancelled: !isResolutionTimeOptionalChoice(prompt) });
      console.log('AFTERDECLINE', JSON.stringify([game.state.battlefield.map((p: any) => p.id), pending(gameId).length, lifeOf(game, p2), zoneOf(game, p2, 'graveyard').map((c: any) => c.name), zoneOf(game, p2, 'exile').map((c: any) => c.name)]));
    }
  }

  function dieAndResolve(game: any, id: string) {
    destroyPermanent(game, id, true);
  }

  function run(game: any, controller: PlayerID, sourceName: string, needle: string, item: Record<string, unknown>) {
    executeTriggerEffect(game, controller, sourceName, triggerEffect(sourceName, needle), {
      id: 'trig_' + sourceName.replace(/\W+/g, '_'),
      source: sourceName,
      ...item,
    });
  }

  it("Umaro, Raging Yeti: the at-random choice keeps all three modes (third mode deals 5 to an opponent)", async () => {
    Math.random = () => 0.99;
    const { game, sockets } = boot({ battlefield: [perm('umaro', 'Umaro, Raging Yeti', p1)] });
    run(game, p1, 'Umaro, Raging Yeti', 'choose one at random', { sourceId: 'umaro' });
    await drain(sockets, [p2], game);
    expect(lifeOf(game, p2)).toBe(35);
  });

  it("Vaan, Street Thief: dealing combat damage exiles the top card of that player's library", async () => {
    const { game, sockets } = boot({ battlefield: [perm('vaan', 'Vaan, Street Thief', p1)] });
    setLibrary(game, p2, [{ id: 'p2top', name: 'Divination', type_line: 'Sorcery' }, { id: 'p2next', name: 'Forest', type_line: 'Basic Land — Forest' }]);
    run(game, p1, 'Vaan, Street Thief', 'exile the top card', { sourceId: 'vaan', damagedPlayerId: p2, targetPlayerId: p2, targets: [p2] });
    await drain(sockets, ['no', 'decline'], game);
    expect(zoneOf(game, p2, 'exile').map((c: any) => String(c.id))).toContain('p2top');
  });

  it('Omega, Heartless Evolution: with no nonbasic lands, X = 0 puts no stun counters (no-op, not a skip)', async () => {
    const { game, sockets } = boot({
      battlefield: [perm('omega', 'Omega, Heartless Evolution', p1), perm('opp', 'Llanowar Elves', p2)],
    });
    run(game, p1, 'Omega, Heartless Evolution', 'for each opponent', { sourceId: 'omega', targets: ['opp'] });
    await drain(sockets, ['opp'], game);
    expect(Number(bf(game, 'opp')?.counters?.stun || 0)).toBe(0);
    expect(lifeOf(game, p1)).toBe(40);
  });

  it("Fandaniel, Telophoroi Ascian: an opponent who doesn't sacrifice loses 2 life per instant/sorcery in your graveyard", async () => {
    const { game, sockets } = boot({
      battlefield: [perm('fan', 'Fandaniel, Telophoroi Ascian', p1), perm('opp', 'Llanowar Elves', p2)],
    });
    setZone(game, p1, 'graveyard', [
      { id: 'gy1', name: 'Divination', type_line: 'Sorcery' },
      { id: 'gy2', name: 'Shock', type_line: 'Instant' },
    ]);
    run(game, p1, 'Fandaniel, Telophoroi Ascian', 'each opponent may sacrifice', { sourceId: 'fan' });
    await drainDecline(sockets, game);
    console.log('FANEV', JSON.stringify(getEvents(gameId).map((e: any) => [e.type, JSON.stringify(e.payload || {}).slice(0, 160)])).slice(0, 3000), 'FANQ', JSON.stringify((ResolutionQueueManager.getQueue(gameId).steps as any[]).map((s) => [s.type, s.status])));
    console.log('FANEV', JSON.stringify(getEvents(gameId).map((e: any) => e.type + ':' + JSON.stringify(e.payload||{}).slice(0,120))));
    console.log('FAN', JSON.stringify([game.state.battlefield.map((p: any) => p.id), lifeOf(game, p2), pending(gameId).map((s: any) => [s.type, s.description, s.playerId])]));
    expect(bf(game, 'opp')).toBeTruthy();
    expect(lifeOf(game, p2)).toBe(36);
  });

  it('Auratouched Mage: searches for an Aura and puts it onto the battlefield attached to itself', async () => {
    const { game, sockets } = boot({ battlefield: [perm('mage', 'Auratouched Mage', p1)] });
    setLibrary(game, p1, [liveCard('Rancor', 'aura1'), { id: 'lib2', name: 'Forest', type_line: 'Basic Land — Forest' }]);
    queueSelfETBTriggersForPermanent(game, bf(game, 'mage'), p1);
    console.log('AURA', JSON.stringify([zoneOf(game, p1, 'hand'), zoneOf(game, p1, 'library').map((c: any) => c.id), game.state.battlefield, pending(gameId).map((s: any) => [s.type, s.description])]));
    await drain(sockets, ['aura1'], game);
    console.log('AURAEV', JSON.stringify(getEvents(gameId).map((e: any) => [e.type, JSON.stringify(e.payload || {}).slice(0, 200)])).slice(0, 3000));
    console.log('AURALOG', JSON.stringify([game.state.log, game.log, game.state.gameLog].map((x) => Array.isArray(x) ? x.slice(-12) : x)).slice(0, 2500));
    console.log('AURALIB', JSON.stringify([game.state.players[0].library?.map((c: any) => [c.id, c.name, c.type_line]), (game as any).libraries?.get(p1)?.map((c: any) => c.id), game.state.zones?.p1?.library?.map((c: any) => c.id), Object.keys(game.state.players[0])]));
    console.log('AURAQ', JSON.stringify((ResolutionQueueManager.getQueue(gameId).steps as any[]).map((s) => [s.type, s.status, s.description])), 'STACK', JSON.stringify((game.state.stack||[]).map((s: any) => [s.type, s.sourceName, s.description])));
    const aura = (game.state.battlefield || []).find((p: any) => String(p.card?.name) === 'Rancor');
    expect(aura).toBeTruthy();
    expect(String(aura?.attachedTo || '')).toBe('mage');
  });

  it("Gonti's Machinations: losing life for the first time each turn gives you one energy", async () => {
    const { game, sockets } = boot({ battlefield: [perm('gonti', "Gonti's Machinations", p1)] });
    run(game, p1, "Gonti's Machinations", 'you get {E}', { sourceId: 'gonti' });
    await drain(sockets, [], game);
    expect(energyOf(game, p1)).toBe(1);
  });

  it('Omarthis, Ghostfire Initiate: dying manifests a number of cards equal to the counters it had', async () => {
    const { game, sockets } = boot({ battlefield: [perm('omarthis', 'Omarthis, Ghostfire Initiate', p1, { counters: { '+1/+1': 2 } })] });
    setLibrary(game, p1, [
      { id: 'm1', name: 'Divination', type_line: 'Sorcery' },
      { id: 'm2', name: 'Shock', type_line: 'Instant' },
      { id: 'm3', name: 'Forest', type_line: 'Basic Land — Forest' },
    ]);
    dieAndResolve(game, 'omarthis');
    await drain(sockets, [], game);
    const faceDown = (game.state.battlefield || []).filter((p: any) => p.faceDown === true || p.isFaceDown === true || p.manifested === true);
    console.log('OMAR', JSON.stringify(game.state.battlefield), JSON.stringify(zoneOf(game, p1, 'library').map((c: any) => c.id)), JSON.stringify(pending(gameId).map((s: any) => [s.type, s.description])));
    expect(faceDown.length).toBe(2);
  });

  it('Yidaro, Wandering Monster: cycled four times this game, it is put onto the battlefield instead', async () => {
    const { game, sockets } = boot({ battlefield: [] });
    setZone(game, p1, 'graveyard', [liveCard('Yidaro, Wandering Monster', 'yid-gy')]);
    (game.state as any).cyclesByCardName = { [p1]: { 'yidaro, wandering monster': 4 } };
    run(game, p1, 'Yidaro, Wandering Monster', 'shuffle it into your library', { sourceId: 'yidaro' });
    await drain(sockets, [], game);
    expect((game.state.battlefield || []).some((p: any) => String(p.card?.name) === 'Yidaro, Wandering Monster')).toBe(true);
  });

  it('Bogardan Phoenix: dying with a death counter on it exiles it', async () => {
    const { game, sockets } = boot({ battlefield: [perm('phoenix', 'Bogardan Phoenix', p1, { counters: { death: 1 } })] });
    dieAndResolve(game, 'phoenix');
    await drain(sockets, [], game);
    console.log('BOG', JSON.stringify([zoneOf(game, p1, 'exile'), zoneOf(game, p1, 'graveyard'), game.state.battlefield.map((p: any) => p.card?.name), pending(gameId).map((s: any) => [s.type, s.description])]));
    expect(zoneOf(game, p1, 'exile').some((c: any) => String(c.name || c.card?.name) === 'Bogardan Phoenix')).toBe(true);
  });

  it("Lich's Mastery: losing 2 life exiles two objects you control or own", async () => {
    const { game, sockets } = boot({
      battlefield: [perm('lich', "Lich's Mastery", p1), perm('bear1', 'Llanowar Elves', p1), { id: 'bear2', controller: p1, owner: p1, power: 2, toughness: 2, card: { id: 'bear2-card', name: 'Grizzly Bears', type_line: 'Creature — Bear', power: '2', toughness: '2' } }],
    });
    run(game, p1, "Lich's Mastery", 'for each 1 life you lost', { sourceId: 'lich', referenceAmount: 2, effectData: { lifeLost: 2 } });
    await drain(sockets, ['bear1', 'bear2', 'lich'], game);
    expect(zoneOf(game, p1, 'exile').length).toBe(2);
  });

  it("Bolg of the North: the reflexive trigger deals damage equal to the sacrificed creature's power", async () => {
    const { game, sockets } = boot({
      battlefield: [perm('bolg', 'Bolg of the North', p1), perm('victim', 'Serra Angel', p2)],
    });
    run(game, p1, 'Bolg of the North', "Bolg deals damage equal to", {
      sourceId: 'bolg',
      targets: ['victim'],
      lastSacrificedPermanents: [{ id: 'sac', controller: p1, name: 'Runeclaw Bear', type_line: 'Creature — Bear', power: 2, toughness: 2 }],
    });
    await drain(sockets, ['victim'], game);
    console.log('BOLG', JSON.stringify([bf(game, 'victim'), pending(gameId).map((s: any) => [s.type, s.description]), (game.state.stack||[]).map((s: any) => s.description || s.effect)]));
    expect(Number(bf(game, 'victim')?.damageMarked ?? bf(game, 'victim')?.counters?.damage ?? 0)).toBe(2);
  });
});
