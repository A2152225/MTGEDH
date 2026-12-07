import { describe, expect, it } from 'vitest';

import { createInitialGameState } from '../src/state/gameState.js';
import type { PlayerID } from '../../shared/src';
import { parseResolvingSpellSelfMove } from '../../rules-engine/src/oracleIRExecutorResolvingSpellSelfMove';

// CR 608.2n: an instant or sorcery whose own instructions move it ends up where it says, not in
// the graveyard. Resolution goes through game.resolveTopOfStack (the IR spell path).

const p1 = 'p1' as PlayerID;
const p2 = 'p2' as PlayerID;

function setup(name: string, typeLine: string, oracleText: string) {
  const game = createInitialGameState(`t_self_move_${name.replace(/\W+/g, '_').toLowerCase()}`);
  game.applyEvent({ type: 'join', playerId: p1, name: 'P1' });
  game.applyEvent({ type: 'join', playerId: p2, name: 'P2' });
  (game.state as any).zones = {
    [p1]: { hand: [], handCount: 0, graveyard: [], graveyardCount: 0, library: [], libraryCount: 0, exile: [], exileCount: 0 },
    [p2]: { hand: [], handCount: 0, graveyard: [], graveyardCount: 0, library: [], libraryCount: 0, exile: [], exileCount: 0 },
  };
  (game.state as any).battlefield = [];
  const cardId = 'self_move_card';
  (game.state as any).stack = [
    {
      id: 'stack_self_move_1',
      type: 'spell',
      controller: p1,
      card: { id: cardId, name, type_line: typeLine, oracle_text: oracleText, mana_cost: '{2}{U}', owner: p1 },
      targets: [],
    },
  ] as any;
  const lifeBefore = Number((game.state as any).life?.[p1] ?? 0);
  game.resolveTopOfStack();
  const state = game.state as any;
  const z = state.zones[p1];
  const ids = (cards: any) => (Array.isArray(cards) ? cards : []).map((c: any) => String(c?.id || ''));
  const gaps = (Array.isArray(state.oracleAutomationGaps) ? state.oracleAutomationGaps : [])
    .filter((g: any) => String(g?.sourceName || '') === name);
  const library = ids(((game as any).libraries?.get?.(p1)) || z.library);
  return { game, state, z, cardId, ids, gaps, library, lifeGained: Number(state.life?.[p1] ?? 0) - lifeBefore };
}

describe('resolving spell moves itself (CR 608.2n)', () => {
  it('parses the self-move clauses and nothing else', () => {
    expect(parseResolvingSpellSelfMove('exile', 'Exile this permanent')).toEqual({ destination: 'exile' });
    expect(parseResolvingSpellSelfMove('exile', 'Exile this permanent with three time counters on it.'))
      .toEqual({ destination: 'exile', timeCounters: 3 });
    expect(parseResolvingSpellSelfMove('move_zone', "Shuffle this permanent into its owner's library"))
      .toEqual({ destination: 'library_shuffle' });
    expect(parseResolvingSpellSelfMove('move_zone', "Put this permanent on the bottom of its owner's library"))
      .toEqual({ destination: 'library_bottom' });
    expect(parseResolvingSpellSelfMove('move_zone', "return this permanent to its owner's hand"))
      .toEqual({ destination: 'hand' });
    expect(parseResolvingSpellSelfMove('exile', 'Exile target creature')).toBeNull();
    expect(parseResolvingSpellSelfMove('move_zone', "Shuffle target card into its owner's library")).toBeNull();
  });

  it('Exile ~: the spell goes to exile, not the graveyard, and no automation gap is left', () => {
    const r = setup('Test Wish', 'Sorcery', 'You gain 3 life. Exile Test Wish.');
    expect(r.lifeGained).toBe(3);
    expect(r.ids(r.z.exile)).toContain(r.cardId);
    expect(r.ids(r.z.graveyard)).not.toContain(r.cardId);
    expect(r.ids(r.state.stack)).not.toContain('stack_self_move_1');
    expect(r.gaps).toEqual([]);
    expect(r.state.resolvingSpellSelfMove).toBeUndefined();
  });

  it('Exile ~ with three time counters on it: a suspend card ends up suspended', () => {
    const r = setup(
      'Test Refrain',
      'Sorcery',
      'You gain 2 life. Exile Test Refrain with three time counters on it.\nSuspend 3—{2}{U} (Rather than cast this card from your hand, you may pay {2}{U} and exile it with three time counters on it. At the beginning of your upkeep, remove a time counter. When the last is removed, you may cast it without paying its mana cost.)',
    );
    expect(r.lifeGained).toBe(2);
    const exiled = (r.z.exile || []).find((c: any) => c?.id === r.cardId);
    expect(exiled).toBeTruthy();
    expect(exiled.timeCounters).toBe(3);
    expect(exiled.isSuspended).toBe(true);
    expect(r.ids(r.z.graveyard)).not.toContain(r.cardId);
    expect(r.gaps).toEqual([]);
  });

  it("Shuffle ~ into its owner's library: the spell goes into the library", () => {
    const r = setup('Test Beacon', 'Instant', "You gain 1 life. Shuffle Test Beacon into its owner's library.");
    expect(r.lifeGained).toBe(1);
    expect(r.library).toContain(r.cardId);
    expect(r.z.libraryCount).toBe(1);
    expect(r.ids(r.z.graveyard)).not.toContain(r.cardId);
    expect(r.gaps).toEqual([]);
  });

  it("Put ~ on the bottom of its owner's library: the spell goes into the library", () => {
    const r = setup('Test Sacrament', 'Instant', "You gain 1 life. Put Test Sacrament on the bottom of its owner's library.");
    expect(r.lifeGained).toBe(1);
    expect(r.library).toContain(r.cardId);
    expect(r.ids(r.z.graveyard)).not.toContain(r.cardId);
    expect(r.gaps).toEqual([]);
  });

  it("Return ~ to its owner's hand: the spell goes back to hand", () => {
    const r = setup('Test Recall', 'Sorcery', "You gain 1 life. Return Test Recall to its owner's hand.");
    expect(r.lifeGained).toBe(1);
    expect(r.ids(r.z.hand)).toContain(r.cardId);
    expect(r.ids(r.z.graveyard)).not.toContain(r.cardId);
    expect(r.gaps).toEqual([]);
  });

  it('a spell with no self-move instruction still goes to the graveyard', () => {
    const r = setup('Test Tonic', 'Instant', 'You gain 1 life.');
    expect(r.lifeGained).toBe(1);
    expect(r.ids(r.z.graveyard)).toContain(r.cardId);
    expect(r.ids(r.z.exile)).not.toContain(r.cardId);
    expect(r.state.resolvingSpellSelfMove).toBeUndefined();
  });
});
