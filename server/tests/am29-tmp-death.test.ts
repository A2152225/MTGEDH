import { beforeAll, it } from 'vitest';
import fs from 'fs';
import { createGameIfNotExists, initDb } from '../src/db/index.js';
import { ensureGame } from '../src/socket/util.js';
import { initializePriorityResolutionHandler } from '../src/socket/resolution.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';
import { games } from '../src/socket/socket.js';
import '../src/state/modules/priority.js';
const io = { to: () => ({ emit: () => {} }), emit: () => {}, sockets: { sockets: new Map() } } as any;
beforeAll(async () => { await initDb(); initializePriorityResolutionHandler(io); });
it('death probe', () => {
  const out: string[] = [];
  const origLog = console.log; const logs: string[] = [];
  console.log = (...a: any[]) => { logs.push(a.map(String).join(' ').slice(0, 220)); };
  try {
  for (const mode of ['1', '0']) {
    for (const [name, oracle] of [['Eyetwitch', 'Flying\nWhen this creature dies, learn.'], ['Professor ETB-less', 'When this creature dies, learn.']]) {
    process.env.ORACLE_IR_TRIGGER_PRIMARY = mode;
    const gameId = 'am29_death_' + mode + '_' + out.length;
    ResolutionQueueManager.removeQueue(gameId); games.delete(gameId as any);
    createGameIfNotExists(gameId, 'commander', 40);
    const game = ensureGame(gameId) as any; games.set(gameId as any, game);
    const s = game.state as any;
    const lib = (pid: string) => [1,2,3,4,5].map((i) => ({ id: pid + '_l' + i, name: 'Card' + i, type_line: 'Creature — Bear', oracle_text: '', mana_cost: '{1}', cmc: 1, power: '2', toughness: '2' }));
    s.players = [{ id: 'p1', name: 'P1', life: 40 }, { id: 'p2', name: 'P2', life: 40 }];
    s.zones = { p1: { hand: [{ id: 'h1', name: 'Shock', type_line: 'Instant', oracle_text: 'Shock deals 2 damage to any target.' }, { id: 'h2', name: 'Opt', type_line: 'Instant', oracle_text: 'Scry 1. Draw a card.' }], graveyard: [], exile: [], library: lib('p1'), libraryCount: 5, handCount: 1, graveyardCount: 0 }, p2: { hand: [], graveyard: [], exile: [], library: lib('p2'), libraryCount: 5, handCount: 0, graveyardCount: 0 } };
    s.turnPlayer = 'p1'; s.activePlayer = 'p1'; s.phase = 'main1'; s.priority = 'p1';
    s.battlefield = [
      { id: 'src', controller: 'p1', owner: 'p1', counters: {}, basePower: 1, baseToughness: 1, card: { id: 'src_c', name, type_line: 'Creature — Eye Bat', oracle_text: oracle, power: '1', toughness: '1' } },
      { id: 'opp1', controller: 'p2', owner: 'p2', counters: { '+1/+1': 1 }, basePower: 2, baseToughness: 2, card: { id: 'opp1_c', name: 'Opp Bear', type_line: 'Creature — Bear', oracle_text: '', power: '2', toughness: '2' } },
    ];
    logs.length = 0;
    let err = '';
    try { game.movePermanentToGraveyard('src', true); } catch (e: any) { err = 'move:' + String(e?.message || e).slice(0, 150); }
    const stackAfterDeath = (s.stack || []).map((x: any) => x.type + ':' + String(x.description || x.effect || '').slice(0, 50));
    try { if (s.stack.length) game.resolveTopOfStack(); } catch (e: any) { err += ' res:' + String(e?.message || e).slice(0, 150); }
    const q = ResolutionQueueManager.getQueue(gameId).steps.map((st: any) => st.type);
    out.push(mode + ' ' + name + ': stack=' + JSON.stringify(stackAfterDeath) + ' after=' + s.stack.length + ' queue=' + JSON.stringify(q) + ' opp=' + JSON.stringify(s.battlefield.find((p: any) => p.id === 'opp1')?.counters) + ' emb=' + JSON.stringify(s.emblems || null).slice(0, 60) + ' hand=' + s.zones.p1.hand.length + ' ' + err + ' LOGS=' + logs.filter((l) => /Unhandled|learn|proliferat|tempt|IR|fallback/i.test(l)).slice(0, 5).join(' || '));
    }
  }
  } finally { console.log = origLog; }
  fs.writeFileSync('D:/tmp/mtgpatch/am29_death.txt', out.join('\n'));
});
