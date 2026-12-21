import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { PlayerID } from '../../shared/src/index.js';
import { createGameIfNotExists, deleteGame, initDb } from '../src/db/index.js';
import { ensureLocalCardLookupIndexSync, lookupLocalCardByNameSync } from '../src/services/localCardLookup.js';
import { registerCombatHandlers } from '../src/socket/combat.js';
import { executeDeclareAttackers } from '../src/socket/combat-handlers/combatDeclareAttackersExecute.js';
import { games } from '../src/socket/socket.js';
import { ensureGame } from '../src/socket/util.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';

// AM-38: server-side planeswalker / combat-control attacker caps through the live socket handlers.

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

function perm(id: string, name: string, controller: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    controller,
    owner: controller,
    tapped: false,
    summoningSickness: false,
    counters: {},
    card: liveCard(name, id + '-card'),
    ...extra,
  };
}

function bear(id: string, controller: string) {
  return perm(id, 'Llanowar Elves', controller);
}

function planeswalker(id: string, name: string, controller: string) {
  const p: any = perm(id, name, controller);
  p.loyalty = Number(p.card.loyalty) || 4;
  p.counters = { loyalty: p.loyalty };
  return p;
}

describe.each([['legacy', '0'], ['IR primary', '1']] as const)('AM-38 planeswalker attacker caps (live, %s)', (_label, primary) => {
  let gameSeq = 0;
  let gameId = 'test_am38_pw_caps';
  const p1 = 'p1' as PlayerID;
  const p2 = 'p2' as PlayerID;
  const previousSpellPrimary = process.env.ORACLE_IR_SPELL_PRIMARY;
  const previousTriggerPrimary = process.env.ORACLE_IR_TRIGGER_PRIMARY;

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
    gameId = 'test_am38_pw_caps_' + primary + '_' + gameSeq;
    ResolutionQueueManager.removeQueue(gameId);
    games.delete(gameId as any);
    try { await deleteGame(gameId); } catch { /* test-only cleanup */ }
  });

  afterEach(async () => {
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

  function boot(battlefield: any[], combatControl?: Record<string, unknown>) {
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
      activePlayer: p1,
      priority: p1,
      phase: 'combat',
      step: 'declareAttackers',
      turn: 3,
      turnNumber: 3,
      battlefield,
      stack: [],
      zones: {
        [p1]: { hand: [], handCount: 0, library: [], libraryCount: 0, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
        [p2]: { hand: [], handCount: 0, library: [], libraryCount: 0, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
      },
    });
    if (combatControl) {
      (game.state as any).combat = { phase: 'declareAttackers', attackers: [], blockers: [], combatControl };
    }
    const emitted: Record<string, Emitted[]> = { p1: [], p2: [] };
    const io = createIo();
    const sockets = { p1: createSocket(p1, gameId, emitted.p1), p2: createSocket(p2, gameId, emitted.p2) };
    for (const entry of Object.values(sockets)) registerCombatHandlers(io as never, entry.socket as never);
    (game as any).ctx = { ...(game as any).ctx, io, gameId, state: game.state };
    return { game, sockets, emitted, io };
  }

  const bf = (game: any, id: string) => (game.state.battlefield || []).find((p: any) => String(p.id) === id);
  const errors = (emitted: Emitted[]) => emitted.filter((e) => e.event === 'error').map((e) => e.payload);
  const errorCodes = (emitted: Emitted[]) => errors(emitted).map((e) => String(e?.code || ''));
  const isAttacking = (game: any, id: string) => Boolean(bf(game, id)?.attacking);

  async function declare(sockets: any, attackers: any[]) {
    await sockets.p1.handlers.declareAttackers({ gameId, attackers });
  }

  function eternalWandererBoard() {
    return [
      planeswalker('ew_1', 'The Eternal Wanderer', p2),
      bear('bear_1', p1),
      bear('bear_2', p1),
    ];
  }

  describe('Gap A: The Eternal Wanderer per-planeswalker cap with either target field', () => {
    it('rejects two attackers targeting The Eternal Wanderer via targetPlayerId', async () => {
      const { game, sockets, emitted } = boot(eternalWandererBoard());
      await declare(sockets, [
        { creatureId: 'bear_1', targetPlayerId: 'ew_1' },
        { creatureId: 'bear_2', targetPlayerId: 'ew_1' },
      ]);
      expect(errorCodes(emitted.p1)).toContain('TOO_MANY_ATTACKERS');
      expect(isAttacking(game, 'bear_1')).toBe(false);
      expect(isAttacking(game, 'bear_2')).toBe(false);
    });

    it('rejects two attackers targeting The Eternal Wanderer via targetPermanentId', async () => {
      const { game, sockets, emitted } = boot(eternalWandererBoard());
      await declare(sockets, [
        { creatureId: 'bear_1', targetPermanentId: 'ew_1', targetPlayerId: p2 },
        { creatureId: 'bear_2', targetPermanentId: 'ew_1', targetPlayerId: p2 },
      ]);
      expect(errorCodes(emitted.p1)).toContain('TOO_MANY_ATTACKERS');
      expect(isAttacking(game, 'bear_1')).toBe(false);
    });

    it('rejects a mixed targetPlayerId / targetPermanentId pair on The Eternal Wanderer', async () => {
      const { game, sockets, emitted } = boot(eternalWandererBoard());
      await declare(sockets, [
        { creatureId: 'bear_1', targetPlayerId: 'ew_1' },
        { creatureId: 'bear_2', targetPermanentId: 'ew_1' },
      ]);
      expect(errorCodes(emitted.p1)).toContain('TOO_MANY_ATTACKERS');
      expect(isAttacking(game, 'bear_2')).toBe(false);
    });

    it('allows one attacker on The Eternal Wanderer plus one on its controller', async () => {
      const { game, sockets, emitted } = boot(eternalWandererBoard());
      await declare(sockets, [
        { creatureId: 'bear_1', targetPlayerId: 'ew_1' },
        { creatureId: 'bear_2', targetPlayerId: p2 },
      ]);
      expect(errorCodes(emitted.p1)).not.toContain('TOO_MANY_ATTACKERS');
      expect(isAttacking(game, 'bear_1')).toBe(true);
      expect(isAttacking(game, 'bear_2')).toBe(true);
    });

    it('executeDeclareAttackers (AI / paid path) rejects two attackers on The Eternal Wanderer via targetPlayerId', async () => {
      const { game, io } = boot(eternalWandererBoard());
      await expect(executeDeclareAttackers(io as any, gameId, p1, [
        { creatureId: 'bear_1', targetPlayerId: 'ew_1' },
        { creatureId: 'bear_2', targetPlayerId: 'ew_1' },
      ])).rejects.toMatchObject({ code: 'TOO_MANY_ATTACKERS' });
      expect(isAttacking(game, 'bear_1')).toBe(false);
    });
  });

  describe('Gap A: "attack you" caps ignore attackers on that player\'s planeswalkers', () => {
    for (const [label, source] of [
      ['Crawlspace', () => perm('crawl_1', 'Crawlspace', p2)],
      ['tapped Mirri, Weatherlight Duelist', () => perm('mirri_1', 'Mirri, Weatherlight Duelist', p2, { tapped: true })],
    ] as const) {
      const cap = label === 'Crawlspace' ? 2 : 1;

      it(label + ': attackers on the player plus their planeswalker are not combined against the player cap', async () => {
        const { game, sockets, emitted } = boot([
          source(),
          planeswalker('pw_1', 'Jace Beleren', p2),
          bear('bear_1', p1),
          bear('bear_2', p1),
          bear('bear_3', p1),
        ]);
        const attackers: any[] = [{ creatureId: 'bear_1', targetPlayerId: 'pw_1' }];
        for (let i = 0; i < cap; i += 1) attackers.push({ creatureId: 'bear_' + (i + 2), targetPlayerId: p2 });
        await declare(sockets, attackers);
        expect(errorCodes(emitted.p1)).not.toContain('TOO_MANY_ATTACKERS');
        expect(isAttacking(game, 'bear_1')).toBe(true);
        expect(isAttacking(game, 'bear_2')).toBe(true);
      });

      it(label + ': a planeswalker attacker sent as targetPermanentId + defending targetPlayerId is not counted against the player cap', async () => {
        const { game, sockets, emitted } = boot([
          source(),
          planeswalker('pw_1', 'Jace Beleren', p2),
          bear('bear_1', p1),
          bear('bear_2', p1),
          bear('bear_3', p1),
        ]);
        const attackers: any[] = [{ creatureId: 'bear_1', targetPermanentId: 'pw_1', targetPlayerId: p2 }];
        for (let i = 0; i < cap; i += 1) attackers.push({ creatureId: 'bear_' + (i + 2), targetPlayerId: p2 });
        await declare(sockets, attackers);
        expect(errorCodes(emitted.p1)).not.toContain('TOO_MANY_ATTACKERS');
        expect(isAttacking(game, 'bear_1')).toBe(true);
        expect(isAttacking(game, 'bear_2')).toBe(true);
      });

      it(label + ': more than the cap directly on the player is rejected', async () => {
        const { game, sockets, emitted } = boot([
          source(),
          planeswalker('pw_1', 'Jace Beleren', p2),
          bear('bear_1', p1),
          bear('bear_2', p1),
          bear('bear_3', p1),
        ]);
        const attackers: any[] = [];
        for (let i = 0; i <= cap; i += 1) attackers.push({ creatureId: 'bear_' + (i + 1), targetPlayerId: p2 });
        await declare(sockets, attackers);
        expect(errorCodes(emitted.p1)).toContain('TOO_MANY_ATTACKERS');
        expect(isAttacking(game, 'bear_1')).toBe(false);
      });
    }
  });

  describe('Gap B: granted planeswalker attacker caps', () => {
    function grantedBoard(grantName = 'Tomik, Orzhov Lawmage') {
      return [
        perm('grant_1', grantName, p2),
        planeswalker('pw_1', 'Jace Beleren', p2),
        planeswalker('pw_2', 'Liliana of the Veil', p2),
        bear('bear_1', p1),
        bear('bear_2', p1),
      ];
    }

    for (const field of ['targetPlayerId', 'targetPermanentId'] as const) {
      it('rejects two attackers on a planeswalker protected by the granted cap via ' + field, async () => {
        const { game, sockets, emitted } = boot(grantedBoard());
        const t = field === 'targetPlayerId' ? { targetPlayerId: 'pw_1' } : { targetPermanentId: 'pw_1', targetPlayerId: p2 };
        await declare(sockets, [
          { creatureId: 'bear_1', ...t },
          { creatureId: 'bear_2', ...t },
        ]);
        expect(errorCodes(emitted.p1)).toContain('TOO_MANY_ATTACKERS');
        expect(isAttacking(game, 'bear_1')).toBe(false);
      });
    }

    it('allows one attacker on the protected planeswalker plus one on another planeswalker', async () => {
      const { game, sockets, emitted } = boot(grantedBoard());
      await declare(sockets, [
        { creatureId: 'bear_1', targetPlayerId: 'pw_1' },
        { creatureId: 'bear_2', targetPlayerId: 'pw_2' },
      ]);
      expect(errorCodes(emitted.p1)).not.toContain('TOO_MANY_ATTACKERS');
      expect(isAttacking(game, 'bear_1')).toBe(true);
      expect(isAttacking(game, 'bear_2')).toBe(true);
    });

    it('allows one attacker on the protected planeswalker plus one on its controller', async () => {
      const { game, sockets, emitted } = boot(grantedBoard());
      await declare(sockets, [
        { creatureId: 'bear_1', targetPlayerId: 'pw_1' },
        { creatureId: 'bear_2', targetPlayerId: p2 },
      ]);
      expect(errorCodes(emitted.p1)).not.toContain('TOO_MANY_ATTACKERS');
      expect(isAttacking(game, 'bear_1')).toBe(true);
      expect(isAttacking(game, 'bear_2')).toBe(true);
    });

    it('generic phrasing "No more than one creature can attack each planeswalker you control each combat" is enforced', async () => {
      const grant: any = perm('grant_1', 'Tomik, Orzhov Lawmage', p2);
      grant.card = { ...grant.card, name: 'Planeswalker Bulwark', oracle_text: 'No more than one creature can attack each planeswalker you control each combat.' };
      const { game, sockets, emitted } = boot([
        grant,
        planeswalker('pw_1', 'Jace Beleren', p2),
        bear('bear_1', p1),
        bear('bear_2', p1),
      ]);
      await declare(sockets, [
        { creatureId: 'bear_1', targetPlayerId: 'pw_1' },
        { creatureId: 'bear_2', targetPlayerId: 'pw_1' },
      ]);
      expect(errorCodes(emitted.p1)).toContain('TOO_MANY_ATTACKERS');
      expect(isAttacking(game, 'bear_1')).toBe(false);
    });

    it('the granted cap does not protect planeswalkers controlled by other players', async () => {
      const { game, sockets, emitted } = boot([
        perm('grant_1', 'Tomik, Orzhov Lawmage', p1),
        planeswalker('pw_1', 'Jace Beleren', p2),
        bear('bear_1', p1),
        bear('bear_2', p1),
      ]);
      await declare(sockets, [
        { creatureId: 'bear_1', targetPlayerId: 'pw_1' },
        { creatureId: 'bear_2', targetPlayerId: 'pw_1' },
      ]);
      expect(errorCodes(emitted.p1)).not.toContain('TOO_MANY_ATTACKERS');
      expect(isAttacking(game, 'bear_1')).toBe(true);
    });
  });

  describe('Gap C: combat-control (Master Warcraft) declarations respect attacker caps', () => {
    const control = { controllerId: 'p2', sourceId: 'mw_1', sourceName: 'Master Warcraft', controlsAttackers: true, controlsBlockers: true };

    async function declareControlled(sockets: any, attackers: any[]) {
      await sockets.p2.handlers.declareControlledAttackers({ gameId, attackers });
    }

    it('rejects two attackers under a global cap (Silent Arbiter)', async () => {
      const { game, sockets, emitted } = boot([
        perm('arb_1', 'Silent Arbiter', p2),
        bear('bear_1', p1),
        bear('bear_2', p1),
      ], control);
      await declareControlled(sockets, [
        { creatureId: 'bear_1', targetPlayerId: p2 },
        { creatureId: 'bear_2', targetPlayerId: p2 },
      ]);
      expect(errorCodes(emitted.p2)).toContain('TOO_MANY_ATTACKERS');
      expect(isAttacking(game, 'bear_1')).toBe(false);
      expect(bf(game, 'bear_1')?.tapped).toBe(false);
    });

    it('rejects three attackers against a Crawlspace defender', async () => {
      const { game, sockets, emitted } = boot([
        perm('crawl_1', 'Crawlspace', p2),
        bear('bear_1', p1),
        bear('bear_2', p1),
        bear('bear_3', p1),
      ], control);
      await declareControlled(sockets, [
        { creatureId: 'bear_1', targetPlayerId: p2 },
        { creatureId: 'bear_2', targetPlayerId: p2 },
        { creatureId: 'bear_3', targetPlayerId: p2 },
      ]);
      expect(errorCodes(emitted.p2)).toContain('TOO_MANY_ATTACKERS');
      expect(isAttacking(game, 'bear_1')).toBe(false);
    });

    it('rejects two attackers on The Eternal Wanderer', async () => {
      const { game, sockets, emitted } = boot(eternalWandererBoard(), control);
      await declareControlled(sockets, [
        { creatureId: 'bear_1', targetPlayerId: 'ew_1' },
        { creatureId: 'bear_2', targetPlayerId: 'ew_1' },
      ]);
      expect(errorCodes(emitted.p2)).toContain('TOO_MANY_ATTACKERS');
      expect(isAttacking(game, 'bear_1')).toBe(false);
    });

    it('accepts a legal single controlled attacker', async () => {
      const { game, sockets, emitted } = boot([
        perm('arb_1', 'Silent Arbiter', p2),
        bear('bear_1', p1),
        bear('bear_2', p1),
      ], control);
      await declareControlled(sockets, [{ creatureId: 'bear_1', targetPlayerId: p2 }]);
      expect(errors(emitted.p2)).toEqual([]);
      expect(bf(game, 'bear_1')?.attacking).toBe(p2);
    });

    it('rejects a controlled attacker that can\'t attack that player (cantAttackPlayers)', async () => {
      const banned: any = bear('bear_1', p1);
      banned.cantAttackPlayers = { [p2]: { until: 'next_turn' } };
      const { game, sockets, emitted } = boot([banned, bear('bear_2', p1)], control);
      await declareControlled(sockets, [{ creatureId: 'bear_1', targetPlayerId: p2 }]);
      expect(errors(emitted.p2).length).toBeGreaterThan(0);
      expect(isAttacking(game, 'bear_1')).toBe(false);
    });
  });
});
