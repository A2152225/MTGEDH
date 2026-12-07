import { beforeAll, describe, expect, it } from 'vitest';

import { createGameIfNotExists, initDb } from '../src/db/index.js';
import { initializePriorityResolutionHandler } from '../src/socket/resolution.js';
import { ensureGame } from '../src/socket/util.js';
import '../src/state/modules/priority.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';
import { resolveTopOfStack } from '../src/state/modules/stackResolveTopOfStackUtils.js';

// "Return target card from your graveyard to your hand. ...": once the spell's own resolution has
// moved the targeted card, the legacy graveyard sentence pass must not run that sentence again.
// Re-running it found no target left and asked for a fresh card choice (a move_zone gap).

const io: any = { to: () => ({ emit: () => {} }), emit: () => {}, sockets: { sockets: new Map() } };
const SPELL_TEXT =
  "Return target card from your graveyard to your hand. If you return a nonland card to your hand this way, this spell deals damage equal to that card's mana value to any target.";

function setup(gameId: string) {
  createGameIfNotExists(gameId, 'commander', 40);
  const g: any = ensureGame(gameId);
  ResolutionQueueManager.removeQueue(gameId);
  g.state.players = [{ id: 'p1', name: 'P1', life: 40 }, { id: 'p2', name: 'P2', life: 40 }];
  g.state.battlefield = [];
  g.state.turnPlayer = 'p1';
  g.state.priority = 'p1';
  g.state.phase = 'precombatMain';
  g.state.step = 'MAIN1';
  g.state.oracleAutomationGaps = [];
  const graveyard = [
    { id: 'gy_bear', name: 'Grizzly Bears', type_line: 'Creature — Bear', cmc: 2, mana_cost: '{1}{G}', zone: 'graveyard', owner: 'p1' },
    { id: 'gy_other', name: 'Divination', type_line: 'Sorcery', cmc: 3, mana_cost: '{2}{U}', zone: 'graveyard', owner: 'p1' },
  ];
  g.state.zones = {
    p1: { hand: [], handCount: 0, graveyard, graveyardCount: 2, library: [], libraryCount: 0, exile: [], exileCount: 0 },
    p2: { hand: [], handCount: 0, graveyard: [], graveyardCount: 0, library: [], libraryCount: 0, exile: [], exileCount: 0 },
  };
  g.state.stack = [{
    id: 'st_rebirth', type: 'spell', controller: 'p1',
    card: { id: 'rebirth', name: 'Test Rebirth', type_line: 'Sorcery', mana_cost: '{4}{R}{G}', cmc: 6, oracle_text: SPELL_TEXT },
    targets: ['gy_bear'],
  }];
  return g;
}

describe('targeted graveyard return is not re-run after the spell moved the card (live)', () => {
  beforeAll(async () => {
    await initDb();
    initializePriorityResolutionHandler(io);
  });

  it('returns the targeted card once and records no fresh move_zone choice gap', () => {
    const g = setup('test_gy_return_no_rerun');
    resolveTopOfStack(g);

    expect(g.state.zones.p1.hand.map((card: any) => card.id)).toEqual(['gy_bear']);
    expect(g.state.zones.p1.graveyard.map((card: any) => card.id)).toContain('gy_other');
    expect(g.state.zones.p1.graveyard.map((card: any) => card.id)).not.toContain('gy_bear');
    const moveZoneGaps = (g.state.oracleAutomationGaps || [])
      .filter((gap: any) => gap.stepKind === 'move_zone')
      .map((gap: any) => `${gap.reasonCode}|${gap.raw}`);
    expect(moveZoneGaps).toEqual([]);
  });
});
