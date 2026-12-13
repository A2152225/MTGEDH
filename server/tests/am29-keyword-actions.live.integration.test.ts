import { beforeAll, describe, expect, it } from 'vitest';
import { createGameIfNotExists, initDb } from '../src/db/index.js';
import { ensureGame } from '../src/socket/util.js';
import { initializePriorityResolutionHandler } from '../src/socket/resolution.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';
import { games } from '../src/socket/socket.js';
import '../src/state/modules/priority.js';

// Keyword-action ETB triggers (the Ring tempts you, manifest dread, suspect, detain, switch P/T) must resolve
// through the live stack in both ORACLE_IR_TRIGGER_PRIMARY modes instead of logging "Unhandled trigger effect".
const io = { to: () => ({ emit: () => {} }), emit: () => {}, sockets: { sockets: new Map() } } as any;
let seq = 0;

function resolveEtb(mode: string, name: string, typeLine: string, effect: string, attractionDeck?: any[]) {
  process.env.ORACLE_IR_TRIGGER_PRIMARY = mode;
  const gameId = 'am29_kw_' + mode + '_' + (seq++);
  ResolutionQueueManager.removeQueue(gameId);
  games.delete(gameId as any);
  createGameIfNotExists(gameId, 'commander', 40);
  const game = ensureGame(gameId) as any;
  games.set(gameId as any, game);
  const s = game.state as any;
  const lib = (pid: string) => [1, 2, 3, 4, 5].map((i) => ({ id: pid + '_l' + i, name: 'Card' + i, type_line: 'Creature — Bear', oracle_text: '', mana_cost: '{1}', cmc: 1, power: '2', toughness: '2' }));
  s.players = [{ id: 'p1', name: 'P1', life: 40, ...(attractionDeck ? { attractionDeck } : {}) }, { id: 'p2', name: 'P2', life: 40 }];
  s.zones = {
    p1: { hand: [], graveyard: [], exile: [], library: lib('p1'), libraryCount: 5, handCount: 0, graveyardCount: 0 },
    p2: { hand: [], graveyard: [], exile: [], library: lib('p2'), libraryCount: 5, handCount: 0, graveyardCount: 0 },
  };
  s.turnPlayer = 'p1'; s.activePlayer = 'p1'; s.phase = 'main1';
  s.battlefield = [
    { id: 'src', controller: 'p1', owner: 'p1', counters: {}, basePower: 2, baseToughness: 2, card: { id: 'src_c', name, type_line: typeLine, oracle_text: 'When this creature enters, ' + effect, power: '2', toughness: '2' } },
    { id: 'opp1', controller: 'p2', owner: 'p2', counters: {}, basePower: 1, baseToughness: 4, card: { id: 'opp1_c', name: 'Opp Wall', type_line: 'Creature — Wall', oracle_text: '', power: '1', toughness: '4' } },
  ];
  s.stack = [{ id: 'trig', type: 'triggered_ability', controller: 'p1', source: 'src', sourceName: name, description: effect, effect, triggerType: 'etb', mandatory: true, targets: /target/i.test(effect) ? ['opp1'] : undefined }];
  game.resolveTopOfStack();
  return { game, s };
}

describe('keyword-action ETB triggers resolve live (both IR modes)', () => {
  beforeAll(async () => { await initDb(); initializePriorityResolutionHandler(io); });

  for (const mode of ['1', '0']) {
    it('the Ring tempts you creates the Ring emblem (mode ' + mode + ')', () => {
      const { s } = resolveEtb(mode, 'Uruk-hai Berserker', 'Creature — Human Berserker', 'the Ring tempts you.');
      expect(JSON.stringify(s.emblems || [])).toMatch(/ring/i);
    });

    it('manifest dread puts a face-down 2/2 onto the battlefield and one card into the graveyard (mode ' + mode + ')', () => {
      const { s } = resolveEtb(mode, 'Unsettling Twins', 'Creature — Horror', 'manifest dread.');
      expect(s.battlefield.length).toBe(3);
      expect(s.zones.p1.graveyard.length).toBe(1);
      expect(s.zones.p1.library.length).toBe(3);
    });

    it('suspect it suspects the source creature (mode ' + mode + ')', () => {
      const { s } = resolveEtb(mode, 'Frantic Scapegoat', 'Creature — Goat', 'suspect it.');
      expect(s.battlefield.find((p: any) => p.id === 'src')?.isSuspected).toBe(true);
      expect(s.battlefield.find((p: any) => p.id === 'opp1')?.isSuspected).not.toBe(true);
    });

    it('detain target creature an opponent controls (mode ' + mode + ')', () => {
      const { s } = resolveEtb(mode, 'Lyev Decree Probe', 'Creature — Human', 'detain target creature an opponent controls.');
      const opp = s.battlefield.find((p: any) => p.id === 'opp1');
      const effects = (opp?.temporaryEffects || []).map((e: any) => String(e.description));
      expect(effects).toContain("can't attack");
      expect(effects).toContain("can't block");
    });

    it('open an Attraction puts the top Attraction onto the battlefield (mode ' + mode + ')', () => {
      const deck = [{ id: 'attr1', name: 'Balloon Stand', type_line: 'Artifact — Attraction', oracle_text: 'Visit — Create a 1/1 Balloon token.' }];
      const { s } = resolveEtb(mode, 'Complaints Clerk', 'Creature — Sloth Beast Employee', 'open an Attraction.', deck);
      expect(s.battlefield.some((p: any) => String(p?.card?.name || p?.name || '') === 'Balloon Stand')).toBe(true);
      expect((s.players[0].attractionDeck || []).length).toBe(0);
    });
  }
});
