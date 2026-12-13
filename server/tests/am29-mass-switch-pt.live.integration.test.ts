import { beforeAll, describe, expect, it } from 'vitest';
import { initDb, createGameIfNotExists, deleteGame } from '../src/db/index.js';
import { ensureGame } from '../src/socket/util.js';
import '../src/state/modules/priority.js';
import { registerInteractionHandlers } from '../src/socket/interaction.js';
import { registerResolutionHandlers } from '../src/socket/resolution.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';
import { games } from '../src/socket/socket.js';

// "{1}{R}: Switch each creature's power and toughness until end of turn." (Mannichi, the Fevered Dream) activated
// through the live socket handlers: every creature on the battlefield switches, not just a single target.
import { getCurrentPowerToughness } from '../src/state/modules/currentPowerToughness.js';
let seq = 0;

async function activate(mode: string, name: string, oracle: string, pickType?: string) {
  process.env.ORACLE_IR_TRIGGER_PRIMARY = mode;
  const gameId = 'am29_massswitch_' + mode + '_' + (seq++);
  ResolutionQueueManager.removeQueue(gameId);
  games.delete(gameId as any);
  await deleteGame(gameId);
  createGameIfNotExists(gameId, 'commander', 40);
  const game = ensureGame(gameId) as any;
  const s = game.state as any;
  s.players = [{ id: 'p1', name: 'P1', spectator: false, life: 40 }, { id: 'p2', name: 'P2', spectator: false, life: 40 }];
  s.life = { p1: 40, p2: 40 }; s.turnPlayer = 'p1'; s.priority = 'p1'; s.phase = 'main1'; s.step = 'MAIN1';
  s.manaPool = { p1: { white: 5, blue: 5, black: 5, red: 5, green: 5, colorless: 5 } };
  s.zones = {
    p1: { hand: [], handCount: 0, graveyard: [], graveyardCount: 0, library: [], libraryCount: 0 },
    p2: { hand: [], handCount: 0, graveyard: [], graveyardCount: 0, library: [], libraryCount: 0 },
  };
  s.battlefield = [
    { id: 'src', controller: 'p1', owner: 'p1', tapped: false, counters: {}, summoningSickness: false, basePower: 1, baseToughness: 1, card: { id: 'src_c', name, type_line: 'Creature — Merfolk Shaman', oracle_text: oracle, power: '1', toughness: '1' } },
    { id: 'own2', controller: 'p1', owner: 'p1', tapped: false, counters: {}, basePower: 1, baseToughness: 4, card: { id: 'own2_c', name: 'Own Wall', type_line: 'Creature — Wall', oracle_text: '', power: '1', toughness: '4' } },
    { id: 'opp1', controller: 'p2', owner: 'p2', tapped: false, counters: {}, basePower: 2, baseToughness: 5, card: { id: 'opp1_c', name: 'Opp Giant', type_line: 'Creature — Giant', oracle_text: '', power: '2', toughness: '5' } },
  ];
  const emitted: any[] = [];
  const handlers: Record<string, Function> = {};
  const socket = { data: { playerId: 'p1', spectator: false }, rooms: new Set([gameId]), on: (e: string, h: Function) => { handlers[e] = h; }, emit: (e: string, p: any) => emitted.push({ e, p }) } as any;
  const io = { to: () => ({ emit: (e: string, p: any) => emitted.push({ e, p }) }), emit: () => {}, sockets: { sockets: new Map([['s0', socket]]) } } as any;
  registerResolutionHandlers(io, socket);
  registerInteractionHandlers(io, socket);
  const typePrompts: any[] = [];
  await handlers['activateBattlefieldAbility']({ gameId, permanentId: 'src', abilityId: 'src-ability-0' });
  for (let i = 0; i < 8; i++) {
    const step: any = ResolutionQueueManager.getQueue(gameId).steps[0];
    if (step) {
      let selections: string[] = [];
      if (Array.isArray(step.validTargets)) selections = ['land1'];
      else if (Array.isArray(step.options)) { typePrompts.push(step); selections = [pickType || String(step.options[0]?.id)]; }
      await handlers['submitResolutionResponse']({ gameId, stepId: step.id, selections, cancelled: false });
      continue;
    }
    if ((s.stack || []).length) { game.resolveTopOfStack(); continue; }
    break;
  }
  const pt = (id: string) => { const p = s.battlefield.find((x: any) => x.id === id); const r: any = p ? getCurrentPowerToughness(p, s) : null; return r ? r.power + '/' + r.toughness : null; };
  return { pt, typePrompts, errors: emitted.filter((x) => x.e === 'error'), gaps: (s.oracleAutomationGaps || []).map((g: any) => String(g.reasonCode)) };
}

describe('mass switch power and toughness (live socket path, both IR modes)', () => {
  beforeAll(async () => { await initDb(); });

  for (const mode of ['1', '0']) {
    it("Mannichi: switch each creature's power and toughness until end of turn (mode " + mode + ')', async () => {
      const { pt, errors, gaps } = await activate(mode, 'Mannichi, the Fevered Dream', "{1}{R}: Switch each creature's power and toughness until end of turn.");
      expect(errors).toEqual([]);
      expect(gaps).not.toContain('no_deterministic_target');
      expect(pt('src')).toBe('1/1');
      expect(pt('own2')).toBe('4/1');
      expect(pt('opp1')).toBe('5/2');
    });
  }
});
