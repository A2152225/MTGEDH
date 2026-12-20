import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { initDb, createGameIfNotExists, deleteGame, getEvents } from '../src/db/index.js';
import { createInitialGameState } from '../src/state/index.js';
import { ensureGame } from '../src/socket/util.js';
import { applyOracleIRStepsOnServer } from '../src/state/modules/oracleIrServerZoneSync.js';
import { parseOracleTextToIR } from '../../rules-engine/src/oracleIRParser.js';
import { applyDamagePreventionShieldsToPlayerDamage } from '../src/state/modules/preventionFollowUpQueue.js';
import { parseStaticEffectSpecsFromOraclePermanent } from '../src/state/modules/staticEffectSpecOracleParsing.js';
import '../src/state/modules/priority.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';
import { games } from '../src/socket/socket.js';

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
  }
  return out;
}

describe('follow live residual effects survive reload', () => {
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

  it('saves Worldpurge unspent-mana loss', () => {
    process.env.ORACLE_IR_SPELL_PRIMARY = '1';
    const gameId = 'follow_live_worldpurge_mana_replay';
    const game = setupLiveGame(gameId);
    const state = game.state as any;
    state.manaPool = {
      p1: { white: 2, blue: 0, black: 0, red: 0, green: 0, colorless: 0 },
      p2: { white: 0, blue: 1, black: 0, red: 0, green: 0, colorless: 0 },
    };
    const fromIndex = getEvents(gameId).length;
    const steps = flatten(parseOracleTextToIR(
      "Return all permanents to their owners' hands. Each player chooses up to seven cards in their hand, then shuffles the rest into their library. Each player loses all unspent mana.",
      'Worldpurge',
    ).abilities.flatMap((ability) => ability.steps || [])).filter((step) => step.kind === 'lose_unspent_mana');
    applyOracleIRStepsOnServer(game as any, game.state as any, steps as any, {
      controllerId: 'p1',
      sourceName: 'Worldpurge',
    } as any, { allowOptional: false }, { controller: 'p1' as any });
    expect(Number(((game.state as any).manaPool?.p1?.white) || 0)).toBe(0);
    const saved = getEvents(gameId).slice(fromIndex);
    expect(saved.some((event: any) => /ManaFromPool/i.test(String(event.type || '')))).toBe(true);

    const replayGame = createInitialGameState(`${gameId}_replay`);
    const rs = replayGame.state as any;
    rs.players = [
      { id: 'p1', name: 'P1', spectator: false, life: 40 },
      { id: 'p2', name: 'P2', spectator: false, life: 40 },
    ];
    rs.manaPool = {
      p1: { white: 2, blue: 0, black: 0, red: 0, green: 0, colorless: 0 },
      p2: { white: 0, blue: 1, black: 0, red: 0, green: 0, colorless: 0 },
    };
    replayGame.replay!(saved.map((event: any) => ({ type: event.type, ...(event.payload || {}) })) as any);
    expect(Number((rs.manaPool?.p1?.white) || 0)).toBe(0);
    expect(Number((rs.manaPool?.p2?.blue) || 0)).toBe(0);
  });

  it('saves Dark Supplicant named-card battlefield entry', () => {
    process.env.ORACLE_IR_TRIGGER_PRIMARY = '1';
    const gameId = 'follow_live_dark_supplicant_replay';
    const game = setupLiveGame(gameId);
    const state = game.state as any;
    state.players[0].graveyard = [{ id: 'scion1', name: 'Scion of Darkness', type_line: 'Creature — Avatar' }];
    const fromIndex = getEvents(gameId).length;
    const steps = flatten(parseOracleTextToIR(
      '{T}, Sacrifice three Clerics: Search your graveyard, hand, and/or library for a card named Scion of Darkness and put it onto the battlefield. If you search your library this way, shuffle.',
      'Dark Supplicant',
    ).abilities.flatMap((ability) => ability.steps || [])).filter((step) => step.kind === 'search_named_card_from_zones');
    applyOracleIRStepsOnServer(game as any, game.state as any, steps as any, {
      controllerId: 'p1',
      sourceName: 'Dark Supplicant',
    } as any, { allowOptional: false }, { controller: 'p1' as any });
    expect(((game.state as any).battlefield || []).some((perm: any) => String(perm?.card?.name || perm?.name) === 'Scion of Darkness')).toBe(true);
    const saved = getEvents(gameId).slice(fromIndex);
    expect(saved.some((event: any) => /ZoneMove|putCard|battlefield/i.test(String(event.type || '')))).toBe(true);

    const replayGame = createInitialGameState(`${gameId}_replay`);
    const rs = replayGame.state as any;
    rs.players = [
      { id: 'p1', name: 'P1', spectator: false, life: 40, graveyard: [{ id: 'scion1', name: 'Scion of Darkness', type_line: 'Creature — Avatar' }] },
      { id: 'p2', name: 'P2', spectator: false, life: 40 },
    ];
    rs.battlefield = [];
    replayGame.replay!(saved.map((event: any) => ({ type: event.type, ...(event.payload || {}) })) as any);
    expect((rs.battlefield || []).some((perm: any) => String(perm?.card?.name || perm?.name) === 'Scion of Darkness')).toBe(true);
  });

  it('prevents 2 red-source damage to Sphere of Law\'s controller', () => {
    const gameId = 'follow_live_sphere_of_law_prevent';
    const game = setupLiveGame(gameId);
    const state = game.state as any;
    state.turnPlayer = 'p2';
    state.battlefield = [
      {
        id: 'sphere1',
        controller: 'p1',
        card: {
          name: 'Sphere of Law',
          type_line: 'Enchantment',
          oracle_text: 'If a red source would deal damage to you, prevent 2 of that damage.',
        },
      },
      {
        id: 'shock1',
        controller: 'p2',
        card: { name: 'Shock', type_line: 'Instant', colors: ['R'] },
      },
    ];
    const remaining = applyDamagePreventionShieldsToPlayerDamage(game as any, state, 3, 'shock1', 'p1');
    expect(remaining).toBe(1);
  });

  it('gates Glory of Warfare anthems to the matching turn', () => {
    const specs = parseStaticEffectSpecsFromOraclePermanent({
      id: 'glory1',
      controller: 'p1',
      card: {
        name: 'Glory of Warfare',
        oracle_text: 'During your turn, creatures you control get +2/+0.\nDuring turns other than yours, creatures you control get +0/+2.',
      },
    } as any);
    expect(specs.some((spec) => spec.id.endsWith('during-your-turn-creatures-anthem') && spec.grant.power === 2)).toBe(true);
    expect(specs.some((spec) => spec.id.endsWith('other-turns-creatures-anthem') && spec.grant.toughness === 2)).toBe(true);
    expect(specs.some((spec) => spec.id === 'glory1:creatures-anthem')).toBe(false);
  });
});
