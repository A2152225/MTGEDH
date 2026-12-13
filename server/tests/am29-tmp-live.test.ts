import { beforeAll, it } from 'vitest';
import fs from 'fs';
import { createGameIfNotExists, initDb } from '../src/db/index.js';
import { ensureGame } from '../src/socket/util.js';
import { initializePriorityResolutionHandler } from '../src/socket/resolution.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';
import { games } from '../src/socket/socket.js';
import '../src/state/modules/priority.js';
function ctxLib(game: any): any { try { return JSON.stringify(Object.keys(game).filter((k) => /lib/i.test(k))); } catch { return '?'; } }
const io = { to: () => ({ emit: () => {} }), emit: () => {}, sockets: { sockets: new Map() } } as any;
const CASES: [string, string, string][] = [
  ['Uruk-hai Berserker', 'Creature — Human', 'When this creature enters, the Ring tempts you.'],
  ['Unsettling Twins', 'Creature — Horror', 'When this creature enters, manifest dread.'],
  ['Glistening Sphere', 'Artifact', 'When this artifact enters, proliferate.'],
  ['Professor of Symbology', 'Creature — Human', 'When this creature enters, learn.'],
  ['Frantic Scapegoat', 'Creature — Goat', 'When this creature enters, suspect it.'],
  ['High Perfect Morcant', 'Creature — Elf', 'Whenever High Perfect Morcant or another Elf you control enters, each opponent blights 1.'],
  ['Complaints Clerk', 'Creature — Human', 'When this creature enters, open an Attraction.'],
  ['MACH-1, Swooping Scoundrel', 'Creature — Robot', 'When MACH-1 enters and whenever you gain life, surveil 1. This ability triggers only once each turn.'],
];
beforeAll(async () => { await initDb(); initializePriorityResolutionHandler(io); });
it('probe', () => {
  const out: string[] = [];
  for (const mode of ['1', '0']) {
    process.env.ORACLE_IR_TRIGGER_PRIMARY = mode;
    for (const [name, tl, oracle] of CASES) {
      const gameId = 'am29_live_' + mode + '_' + out.length;
      ResolutionQueueManager.removeQueue(gameId); games.delete(gameId as any);
      createGameIfNotExists(gameId, 'commander', 40);
      const game = ensureGame(gameId) as any; games.set(gameId as any, game);
      const s = game.state as any;
      const lib = (pid: string) => [1,2,3,4,5].map((i) => ({ id: pid + '_l' + i, name: 'Card' + i, type_line: i % 2 ? 'Creature — Bear' : 'Instant', oracle_text: '', mana_cost: '{1}', cmc: 1, power: '2', toughness: '2' }));
      s.players = [{ id: 'p1', name: 'P1', life: 40 }, { id: 'p2', name: 'P2', life: 40 }];
      s.zones = { p1: { hand: [{ id: 'h1', name: 'Shock', type_line: 'Instant', oracle_text: 'Shock deals 2 damage to any target.' }], graveyard: [], exile: [], library: lib('p1'), libraryCount: 5, handCount: 1, graveyardCount: 0 }, p2: { hand: [], graveyard: [], exile: [], library: lib('p2'), libraryCount: 5, handCount: 0, graveyardCount: 0 } };
      s.turnPlayer = 'p1'; s.activePlayer = 'p1'; s.phase = 'main1';
      s.battlefield = [
        { id: 'src', controller: 'p1', owner: 'p1', counters: { '+1/+1': 1 }, basePower: 2, baseToughness: 2, card: { id: 'src_c', name, type_line: tl, oracle_text: oracle, power: '2', toughness: '2' } },
        { id: 'opp1', controller: 'p2', owner: 'p2', counters: {}, basePower: 2, baseToughness: 2, card: { id: 'opp1_c', name: 'Opp Bear', type_line: 'Creature — Bear', oracle_text: '', power: '2', toughness: '2' } },
      ];
      const effect = oracle.replace(/^[^,]*?enters[^,]*,\s*/i, '');
      s.stack = [{ id: 'trig', type: 'triggered_ability', controller: 'p1', source: 'src', sourceName: name, description: effect, effect, triggerType: 'etb', mandatory: true }];
      const before = JSON.stringify({ bf: s.battlefield, z: s.zones, ring: s.ringTemptations || s.ring || null, emb: s.emblems || null, pl: s.players });
      let err = '';
      try { game.resolveTopOfStack(); } catch (e: any) { err = String(e?.message || e).slice(0, 200); }
      const after = JSON.stringify({ bf: s.battlefield, z: s.zones, ring: s.ringTemptations || s.ring || null, emb: s.emblems || null, pl: s.players });
      const q = ResolutionQueueManager.getQueue(gameId).steps.map((st: any) => st.type);
      const diffKeys = Object.keys(s).filter((k) => /ring|tempt|suspect|attraction|blight|emblem|lib/i.test(k)); const libLen = (game as any).libraries?.get?.('p1')?.length ?? (ctxLib(game)); const bfIds = s.battlefield.map((p: any) => p.id + (p.isSuspected ? '*S' : '') + (p.faceDown ? '*FD' : '')).join(','); const gyAll = JSON.stringify((s.players[0] as any).graveyard?.length ?? null);
      out.push(mode + ' ' + name + ': libLen=' + libLen + ' bf=' + bfIds + ' gyAll=' + gyAll + ' changed=' + (before !== after) + ' stack=' + s.stack.length + ' queue=' + JSON.stringify(q) + ' keys=' + JSON.stringify(diffKeys) + ' src=' + JSON.stringify({ c: s.battlefield.find((p: any) => p.id === 'src')?.counters, susp: s.battlefield.find((p: any) => p.id === 'src')?.suspected, opp1: s.battlefield.find((p: any) => p.id === 'opp1')?.counters, oppSusp: s.battlefield.find((p: any) => p.id === 'opp1')?.suspected, bfn: s.battlefield.length, gy: s.zones.p1.graveyard.length, lib: s.zones.p1.library.length, hand: s.zones.p1.hand.length }) + ' gaps=' + JSON.stringify((s.oracleAutomationGaps || []).map((g: any) => g.reasonCode + ':' + String(g.raw).slice(0, 40))) + (err ? ' ERR=' + err : ''));
    }
  }
  fs.writeFileSync('D:/tmp/mtgpatch/am29_live.txt', out.join('\n'));
});

