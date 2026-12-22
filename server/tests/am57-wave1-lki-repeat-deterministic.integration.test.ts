import { describe, expect, it } from 'vitest';
import { parseOracleTextToIR } from '../../rules-engine/src/oracleIRParser.js';
import { applyOracleIRStepsToGameState } from '../../rules-engine/src/oracleIRExecutor.js';
import { attachOracleIrResumeMetadata } from '../src/state/modules/oracleIrServerPromptResumeUtils.js';
import { maybeApplyOracleIrChoiceStepFromResolution } from '../src/state/modules/oracleIrServerZoneSync-handlers/oracleIrServerMaybeApplyChoiceStep.js';
import { applyOracleIRUncategorizedSpellFallback } from '../src/state/modules/oracleIrUncategorizedSpellFallback.js';
import type { GameState, PlayerID } from '../../shared/src/index.js';

function makeBaseState(): GameState {
  const p1 = { id: 'p1' as PlayerID, name: 'P1', life: 40, hand: [], graveyard: [], library: [], exile: [], battlefield: [] };
  const p2 = { id: 'p2' as PlayerID, name: 'P2', life: 40, hand: [], graveyard: [], library: [], exile: [], battlefield: [] };
  return {
    id: 'test-am57-w1',
    format: 'commander',
    players: [p1, p2],
    zones: {
      p1: { hand: p1.hand, graveyard: p1.graveyard, library: p1.library, exile: p1.exile, handCount: 0, graveyardCount: 0, libraryCount: 0, exileCount: 0 },
      p2: { hand: p2.hand, graveyard: p2.graveyard, library: p2.library, exile: p2.exile, handCount: 0, graveyardCount: 0, libraryCount: 0, exileCount: 0 },
    },
    battlefield: [],
    stack: [],
    turnPlayer: 'p1',
    activePlayerIndex: 0,
    phase: 'precombatMain',
    step: 'main1',
    turnNumber: 1,
    startingLife: 40,
    life: { p1: 40, p2: 40 },
  } as unknown as GameState;
}

describe('AM-57 Wave 1: LKI resume, dedicated-prompt fallback skip, repeat-process loops, and deterministic choices', () => {
  it('preserves lastSacrificedPermanents across library-search choice resume (Eye of Yawgmoth)', () => {
    const ir = parseOracleTextToIR(
      "{3}, {T}, Sacrifice a creature: Reveal a number of cards from the top of your library equal to the sacrificed creature's power. Put one into your hand and exile the rest.",
      'Eye of Yawgmoth',
    );
    const lookStep = ir.abilities[0].steps[0];
    const state = makeBaseState();
    const lib = [
      { id: 'c1', name: 'Forest', type_line: 'Basic Land — Forest' },
      { id: 'c2', name: 'Swamp', type_line: 'Basic Land — Swamp' },
      { id: 'c3', name: 'Plains', type_line: 'Basic Land — Plains' },
    ];
    (state.players[0] as any).library.push(...lib);
    (state.zones as any).p1.libraryCount = lib.length;
    const sacrificedSnap = { id: 'bears-1', name: 'Grizzly Bears', power: 2, toughness: 2, typeLine: 'creature — bear' };

    const stepPayload = attachOracleIrResumeMetadata(
      {
        type: 'library_search',
        playerId: 'p1',
        sourceId: 'eye-1',
        sourceName: 'Eye of Yawgmoth',
        oracleIrChoiceStepJson: JSON.stringify([lookStep]),
        oracleIrControllerId: 'p1',
        oracleIrSourceId: 'eye-1',
        oracleIrSourceName: 'Eye of Yawgmoth',
      },
      { state, appliedSteps: [], skippedSteps: [], automationGaps: [], pendingOptionalSteps: [], log: [] } as any,
      {
        controller: 'p1' as PlayerID,
        sourceId: 'eye-1',
        sourceName: 'Eye of Yawgmoth',
        irCtx: {
          controllerId: 'p1' as PlayerID,
          sourceId: 'eye-1',
          sourceName: 'Eye of Yawgmoth',
          lastSacrificedPermanents: [sacrificedSnap],
        } as any,
      },
    );

    const ctx: any = {
      gameId: 'test-am57-w1',
      state,
      libraries: new Map([['p1', [...lib]], ['p2', []]]),
      bumpSeq: () => {},
    };
    const resumed = maybeApplyOracleIrChoiceStepFromResolution(ctx, stepPayload, { selections: ['c1'] });
    expect(resumed).not.toBeNull();
    expect(resumed!.automationGaps).toEqual([]);
    expect((ctx.state.zones.p1.hand || []).some((c: any) => c.id === 'c1')).toBe(true);
  });

  it('skips uncategorized IR fallback for Dance with Calamity (owned by dedicated prompt)', () => {
    const state = makeBaseState();
    const ctx: any = { gameId: 'test-am57-w1', state, libraries: new Map([['p1', []], ['p2', []]]), bumpSeq: () => {} };
    const applied = applyOracleIRUncategorizedSpellFallback(
      ctx,
      'p1' as PlayerID,
      'Dance with Calamity',
      'Shuffle your library. As many times as you choose, you may exile the top card of your library. If the total mana value of the cards exiled this way is 13 or less, you may cast any number of spells from among those cards without paying their mana costs.',
      'dwc-1',
      undefined,
      undefined,
      false,
      undefined,
      'spell',
    );
    expect(applied).toBe(0);
    expect((state as any).oracleIrAutomationGaps || []).toEqual([]);
  });

  it('evaluates "two cards that share a color were milled this way" and repeats (Grindstone)', () => {
    const ir = parseOracleTextToIR(
      '{3}, {T}: Target player mills two cards. If two cards that share a color were milled this way, repeat this process.',
      'Grindstone',
    );
    const state = makeBaseState();
    (state.players[1] as any).library.push(
      { id: 'r1', name: 'Shock', colors: ['R'], mana_cost: '{R}', type_line: 'Instant' },
      { id: 'r2', name: 'Bolt', colors: ['R'], mana_cost: '{R}', type_line: 'Instant' },
      { id: 'u1', name: 'Opt', colors: ['U'], mana_cost: '{U}', type_line: 'Instant' },
      { id: 'g1', name: 'Giant Growth', colors: ['G'], mana_cost: '{G}', type_line: 'Instant' },
      { id: 'w1', name: 'Plains', colors: [], mana_cost: '', type_line: 'Basic Land — Plains' },
    );
    const res = applyOracleIRStepsToGameState(state, ir.abilities[0].steps, {
      controllerId: 'p1' as PlayerID,
      sourceId: 'gs-1',
      sourceName: 'Grindstone',
      targetPlayerId: 'p2' as PlayerID,
      selectorContext: { targetPlayerId: 'p2' as PlayerID },
    });
    expect(res.automationGaps).toEqual([]);
    // First 2 share red -> repeats once -> next 2 are U and G (no shared color) -> stops at 4 milled
    expect((res.state.players[1] as any).graveyard.length).toBe(4);
    expect((res.state.players[1] as any).library.length).toBe(1);
  });

  it('hydrates and loops "If you do, repeat this process" (Primal Surge)', () => {
    const ir = parseOracleTextToIR(
      "Exile the top card of your library. If it's a permanent card, you may put it onto the battlefield. If you do, repeat this process.",
      'Primal Surge',
    );
    const state = makeBaseState();
    (state.players[0] as any).library.push(
      { id: 'p1-land', name: 'Forest', type_line: 'Basic Land — Forest' },
      { id: 'p1-cr', name: 'Grizzly Bears', type_line: 'Creature — Bear', power: '2', toughness: '2' },
      { id: 'p1-inst', name: 'Shock', type_line: 'Instant' },
      { id: 'p1-rest', name: 'Mountain', type_line: 'Basic Land — Mountain' },
    );
    const res = applyOracleIRStepsToGameState(state, ir.abilities[0].steps, {
      controllerId: 'p1' as PlayerID,
      sourceId: 'ps-1',
      sourceName: 'Primal Surge',
    }, { allowOptional: true });
    expect(res.automationGaps).toEqual([]);
    expect((res.state.battlefield || []).length).toBe(2);
    expect((res.state.players[0] as any).exile.some((c: any) => c.id === 'p1-inst')).toBe(true);
    expect((res.state.players[0] as any).library.length).toBe(1);
  });

  it('treats turn-long vote control as a continuous effect, not a player_choice gap (Illusion of Choice)', () => {
    const ir = parseOracleTextToIR('You choose how each player votes this turn.\nDraw a card.', 'Illusion of Choice');
    const state = makeBaseState();
    (state.players[0] as any).library.push({ id: 'd1', name: 'Island', type_line: 'Basic Land — Island' });
    const res = applyOracleIRStepsToGameState(state, ir.abilities.flatMap((a) => a.steps), {
      controllerId: 'p1' as PlayerID,
      sourceId: 'ioc-1',
      sourceName: 'Illusion of Choice',
    });
    expect(res.automationGaps).toEqual([]);
    expect((res.state.players[0] as any).hand.length).toBe(1);
  });

  it('treats tie-breaker reminder clause as non-blocking (Tariff)', () => {
    const ir = parseOracleTextToIR(
      "Each player sacrifices the creature they control with the greatest mana value unless they pay that creature's mana cost. If two or more creatures a player controls are tied for greatest, that player chooses one.",
      'Tariff',
    );
    const state = makeBaseState();
    (state.battlefield as any[]).push(
      { id: 'b1', controller: 'p1', owner: 'p1', card: { id: 'c-b1', name: 'Grizzly Bears', type_line: 'Creature — Bear', cmc: 2, mana_cost: '{1}{G}' } },
    );
    const res = applyOracleIRStepsToGameState(state, ir.abilities.flatMap((a) => a.steps), {
      controllerId: 'p1' as PlayerID,
      sourceId: 'tar-1',
      sourceName: 'Tariff',
    });
    expect(res.automationGaps).toEqual([]);
  });

  it('resolves "An opponent chooses a card at random in your graveyard" deterministically (Search for Survivors)', () => {
    const ir = parseOracleTextToIR(
      "Reorder your graveyard at random. An opponent chooses a card at random in your graveyard. If it's a creature card, put it onto the battlefield. Otherwise, exile it.",
      'Search for Survivors',
    );
    const state = makeBaseState();
    (state.players[0] as any).graveyard.push({ id: 'g-cr', name: 'Grizzly Bears', type_line: 'Creature — Bear', power: '2', toughness: '2' });
    const res = applyOracleIRStepsToGameState(state, ir.abilities.flatMap((a) => a.steps), {
      controllerId: 'p1' as PlayerID,
      sourceId: 'sfs-1',
      sourceName: 'Search for Survivors',
    });
    expect(res.automationGaps).toEqual([]);
    expect((res.state.battlefield || []).some((p: any) => p?.card?.id === 'g-cr')).toBe(true);
  });

  it('evaluates "If you reveal three cards with different names" and picks one at random to hand (Signal the Clans)', () => {
    const ir = parseOracleTextToIR(
      'Search your library for three creature cards and reveal them. If you reveal three cards with different names, choose one of them at random and put that card into your hand. Shuffle the rest into your library.',
      'Signal the Clans',
    );
    const state = makeBaseState();
    (state.players[0] as any).library.push(
      { id: 'cr1', name: 'Llanowar Elves', type_line: 'Creature — Elf Druid' },
      { id: 'cr2', name: 'Grizzly Bears', type_line: 'Creature — Bear' },
      { id: 'cr3', name: 'Runeclaw Bear', type_line: 'Creature — Bear' },
    );
    const res = applyOracleIRStepsToGameState(state, ir.abilities.flatMap((a) => a.steps), {
      controllerId: 'p1' as PlayerID,
      sourceId: 'stc-1',
      sourceName: 'Signal the Clans',
      selectorContext: { chosenObjectIds: ['cr1', 'cr2', 'cr3'] },
    });
    expect(res.automationGaps).toEqual([]);
    expect((res.state.players[0] as any).hand.length).toBe(1);
    expect((res.state.players[0] as any).library.length).toBe(2);
  });
});
