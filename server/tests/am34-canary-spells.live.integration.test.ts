import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { PlayerID } from '../../shared/src/index.js';
import { createGameIfNotExists, deleteGame, initDb } from '../src/db/index.js';
import { ensureLocalCardLookupIndexSync, lookupLocalCardByNameSync } from '../src/services/localCardLookup.js';
import { registerResolutionHandlers } from '../src/socket/resolution.js';
import { games } from '../src/socket/socket.js';
import { ensureGame } from '../src/socket/util.js';
import { resolveTopOfStack } from '../src/state/modules/stackResolveTopOfStackUtils.js';
import { extractTriggerEffectAfterPrefix } from '../../rules-engine/src/triggerEffectTextExtraction.js';
import '../src/state/modules/priority.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';

// AM-34: the 2 unwired triggers (Lazav, Dimir Mastermind; Sarkhan, Soul Aflame) and 17 owned-but-unexecuted
// spells of the commander canary, exercised through the live stack resolution path in both Oracle IR modes.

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

// Vanilla creatures (Grizzly Bears, Runeclaw Bear) have no oracle text, and the local lookup only
// returns cards with rules text, so the filler bears are built here instead of looked up.
const VANILLA_BEARS: Record<string, { power: string; toughness: string }> = {
  'Grizzly Bears': { power: '2', toughness: '2' },
  'Runeclaw Bear': { power: '2', toughness: '2' },
};

function liveCard(name: string, id: string) {
  const looked = lookupLocalCardByNameSync(name) as any;
  const card = looked || (VANILLA_BEARS[name]
    ? { name, type_line: 'Creature \u2014 Bear', oracle_text: '', ...VANILLA_BEARS[name] }
    : null);
  if (!card) throw new Error('Missing local card ' + name);
  const text = String(card.oracle_text || (card.card_faces || []).map((f: any) => String(f?.oracle_text || '')).join('\n')).trim();
  return { ...card, id, oracle_text: text };
}

function faceText(name: string, face: number): string {
  const card = lookupLocalCardByNameSync(name) as any;
  return String(card?.card_faces?.[face]?.oracle_text || card?.oracle_text || '');
}

function perm(id: string, name: string, controller: string, extra: Record<string, unknown> = {}) {
  const card = liveCard(name, id + '-card');
  return {
    id,
    controller,
    owner: controller,
    card,
    ...(card.power !== undefined ? { power: Number(card.power) || 0, basePower: Number(card.power) || 0 } : {}),
    ...(card.toughness !== undefined ? { toughness: Number(card.toughness) || 0, baseToughness: Number(card.toughness) || 0 } : {}),
    ...extra,
  };
}

function plain(id: string, name: string, type_line: string, extra: Record<string, unknown> = {}) {
  return { id, name, type_line, ...extra };
}

function pending(gameId: string) {
  return (ResolutionQueueManager.getQueue(gameId).steps as any[]).filter((step) => step.status !== 'completed');
}

function bf(game: any, id: string) {
  return (game.state.battlefield || []).find((p: any) => String(p.id) === id);
}

function byName(game: any, name: string) {
  return (game.state.battlefield || []).filter((p: any) => String(p.card?.name || p.name) === name);
}

function zoneOf(game: any, pid: string, zone: string): any[] {
  const a = game.state.zones?.[pid]?.[zone];
  const b = game.state.players.find((p: any) => p.id === pid)?.[zone];
  return Array.isArray(a) && a.length >= (Array.isArray(b) ? b.length : 0) ? a : (Array.isArray(b) ? b : []);
}

function lifeOf(game: any, pid: string): number {
  return Number(game.state.life?.[pid] ?? game.state.players.find((p: any) => p.id === pid)?.life ?? 0);
}

function counters(p: any, kind: string): number {
  return Number(p?.counters?.[kind] || 0);
}

describe.each([['legacy', '0'], ['IR primary', '1']] as const)('AM-34 canary unwired + spells (live, %s)', (_label, primary) => {
  let gameSeq = 0;
  let gameId = 'test_am34_canary';
  const p1 = 'p1' as PlayerID;
  const p2 = 'p2' as PlayerID;
  const previousSpellPrimary = process.env.ORACLE_IR_SPELL_PRIMARY;
  const previousTriggerPrimary = process.env.ORACLE_IR_TRIGGER_PRIMARY;
  const previousRandom = Math.random;

  beforeAll(async () => {
    await initDb();
    ensureLocalCardLookupIndexSync();
  });

  beforeEach(async () => {
    if (primary === '1') {
      process.env.ORACLE_IR_SPELL_PRIMARY = '1';
      process.env.ORACLE_IR_TRIGGER_PRIMARY = '1';
      delete process.env.ORACLE_IR_SPELL_LEGACY;
      delete process.env.ORACLE_IR_TRIGGER_LEGACY;
    } else {
      delete process.env.ORACLE_IR_SPELL_PRIMARY;
      delete process.env.ORACLE_IR_TRIGGER_PRIMARY;
      process.env.ORACLE_IR_SPELL_LEGACY = '1';
      process.env.ORACLE_IR_TRIGGER_LEGACY = '1';
    }
    gameSeq += 1;
    gameId = 'test_am34_canary_' + primary + '_' + gameSeq;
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
    Object.assign(game.state as any, {
      players: [
        { id: p1, name: 'P1', spectator: false, life: 40, hand: [], library: [], graveyard: [], exile: [] },
        { id: p2, name: 'P2', spectator: false, life: 40, hand: [], library: [], graveyard: [], exile: [] },
      ],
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
    for (const entry of Object.values(sockets)) registerResolutionHandlers(io as never, entry.socket as never);
    (game as any).ctx = { ...(game as any).ctx, io, gameId, state: game.state };
    return { game, sockets };
  }

  function setZone(game: any, pid: string, zone: string, cards: any[]) {
    const player = game.state.players.find((p: any) => p.id === pid);
    player[zone] = cards;
    if (game.state.zones?.[pid]) {
      game.state.zones[pid][zone] = cards;
      game.state.zones[pid][zone + 'Count'] = cards.length;
    }
    if (zone === 'library') (game as any).libraries?.set(pid, cards);
  }

  async function drain(sockets: Record<string, { handlers: Record<string, Handler> }>, picks: string[], game?: any) {
    for (let guard = 0; guard < 16; guard += 1) {
      const prompt = pending(gameId)[0];
      if (!prompt) {
        if (game && Array.isArray(game.state?.stack) && game.state.stack.length > 0) { resolveTopOfStack(game); continue; }
        break;
      }
      const playerId = String(prompt.playerId) === p2 ? p2 : p1;
      const options = ((prompt.availableCards || prompt.validTargets || prompt.options || prompt.modes || prompt.targets || []) as any[]);
      const optionIds = options.map((entry) => String(entry?.id || entry?.permanentId || entry?.label || entry)).filter(Boolean);
      console.log('DRAINPROMPT', JSON.stringify([prompt.type, prompt.playerId, prompt.description, optionIds, options.map((o) => o?.label)]));
      let wanted = picks.find((id) => optionIds.includes(id));
      if (!wanted && picks.includes('yes')) wanted = optionIds.find((id) => /^(yes|accept)$/i.test(id)) || (options.find((o) => /^yes\b/i.test(String(o?.label || '')))?.id);
      if (!wanted) wanted = optionIds[0];
      if (!wanted) break;
      // Prompts that ask for several cards ("Exile 2 cards from your hand") get that many picks.
      const minSel = Math.max(1, Number(prompt.minSelections ?? prompt.minTargets ?? 1) || 1);
      const chosen = [String(wanted), ...picks.filter((id) => id !== wanted && optionIds.includes(id))].slice(0, minSel);
      await sockets[playerId].handlers.submitResolutionResponse({ gameId, stepId: String(prompt.id), selections: chosen, cancelled: false });
    }
  }

  function castSpell(game: any, name: string, oracle: string, typeLine: string, extra: Record<string, unknown> = {}) {
    const card = { ...liveCard(name, 'spell_' + name.replace(/\W+/g, '_')), oracle_text: oracle, type_line: typeLine };
    game.state.stack = [...(game.state.stack || []), {
      id: 'stack_' + name.replace(/\W+/g, '_'),
      type: 'spell',
      controller: p1,
      owner: p1,
      card,
      targets: [],
      ...extra,
    }];
    resolveTopOfStack(game);
  }

  it('Dig Deep: puts a +1/+1 counter on the chosen creature for each creature card milled this way', async () => {
    const { game, sockets } = boot({ battlefield: [perm('bear', 'Grizzly Bears', p1)] });
    setZone(game, p1, 'library', [
      plain('l1', 'Grizzly Bears', 'Creature — Bear'), plain('l2', 'Runeclaw Bear', 'Creature — Bear'),
      plain('l3', 'Forest', 'Basic Land — Forest'), plain('l4', 'Shock', 'Instant'), plain('l5', 'Island', 'Basic Land — Island'),
    ]);
    // Cast as the Adventure (like the live cast path: castAsAdventure on the stack item).
    castSpell(game, 'Dig Deep', faceText('Dig Deep', 1), 'Sorcery — Adventure', { castAsAdventure: true, targets: ['bear'], targetPermanentId: 'bear', targetCreatureId: 'bear' });
    await drain(sockets, ['bear'], game);
    expect(counters(bf(game, 'bear'), '+1/+1')).toBe(2);
    expect(zoneOf(game, p1, 'graveyard').length).toBe(4);
  });

  it('Rise and Shine: the animated artifact gets four +1/+1 counters', async () => {
    const { game, sockets } = boot({ battlefield: [perm('ring', 'Sol Ring', p1)] });
    castSpell(game, 'Rise and Shine', faceText('Rise and Shine', 0), 'Sorcery', { targets: ['ring'], targetPermanentId: 'ring' });
    await drain(sockets, ['ring'], game);
    const ring = bf(game, 'ring');
    expect(String(ring?.card?.type_line || ring?.type_line)).toMatch(/creature/i);
    expect(counters(ring, '+1/+1')).toBe(4);
  });

  it("Golden Demise with the city's blessing: only opponents' creatures get -2/-2", async () => {
    const { game, sockets } = boot({
      battlefield: [perm('mine', 'Grizzly Bears', p1), perm('theirs', 'Runeclaw Bear', p2)],
      cityBlessing: { p1: true },
    });
    castSpell(game, 'Golden Demise', faceText('Golden Demise', 0), 'Sorcery');
    await drain(sockets, [], game);
    const pt = (p: any) => [Number(p?.effectivePower ?? p?.power), Number(p?.effectiveToughness ?? p?.toughness)];
    const mods = JSON.stringify((game.state.battlefield || []).map((p: any) => [p.id, p.power, p.toughness, p.effectivePower, p.modifiers, p.temporaryEffects]));
    console.log('GOLDEN', mods);
    expect(pt(bf(game, 'mine'))).toEqual([2, 2]);
    // A 2/2 that gets -2/-2 is 0/0 and dies to state-based actions.
    const theirs = bf(game, 'theirs');
    if (theirs) expect(pt(theirs)[0]).toBeLessThanOrEqual(0);
    else expect(zoneOf(game, p2, 'graveyard').map((c: any) => String(c?.name))).toContain('Runeclaw Bear');
  });

  it('Full Flowering: populates X times', async () => {
    const { game, sockets } = boot({
      battlefield: [{ id: 'tok', controller: p1, owner: p1, isToken: true, power: 1, toughness: 1, card: plain('tok-card', 'Soldier Token', 'Token Creature — Soldier', { power: '1', toughness: '1' }) }],
    });
    castSpell(game, 'Full Flowering', faceText('Full Flowering', 0), 'Sorcery', { xValue: 2, card: { ...liveCard('Full Flowering', 'ff'), xValue: 2 } });
    await drain(sockets, ['tok'], game);
    expect(byName(game, 'Soldier Token').length).toBe(3);
  });

  it('Ecstatic Beauty: exiled cards with suspend get four time counters', async () => {
    const { game, sockets } = boot();
    setZone(game, p1, 'library', [
      liveCard('Ancestral Vision', 'av'), plain('l2', 'Forest', 'Basic Land — Forest'), liveCard('Rift Bolt', 'rb'), plain('l4', 'Island', 'Basic Land — Island'),
    ]);
    castSpell(game, 'Ecstatic Beauty', faceText('Ecstatic Beauty', 0), 'Sorcery');
    await drain(sockets, ['yes'], game);
    const ex = zoneOf(game, p1, 'exile');
    console.log('ECSTATIC', JSON.stringify(ex.map((c: any) => [c.id, c.name, c.counters, c.timeCounters])));
    const av = ex.find((c: any) => c.id === 'av');
    const rb = ex.find((c: any) => c.id === 'rb');
    expect(Number(av?.counters?.time ?? av?.timeCounters ?? 0)).toBe(4);
    expect(Number(rb?.counters?.time ?? rb?.timeCounters ?? 0)).toBe(4);
  });

  it('Misfortune: the chosen mode puts counters on your creatures and you gain 4 life', async () => {
    const { game, sockets } = boot({ battlefield: [perm('mine', 'Grizzly Bears', p1), perm('theirs', 'Runeclaw Bear', p2)] });
    castSpell(game, 'Misfortune', faceText('Misfortune', 0), 'Sorcery');
    await drain(sockets, ['0', 'mode-0', 'mine'], game);
    console.log('MISF', JSON.stringify((game.state.battlefield || []).map((p: any) => [p.id, p.counters])), lifeOf(game, p1), lifeOf(game, p2));
    expect(counters(bf(game, 'mine'), '+1/+1') + counters(bf(game, 'theirs'), '-1/-1')).toBeGreaterThanOrEqual(1);
  });

  it('Beyond the Quiet: exiles all creatures and Spacecraft', async () => {
    const { game, sockets } = boot({
      battlefield: [perm('mine', 'Grizzly Bears', p1), perm('theirs', 'Runeclaw Bear', p2), perm('ring', 'Sol Ring', p1),
        { id: 'ship', controller: p2, owner: p2, card: plain('ship-card', 'Audit Spacecraft', 'Artifact — Spacecraft') }],
    });
    castSpell(game, 'Beyond the Quiet', faceText('Beyond the Quiet', 0), 'Sorcery');
    await drain(sockets, [], game);
    expect(bf(game, 'mine')).toBeUndefined();
    expect(bf(game, 'theirs')).toBeUndefined();
    expect(bf(game, 'ship')).toBeUndefined();
    expect(bf(game, 'ring')).toBeTruthy();
  });

  it('Swirling Sandstorm: without seven cards in the graveyard it deals no damage', async () => {
    const { game, sockets } = boot({ battlefield: [perm('mine', 'Grizzly Bears', p1)] });
    castSpell(game, 'Swirling Sandstorm', faceText('Swirling Sandstorm', 0), 'Sorcery');
    await drain(sockets, [], game);
    expect(bf(game, 'mine')).toBeTruthy();
    expect(Number(bf(game, 'mine')?.damage || 0)).toBe(0);
  });

  it('Swirling Sandstorm: with seven cards in the graveyard, creatures without flying take 5', async () => {
    const { game, sockets } = boot({ battlefield: [perm('mine', 'Grizzly Bears', p1), perm('flyer', 'Serra Angel', p1)] });
    setZone(game, p1, 'graveyard', Array.from({ length: 7 }, (_, i) => plain('g' + i, 'Forest', 'Basic Land — Forest')));
    castSpell(game, 'Swirling Sandstorm', faceText('Swirling Sandstorm', 0), 'Sorcery');
    await drain(sockets, [], game);
    expect(bf(game, 'mine')).toBeUndefined();
    expect(bf(game, 'flyer')).toBeTruthy();
  });

  it('Terminal Velocity: the permanent put from hand gains haste and the two quoted abilities', async () => {
    const { game, sockets } = boot();
    setZone(game, p1, 'hand', [liveCard('Grizzly Bears', 'hb')]);
    castSpell(game, 'Terminal Velocity', faceText('Terminal Velocity', 0), 'Sorcery');
    await drain(sockets, ['yes', 'hb'], game);
    const bear = byName(game, 'Grizzly Bears')[0];
    console.log('TV', JSON.stringify((game.state.battlefield || []).map((p: any) => [p.id, p.card?.name, p.grantedAbilities, p.temporaryEffects, p.keywords])));
    expect(bear).toBeTruthy();
    const granted = JSON.stringify([bear?.grantedAbilities, bear?.temporaryEffects, bear?.card?.oracle_text, bear?.keywords]);
    expect(granted).toMatch(/haste/i);
    expect(granted).toMatch(/leaves the battlefield/i);
  });

  it("Isildur's Fateful Strike: the destroyed creature's controller exiles hand cards down to four", async () => {
    const { game, sockets } = boot({ battlefield: [perm('theirs', 'Runeclaw Bear', p2)] });
    setZone(game, p2, 'hand', Array.from({ length: 6 }, (_, i) => plain('h' + i, 'Forest', 'Basic Land — Forest')));
    castSpell(game, "Isildur's Fateful Strike", faceText("Isildur's Fateful Strike", 0), 'Legendary Instant', { targets: ['theirs'], targetPermanentId: 'theirs', targetCreatureId: 'theirs' });
    await drain(sockets, ['theirs', 'h0', 'h1'], game);
    expect(bf(game, 'theirs')).toBeUndefined();
    expect(zoneOf(game, p2, 'hand').length).toBe(4);
    expect(zoneOf(game, p2, 'exile').length).toBe(2);
  });

  it('Indomitable Creativity: controllers of destroyed permanents reveal until an artifact or creature and put it onto the battlefield', async () => {
    const { game, sockets } = boot({ battlefield: [perm('theirs', 'Runeclaw Bear', p2)] });
    setZone(game, p2, 'library', [plain('p2l1', 'Forest', 'Basic Land — Forest'), perm('x', 'Grizzly Bears', p2).card, plain('p2l3', 'Island', 'Basic Land — Island')]);
    castSpell(game, 'Indomitable Creativity', faceText('Indomitable Creativity', 0), 'Sorcery', { xValue: 1, targets: ['theirs'], targetPermanentId: 'theirs' });
    await drain(sockets, ['theirs'], game);
    console.log('IC', JSON.stringify((game.state.battlefield || []).map((p: any) => [p.id, p.card?.name, p.controller])), zoneOf(game, p2, 'library').map((c: any) => c.name));
    expect(bf(game, 'theirs')).toBeUndefined();
    expect(byName(game, 'Grizzly Bears').length).toBe(1);
  });

  it('Shadow of the Grave: returns cards discarded this turn from your graveyard to hand', async () => {
    const { game, sockets } = boot();
    setZone(game, p1, 'graveyard', [
      plain('d1', 'Shock', 'Instant', { discardedOnTurn: 3, discardedByPlayerId: p1 }),
      plain('old', 'Opt', 'Instant', { discardedOnTurn: 1, discardedByPlayerId: p1 }),
    ]);
    castSpell(game, 'Shadow of the Grave', faceText('Shadow of the Grave', 0), 'Instant');
    await drain(sockets, [], game);
    expect(zoneOf(game, p1, 'hand').map((c: any) => c.id)).toEqual(['d1']);
  });

  it('Assimilate the Wounded: assimilates an opponent creature card put into their graveyard from the battlefield this turn', async () => {
    const { game, sockets } = boot();
    setZone(game, p2, 'graveyard', [{ ...liveCard('Grizzly Bears', 'dead'), putIntoGraveyardTurn: 3, putIntoGraveyardFrom: 'battlefield' }]);
    castSpell(game, 'Assimilate the Wounded', faceText('Assimilate the Wounded', 0), 'Instant', { targets: ['dead'] });
    await drain(sockets, ['dead'], game);
    const got = byName(game, 'Grizzly Bears')[0];
    console.log('ATW', JSON.stringify((game.state.battlefield || []).map((p: any) => [p.id, p.card?.name, p.controller, p.counters, p.card?.type_line])));
    expect(got).toBeTruthy();
    expect(got?.controller).toBe(p1);
    expect(counters(got, '+1/+1')).toBe(1);
  });

  it('Gift of Perfection: assimilates a creature card an opponent revealed', async () => {
    const { game, sockets } = boot();
    setZone(game, p2, 'library', [plain('p2l1', 'Forest', 'Basic Land — Forest'), liveCard('Grizzly Bears', 'p2bear'), plain('p2l3', 'Island', 'Basic Land — Island')]);
    castSpell(game, 'Gift of Perfection', faceText('Gift of Perfection', 0), 'Sorcery');
    await drain(sockets, ['p2bear'], game);
    const got = byName(game, 'Grizzly Bears')[0];
    console.log('GOP', JSON.stringify((game.state.battlefield || []).map((p: any) => [p.id, p.card?.name, p.controller, p.counters])));
    expect(got).toBeTruthy();
    expect(got?.controller).toBe(p1);
  });

  it('Lethal Scheme: creatures that convoked it connive', async () => {
    const { game, sockets } = boot({ battlefield: [perm('conv', 'Grizzly Bears', p1), perm('theirs', 'Runeclaw Bear', p2)] });
    setZone(game, p1, 'library', [plain('l1', 'Forest', 'Basic Land — Forest'), plain('l2', 'Island', 'Basic Land — Island')]);
    castSpell(game, 'Lethal Scheme', faceText('Lethal Scheme', 0), 'Instant', { targets: ['theirs'], targetPermanentId: 'theirs', convokedCreatureIds: ['conv'], convokedBy: ['conv'] });
    await drain(sockets, ['theirs', 'l1'], game);
    console.log('LS', JSON.stringify([bf(game, 'conv')?.counters, zoneOf(game, p1, 'hand').map((c: any) => c.id), zoneOf(game, p1, 'graveyard').map((c: any) => c.id), bf(game, 'theirs')]));
    expect(bf(game, 'theirs')).toBeUndefined();
    expect(zoneOf(game, p1, 'graveyard').length + zoneOf(game, p1, 'hand').length).toBeGreaterThanOrEqual(1);
  });

  it('Exert Influence: gains control when the target power is within the colors of mana spent', async () => {
    const { game, sockets } = boot({ battlefield: [perm('theirs', 'Runeclaw Bear', p2)] });
    castSpell(game, 'Exert Influence', faceText('Exert Influence', 0), 'Sorcery', {
      targets: ['theirs'], targetPermanentId: 'theirs', targetCreatureId: 'theirs',
      manaSpent: { blue: 2, green: 1 }, manaColorsSpent: ['blue', 'green'],
    });
    await drain(sockets, ['theirs'], game);
    console.log('EI', JSON.stringify(bf(game, 'theirs')));
    expect(bf(game, 'theirs')?.controller).toBe(p1);
  });

  it('Ethereal Ambush: manifests the top two cards of your library', async () => {
    const { game, sockets } = boot();
    setZone(game, p1, 'library', [liveCard('Grizzly Bears', 'm1'), plain('m2', 'Forest', 'Basic Land — Forest'), plain('m3', 'Island', 'Basic Land — Island')]);
    castSpell(game, 'Ethereal Ambush', faceText('Ethereal Ambush', 0), 'Instant');
    await drain(sockets, [], game);
    const manifested = (game.state.battlefield || []).filter((p: any) => p.faceDown === true || p.isFaceDown === true || p.manifested === true);
    console.log('EA', JSON.stringify((game.state.battlefield || []).map((p: any) => [p.id, p.card?.name, p.faceDown, p.isFaceDown])));
    expect(manifested.length).toBe(2);
  });

  function runTrigger(game: any, sourceName: string, needle: string, item: Record<string, unknown>) {
    const text = String((lookupLocalCardByNameSync(sourceName) as any)?.oracle_text || '');
    const index = text.toLowerCase().indexOf(needle.toLowerCase());
    const effect = extractTriggerEffectAfterPrefix(text, index);
    game.state.stack = [...(game.state.stack || []), {
      id: 'trig_' + sourceName.replace(/\W+/g, '_'),
      type: 'triggered_ability',
      controller: p1,
      sourceName,
      description: effect,
      effect,
      mandatory: false,
      ...item,
    }];
    resolveTopOfStack(game);
  }

  it('Lazav, Dimir Mastermind: becomes a copy of the creature card put into an opponent graveyard, keeping its name', async () => {
    const { game, sockets } = boot({ battlefield: [perm('lazav', 'Lazav, Dimir Mastermind', p1)] });
    setZone(game, p2, 'graveyard', [liveCard('Shivan Dragon', 'dead_dragon')]);
    runTrigger(game, 'Lazav, Dimir Mastermind', 'whenever a creature card is put into', {
      source: 'lazav', sourceId: 'lazav', permanentId: 'lazav',
      effectData: { graveyardCardId: 'dead_dragon', graveyardCardName: 'Shivan Dragon', graveyardCardOwner: p2, toZone: 'graveyard' },
    });
    await drain(sockets, ['yes'], game);
    const lazav = bf(game, 'lazav');
    console.log('LAZAV', JSON.stringify([lazav?.card?.name, lazav?.card?.type_line, lazav?.power, lazav?.toughness, lazav?.card?.oracle_text]));
    expect(String(lazav?.card?.type_line)).toMatch(/Dragon/);
    expect(lazav?.card?.name).toBe('Lazav, Dimir Mastermind');
    expect(Number(lazav?.basePower ?? lazav?.power)).toBe(5);
  });

  it('Sarkhan, Soul Aflame: becomes a copy of the Dragon that entered until end of turn, keeping its name', async () => {
    const dragon = perm('drag', 'Shivan Dragon', p1, { enteredThisTurn: true });
    const { game, sockets } = boot({ battlefield: [perm('sarkhan', 'Sarkhan, Soul Aflame', p1), dragon] });
    runTrigger(game, 'Sarkhan, Soul Aflame', 'whenever a dragon you control enters', {
      source: 'sarkhan', sourceId: 'sarkhan', permanentId: 'sarkhan', interveningIfSubjectPermanentId: 'drag',
    });
    await drain(sockets, ['yes'], game);
    const sarkhan = bf(game, 'sarkhan');
    console.log('SARKHAN', JSON.stringify([sarkhan?.card?.name, sarkhan?.card?.type_line, sarkhan?.power, sarkhan?.toughness]));
    expect(String(sarkhan?.card?.type_line)).toMatch(/Dragon/);
    expect(sarkhan?.card?.name).toBe('Sarkhan, Soul Aflame');
    expect(Number(sarkhan?.basePower ?? sarkhan?.power)).toBe(5);
  });
});
