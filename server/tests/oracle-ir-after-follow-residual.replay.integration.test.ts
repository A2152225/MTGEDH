import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { initDb, createGameIfNotExists, deleteGame, getEvents } from '../src/db/index.js';
import { createInitialGameState } from '../src/state/index.js';
import { ensureGame } from '../src/socket/util.js';
import { applyOracleIRStepsOnServer } from '../src/state/modules/oracleIrServerZoneSync.js';
import { parseOracleTextToIR } from '../../rules-engine/src/oracleIRParser.js';
import '../src/state/modules/priority.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';
import { games } from '../src/socket/socket.js';
import { creatureHasMustBlockEachCombat } from '../src/socket/combat-handlers/combatMustBlockEachCombat.js';

const usedGameIds = new Set<string>();

function setupLiveGame(gameId: string) {
  usedGameIds.add(gameId);
  createGameIfNotExists(gameId, 'commander', 40);
  const game = ensureGame(gameId)!;
  const state = game.state as any;
  state.players = [
    { id: 'p1', name: 'P1', spectator: false, life: 40, hand: [], library: [], graveyard: [], exile: [] },
    { id: 'p2', name: 'P2', spectator: false, life: 40, hand: [], library: [], graveyard: [], exile: [] },
  ];
  state.life = { p1: 40, p2: 40 };
  state.startingLife = 40;
  state.turnPlayer = 'p1';
  state.battlefield = [];
  state.stack = [];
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

describe('after follow residual effects survive reload', () => {
  beforeAll(async () => {
    await initDb();
  });

  afterEach(async () => {
    for (const id of usedGameIds) {
      ResolutionQueueManager.removeQueue(id);
      games.delete(id as any);
      await deleteGame(id);
    }
    usedGameIds.clear();
  });

  it('saves Kassandra named-card battlefield entry', () => {
    process.env.ORACLE_IR_TRIGGER_PRIMARY = '1';
    const gameId = 'after_follow_kassandra_replay';
    const game = setupLiveGame(gameId);
    const state = game.state as any;
    state.players[0].graveyard = [{ id: 'spear1', name: 'The Spear of Leonidas', type_line: 'Legendary Artifact — Equipment' }];
    const fromIndex = getEvents(gameId).length;
    const steps = flatten(parseOracleTextToIR(
      'Haste\nWhen Kassandra enters, search your graveyard, hand, and library for a card named The Spear of Leonidas, put it onto the battlefield, then shuffle.\nWhenever a creature you control with a legendary Equipment attached to it deals combat damage to a player, draw a card.',
      'Kassandra, Eagle Bearer',
    ).abilities.flatMap((ability) => ability.steps || [])).filter((step) => step.kind === 'search_named_card_from_zones');
    applyOracleIRStepsOnServer(game as any, game.state as any, steps as any, {
      controllerId: 'p1',
      sourceName: 'Kassandra, Eagle Bearer',
    } as any, { allowOptional: false }, { controller: 'p1' as any });
    expect(((game.state as any).battlefield || []).some((perm: any) => String(perm?.card?.name || perm?.name) === 'The Spear of Leonidas')).toBe(true);
    const saved = getEvents(gameId).slice(fromIndex);
    expect(saved.some((event: any) => /ZoneMove|putCard|battlefield/i.test(String(event.type || '')))).toBe(true);

    const replayGame = createInitialGameState(`${gameId}_replay`);
    const rs = replayGame.state as any;
    rs.players = [
      { id: 'p1', name: 'P1', spectator: false, life: 40, graveyard: [{ id: 'spear1', name: 'The Spear of Leonidas', type_line: 'Legendary Artifact — Equipment' }] },
      { id: 'p2', name: 'P2', spectator: false, life: 40 },
    ];
    rs.battlefield = [];
    replayGame.replay!(saved.map((event: any) => ({ type: event.type, ...(event.payload || {}) })) as any);
    expect((rs.battlefield || []).some((perm: any) => String(perm?.card?.name || perm?.name) === 'The Spear of Leonidas')).toBe(true);
  });

  it('saves Procrastinate twice-X stun counters', () => {
    process.env.ORACLE_IR_SPELL_PRIMARY = '1';
    const gameId = 'after_follow_procrastinate_replay';
    const game = setupLiveGame(gameId);
    const state = game.state as any;
    state.battlefield = [{ id: 'bear1', controller: 'p2', card: { name: 'Grizzly Bears', type_line: 'Creature — Bear' } }];
    const fromIndex = getEvents(gameId).length;
    const steps = flatten(parseOracleTextToIR(
      'Tap target creature. Put twice X stun counters on it. (If a permanent with a stun counter would become untapped, remove one from it instead.)',
      'Procrastinate',
    ).abilities.flatMap((ability) => ability.steps || [])).filter((step) => step.kind === 'add_counter');
    applyOracleIRStepsOnServer(game as any, game.state as any, steps as any, {
      controllerId: 'p1',
      sourceName: 'Procrastinate',
      xValue: 2,
      targetCreatureId: 'bear1',
      selectorContext: { chosenObjectIds: ['bear1'] },
    } as any, { allowOptional: false }, { controller: 'p1' as any });
    const liveBear = ((game.state as any).battlefield || []).find((perm: any) => perm.id === 'bear1');
    expect(Number(liveBear?.counters?.stun || 0)).toBe(4);
    const saved = getEvents(gameId).slice(fromIndex);
    expect(saved.some((event: any) => /counter/i.test(String(event.type || '')))).toBe(true);

    const replayGame = createInitialGameState(`${gameId}_replay`);
    const rs = replayGame.state as any;
    rs.players = [
      { id: 'p1', name: 'P1', spectator: false, life: 40 },
      { id: 'p2', name: 'P2', spectator: false, life: 40 },
    ];
    rs.battlefield = [{ id: 'bear1', controller: 'p2', card: { name: 'Grizzly Bears', type_line: 'Creature — Bear' } }];
    replayGame.replay!(saved.map((event: any) => ({ type: event.type, ...(event.payload || {}) })) as any);
    const replayBear = (rs.battlefield || []).find((perm: any) => perm.id === 'bear1');
    expect(Number(replayBear?.counters?.stun || 0)).toBe(4);
  });

  it('saves each-creature blocks-this-turn stamps', () => {
    process.env.ORACLE_IR_SPELL_PRIMARY = '1';
    const gameId = 'after_follow_must_block_replay';
    const game = setupLiveGame(gameId);
    const state = game.state as any;
    state.battlefield = [
      { id: 'bear1', controller: 'p1', card: { name: 'Grizzly Bears', type_line: 'Creature — Bear' } },
      { id: 'bear2', controller: 'p2', card: { name: 'Runeclaw Bear', type_line: 'Creature — Bear' } },
    ];
    const fromIndex = getEvents(gameId).length;
    const steps = flatten(parseOracleTextToIR(
      'Choose one —\n• Threaten the Merchant — Each creature blocks this turn if able.\n• Bribe the Guards — You create a Treasure token for each opponent who was dealt damage this turn. (It\'s an artifact with "{T}, Sacrifice this token: Add one mana of any color.")',
      "You've Been Caught Stealing",
    ).abilities.flatMap((ability) => ability.steps || [])).filter((step) => step.kind === 'grant_temporary_ability');
    applyOracleIRStepsOnServer(game as any, game.state as any, steps as any, {
      controllerId: 'p1',
      sourceName: "You've Been Caught Stealing",
    } as any, { allowOptional: false }, { controller: 'p1' as any });
    expect(((game.state as any).battlefield || []).every((perm: any) => creatureHasMustBlockEachCombat(perm, (game.state as any).battlefield || []))).toBe(true);
    const saved = getEvents(gameId).slice(fromIndex);
    expect(saved.length).toBeGreaterThan(0);

    const replayGame = createInitialGameState(`${gameId}_replay`);
    const rs = replayGame.state as any;
    rs.players = [
      { id: 'p1', name: 'P1', spectator: false, life: 40 },
      { id: 'p2', name: 'P2', spectator: false, life: 40 },
    ];
    rs.battlefield = [
      { id: 'bear1', controller: 'p1', card: { name: 'Grizzly Bears', type_line: 'Creature — Bear' } },
      { id: 'bear2', controller: 'p2', card: { name: 'Runeclaw Bear', type_line: 'Creature — Bear' } },
    ];
    replayGame.replay!(saved.map((event: any) => ({ type: event.type, ...(event.payload || {}) })) as any);
    expect((rs.battlefield || []).every((perm: any) => creatureHasMustBlockEachCombat(perm, rs.battlefield || []))).toBe(true);
  });

  it('saves Eternal Dominion opponent-library exile', () => {
    process.env.ORACLE_IR_SPELL_PRIMARY = '1';
    const gameId = 'after_follow_eternal_dominion_replay';
    const game = setupLiveGame(gameId);
    const state = game.state as any;
    state.players[1].library = [{ id: 'bear1', name: 'Grizzly Bears', type_line: 'Creature — Bear' }];
    const fromIndex = getEvents(gameId).length;
    const steps = flatten(parseOracleTextToIR(
      "Search target opponent's library for an artifact, creature, enchantment, or land card. Put that card onto the battlefield under your control. Then that player shuffles.\nEpic (For the rest of the game, you can't cast spells. At the beginning of each of your upkeeps, copy this spell except for its epic ability. You may choose a new target for the copy.)",
      'Eternal Dominion',
    ).abilities.flatMap((ability) => ability.steps || [])).filter((step) => step.kind === 'search_library');
    applyOracleIRStepsOnServer(game as any, game.state as any, steps as any, {
      controllerId: 'p1',
      sourceName: 'Eternal Dominion',
      targetOpponentId: 'p2',
      interactivePlayerChoices: false,
    } as any, { allowOptional: false }, { controller: 'p1' as any });
    expect((((game.state as any).players || []).find((player: any) => player.id === 'p2')?.exile || []).some((card: any) => card.id === 'bear1')).toBe(true);
    const saved = getEvents(gameId).slice(fromIndex);
    expect(saved.some((event: any) => /ZoneMove|exile|library/i.test(String(event.type || '')))).toBe(true);

    const replayGame = createInitialGameState(`${gameId}_replay`);
    const rs = replayGame.state as any;
    const library = [{ id: 'bear1', name: 'Grizzly Bears', type_line: 'Creature — Bear' }];
    rs.players = [
      { id: 'p1', name: 'P1', spectator: false, life: 40, library: [], exile: [] },
      { id: 'p2', name: 'P2', spectator: false, life: 40, library, exile: [] },
    ];
    rs.zones = {
      p1: { hand: [], graveyard: [], exile: [], library: [] },
      p2: { hand: [], graveyard: [], exile: [], library: [...library] },
    };
    replayGame.libraries.set('p2', [...library]);
    replayGame.replay!(saved.map((event: any) => ({ type: event.type, ...(event.payload || {}) })) as any);
    const replayExile = [
      ...(((rs.players || []).find((player: any) => player.id === 'p2')?.exile || []) as any[]),
      ...((rs.zones?.p2?.exile || []) as any[]),
    ];
    expect(replayExile.some((card: any) => card.id === 'bear1')).toBe(true);
  });
});
