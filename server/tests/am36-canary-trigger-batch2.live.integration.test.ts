import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { PlayerID } from '../../shared/src/index.js';
import { createGameIfNotExists, deleteGame, initDb } from '../src/db/index.js';
import { ensureLocalCardLookupIndexSync, lookupLocalCardByNameSync } from '../src/services/localCardLookup.js';
import { registerResolutionHandlers } from '../src/socket/resolution.js';
import { registerCombatHandlers } from '../src/socket/combat.js';
import { games } from '../src/socket/socket.js';
import { ensureGame } from '../src/socket/util.js';
import { resolveTopOfStack } from '../src/state/modules/stackResolveTopOfStackUtils.js';
import { extractTriggerEffectAfterPrefix } from '../../rules-engine/src/triggerEffectTextExtraction.js';
import { classifyCanaryItem } from '../scripts/oracle-ir-corpus-canary.js';
import { loadEffectIrParser } from '../scripts/trigger-coverage-audit.js';
import { parseTriggeredAbilitiesFromText } from '../../rules-engine/src/triggeredAbilitiesParsing.js';
import '../src/state/modules/priority.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';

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

describe.each([['legacy', '0'], ['IR primary', '1']] as const)('AM-36 canary trigger batch 2 (live, %s)', (_label, primary) => {
  let gameSeq = 0;
  let gameId = 'test_am36_canary_trigger_batch2';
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
      delete process.env.ORACLE_IR_SPELL_LEGACY;
      delete process.env.ORACLE_IR_TRIGGER_LEGACY;
    } else {
      delete process.env.ORACLE_IR_SPELL_PRIMARY;
      delete process.env.ORACLE_IR_TRIGGER_PRIMARY;
      process.env.ORACLE_IR_SPELL_LEGACY = '1';
      process.env.ORACLE_IR_TRIGGER_LEGACY = '1';
    }
  }

  beforeEach(async () => {
    setMode();
    gameSeq += 1;
    gameId = 'test_am36_canary_trigger_batch2_' + primary + '_' + gameSeq;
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
      registerCombatHandlers(io as never, entry.socket as never);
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

  function setGraveyard(game: any, pid: string, cards: any[]) {
    const player = game.state.players.find((p: any) => p.id === pid);
    player.graveyard = cards;
    if (game.state.zones?.[pid]) {
      game.state.zones[pid].graveyard = cards;
      game.state.zones[pid].graveyardCount = cards.length;
    }
  }

  async function drain(sockets: Record<string, { handlers: Record<string, Handler> }>, picks: string[], game?: any) {
    for (let guard = 0; guard < 12; guard += 1) {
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
      const wanted = picks.find((id) => optionIds.includes(id))
        || (optionIds.length === 0 ? picks.find((id) => /^(yes|no|accept|decline)$/i.test(id)) : undefined)
        || optionIds[0];
      if (!wanted) break;
      await sockets[playerId].handlers.submitResolutionResponse({ gameId, stepId: String(prompt.id), selections: [wanted], cancelled: false });
    }
  }

  function run(game: any, controller: PlayerID, sourceName: string, needle: string, item: Record<string, unknown>) {
    const effect = triggerEffect(sourceName, needle);
    game.state.stack = [...(game.state.stack || []), {
      id: 'trig_' + sourceName.replace(/\W+/g, '_'),
      type: 'triggered_ability',
      controller,
      sourceName,
      description: effect,
      effect,
      mandatory: true,
      ...item,
    }];
    game.resolveTopOfStack();
  }

  it("Chaos Dragon: opponents tied for the highest d20 result can't be attacked by it this combat", async () => {
    Math.random = () => 0.5;
    const { game, sockets } = boot({
      step: 'begin_combat',
      phase: 'combat',
      battlefield: [perm('dragon', 'Chaos Dragon', p1)],
    });
    run(game, p1, 'Chaos Dragon', 'each player rolls a d20', { sourceId: 'dragon' });
    await drain(sockets, [], game);
    const dragon = bf(game, 'dragon');
    expect(dragon?.cantAttackPlayers?.[p2]).toBeTruthy();
  });

  async function chaosThenAttack(sockets: any, game: any) {
    run(game, p1, 'Chaos Dragon', 'each player rolls a d20', { sourceId: 'dragon' });
    await drain(sockets, [], game);
    game.state.step = 'declareAttackers';
    await sockets.p1.handlers.declareAttackers({ gameId, attackers: [{ creatureId: 'dragon', targetPlayerId: p2 }] });
    return bf(game, 'dragon');
  }

  it("Chaos Dragon: the live declareAttackers socket refuses the attack against an opponent with the highest result", async () => {
    Math.random = () => 0.5;
    const { game, sockets } = boot({ step: 'begin_combat', phase: 'combat', battlefield: [perm('dragon', 'Chaos Dragon', p1)] });
    const dragon = await chaosThenAttack(sockets, game);
    expect(dragon?.cantAttackPlayers?.[p2]).toBeTruthy();
    expect(Boolean(dragon?.attacking)).toBe(false);
  });

  it('Chaos Dragon: the this-combat restriction no longer applies on a later turn', async () => {
    Math.random = () => 0.5;
    const { game, sockets } = boot({ step: 'begin_combat', phase: 'combat', battlefield: [perm('dragon', 'Chaos Dragon', p1)] });
    run(game, p1, 'Chaos Dragon', 'each player rolls a d20', { sourceId: 'dragon' });
    await drain(sockets, [], game);
    expect(bf(game, 'dragon')?.cantAttackPlayers?.[p2]).toBeTruthy();
    game.state.turnNumber = 5;
    game.state.step = 'declareAttackers';
    await sockets.p1.handlers.declareAttackers({ gameId, attackers: [{ creatureId: 'dragon', targetPlayerId: p2 }] });
    expect(Boolean(bf(game, 'dragon')?.attacking)).toBe(true);
  });

  it('Lost in the Woods: a Forest reveal removes the attacking creature from combat and goes to the bottom', async () => {
    const { game, sockets } = boot({
      step: 'declare_attackers',
      phase: 'combat',
      turnPlayer: p2,
      battlefield: [
        perm('woods', 'Lost in the Woods', p1),
        perm('attacker', 'Llanowar Elves', p2, { attacking: p1, attackingPlayerId: p1 }),
      ],
    });
    const forest = { id: 'forest1', name: 'Forest', type_line: 'Basic Land — Forest' };
    const other = { id: 'lib2', name: 'Divination', type_line: 'Sorcery' };
    setLibrary(game, p1, [forest, other]);
    run(game, p1, 'Lost in the Woods', 'reveal the top card', { sourceId: 'woods', effectData: { attackingCreatureId: 'attacker' } });
    await drain(sockets, [], game);
    const attacker = bf(game, 'attacker');
    expect(Boolean(attacker?.attacking)).toBe(false);
    const lib = zoneOf(game, p1, 'library');
    expect(String(lib[lib.length - 1]?.id)).toBe('forest1');
  });

  it('Desolation: each player who tapped a land for mana sacrifices a land, and a Plains sacrifice deals 2', async () => {
    const { game, sockets } = boot({
      step: 'end',
      phase: 'ending',
      battlefield: [
        perm('deso', 'Desolation', p1),
        perm('plains', 'Plains', p1, { tapped: true }),
        perm('swamp', 'Swamp', p2),
      ],
    });
    run(game, p1, 'Desolation', 'each player who tapped a land', { sourceId: 'deso' });
    await drain(sockets, ['plains'], game);
    expect(bf(game, 'plains')).toBeUndefined();
    expect(bf(game, 'swamp')).toBeTruthy();
    expect(Number(game.state.life[p1])).toBe(38);
    expect(Number(game.state.life[p2])).toBe(40);
  });

  it('Vesperlark: leaving the battlefield returns a power 1 or less creature card from your graveyard', async () => {
    const { game, sockets } = boot();
    const elf = liveCard('Llanowar Elves', 'elf-gy');
    setGraveyard(game, p1, [elf]);
    run(game, p1, 'Vesperlark', 'return target creature card', { sourceId: 'lark' });
    await drain(sockets, ['elf-gy'], game);
    expect((game.state.battlefield || []).some((p: any) => String(p.card?.name) === 'Llanowar Elves')).toBe(true);
  });

  it('Lightning Coils: with five charge counters, removes all of them and makes that many Elementals', async () => {
    const { game, sockets } = boot({
      step: 'upkeep',
      battlefield: [perm('coils', 'Lightning Coils', p1, { counters: { charge: 5 } })],
    });
    run(game, p1, 'Lightning Coils', 'remove all of them from it', { sourceId: 'coils' });
    await drain(sockets, [], game);
    expect(Number(bf(game, 'coils')?.counters?.charge || 0)).toBe(0);
    const elementals = (game.state.battlefield || []).filter((p: any) => /elemental/i.test(String(p.card?.name || '')) && p.id !== 'coils');
    expect(elementals.length).toBe(5);
  });

  it('Blade of Shared Souls: the equipped creature may become a copy of another target creature you control', async () => {
    const { game, sockets } = boot({
      battlefield: [
        perm('blade', 'Blade of Shared Souls', p1, { attachedTo: 'rebel' }),
        perm('rebel', 'Llanowar Elves', p1),
        perm('angel', 'Serra Angel', p1),
      ],
    });
    run(game, p1, 'Blade of Shared Souls', 'for as long as this Equipment', { sourceId: 'blade', targets: ['angel'] });
    await drain(sockets, ['yes', 'accept', 'angel'], game);
    expect(String(bf(game, 'rebel')?.card?.name)).toBe('Serra Angel');
  });

  it('Kang Prime: exiles until a nonland card, puts two time counters on that card and grants it suspend', async () => {
    const { game, sockets } = boot({
      battlefield: [perm('kang', 'Kang Prime', p1)],
    });
    setLibrary(game, p1, [
      { id: 'kl1', name: 'Forest', type_line: 'Basic Land — Forest' },
      { id: 'kl2', name: 'Plains', type_line: 'Basic Land — Plains' },
      { id: 'ks1', name: 'Divination', type_line: 'Sorcery' },
      { id: 'kl3', name: 'Island', type_line: 'Basic Land — Island' },
    ]);
    run(game, p1, 'Kang Prime', 'exile cards from the top', { sourceId: 'kang' });
    await drain(sockets, [], game);
    const exile = zoneOf(game, p1, 'exile');
    const spell = exile.find((c: any) => String(c.id) === 'ks1');
    expect(exile.map((c: any) => String(c.id)).sort()).toEqual(['kl1', 'kl2', 'ks1']);
    expect(Number(spell?.counters?.time || 0)).toBe(2);
  });

  it('Tide of War: a won flip sacrifices each blocking creature', async () => {
    Math.random = () => 0.01;
    const { game, sockets } = boot({
      step: 'declare_blockers',
      phase: 'combat',
      battlefield: [
        perm('tide', 'Tide of War', p1),
        perm('atk', 'Llanowar Elves', p1, { attacking: p2, blockedBy: ['blk'] }),
        perm('blk', 'Ornithopter', p2, { blocking: ['atk'] }),
      ],
    });
    run(game, p1, 'Tide of War', 'flip a coin', { sourceId: 'tide' });
    await drain(sockets, [], game);
    expect(bf(game, 'blk')).toBeUndefined();
    expect(bf(game, 'atk')).toBeTruthy();
  });

  it('The War Doctor: attacks and deals damage equal to its time counters', async () => {
    const { game, sockets } = boot({
      step: 'declare_attackers',
      phase: 'combat',
      battlefield: [perm('doctor', 'The War Doctor', p1, { counters: { time: 3 }, attacking: p2 })],
    });
    run(game, p1, 'The War Doctor', 'deals damage equal to the number of time counters', { source: 'doctor', sourceId: 'doctor', targets: [{ id: p2, kind: 'player' }], targetPlayerId: p2 });
    await drain(sockets, [p2], game);
    expect(Number(game.state.life[p2])).toBe(37);
  });

  it('Surtland Flinger: sacrificing another creature deals damage equal to its power', async () => {
    const { game, sockets } = boot({
      step: 'declare_attackers',
      phase: 'combat',
      battlefield: [
        perm('flinger', 'Surtland Flinger', p1, { attacking: p2 }),
        perm('bear', 'Llanowar Elves', p1),
      ],
    });
    run(game, p1, 'Surtland Flinger', 'you may sacrifice another creature', { sourceId: 'flinger' });
    await drain(sockets, ['yes', 'accept', 'bear', p2], game);
    expect(bf(game, 'bear')).toBeUndefined();
    expect(Number(game.state.life[p2])).toBe(39);
  });

  it('Bloodbond March: each player returns cards with the same name as the cast creature spell from their graveyard', async () => {
    const { game, sockets } = boot();
    setGraveyard(game, p1, [liveCard('Ornithopter', 'gb1')]);
    setGraveyard(game, p2, [liveCard('Ornithopter', 'gb2'), liveCard('Llanowar Elves', 'rb2')]);
    const bears = liveCard('Ornithopter', 'gb-spell');
    game.state.stack = [{ id: 'bears-stack', type: 'spell', controller: p1, owner: p1, card: bears, targets: [] }];
    run(game, p1, 'Bloodbond March', 'each player returns all cards', {
      sourceId: 'march',
      triggeringSpell: { id: 'gb-spell', name: 'Ornithopter', type_line: bears.type_line },
      triggeringStackItemId: 'bears-stack',
      targetSpellId: 'bears-stack',
    });
    await drain(sockets, [], game);
    const bearsOnBattlefield = (game.state.battlefield || []).filter((p: any) => String(p.card?.name) === 'Ornithopter');
    expect(bearsOnBattlefield.filter((p: any) => String(p.id).startsWith('perm-gb')).length).toBe(2);
    expect(zoneOf(game, p1, 'graveyard').length).toBe(0);
    expect(zoneOf(game, p2, 'graveyard').map((c: any) => String(c.id))).toEqual(['rb2']);
  });
});

describe('AM-36 commander canary classification for trigger batch 2', () => {
  beforeAll(async () => {
    ensureLocalCardLookupIndexSync();
    await loadEffectIrParser();
  });

  for (const name of ['Chaos Dragon', 'Lost in the Woods', 'Desolation', 'Vesperlark', 'Lightning Coils', 'Blade of Shared Souls', 'Kang Prime', 'Tide of War', 'The War Doctor', 'Surtland Flinger', 'Bloodbond March']) {
    it(name + ': every trigger effect is covered by the canary', () => {
      const card: any = lookupLocalCardByNameSync(name);
      const text = liveOracle(name);
      const effects = parseTriggeredAbilitiesFromText(text, name).map((tr: any) => String(tr.effect || '').trim()).filter(Boolean);
      expect(effects.length).toBeGreaterThan(0);
      for (const effect of effects) {
        const item: any = classifyCanaryItem(name, 'trigger_effect', effect, card?.type_line);
        expect([effect, item.hole]).toEqual([effect, 'covered']);
      }
    });
  }
});
