import { beforeAll, describe, expect, it } from 'vitest';
import { initDb, createGameIfNotExists, deleteGame } from '../src/db/index.js';
import { ensureGame } from '../src/socket/util.js';
import '../src/state/modules/priority.js';
import { registerInteractionHandlers } from '../src/socket/interaction.js';
import { registerResolutionHandlers } from '../src/socket/resolution.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';
import { games } from '../src/socket/socket.js';

// "{T}: Target land becomes a Forest ..." (Gaea's Liege) and "{T}: Target land becomes the basic land type of your
// choice until end of turn" (Reef Shaman, Sea Snidd, Mystic Compass, Tideshaper Mystic ...) activated through the
// live socket handlers: the land type changes, and a "your choice" ability asks for the type before applying it.
let seq = 0;

async function activate(mode: string, name: string, oracle: string, pickType?: string) {
  process.env.ORACLE_IR_TRIGGER_PRIMARY = mode;
  const gameId = 'am29_landtype_' + mode + '_' + (seq++);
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
    { id: 'land1', controller: 'p1', owner: 'p1', tapped: false, counters: {}, card: { id: 'land1_c', name: 'Plains', type_line: 'Basic Land — Plains', oracle_text: '({T}: Add {W}.)' } },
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
  const land = s.battlefield.find((p: any) => p.id === 'land1');
  return { land, typePrompts, errors: emitted.filter((x) => x.e === 'error') };
}

describe('activated basic-land-type changes (live socket path, both IR modes)', () => {
  beforeAll(async () => { await initDb(); });

  for (const mode of ['1', '0']) {
    it("Gaea's Liege: target land becomes a Forest (mode " + mode + ')', async () => {
      const { land, errors } = await activate(mode, "Gaea's Liege", '{T}: Target land becomes a Forest until this creature leaves the battlefield.');
      expect(errors).toEqual([]);
      expect(String(land?.card?.type_line || land?.type_line || '')).toMatch(/Forest/);
      expect(String(land?.card?.type_line || land?.type_line || '')).not.toMatch(/Plains/);
    });

    it('Reef Shaman: asks for the basic land type, then the target becomes it (mode ' + mode + ')', async () => {
      const { land, typePrompts, errors } = await activate(mode, 'Reef Shaman', '{T}: Target land becomes the basic land type of your choice until end of turn.', 'island');
      expect(errors).toEqual([]);
      expect(typePrompts.length).toBe(1);
      expect(typePrompts[0].options.map((o: any) => String(o.id))).toEqual(['plains', 'island', 'swamp', 'mountain', 'forest']);
      expect(String(land?.card?.type_line || land?.type_line || '')).toMatch(/Island/);
      expect(String(land?.card?.type_line || land?.type_line || '')).not.toMatch(/Plains/);
    });
  }
});
