import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { parseOracleTextToIR } from '../../rules-engine/src/oracleIRParser.js';
import { createGameIfNotExists, deleteGame, initDb, truncateEventsForUndo } from '../src/db/index.js';
import { registerGameActions } from '../src/socket/game-actions.js';
import { registerInteractionHandlers } from '../src/socket/interaction.js';
import { initializePriorityResolutionHandler, registerResolutionHandlers } from '../src/socket/resolution.js';
import { games } from '../src/socket/socket.js';
import { ensureGame, getEffectivePower, getEffectiveToughness } from '../src/socket/util.js';
import '../src/state/modules/priority.js';
import { ResolutionQueueManager, ResolutionStepType } from '../src/state/resolution/index.js';
import GameManager from '../src/GameManager.js';

type Handler = (payload: Record<string, unknown>) => unknown;
type GameKey = Parameters<typeof games.delete>[0];
type Card = { id: string; name: string; type_line: string; zone: string };
type QueuePlayer = Parameters<typeof ResolutionQueueManager.getStepsForPlayer>[1];

const ADVENTURE_AWAITS =
  "Look at the top five cards of your library. You may reveal a creature card from among them and put it into your hand. Put the rest on the bottom of your library in a random order. If you didn't put a card into your hand this way, draw a card.";
const BRACKISH_BLUNDER =
  'Return target creature to its owner\'s hand. If it was tapped, create a Map token.';
const BLOOD_LUST =
  'If target creature has toughness 5 or greater, it gets +4/-4 until end of turn. Otherwise, it gets +4/-X until end of turn, where X is its toughness minus 1.';

function createIo() {
  return {
    to: () => ({ emit: () => undefined }),
    emit: () => undefined,
    sockets: { sockets: new Map() },
  };
}

function createSocket(playerId: string, gameId: string, errors: Array<{ event: string; payload: unknown }>) {
  const handlers: Record<string, Handler> = {};
  const socket = {
    data: { spectator: false, playerId, gameId },
    rooms: new Set<string>([gameId]),
    on: (ev: string, fn: Handler) => {
      handlers[ev] = fn;
    },
    emit: (event: string, payload: unknown) => {
      if (event === 'error') errors.push({ event, payload });
    },
  };
  return { socket, handlers };
}

async function resetGame(gameId: string) {
  ResolutionQueueManager.removeQueue(gameId);
  GameManager.deleteGame(gameId);
  games.delete(gameId as GameKey);
  try {
    truncateEventsForUndo(gameId, 0);
  } catch {
    // fresh game
  }
  await deleteGame(gameId);
}

function gaps(state: any): string[] {
  return (state.oracleAutomationGaps || []).map((gap: any) => `${gap.stepKind}|${gap.reasonCode}|${gap.raw}`);
}

function pendingSteps(gameId: string): any[] {
  return ResolutionQueueManager.getStepsForPlayer(gameId, 'p1' as QueuePlayer) as any[];
}

function creature(id: string, name: string, controller: string, power: string, toughness: string, tapped = false) {
  return {
    id,
    controller,
    owner: controller,
    tapped,
    counters: {},
    power: Number(power),
    toughness: Number(toughness),
    card: {
      id: `${id}_card`,
      name,
      type_line: 'Creature — Beast',
      power,
      toughness,
      oracle_text: '',
    },
  };
}

function libraryCards(entries: Array<[string, string, string]>): Card[] {
  return entries.map(([id, name, type]) => ({ id, name, type_line: type, zone: 'library' }));
}

async function boot(
  gameId: string,
  errors: Array<{ event: string; payload: unknown }>,
  opts: {
    library: Card[];
    battlefield: any[];
    spellName: string;
    spellText: string;
    targets?: string[];
  },
) {
  await resetGame(gameId);
  createGameIfNotExists(gameId, 'commander', 40, undefined, 'p1');
  const game = ensureGame(gameId) as any;
  if (!game) throw new Error('ensureGame returned undefined');
  game.gameId = gameId;
  games.set(gameId as GameKey, game);
  const state = game.state;
  const extraDrawCards: Card[] = ['w', 'x', 'y', 'z'].map((s) => ({
    id: `p1_lib_draw_${s}`,
    name: `Draw ${s}`,
    type_line: 'Instant',
    zone: 'library',
  }));
  const library = [...opts.library, ...extraDrawCards];
  state.players = ['p1', 'p2'].map((id, seat) => ({
    id, name: id, spectator: false, life: 40, library: [], hand: [], seat,
  }));
  state.life = { p1: 40, p2: 40 };
  state.zones = {
    p1: { hand: [], handCount: 0, library: library.map((c) => ({ ...c })), libraryCount: library.length, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
    p2: { hand: [], handCount: 0, library: [], libraryCount: 0, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
  };
  state.players[0].library = state.zones.p1.library;
  state.players[0].hand = state.zones.p1.hand;
  state.players[1].hand = state.zones.p2.hand;
  game.libraries = new Map([['p1', state.zones.p1.library], ['p2', []]]);
  state.battlefield = opts.battlefield;
  state.stack = [{
    id: 'spell_cond',
    type: 'spell',
    controller: 'p1',
    owner: 'p1',
    targets: opts.targets || [],
    card: {
      id: 'cond_card',
      name: opts.spellName,
      type_line: 'Sorcery',
      oracle_text: opts.spellText,
    },
  }];
  state.turnPlayer = 'p1';
  state.priority = 'p1';
  state.activePlayer = 'p1';
  state.phase = 'precombatMain';
  state.step = 'MAIN1';
  const io = createIo();
  const { socket, handlers } = createSocket('p1', gameId, errors);
  registerGameActions(io as never, socket as never);
  registerResolutionHandlers(io as never, socket as never);
  registerInteractionHandlers(io as never, socket as never);
  return { game, state, handlers };
}

async function tickResolve(game: any, gameId: string) {
  for (let i = 0; i < 6; i++) {
    if (game.state.stack?.length && pendingSteps(gameId).length === 0) game.resolveTopOfStack();
    await Promise.resolve();
  }
}

function isLookPrompt(step: any): boolean {
  return step.type === ResolutionStepType.LIBRARY_SEARCH
    || /look at the top/i.test(String(step.description || step.effectText || step.type || ''));
}

describe.each([
  ['legacy', '0'],
  ['IR primary', '1'],
] as const)('conditional unsupported clauses this-way/tapped/toughness (live, %s)', (_mode, primary) => {
  beforeAll(async () => {
    await initDb();
    initializePriorityResolutionHandler(createIo() as never);
  });
  beforeEach(() => {
    process.env.ORACLE_IR_SPELL_PRIMARY = primary;
    process.env.ORACLE_IR_TRIGGER_PRIMARY = primary;
  });

  it('parses Adventure Awaits, Brackish Blunder, and Blood Lust conditionals', () => {
    const adventure = parseOracleTextToIR(ADVENTURE_AWAITS, 'Adventure Awaits');
    const adventureSteps = adventure.abilities.flatMap((ability: any) => ability.steps || []);
    const adventureIf = adventureSteps.find((step: any) => step.kind === 'conditional');
    expect(adventureIf?.condition?.raw).toMatch(/you didn't put a card into your hand this way/i);
    expect(adventureIf?.steps?.some((step: any) => step.kind === 'draw')).toBe(true);

    const brackish = parseOracleTextToIR(BRACKISH_BLUNDER, 'Brackish Blunder');
    const brackishIf = brackish.abilities.flatMap((ability: any) => ability.steps || []).find((step: any) => step.kind === 'conditional');
    expect(brackishIf?.condition?.raw).toBe('it was tapped');
    expect(brackishIf?.steps?.some((step: any) => step.kind === 'create_token')).toBe(true);

    const lust = parseOracleTextToIR(BLOOD_LUST, 'Blood Lust');
    const lustIf = lust.abilities.flatMap((ability: any) => ability.steps || []).find((step: any) => step.kind === 'conditional');
    expect(lustIf?.condition?.raw).toBe('target creature has toughness 5 or greater');
    expect(lustIf?.elseSteps?.some((step: any) => step.kind === 'modify_pt')).toBe(true);
  });

  it('Adventure Awaits draws when no creature is taken from the looked cards', async () => {
    const gameId = `test_adventure_awaits_nodraw_${primary}`;
    const errors: Array<{ event: string; payload: unknown }> = [];
    const { game, handlers } = await boot(gameId, errors, {
      library: libraryCards([
        ['top_1', 'Forest', 'Basic Land — Forest'],
        ['top_2', 'Island', 'Basic Land — Island'],
        ['top_3', 'Mountain', 'Basic Land — Mountain'],
        ['top_4', 'Shock', 'Instant'],
        ['top_5', 'Cancel', 'Instant'],
      ]),
      battlefield: [],
      spellName: 'Adventure Awaits',
      spellText: ADVENTURE_AWAITS,
    });
    const fn = handlers.submitResolutionResponse;
    if (!fn) throw new Error('missing submitResolutionResponse');
    game.resolveTopOfStack();

    const prompt = pendingSteps(gameId).find(isLookPrompt);
    if (prompt) {
      await fn({
        gameId,
        stepId: String(prompt.id),
        playerId: 'p1',
        selections: [],
        cancelled: true,
      });
    }
    await tickResolve(game, gameId);

    expect(errors, `socket errors: ${JSON.stringify(errors)}`).toEqual([]);
    expect(
      gaps(game.state).filter((gap) => /^(conditional|look_choose_from_top|draw)\|/.test(gap)),
      `gaps: ${gaps(game.state).join(';')}`,
    ).toEqual([]);
    const handIds = (game.state.zones.p1.hand || []).map((card: any) => String(card.id));
    expect(handIds.some((id: string) => id.startsWith('p1_lib_draw_')), `hand=${handIds.join(',')}`).toBe(true);
    await resetGame(gameId);
  });

  it('Adventure Awaits puts the revealed creature in hand and does not draw', async () => {
    const gameId = `test_adventure_awaits_put_${primary}`;
    const errors: Array<{ event: string; payload: unknown }> = [];
    const { game, handlers } = await boot(gameId, errors, {
      library: libraryCards([
        ['top_1', 'Forest', 'Basic Land — Forest'],
        ['top_2', 'Grizzly Bears', 'Creature — Bear'],
        ['top_3', 'Mountain', 'Basic Land — Mountain'],
        ['top_4', 'Shock', 'Instant'],
        ['top_5', 'Cancel', 'Instant'],
      ]),
      battlefield: [],
      spellName: 'Adventure Awaits',
      spellText: ADVENTURE_AWAITS,
    });
    const fn = handlers.submitResolutionResponse;
    if (!fn) throw new Error('missing submitResolutionResponse');
    game.resolveTopOfStack();

    const prompt = pendingSteps(gameId).find(isLookPrompt);
    if (prompt) {
      await fn({
        gameId,
        stepId: String(prompt.id),
        playerId: 'p1',
        selections: ['top_2'],
        cancelled: false,
      });
    }
    await tickResolve(game, gameId);

    expect(errors, `socket errors: ${JSON.stringify(errors)}`).toEqual([]);
    expect(
      gaps(game.state).filter((gap) => /^(conditional|look_choose_from_top|draw)\|/.test(gap)),
      `gaps: ${gaps(game.state).join(';')}`,
    ).toEqual([]);
    const handIds = (game.state.zones.p1.hand || []).map((card: any) => String(card.id));
    expect(handIds).toContain('top_2');
    expect(handIds.some((id: string) => id.startsWith('p1_lib_draw_'))).toBe(false);
    await resetGame(gameId);
  });

  it('Brackish Blunder creates a Map token only when the bounced creature was tapped', async () => {
    const gameId = `test_brackish_tapped_${primary}`;
    const errors: Array<{ event: string; payload: unknown }> = [];
    const { game } = await boot(gameId, errors, {
      library: [],
      battlefield: [
        creature('bear', 'Grizzly Bears', 'p2', '2', '2', true),
        creature('elf', 'Llanowar Elves', 'p2', '1', '1', false),
      ],
      spellName: 'Brackish Blunder',
      spellText: BRACKISH_BLUNDER,
      targets: ['bear'],
    });
    game.resolveTopOfStack();
    await tickResolve(game, gameId);

    expect(errors, `socket errors: ${JSON.stringify(errors)}`).toEqual([]);
    expect(
      gaps(game.state).filter((gap) => /^(conditional|move_zone|create_token)\|/.test(gap)),
      `gaps: ${gaps(game.state).join(';')}`,
    ).toEqual([]);
    expect(game.state.battlefield.some((perm: any) => perm.id === 'bear')).toBe(false);
    const p2Hand = (game.state.zones.p2.hand || game.state.players[1].hand || []).map((card: any) => String(card.id || card.card?.id));
    expect(p2Hand.some((id: string) => id === 'bear' || id === 'bear_card'), `p2 hand=${p2Hand.join(',')}`).toBe(true);
    const maps = (game.state.battlefield || []).filter((perm: any) => /map/i.test(String(perm?.name || perm?.card?.name || perm?.token || '')));
    expect(maps.length, `battlefield=${JSON.stringify(game.state.battlefield.map((p: any) => p.name || p.card?.name))}`).toBe(1);
    await resetGame(gameId);
  });

  it('Brackish Blunder creates no Map token when the bounced creature was untapped', async () => {
    const gameId = `test_brackish_untapped_${primary}`;
    const errors: Array<{ event: string; payload: unknown }> = [];
    const { game } = await boot(gameId, errors, {
      library: [],
      battlefield: [
        creature('bear', 'Grizzly Bears', 'p2', '2', '2', false),
      ],
      spellName: 'Brackish Blunder',
      spellText: BRACKISH_BLUNDER,
      targets: ['bear'],
    });
    game.resolveTopOfStack();
    await tickResolve(game, gameId);

    expect(errors, `socket errors: ${JSON.stringify(errors)}`).toEqual([]);
    expect(
      gaps(game.state).filter((gap) => /^(conditional|move_zone|create_token)\|/.test(gap)),
      `gaps: ${gaps(game.state).join(';')}`,
    ).toEqual([]);
    const maps = (game.state.battlefield || []).filter((perm: any) => /map/i.test(String(perm?.name || perm?.card?.name || perm?.token || '')));
    expect(maps).toHaveLength(0);
    await resetGame(gameId);
  });

  it('Blood Lust gives +4/-4 when the target has toughness 5 or greater', async () => {
    const gameId = `test_blood_lust_high_${primary}`;
    const errors: Array<{ event: string; payload: unknown }> = [];
    const { game } = await boot(gameId, errors, {
      library: [],
      battlefield: [creature('ox', 'Hurloon Minotaur', 'p2', '2', '6', false)],
      spellName: 'Blood Lust',
      spellText: BLOOD_LUST,
      targets: ['ox'],
    });
    game.resolveTopOfStack();
    await tickResolve(game, gameId);

    expect(errors, `socket errors: ${JSON.stringify(errors)}`).toEqual([]);
    expect(
      gaps(game.state).filter((gap) => /^(conditional|modify_pt)\|/.test(gap)),
      `gaps: ${gaps(game.state).join(';')}`,
    ).toEqual([]);
    const ox = game.state.battlefield.find((perm: any) => perm.id === 'ox');
    expect(ox, 'ox left the battlefield').toBeTruthy();
    expect(getEffectivePower(ox, game.state)).toBe(6);
    expect(getEffectiveToughness(ox, game.state)).toBe(2);
    await resetGame(gameId);
  });

  it('Blood Lust otherwise gives +4/-X when toughness is less than 5', async () => {
    const gameId = `test_blood_lust_low_${primary}`;
    const errors: Array<{ event: string; payload: unknown }> = [];
    const { game } = await boot(gameId, errors, {
      library: [],
      battlefield: [creature('cat', 'Savannah Lions', 'p2', '2', '3', false)],
      spellName: 'Blood Lust',
      spellText: BLOOD_LUST,
      targets: ['cat'],
    });
    game.resolveTopOfStack();
    await tickResolve(game, gameId);

    expect(errors, `socket errors: ${JSON.stringify(errors)}`).toEqual([]);
    expect(
      gaps(game.state).filter((gap) => /^(conditional|modify_pt|grant_static_ability)\|/.test(gap)),
      `gaps: ${gaps(game.state).join(';')}`,
    ).toEqual([]);
    const cat = game.state.battlefield.find((perm: any) => perm.id === 'cat');
    expect(cat, 'cat left the battlefield').toBeTruthy();
    // +4/-X, X = toughness - 1 = 2, so 2/3 becomes 6/1.
    expect(getEffectivePower(cat, game.state)).toBe(6);
    expect(getEffectiveToughness(cat, game.state)).toBe(1);
    await resetGame(gameId);
  });

  it('persist returns a creature that died with no -1/-1 counters', async () => {
    const gameId = `test_persist_return_${primary}`;
    const errors: Array<{ event: string; payload: unknown }> = [];
    const persistText =
      "Persist (When this creature dies, if it had no -1/-1 counters on it, return it to the battlefield under its owner's control with a -1/-1 counter on it.)";
    const persistCreature = {
      ...creature('kelpie', 'Grazing Kelpie', 'p1', '2', '3', false),
      keywords: ['persist'],
      card: {
        id: 'kelpie_card',
        name: 'Grazing Kelpie',
        type_line: 'Creature — Beast',
        power: '2',
        toughness: '3',
        oracle_text: persistText,
      },
    };
    const { game } = await boot(gameId, errors, {
      library: [],
      battlefield: [persistCreature],
      spellName: 'Murder',
      spellText: 'Destroy target creature.',
      targets: ['kelpie'],
    });
    game.resolveTopOfStack();
    await tickResolve(game, gameId);
    if (game.state.stack?.length) {
      game.resolveTopOfStack();
      await tickResolve(game, gameId);
    }

    expect(errors, `socket errors: ${JSON.stringify(errors)}`).toEqual([]);
    expect(
      gaps(game.state).filter((gap) => /^(conditional|move_zone|destroy)\|/.test(gap)),
      `gaps: ${gaps(game.state).join(';')}`,
    ).toEqual([]);
    const returned = game.state.battlefield.find((perm: any) =>
      String(perm.id || '').includes('kelpie') || String(perm?.card?.name || perm?.name || '') === 'Grazing Kelpie'
    );
    expect(returned, `not back on battlefield; bf=${JSON.stringify(game.state.battlefield.map((p: any) => ({ id: p.id, counters: p.counters })))}; gy=${JSON.stringify(game.state.zones?.p1?.graveyard)}`).toBeTruthy();
    expect(Number(returned?.counters?.['-1/-1'] || 0)).toBe(1);
    await resetGame(gameId);
  });

  it('persist does not return a creature that died with a -1/-1 counter', async () => {
    const gameId = `test_persist_no_return_${primary}`;
    const errors: Array<{ event: string; payload: unknown }> = [];
    const persistText =
      "Persist (When this creature dies, if it had no -1/-1 counters on it, return it to the battlefield under its owner's control with a -1/-1 counter on it.)";
    const persistCreature = {
      ...creature('kelpie', 'Grazing Kelpie', 'p1', '2', '3', false),
      keywords: ['persist'],
      counters: { '-1/-1': 1 },
      card: {
        id: 'kelpie_card',
        name: 'Grazing Kelpie',
        type_line: 'Creature — Beast',
        power: '2',
        toughness: '3',
        oracle_text: persistText,
      },
    };
    const { game } = await boot(gameId, errors, {
      library: [],
      battlefield: [persistCreature],
      spellName: 'Murder',
      spellText: 'Destroy target creature.',
      targets: ['kelpie'],
    });
    game.resolveTopOfStack();
    await tickResolve(game, gameId);
    if (game.state.stack?.length) {
      game.resolveTopOfStack();
      await tickResolve(game, gameId);
    }

    expect(errors, `socket errors: ${JSON.stringify(errors)}`).toEqual([]);
    expect(
      gaps(game.state).filter((gap) => /^(conditional|move_zone|destroy)\|/.test(gap)),
      `gaps: ${gaps(game.state).join(';')}`,
    ).toEqual([]);
    const returned = (game.state.battlefield || []).filter((perm: any) =>
      String(perm.id || '').includes('kelpie') || String(perm?.card?.name || perm?.name || '') === 'Grazing Kelpie'
    );
    expect(returned).toHaveLength(0);
    await resetGame(gameId);
  });

  it('undying returns a creature that died with no +1/+1 counters', async () => {
    const gameId = `test_undying_return_${primary}`;
    const errors: Array<{ event: string; payload: unknown }> = [];
    const undyingText =
      "Undying (When this creature dies, if it had no +1/+1 counters on it, return it to the battlefield under its owner's control with a +1/+1 counter on it.)";
    const undyingCreature = {
      ...creature('lynx', 'Undying Lynx', 'p1', '2', '3', false),
      keywords: ['undying'],
      card: {
        id: 'lynx_card',
        name: 'Undying Lynx',
        type_line: 'Creature — Cat',
        power: '2',
        toughness: '3',
        oracle_text: undyingText,
      },
    };
    const { game } = await boot(gameId, errors, {
      library: [],
      battlefield: [undyingCreature],
      spellName: 'Murder',
      spellText: 'Destroy target creature.',
      targets: ['lynx'],
    });
    game.resolveTopOfStack();
    await tickResolve(game, gameId);
    if (game.state.stack?.length) {
      game.resolveTopOfStack();
      await tickResolve(game, gameId);
    }

    expect(errors, `socket errors: ${JSON.stringify(errors)}`).toEqual([]);
    expect(
      gaps(game.state).filter((gap) => /^(conditional|move_zone|destroy)\|/.test(gap)),
      `gaps: ${gaps(game.state).join(';')}`,
    ).toEqual([]);
    const returned = game.state.battlefield.find((perm: any) =>
      String(perm.id || '').includes('lynx') || String(perm?.card?.name || perm?.name || '') === 'Undying Lynx'
    );
    expect(returned, `not back on battlefield; bf=${JSON.stringify(game.state.battlefield.map((p: any) => ({ id: p.id, counters: p.counters })))}; gy=${JSON.stringify(game.state.zones?.p1?.graveyard)}`).toBeTruthy();
    expect(Number(returned?.counters?.['+1/+1'] || 0)).toBe(1);
    await resetGame(gameId);
  });

  it('undying does not return a creature that died with a +1/+1 counter', async () => {
    const gameId = `test_undying_no_return_${primary}`;
    const errors: Array<{ event: string; payload: unknown }> = [];
    const undyingText =
      "Undying (When this creature dies, if it had no +1/+1 counters on it, return it to the battlefield under its owner's control with a +1/+1 counter on it.)";
    const undyingCreature = {
      ...creature('lynx', 'Undying Lynx', 'p1', '2', '3', false),
      keywords: ['undying'],
      counters: { '+1/+1': 1 },
      card: {
        id: 'lynx_card',
        name: 'Undying Lynx',
        type_line: 'Creature — Cat',
        power: '2',
        toughness: '3',
        oracle_text: undyingText,
      },
    };
    const { game } = await boot(gameId, errors, {
      library: [],
      battlefield: [undyingCreature],
      spellName: 'Murder',
      spellText: 'Destroy target creature.',
      targets: ['lynx'],
    });
    game.resolveTopOfStack();
    await tickResolve(game, gameId);
    if (game.state.stack?.length) {
      game.resolveTopOfStack();
      await tickResolve(game, gameId);
    }

    expect(errors, `socket errors: ${JSON.stringify(errors)}`).toEqual([]);
    expect(
      gaps(game.state).filter((gap) => /^(conditional|move_zone|destroy)\|/.test(gap)),
      `gaps: ${gaps(game.state).join(';')}`,
    ).toEqual([]);
    const returned = (game.state.battlefield || []).filter((perm: any) =>
      String(perm.id || '').includes('lynx') || String(perm?.card?.name || perm?.name || '') === 'Undying Lynx'
    );
    expect(returned).toHaveLength(0);
    await resetGame(gameId);
  });
});
