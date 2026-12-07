import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createGameIfNotExists, deleteGame, initDb, truncateEventsForUndo } from '../src/db/index.js';
import { registerGameActions } from '../src/socket/game-actions.js';
import { registerInteractionHandlers } from '../src/socket/interaction.js';
import { initializePriorityResolutionHandler, registerResolutionHandlers } from '../src/socket/resolution.js';
import { games } from '../src/socket/socket.js';
import { ensureGame } from '../src/socket/util.js';
import '../src/state/modules/priority.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';
import GameManager from '../src/GameManager.js';

type GameKey = Parameters<typeof games.delete>[0];
const io: any = { to: () => ({ emit: () => {} }), emit: () => {}, sockets: { sockets: new Map() } };
async function resetGame(gameId: string) {
  ResolutionQueueManager.removeQueue(gameId); GameManager.deleteGame(gameId); games.delete(gameId as GameKey);
  try { truncateEventsForUndo(gameId, 0); } catch {}
  await deleteGame(gameId);
}
// Card ids differ from permanent ids, as on the sweep board and in real games.
const perm = (id: string, name: string, typeLine: string, oracle = '', extra: Record<string, unknown> = {}) => ({
  id, controller: 'p1', owner: 'p1', tapped: false, summoningSickness: false, counters: {}, damage: 0, timestamp: 1001, ...extra,
  card: { id: `${id}_card`, name, type_line: typeLine, oracle_text: oracle },
});
const creature = (id: string, name: string, mv: number, controller = 'p2') => ({
  ...perm(id, name, 'Creature \u2014 Bear', '', { power: 2, toughness: 9, controller, owner: controller }),
  card: { id: `${id}_card`, name, type_line: 'Creature \u2014 Bear', oracle_text: '', mana_cost: `{${mv}}`, cmc: mv },
});
const libCard = (id: string, name: string, typeLine: string, mv: number) =>
  ({ id, name, type_line: typeLine, oracle_text: '', mana_cost: mv ? `{${mv}}` : '', cmc: mv, zone: 'library' });

function setup(gameId: string, battlefield: any[], library: any[] = [], opts: { ai?: boolean; life?: number } = {}) {
  createGameIfNotExists(gameId, 'commander', 40, undefined, 'p1');
  const g: any = ensureGame(gameId); g.gameId = gameId; games.set(gameId as GameKey, g);
  g.state.players = [
    { id: 'p1', name: 'P1', life: opts.life ?? 40, library, hand: [], graveyard: [], seat: 0, ...(opts.ai ? { isAI: true } : {}) },
    { id: 'p2', name: 'P2', life: 40, library: [], hand: [], graveyard: [], seat: 1 },
  ];
  g.state.life = { p1: opts.life ?? 40, p2: 40 };
  g.state.zones = {
    p1: { hand: [], handCount: 0, library, libraryCount: library.length, graveyard: [], graveyardCount: 0, exile: [] },
    p2: { hand: [], handCount: 0, library: [], libraryCount: 0, graveyard: [], graveyardCount: 0, exile: [] },
  };
  if (g.libraries?.set) g.libraries.set('p1', library);
  g.state.battlefield = battlefield;
  g.state.turnPlayer = 'p1'; g.state.priority = 'p1'; g.state.phase = 'precombatMain'; g.state.step = 'MAIN1';
  g.state.stack = []; g.state.activePlayer = 'p1';
  g.state.manaPool = { p1: { white: 0, blue: 0, black: 9, red: 9, green: 0, colorless: 9 } };
  const errors: string[] = [];
  const handlers: Record<string, (payload: Record<string, unknown>) => any> = {};
  const socket = {
    data: { spectator: false, playerId: 'p1', gameId }, rooms: new Set<string>([gameId]),
    on: (ev: string, fn: any) => { handlers[ev] = fn; },
    emit: (ev: string, p: any) => { if (ev === 'error') errors.push(String(p?.code || p)); },
  };
  registerGameActions(io as never, socket as never);
  registerResolutionHandlers(io as never, socket as never);
  registerInteractionHandlers(io as never, socket as never);
  return { g, handlers, errors };
}
const byId = (g: any, id: string) => (g.state.battlefield || []).find((p: any) => p.id === id);
const pool = (g: any) => g.state.manaPool.p1;
const firstStep = (gameId: string): any => (ResolutionQueueManager.getQueue(gameId)?.steps || [])[0];
const SRC = 'src';

// Oracle text quoted from oracle-cards (Scryfall), 2026-12-07; the "Probe" cards are generic wordings of common activated abilities.
const HARUSPEX = 'Rapacious Hunger \u2014 Whenever another creature dies, put a +1/+1 counter on this creature.\nDevouring Monster \u2014 {T}, Remove X +1/+1 counters from this creature: Add X mana of any one color.';
const NIGHT = 'Whenever a source you control deals damage to another player, put that many theft counters on this enchantment.\n{2}{B}{B}, Remove X theft counters from this enchantment: Search your library for a nonland card with mana value X, reveal it, put it into your hand, then shuffle.';
const BAKU = "Whenever you cast a Spirit or Arcane spell, you may put a ki counter on this creature.\n{1}, {T}, Remove X ki counters from this creature: Return target creature with mana value X or less to its owner's hand.";
const TALON = 'Whenever a source you control other than this artifact deals damage to an opponent, put a charge counter on this artifact.\n{X}, {T}, Remove X charge counters from this artifact: It deals X damage to any target.';
const GY_RETURN = '{2}, {T}: Return target creature card from your graveyard to your hand.';
const COUNTER_TARGET = '{1}, {T}: Put a +1/+1 counter on target creature.';
const LIFE_COUNTER_TARGET = '{1}, {T}, Pay 2 life: Put a +1/+1 counter on target creature.';
const LIFE_TUTOR = '{1}, {T}, Pay 2 life: Search your library for a creature card, reveal it, put it into your hand, then shuffle.';
const ABILITY = 'src_card-ability-0';
const STARTING_POOL = { white: 0, blue: 0, black: 9, red: 9, green: 0, colorless: 9 };

describe.each([['legacy', '0'], ['IR primary', '1']] as const)('activation costs vs. targets, life and X (live, %s)', (_m, primary) => {
  beforeAll(async () => { await initDb(); initializePriorityResolutionHandler(io); });
  beforeEach(() => { process.env.ORACLE_IR_SPELL_PRIMARY = primary; process.env.ORACLE_IR_TRIGGER_PRIMARY = primary; });

  const run = async (name: string, battlefield: any[], library: any[] = [], opts: { ai?: boolean; life?: number } = {}) => {
    const gameId = `test_activation_cost_ai_x_${name.replace(/\W/g, '')}_${primary}_${Math.random().toString(36).slice(2, 6)}`;
    await resetGame(gameId);
    return { gameId, ...setup(gameId, battlefield, library, opts) };
  };
  const activate = (r: { gameId: string; handlers: Record<string, (p: Record<string, unknown>) => any> }, extra: Record<string, unknown> = {}, abilityId = ABILITY) =>
    r.handlers.activateBattlefieldAbility({ gameId: r.gameId, permanentId: SRC, abilityId, ...extra });
  const untouched = (r: { g: any }, tapped = false) => {
    expect(pool(r.g)).toEqual(STARTING_POOL);
    expect(byId(r.g, SRC).tapped).toBe(tapped);
    expect(r.g.state.life.p1).toBe(40);
    expect((r.g.state.stack || []).length).toBe(0);
  };

  // CR 601.2c / 602.2b: no legal target means no activation and nothing paid, whichever family finds out.
  it('no legal target: mana, {T} and life stay unpaid (graveyard, counter and mana-value targets)', async () => {
    for (const [name, type, text, extra] of [
      ['GyNone', 'Artifact', GY_RETURN, {}],
      ['CounterNone', 'Artifact', COUNTER_TARGET, {}],
      ['LifeCounterNone', 'Artifact', LIFE_COUNTER_TARGET, {}],
    ] as const) {
      const r = await run(name, [perm(SRC, `Probe ${name}`, type, text, extra)]);
      await activate(r);
      expect(r.errors, name).toEqual(['NO_VALID_TARGETS']);
      untouched(r);
      expect(ResolutionQueueManager.getQueue(r.gameId)?.steps || []).toEqual([]);
      await resetGame(r.gameId);
    }

    const baku = await run('BakuNoneInRange', [perm(SRC, 'Quillmane Baku', 'Creature \u2014 Spirit', BAKU, { counters: { ki: 3 } }), creature('big', 'Big Bear', 4)]);
    await activate(baku, { xValue: 1 });
    expect(baku.errors).toEqual(['NO_VALID_TARGETS']);
    untouched(baku);
    expect(byId(baku.g, SRC).counters.ki).toBe(3);
    await resetGame(baku.gameId);
  });

  it('a legal graveyard target still defers the cost to the choice and then pays it once', async () => {
    const r = await run('GyOne', [perm(SRC, 'Probe GyOne', 'Artifact', GY_RETURN)]);
    const dead = { id: 'dead_1', name: 'Dead Bear', type_line: 'Creature \u2014 Bear', oracle_text: '', mana_cost: '{1}{G}', cmc: 2, zone: 'graveyard' };
    r.g.state.zones.p1.graveyard = [dead]; r.g.state.zones.p1.graveyardCount = 1;
    r.g.state.players[0].graveyard = [dead];
    await activate(r);
    expect(r.errors).toEqual([]);
    const step = firstStep(r.gameId);
    expect(step, 'a target prompt is queued').toBeTruthy();
    untouched(r);
    await r.handlers.submitResolutionResponse({ gameId: r.gameId, stepId: String(step.id), selections: ['dead_1'] });
    expect(pool(r.g).colorless).toBe(7);
    expect(byId(r.g, SRC).tapped).toBe(true);
    expect((r.g.state.stack || []).length).toBe(1);
    await resetGame(r.gameId);
  });

  // CR 119.4 / 602.2h: life is part of the cost; the search path used to return before paying it.
  it('tutor ability with "Pay 2 life" pays the life, and a player who cannot pay it activates nothing', async () => {
    const library = [libCard('l_bear', 'Library Bear', 'Creature \u2014 Bear', 2)];
    const ok = await run('LifeTutor', [perm(SRC, 'Probe LifeTutor', 'Artifact', LIFE_TUTOR)], library);
    await activate(ok);
    expect(ok.errors).toEqual([]);
    expect(ok.g.state.life.p1).toBe(38);
    expect(ok.g.state.players[0].life).toBe(38);
    expect(ok.g.state.lifeLostThisTurn?.p1).toBe(2);
    expect(pool(ok.g).colorless).toBe(8);
    expect(byId(ok.g, SRC).tapped).toBe(true);
    expect((ok.g.state.stack || []).length).toBe(1);
    expect(ok.g.state.stack[0].abilityType).toBe('tutor');
    await resetGame(ok.gameId);

    const poor = await run('LifeTutorPoor', [perm(SRC, 'Probe LifeTutor', 'Artifact', LIFE_TUTOR)], library, { life: 1 });
    await activate(poor);
    expect(poor.errors).toEqual(['INSUFFICIENT_LIFE']);
    expect(pool(poor.g)).toEqual(STARTING_POOL);
    expect(byId(poor.g, SRC).tapped).toBe(false);
    expect(poor.g.state.life.p1).toBe(1);
    expect((poor.g.state.stack || []).length).toBe(0);
    await resetGame(poor.gameId);
  });

  // CR 107.3: a human client answers X_VALUE_REQUIRED with a picker; an AI never does, so the server announces X for it.
  it('AI: announces the largest affordable X for "Remove X counters" (counters cap it); humans still get X_VALUE_REQUIRED', async () => {
    const ai = await run('AiHaruspex', [perm(SRC, 'Haruspex', 'Creature \u2014 Tyranid', HARUSPEX, { counters: { '+1/+1': 3 } })], [], { ai: true });
    await activate(ai);
    expect(ai.errors).toEqual([]);
    const step = firstStep(ai.gameId);
    expect(step?.type, JSON.stringify(step)).toBe('mana_color_selection');
    await ai.handlers.submitResolutionResponse({ gameId: ai.gameId, stepId: String(step.id), selections: 'red' });
    expect(pool(ai.g).red).toBe(12);
    expect((byId(ai.g, SRC).counters || {})['+1/+1'] ?? 0).toBe(0);
    expect(byId(ai.g, SRC).tapped).toBe(true);
    await resetGame(ai.gameId);

    const human = await run('HumanHaruspex', [perm(SRC, 'Haruspex', 'Creature \u2014 Tyranid', HARUSPEX, { counters: { '+1/+1': 3 } })]);
    await activate(human);
    expect(human.errors).toEqual(['X_VALUE_REQUIRED']);
    expect(byId(human.g, SRC).counters['+1/+1']).toBe(3);
    expect(byId(human.g, SRC).tapped).toBe(false);
    await resetGame(human.gameId);

    const sent = await run('AiSentX', [perm(SRC, 'Haruspex', 'Creature \u2014 Tyranid', HARUSPEX, { counters: { '+1/+1': 3 } })], [], { ai: true });
    await activate(sent, { xValue: 1 });
    const sentStep = firstStep(sent.gameId);
    await sent.handlers.submitResolutionResponse({ gameId: sent.gameId, stepId: String(sentStep.id), selections: 'red' });
    expect(pool(sent.g).red).toBe(10);
    expect(byId(sent.g, SRC).counters['+1/+1']).toBe(2);
    await resetGame(sent.gameId);
  });

  it('AI: with nothing to remove (X would be 0) it declines instead of tapping for nothing', async () => {
    const r = await run('AiHaruspexEmpty', [perm(SRC, 'Haruspex', 'Creature \u2014 Tyranid', HARUSPEX, {})], [], { ai: true });
    await activate(r);
    expect(r.errors).toEqual(['NO_USEFUL_X']);
    untouched(r);
    await resetGame(r.gameId);
  });

  it('AI: {X} in the mana cost is capped by the mana it can pay, and X also pays the counters', async () => {
    const r = await run('AiTalon', [perm(SRC, 'Talon of Pain', 'Artifact', TALON, { counters: { charge: 5 } }), creature('vic', 'Victim', 2)], [], { ai: true });
    r.g.state.manaPool.p1 = { white: 0, blue: 0, black: 0, red: 0, green: 0, colorless: 3 };
    await activate(r);
    expect(r.errors).toEqual([]);
    const step = firstStep(r.gameId);
    expect(step?.type, JSON.stringify(step).slice(0, 300)).toBe('target_selection');
    await r.handlers.submitResolutionResponse({ gameId: r.gameId, stepId: String(step.id), selections: ['vic'] });
    expect(byId(r.g, SRC).counters.charge).toBe(2);
    expect(pool(r.g).colorless).toBe(0);
    r.g.resolveTopOfStack();
    expect(byId(r.g, 'vic')?.damage).toBe(3);
    await resetGame(r.gameId);
  });

  it('AI: a "mana value X" search takes the largest X the library can answer', async () => {
    const library = [libCard('l_land', 'Four Land', 'Land', 4), libCard('l_two', 'Two Drop', 'Artifact', 2), libCard('l_five', 'Five Drop', 'Artifact', 5)];
    const r = await run('AiNight', [perm(SRC, 'Night Dealings', 'Enchantment', NIGHT, { counters: { theft: 4 } })], library, { ai: true });
    await activate(r);
    expect(r.errors).toEqual([]);
    expect(byId(r.g, SRC).counters.theft).toBe(2);
    expect(r.g.state.stack[0].searchParams.searchCriteria).toMatch(/mana value 2/);
    await resetGame(r.gameId);
  });
});
