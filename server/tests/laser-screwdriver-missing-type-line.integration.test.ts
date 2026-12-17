import { beforeEach, describe, expect, it } from 'vitest';

import type { PlayerID } from '../../shared/src/index.js';
import { createInitialGameState } from '../src/state/gameState.js';
import { resolveTopOfStack } from '../src/state/modules/stackResolveTopOfStackUtils.js';
import { ensureLocalCardLookupIndexSync, lookupLocalCardByNameSync } from '../src/services/localCardLookup.js';

/**
 * Issue #122: Laser Screwdriver (Artifact) resolved to the graveyard when the
 * stack stub had oracle text but no type_line — permanent routing requires
 * isPermanentTypeLine(effectiveTypeLine).
 */
describe('Laser Screwdriver missing type_line', () => {
  beforeEach(() => {
    ensureLocalCardLookupIndexSync();
  });

  it('hydrates type_line and enters the battlefield instead of the graveyard', () => {
    const local = lookupLocalCardByNameSync('Laser Screwdriver') as any;
    expect(local?.type_line).toMatch(/artifact/i);

    const game = createInitialGameState('laser_missing_type_line');
    const p1 = 'p1' as PlayerID;
    const p2 = 'p2' as PlayerID;
    game.applyEvent!({ type: 'join', playerId: p1, name: 'P1' } as any);
    game.applyEvent!({ type: 'join', playerId: p2, name: 'P2' } as any);
    const state = game.state as any;
    state.turnPlayer = p1;
    state.priority = p1;
    state.phase = 'precombatMain';
    state.step = 'MAIN1';
    state.zones = state.zones || {};
    state.zones.p1 = { ...(state.zones.p1 || {}), hand: [], library: [], graveyard: [], exile: [] };

    // Thin stub: oracle present, type_line intentionally omitted (post-reload / thin cast).
    const card = {
      id: 'laser_1',
      name: 'Laser Screwdriver',
      oracle_text: String(local?.oracle_text || ''),
      mana_cost: String(local?.mana_cost || '{3}'),
      owner: p1,
      zone: 'stack',
    };
    state.stack = [{ id: 'stack_laser', controller: p1, owner: p1, card, targets: [] }];

    resolveTopOfStack(game as any);

    const onBattlefield = (state.battlefield || []).some(
      (perm: any) => String(perm?.card?.name || '') === 'Laser Screwdriver',
    );
    const inGraveyard = (state.zones?.p1?.graveyard || []).some(
      (c: any) => String(c?.name || '') === 'Laser Screwdriver',
    );
    expect(onBattlefield).toBe(true);
    expect(inGraveyard).toBe(false);
    expect(String(card.type_line || '')).toMatch(/artifact/i);
  });
});
