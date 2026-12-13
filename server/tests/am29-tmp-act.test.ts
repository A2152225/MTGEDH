import { beforeAll, it } from 'vitest';
import fs from 'fs';
import { initDb, createGameIfNotExists, deleteGame } from '../src/db/index.js';
import { ensureGame } from '../src/socket/util.js';
import '../src/state/modules/priority.js';
import { registerInteractionHandlers } from '../src/socket/interaction.js';
import { registerResolutionHandlers } from '../src/socket/resolution.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';
import { games } from '../src/socket/socket.js';
import { getCurrentPowerToughness } from '../src/state/modules/currentPowerToughness.js';

const CASES: [string, string, string, string][] = [
  ['Reef Shaman', 'Creature — Merfolk Shaman', '{T}: Target land becomes the basic land type of your choice until end of turn.', 'land1'],
  ["Gaea's Liege", 'Creature — Avatar', "{T}: Target land becomes a Forest until this creature leaves the battlefield.", 'land1'],
  ['Avarice Totem', 'Artifact', '{5}: Exchange control of this artifact and target nonland permanent.', 'opp1'],
  ['Phyrexian Infiltrator', 'Creature — Phyrexian Minion', '{2}{U}{U}: Exchange control of this creature and target creature.', 'opp1'],
  ['Mannichi, the Fevered Dream', 'Creature — Spirit', "{1}{R}: Switch each creature's power and toughness until end of turn.", ''],
  ['Windreaver', 'Creature — Elemental', "{U}: Switch this creature's power and toughness until end of turn.", ''],
  ['Merfolk Thaumaturgist', 'Creature — Merfolk', "{T}: Switch target creature's power and toughness until end of turn.", 'opp1'],
];
beforeAll(async () => { await initDb(); });
it('act probe', async () => {
  const out: string[] = [];
  for (const [name, tl, oracle, pick] of CASES) {
    const gameId = 'am29_act_' + out.length;
    ResolutionQueueManager.removeQueue(gameId); games.delete(gameId as any); await deleteGame(gameId);
    createGameIfNotExists(gameId, 'commander', 40);
    const game = ensureGame(gameId) as any;
    const s = game.state as any;
    s.players = [{ id: 'p1', name: 'P1', spectator: false, life: 40 }, { id: 'p2', name: 'P2', spectator: false, life: 40 }];
    s.life = { p1: 40, p2: 40 }; s.turnPlayer = 'p1'; s.priority = 'p1'; s.phase = 'main1'; s.step = 'MAIN1';
    s.manaPool = { p1: { white: 9, blue: 9, black: 9, red: 9, green: 9, colorless: 9 } };
    s.zones = { p1: { hand: [], handCount: 0, graveyard: [], graveyardCount: 0, library: [{ id: 'l1', name: 'X', type_line: 'Artifact' }], libraryCount: 1 }, p2: { hand: [], handCount: 0, graveyard: [], graveyardCount: 0, library: [], libraryCount: 0 } };
    s.battlefield = [
      { id: 'src', controller: 'p1', owner: 'p1', tapped: false, counters: {}, summoningSickness: false, card: { id: 'src_c', name, type_line: tl, oracle_text: oracle, power: '1', toughness: '3' }, basePower: 1, baseToughness: 3 },
      { id: 'land1', controller: 'p1', owner: 'p1', tapped: false, counters: {}, card: { id: 'land1_c', name: 'Plains', type_line: 'Basic Land — Plains', oracle_text: '({T}: Add {W}.)' } },
      { id: 'opp1', controller: 'p2', owner: 'p2', tapped: false, counters: {}, card: { id: 'opp1_c', name: 'Opp Wall', type_line: 'Creature — Wall', oracle_text: '', power: '0', toughness: '4' }, basePower: 0, baseToughness: 4 },
    ];
    const emitted: any[] = [];
    const handlers: Record<string, Function> = {};
    const socket = { data: { playerId: 'p1', spectator: false }, rooms: new Set([gameId]), on: (e: string, h: Function) => { handlers[e] = h; }, emit: (e: string, p: any) => emitted.push({ e, p }) } as any;
    const io = { to: () => ({ emit: (e: string, p: any) => emitted.push({ e, p }) }), emit: () => {}, sockets: { sockets: new Map([['s0', socket]]) } } as any;
    registerResolutionHandlers(io, socket); registerInteractionHandlers(io, socket);
    const seq: string[] = [];
    await handlers['activateBattlefieldAbility']({ gameId, permanentId: 'src', abilityId: 'src-ability-0' });
    for (let i = 0; i < 8; i++) {
      const q = ResolutionQueueManager.getQueue(gameId).steps;
      if (q.length) {
        const st: any = q[0];
        let sel: any[] = [];
        if (Array.isArray(st.validTargets)) { const ids = st.validTargets.map((t: any) => String(t.id)); sel = [ids.includes(pick) ? pick : ids[0]]; }
        else if (Array.isArray(st.options)) { const ids = st.options.map((o: any) => String(o.id ?? o.value ?? o)); sel = [ids.find((x: string) => /island/i.test(x)) || ids[0]]; seq.push('opts=' + JSON.stringify(ids).slice(0, 120)); }
        seq.push(String(st.type) + '->' + JSON.stringify(sel));
        await handlers['submitResolutionResponse']({ gameId, stepId: st.id, selections: sel, cancelled: false });
        continue;
      }
      if ((s.stack || []).length) { seq.push('resolve:' + String(s.stack[s.stack.length - 1]?.description || '').slice(0, 60)); game.resolveTopOfStack(); continue; }
      break;
    }
    const bf = (id: string) => s.battlefield.find((p: any) => p.id === id);
    const pt = (id: string) => { const p = bf(id); if (!p) return null; const r: any = getCurrentPowerToughness(p, s); return r ? r.power + '/' + r.toughness : '?'; };
    const errs = emitted.filter((x) => x.e === 'error').map((x) => JSON.stringify(x.p).slice(0, 120));
    out.push(name + ': seq=' + JSON.stringify(seq) + ' land1=' + JSON.stringify({ tl: bf('land1')?.card?.type_line, t: bf('land1')?.basicLandTypes || bf('land1')?.landTypeOverride || bf('land1')?.chosenBasicLandType || null, keys: Object.keys(bf('land1') || {}).filter((k) => !['id','controller','owner','tapped','counters','card'].includes(k)) }) + ' ctl=' + bf('src')?.controller + '/' + bf('opp1')?.controller + ' pt=' + pt('src') + ',' + pt('opp1') + ' errs=' + JSON.stringify(errs) + ' gaps=' + JSON.stringify((s.oracleAutomationGaps || []).map((g: any) => g.reasonCode + ':' + String(g.raw).slice(0, 50))));
  }
  fs.writeFileSync('D:/tmp/mtgpatch/am29_act.txt', out.join('\n'));
});
