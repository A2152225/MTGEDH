import { describe, expect, it } from 'vitest';
import { parseOracleTextToIR } from '../../rules-engine/src/oracleIRParser.js';
import { applyOracleIRStepsToGameState } from '../../rules-engine/src/oracleIRExecutor.js';
import { queueCopySpellStackPushFromOracleIRResult } from '../src/state/modules/oracleIrServerCopySpellSync.js';
import type { GameState, PlayerID } from '../../shared/src/index.js';

function makeBaseState(): GameState {
  const p1 = { id: 'p1' as PlayerID, name: 'P1', life: 40, hand: [], graveyard: [], library: [], exile: [], battlefield: [] };
  const p2 = { id: 'p2' as PlayerID, name: 'P2', life: 40, hand: [], graveyard: [], library: [], exile: [], battlefield: [] };
  return {
    id: 'test-am57-w2',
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

describe('AM-57 Wave 2: special move_zone selectors, stack-copy / cast-copy, named-card exile, and multi-player choices', () => {
  it('puts a looked-at card with the same name as a permanent onto the battlefield (Mitotic Manipulation)', () => {
    const ir = parseOracleTextToIR(
      'Look at the top seven cards of your library. You may put one of those cards onto the battlefield if it has the same name as a permanent. Put the rest on the bottom of your library in any order.',
      'Mitotic Manipulation',
    );
    const state = makeBaseState();
    (state.battlefield as any[]).push({
      id: 'bf-island', controller: 'p1', owner: 'p1',
      card: { id: 'c-bf-island', name: 'Island', type_line: 'Basic Land — Island' },
    });
    (state.players[0] as any).library.push(
      { id: 'l1', name: 'Opt', type_line: 'Instant' },
      { id: 'l2', name: 'Island', type_line: 'Basic Land — Island' },
      { id: 'l3', name: 'Cancel', type_line: 'Instant' },
    );
    const res = applyOracleIRStepsToGameState(state, ir.abilities.flatMap((a) => a.steps), {
      controllerId: 'p1' as PlayerID,
      sourceId: 'mm-1',
      sourceName: 'Mitotic Manipulation',
    }, { allowOptional: true });
    expect(res.automationGaps).toEqual([]);
    expect((res.state.battlefield || []).filter((p: any) => p?.card?.name === 'Island').length).toBe(2);
  });

  it('attaches Auras from hand/graveyard to newly created tokens (Liberated Livestock)', () => {
    const ir = parseOracleTextToIR(
      'When this creature dies, create a 1/1 white Cat creature token with lifelink, a 1/1 white Bird creature token with flying, and a 2/4 white Ox creature token. For each of those tokens, you may put an Aura card from your hand and/or graveyard onto the battlefield attached to it.',
      'Liberated Livestock',
    );
    const state = makeBaseState();
    (state.players[0] as any).hand.push({
      id: 'aura-1', name: 'Rancor', type_line: 'Enchantment — Aura', oracle_text: 'Enchant creature',
    });
    const res = applyOracleIRStepsToGameState(state, ir.abilities.flatMap((a) => a.steps), {
      controllerId: 'p1' as PlayerID,
      sourceId: 'll-1',
      sourceName: 'Liberated Livestock',
    }, { allowOptional: true });
    expect(res.automationGaps).toEqual([]);
    const auraOnBf = (res.state.battlefield || []).find((p: any) => p?.card?.id === 'aura-1');
    expect(auraOnBf).toBeDefined();
    expect(Boolean((auraOnBf as any)?.attachedTo)).toBe(true);
  });

  it('clears server_stack_copy_required gap when copy-X-times resolves with X=0 (Photon Blast Barrage)', () => {
    const ir = parseOracleTextToIR(
      'When you cast this spell, copy it X times. You may choose new targets for the copies.\nPhoton Blast Barrage deals 1 damage to target creature.',
      'Photon Blast Barrage',
    );
    const copyStep = ir.abilities[0].steps[0];
    const state = makeBaseState();
    const spellItem = { id: 'stack-pbb', type: 'spell', controller: 'p1', card: { id: 'pbb', name: 'Photon Blast Barrage' }, xValue: 0 };
    (state.stack as any[]).push(spellItem);
    const gap = {
      id: 'gap-pbb-1',
      stepKind: 'copy_spell',
      reasonCode: 'server_stack_copy_required',
      raw: copyStep.raw,
      metadata: {},
    };
    (state as any).oracleAutomationGaps = [gap];
    const ctx: any = { gameId: 'test-am57-w2', state, bumpSeq: () => {} };
    const bridged = queueCopySpellStackPushFromOracleIRResult(
      ctx,
      state,
      { state, appliedSteps: [], skippedSteps: [copyStep], automationGaps: [gap], pendingOptionalSteps: [], log: [] } as any,
      {
        controller: 'p1' as PlayerID,
        sourceId: 'stack-pbb',
        sourceName: 'Photon Blast Barrage',
        irCtx: { controllerId: 'p1' as PlayerID, sourceId: 'stack-pbb', xValue: 0 } as any,
        sourceItem: spellItem,
      },
    );
    expect(bridged).toBe(true);
    expect((state as any).oracleAutomationGaps).toBeUndefined();
  });

  it('auto-binds a legal target when copying an exiled damage spell without target (Mnemonic Deluge)', () => {
    const ir = parseOracleTextToIR(
      'Exile target instant or sorcery card from a graveyard. Copy that card three times. You may cast the copies without paying their mana costs. Exile Mnemonic Deluge.',
      'Mnemonic Deluge',
    );
    const state = makeBaseState();
    (state as any).manaPool = { p1: { white: 0, blue: 0, black: 0, red: 10, green: 0, colorless: 0 } };
    (state.players[1] as any).graveyard.push({
      id: 'bolt-1', name: 'Lightning Bolt', type_line: 'Instant', mana_cost: '{R}',
      oracle_text: 'Lightning Bolt deals 3 damage to any target.',
    });
    const res = applyOracleIRStepsToGameState(state, ir.abilities.flatMap((a) => a.steps), {
      controllerId: 'p1' as PlayerID,
      sourceId: 'md-1',
      sourceName: 'Mnemonic Deluge',
      sourceObjectType: 'spell',
      targetPermanentId: 'bolt-1',
      selectorContext: { targetPermanentId: 'bolt-1', chosenObjectIds: ['bolt-1'] },
    }, { allowOptional: true });
    expect(res.automationGaps).toEqual([]);
    expect(Math.min(Number((res.state.players[1] as any).life ?? 40), Number((res.state.life as any)?.p2 ?? 40))).toBeLessThan(40);
  });

  it('parses "Cast the copies if able without paying their mana costs" as grant_exile_permission and resolves without gaps (Spelltwine)', () => {
    const ir = parseOracleTextToIR(
      "Exile target instant or sorcery card from your graveyard and target instant or sorcery card from an opponent's graveyard. Copy those cards. Cast the copies if able without paying their mana costs. Exile Spelltwine.",
      'Spelltwine',
    );
    const steps = ir.abilities.flatMap((a) => a.steps);
    expect(steps.some((s) => s.kind === 'copy_spell' && (s as any).subject === 'this_spell')).toBe(false);
    const state = makeBaseState();
    (state.players[0] as any).graveyard.push({ id: 'opt-1', name: 'Opt', type_line: 'Instant', oracle_text: 'Draw a card.' });
    (state.players[1] as any).graveyard.push({ id: 'bolt-2', name: 'Lightning Bolt', type_line: 'Instant', mana_cost: '{R}', oracle_text: 'Lightning Bolt deals 3 damage to any target.' });
    (state.players[0] as any).library.push({ id: 'd1', name: 'Island', type_line: 'Basic Land — Island' });
    const res = applyOracleIRStepsToGameState(state, steps, {
      controllerId: 'p1' as PlayerID,
      sourceId: 'st-1',
      sourceName: 'Spelltwine',
      sourceObjectType: 'spell',
      selectorContext: { chosenObjectIds: ['opt-1', 'bolt-2'] },
    }, { allowOptional: true });
    expect(res.automationGaps).toEqual([]);
  });

  it('chooses a non-basic card from revealed hand and exiles all matching copies (Lobotomy)', () => {
    const ir = parseOracleTextToIR(
      "Target player reveals their hand, then you choose a card other than a basic land card from it. Search that player's graveyard, hand, and library for all cards with the same name as the chosen card and exile them. Then that player shuffles.",
      'Lobotomy',
    );
    const state = makeBaseState();
    (state.players[1] as any).hand.push(
      { id: 'h1', name: 'Island', type_line: 'Basic Land — Island' },
      { id: 'h2', name: 'Shock', type_line: 'Instant' },
    );
    (state.players[1] as any).library.push({ id: 'lib-shock', name: 'Shock', type_line: 'Instant' });
    const res = applyOracleIRStepsToGameState(state, ir.abilities.flatMap((a) => a.steps), {
      controllerId: 'p1' as PlayerID,
      sourceId: 'lob-1',
      sourceName: 'Lobotomy',
      targetPlayerId: 'p2' as PlayerID,
      selectorContext: { targetPlayerId: 'p2' as PlayerID },
    });
    expect(res.automationGaps).toEqual([]);
    expect((res.state.players[1] as any).exile.filter((c: any) => c.name === 'Shock').length).toBe(2);
  });

  it('resolves "Each opponent chooses fame or fortune" without recording a player_choice gap (Seize the Spotlight)', () => {
    const ir = parseOracleTextToIR(
      'Each opponent chooses fame or fortune. For each player who chose fame, gain control of a creature that player controls until end of turn. Untap those creatures and they gain haste until end of turn. For each player who chose fortune, you draw a card and create a Treasure token.',
      'Seize the Spotlight',
    );
    const state = makeBaseState();
    (state.players[0] as any).library.push({ id: 'd1', name: 'Mountain', type_line: 'Basic Land — Mountain' });
    const res = applyOracleIRStepsToGameState(state, ir.abilities.flatMap((a) => a.steps), {
      controllerId: 'p1' as PlayerID,
      sourceId: 'sts-1',
      sourceName: 'Seize the Spotlight',
    });
    expect(res.automationGaps).toEqual([]);
    expect((res.state.players[0] as any).hand.length).toBe(1);
  });

  it('chooses up to 1 artifact, 1 creature, and 1 land from the player to each player\'s left and destroys only those (Grenzo\'s Rebuttal)', () => {
    const ir = parseOracleTextToIR(
      'Create a 4/4 red Ogre creature token. Starting with you, each player chooses an artifact, a creature, and a land from among the permanents controlled by the player to their left. Destroy each permanent chosen this way.',
      "Grenzo's Rebuttal",
    );
    const state = makeBaseState();
    (state.battlefield as any[]).push(
      { id: 'p2-cr1', controller: 'p2', owner: 'p2', card: { id: 'c1', name: 'Grizzly Bears', type_line: 'Creature — Bear' } },
      { id: 'p2-cr2', controller: 'p2', owner: 'p2', card: { id: 'c2', name: 'Runeclaw Bear', type_line: 'Creature — Bear' } },
      { id: 'p2-land1', controller: 'p2', owner: 'p2', card: { id: 'c3', name: 'Forest', type_line: 'Basic Land — Forest' } },
    );
    const res = applyOracleIRStepsToGameState(state, ir.abilities.flatMap((a) => a.steps), {
      controllerId: 'p1' as PlayerID,
      sourceId: 'gr-1',
      sourceName: "Grenzo's Rebuttal",
    });
    expect(res.automationGaps).toEqual([]);
    // Only 1 of p2's 2 creatures should be destroyed, plus p2's 1 land
    expect((res.state.battlefield || []).filter((p: any) => p.controller === 'p2' && /creature/i.test(String(p?.card?.type_line || ''))).length).toBe(1);
  });
});
