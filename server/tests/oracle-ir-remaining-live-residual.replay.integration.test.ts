import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { initDb, createGameIfNotExists, deleteGame, getEvents } from '../src/db/index.js';
import { createInitialGameState } from '../src/state/index.js';
import { ensureGame } from '../src/socket/util.js';
import { applyOracleIRStepsOnServer } from '../src/state/modules/oracleIrServerZoneSync.js';
import { parseOracleTextToIR } from '../../rules-engine/src/oracleIRParser.js';
import { extractModalModesForSpellCast } from '../src/utils/oraclePromptContext.js';
import '../src/state/modules/priority.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';
import { games } from '../src/socket/socket.js';

const usedGameIds = new Set<string>();

function emptyZones() {
  const zone = () => ({ hand: [], handCount: 0, graveyard: [], graveyardCount: 0, library: [], libraryCount: 0, exile: [], exileCount: 0 });
  return { p1: zone(), p2: zone() };
}

function setupLiveGame(gameId: string) {
  usedGameIds.add(gameId);
  createGameIfNotExists(gameId, 'commander', 40);
  const game = ensureGame(gameId)!;
  const state = game.state as any;
  state.players = [
    { id: 'p1', name: 'P1', spectator: false, life: 40, hand: [], library: [{ id: 'p1l1', name: 'Plains', type_line: 'Basic Land — Plains' }], graveyard: [], exile: [] },
    { id: 'p2', name: 'P2', spectator: false, life: 40, hand: [], library: [{ id: 'p2l1', name: 'Forest', type_line: 'Basic Land — Forest' }], graveyard: [], exile: [] },
  ];
  state.life = { p1: 40, p2: 40 };
  state.startingLife = 40;
  state.turnPlayer = 'p1';
  state.activePlayer = 'p1';
  state.priority = 'p1';
  state.phase = 'precombatMain';
  state.step = 'MAIN1';
  state.turnNumber = 3;
  state.stack = [];
  state.battlefield = [];
  state.zones = emptyZones();
  state.manaPool = {
    p1: { white: 0, blue: 0, black: 0, red: 0, green: 0, colorless: 0 },
    p2: { white: 0, blue: 0, black: 0, red: 0, green: 0, colorless: 0 },
  };
  (game as any).libraries = new Map([
    ['p1', [{ id: 'p1l1', name: 'Plains', type_line: 'Basic Land — Plains' }]],
    ['p2', [{ id: 'p2l1', name: 'Forest', type_line: 'Basic Land — Forest' }]],
  ]);
  return game;
}

function flatten(steps: readonly any[]): any[] {
  const out: any[] = [];
  for (const step of steps || []) {
    out.push(step);
    if (Array.isArray(step.steps)) out.push(...flatten(step.steps));
    if (Array.isArray(step.elseSteps)) out.push(...flatten(step.elseSteps));
    if (Array.isArray(step.modes)) {
      for (const mode of step.modes) out.push(...flatten(mode.steps || []));
    }
  }
  return out;
}

describe('remaining live residual effects survive reload', () => {
  const savedSpell = process.env.ORACLE_IR_SPELL_PRIMARY;
  const savedTrigger = process.env.ORACLE_IR_TRIGGER_PRIMARY;

  beforeAll(async () => {
    await initDb();
  });

  afterEach(async () => {
    if (savedSpell === undefined) delete process.env.ORACLE_IR_SPELL_PRIMARY;
    else process.env.ORACLE_IR_SPELL_PRIMARY = savedSpell;
    if (savedTrigger === undefined) delete process.env.ORACLE_IR_TRIGGER_PRIMARY;
    else process.env.ORACLE_IR_TRIGGER_PRIMARY = savedTrigger;
    for (const id of usedGameIds) {
      ResolutionQueueManager.removeQueue(id);
      games.delete(id as any);
      await deleteGame(id);
    }
    usedGameIds.clear();
  });

  it('does not treat an opponent-chooses-one spell as a caster modal', () => {
    process.env.ORACLE_IR_SPELL_PRIMARY = '1';
    const modal = extractModalModesForSpellCast(
      "An opponent chooses one —\n• You draw three cards.\n• You destroy up to two target creatures that player controls. They can't be regenerated. That player draws up to three cards.",
      'Fatal Lore',
    );
    expect(modal).toBeUndefined();
  });

  it('saves Aether Gust library tuck', () => {
    process.env.ORACLE_IR_SPELL_PRIMARY = '1';
    const gameId = 'remaining_live_aether_gust_replay';
    const game = setupLiveGame(gameId);
    const state = game.state as any;
    state.battlefield = [{
      id: 'bear1',
      controller: 'p2',
      owner: 'p2',
      card: { id: 'bear1c', name: 'Grizzly Bears', type_line: 'Creature — Bear', colors: ['G'] },
    }];
    const fromIndex = getEvents(gameId).length;
    const steps = parseOracleTextToIR(
      "Choose target spell or permanent that's red or green. Its owner puts it on their choice of the top or bottom of their library.",
      'Aether Gust',
    ).abilities.flatMap((ability) => ability.steps || []);
    applyOracleIRStepsOnServer(game as any, game.state as any, steps as any, {
      controllerId: 'p1',
      sourceName: 'Aether Gust',
      targetPermanentId: 'bear1',
      targetCreatureId: 'bear1',
    } as any, { allowOptional: false }, { controller: 'p1' as any });
    expect((game.state as any).battlefield.some((perm: any) => perm.id === 'bear1')).toBe(false);
    const saved = getEvents(gameId).slice(fromIndex);
    expect(saved.length).toBeGreaterThan(0);

    const replayGame = createInitialGameState(`${gameId}_replay`);
    const rs = replayGame.state as any;
    rs.players = [
      { id: 'p1', name: 'P1', spectator: false, life: 40, hand: [], library: [], graveyard: [], exile: [] },
      { id: 'p2', name: 'P2', spectator: false, life: 40, hand: [], library: [{ id: 'p2l1', name: 'Forest' }], graveyard: [], exile: [] },
    ];
    rs.battlefield = [{
      id: 'bear1',
      controller: 'p2',
      owner: 'p2',
      card: { id: 'bear1c', name: 'Grizzly Bears', type_line: 'Creature — Bear', colors: ['G'] },
    }];
    replayGame.replay!(saved.map((event: any) => ({ type: event.type, ...(event.payload || {}) })) as any);
    expect((rs.battlefield || []).some((perm: any) => perm.id === 'bear1')).toBe(false);
  });

  it("saves Dawn's Reflection extra mana", () => {
    process.env.ORACLE_IR_TRIGGER_PRIMARY = '1';
    const gameId = 'remaining_live_dawns_reflection_replay';
    const game = setupLiveGame(gameId);
    const state = game.state as any;
    state.battlefield = [
      { id: 'land1', controller: 'p2', owner: 'p2', card: { id: 'land1c', name: 'Forest', type_line: 'Basic Land — Forest' } },
      { id: 'dawn1', controller: 'p1', owner: 'p1', attachedTo: 'land1', card: { id: 'dawn1c', name: "Dawn's Reflection", type_line: 'Enchantment — Aura' } },
    ];
    const fromIndex = getEvents(gameId).length;
    const steps = flatten(parseOracleTextToIR(
      'Enchant land\nWhenever enchanted land is tapped for mana, its controller adds an additional two mana in any combination of colors.',
      "Dawn's Reflection",
    ).abilities.flatMap((ability) => ability.steps || [])).filter((step) => step.kind === 'add_mana');
    applyOracleIRStepsOnServer(game as any, game.state as any, steps as any, {
      controllerId: 'p1',
      sourceId: 'dawn1',
      sourceName: "Dawn's Reflection",
      targetPermanentId: 'land1',
      selectorContext: { chosenMana: '{G}{G}', targetPermanentId: 'land1' },
    } as any, { allowOptional: false }, { controller: 'p1' as any });
    expect(Number((game.state as any).manaPool?.p2?.green || 0)).toBe(2);
    const saved = getEvents(gameId).slice(fromIndex);
    expect(saved.some((event: any) => /mana/i.test(String(event.type || '')))).toBe(true);

    const replayGame = createInitialGameState(`${gameId}_replay`);
    const rs = replayGame.state as any;
    rs.players = [
      { id: 'p1', name: 'P1', spectator: false, life: 40 },
      { id: 'p2', name: 'P2', spectator: false, life: 40 },
    ];
    rs.manaPool = {
      p1: { white: 0, blue: 0, black: 0, red: 0, green: 0, colorless: 0 },
      p2: { white: 0, blue: 0, black: 0, red: 0, green: 0, colorless: 0 },
    };
    replayGame.replay!(saved.map((event: any) => ({ type: event.type, ...(event.payload || {}) })) as any);
    expect(Number(rs.manaPool?.p2?.green || 0)).toBe(2);
  });
});
