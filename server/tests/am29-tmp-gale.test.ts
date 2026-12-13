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
it('gale probe', () => {
  const out: string[] = [];
  const origLog = console.log; const logs: string[] = [];
  console.log = (...a: any[]) => { logs.push(a.map(String).join(' ').slice(0, 240)); };
  try {
  for (const mode of ['1', '0']) for (const legendary of [false, true]) {
    process.env.ORACLE_IR_SPELL_PRIMARY = mode;
    const gameId = 'am29_gale_' + out.length;
    ResolutionQueueManager.removeQueue(gameId); games.delete(gameId as any);
    createGameIfNotExists(gameId, 'commander', 40);
    const game = ensureGame(gameId) as any; games.set(gameId as any, game);
    const s = game.state as any;
    s.players = [{ id: 'p1', name: 'P1', life: 40 }, { id: 'p2', name: 'P2', life: 40 }];
    s.zones = { p1: { hand: [], graveyard: [], exile: [], library: [], libraryCount: 0 }, p2: { hand: [], graveyard: [], exile: [], library: [], libraryCount: 0 } };
    s.turnPlayer = 'p1'; s.activePlayer = 'p1'; s.phase = 'main1'; s.priority = 'p1';
    s.battlefield = [{ id: 'mine', controller: 'p1', owner: 'p1', counters: {}, card: { id: 'mine_c', name: 'My Bear', type_line: 'Creature — Bear', power: '2', toughness: '2' } }];
    s.stack = [
      { id: 'cub', type: 'spell', controller: 'p2', card: { id: 'cub_c', name: 'Sweep Cub', type_line: (legendary ? 'Legendary ' : '') + 'Creature — Bear', oracle_text: '', mana_cost: '{1}{G}', power: '2', toughness: '2' }, targets: [] },
      { id: 'gale', type: 'spell', controller: 'p1', card: { id: 'gale_c', name: 'Glorious Gale', type_line: 'Instant', oracle_text: 'Counter target creature spell. If it was a legendary spell, the Ring tempts you.', mana_cost: '{1}{U}' }, targets: ['cub'] },
    ];
    logs.length = 0;
    let err = '';
    try { game.resolveTopOfStack(); } catch (e: any) { err = String(e?.message || e).slice(0, 200); }
    out.push(mode + ' leg=' + legendary + ': stack=' + JSON.stringify(s.stack.map((x: any) => x.id)) + ' gy2=' + JSON.stringify(s.zones.p2.graveyard.map((c: any) => c.name)) + ' emb=' + JSON.stringify((s.emblems || []).map((e: any) => e.name)) + ' gaps=' + JSON.stringify((s.oracleAutomationGaps || []).map((g: any) => g.reasonCode + ':' + String(g.raw).slice(0, 50))) + ' ' + err + ' LOGS=' + logs.filter((l) => /oracleIR|fallback|counter|Unhandled|ring/i.test(l)).slice(0, 6).join(' || '));
  }
  } finally { console.log = origLog; }
  fs.writeFileSync('D:/tmp/mtgpatch/am29_gale.txt', out.join('\n'));
});
