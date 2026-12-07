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

function setup(gameId: string, battlefield: any[], library: any[] = []) {
  createGameIfNotExists(gameId, 'commander', 40, undefined, 'p1');
  const g: any = ensureGame(gameId); g.gameId = gameId; games.set(gameId as GameKey, g);
  g.state.players = [
    { id: 'p1', name: 'P1', life: 40, library, hand: [], graveyard: [], seat: 0 },
    { id: 'p2', name: 'P2', life: 40, library: [], hand: [], graveyard: [], seat: 1 },
  ];
  g.state.life = { p1: 40, p2: 40 };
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

// Oracle text quoted from oracle-cards (Scryfall), 2026-12-07.
const HARUSPEX = 'Rapacious Hunger \u2014 Whenever another creature dies, put a +1/+1 counter on this creature.\nDevouring Monster \u2014 {T}, Remove X +1/+1 counters from this creature: Add X mana of any one color.';
const KYREN = '{1}, {T}: Put a charge counter on this artifact.\n{T}, Remove X charge counters from this artifact: Add an amount of {C} equal to X plus one.';
const NIGHT = 'Whenever a source you control deals damage to another player, put that many theft counters on this enchantment.\n{2}{B}{B}, Remove X theft counters from this enchantment: Search your library for a nonland card with mana value X, reveal it, put it into your hand, then shuffle.';
const BAKU = "Whenever you cast a Spirit or Arcane spell, you may put a ki counter on this creature.\n{1}, {T}, Remove X ki counters from this creature: Return target creature with mana value X or less to its owner's hand.";
const SUNCRUSHER = 'Sunburst (This creature enters with a +1/+1 counter on it for each color of mana spent to cast it.)\n{4}, {T}, Remove a +1/+1 counter from this creature: Destroy target creature.\n{2}, Remove a +1/+1 counter from this creature: Return this creature to its owner\'s hand.';
const TALON = 'Whenever a source you control other than this artifact deals damage to an opponent, put a charge counter on this artifact.\n{X}, {T}, Remove X charge counters from this artifact: It deals X damage to any target.';

// "Remove X counters" costs (CR 107.3, 601.2b/602.2b): the announced X is both the number of counters removed and the X of the
// effect. The sweep flagged these cards after remove-X costs started being enforced; each was also wrong once X was announced
// (X mana ignored, search ignoring X and keeping its counters, "mana value X or less" ignored).
describe.each([['legacy', '0'], ['IR primary', '1']] as const)('remove-X-counter activation costs (live, %s)', (_m, primary) => {
  beforeAll(async () => { await initDb(); initializePriorityResolutionHandler(io); });
  beforeEach(() => { process.env.ORACLE_IR_SPELL_PRIMARY = primary; process.env.ORACLE_IR_TRIGGER_PRIMARY = primary; });

  const run = async (name: string, battlefield: any[], library: any[] = []) => {
    const gameId = `test_remove_x_sweep_${name.replace(/\W/g, '')}_${primary}_${Math.random().toString(36).slice(2, 6)}`;
    await resetGame(gameId);
    return { gameId, ...setup(gameId, battlefield, library) };
  };

  it('Haruspex: X = 2 removes two counters and adds two mana of the chosen color; X = 0 adds nothing', async () => {
    const { gameId, g, handlers, errors } = await run('Haruspex', [perm(SRC, 'Haruspex', 'Creature \u2014 Tyranid', HARUSPEX, { counters: { '+1/+1': 3 } })]);
    await handlers.activateBattlefieldAbility({ gameId, permanentId: SRC, abilityId: 'src_card-ability-0' });
    expect(errors).toEqual(['X_VALUE_REQUIRED']);
    expect(byId(g, SRC).tapped).toBe(false);
    expect(byId(g, SRC).counters['+1/+1']).toBe(3);

    await handlers.activateBattlefieldAbility({ gameId, permanentId: SRC, abilityId: 'src_card-ability-0', xValue: 9 });
    expect(errors).toEqual(['X_VALUE_REQUIRED', 'INSUFFICIENT_COUNTERS']);
    expect(byId(g, SRC).tapped).toBe(false);

    await handlers.activateBattlefieldAbility({ gameId, permanentId: SRC, abilityId: 'src_card-ability-0', xValue: 2 });
    const step = firstStep(gameId);
    expect(step?.type, JSON.stringify(step)).toBe('mana_color_selection');
    await handlers.submitResolutionResponse({ gameId, stepId: String(step.id), selections: 'red' });
    expect(pool(g).red).toBe(11);
    expect(pool(g).colorless).toBe(9);
    expect(byId(g, SRC).counters['+1/+1']).toBe(1);
    expect(byId(g, SRC).tapped).toBe(true);
    await resetGame(gameId);

    const zero = await run('HaruspexZero', [perm(SRC, 'Haruspex', 'Creature \u2014 Tyranid', HARUSPEX, { counters: { '+1/+1': 3 } })]);
    await zero.handlers.activateBattlefieldAbility({ gameId: zero.gameId, permanentId: SRC, abilityId: 'src_card-ability-0', xValue: 0 });
    expect(zero.errors).toEqual([]);
    expect(ResolutionQueueManager.getQueue(zero.gameId)?.steps || []).toEqual([]);
    expect(pool(zero.g)).toEqual({ white: 0, blue: 0, black: 9, red: 9, green: 0, colorless: 9 });
    expect(byId(zero.g, SRC).counters['+1/+1']).toBe(3);
    expect(byId(zero.g, SRC).tapped).toBe(true);
    await resetGame(zero.gameId);
  });

  it('Kyren Toy: adds X plus one colorless mana (X = 0 adds one)', async () => {
    const { gameId, g, handlers, errors } = await run('Kyren', [perm(SRC, 'Kyren Toy', 'Artifact', KYREN, { counters: { charge: 3 } })]);
    await handlers.activateBattlefieldAbility({ gameId, permanentId: SRC, abilityId: 'src_card-ability-1', xValue: 2 });
    expect(errors).toEqual([]);
    expect(pool(g).colorless).toBe(12);
    expect(byId(g, SRC).counters.charge).toBe(1);
    expect(byId(g, SRC).tapped).toBe(true);
    await resetGame(gameId);

    const zero = await run('KyrenZero', [perm(SRC, 'Kyren Toy', 'Artifact', KYREN, { counters: { charge: 3 } })]);
    await zero.handlers.activateBattlefieldAbility({ gameId: zero.gameId, permanentId: SRC, abilityId: 'src_card-ability-1', xValue: 0 });
    expect(pool(zero.g).colorless).toBe(10);
    expect(byId(zero.g, SRC).counters.charge).toBe(3);
    await resetGame(zero.gameId);

    const missing = await run('KyrenMissing', [perm(SRC, 'Kyren Toy', 'Artifact', KYREN, { counters: { charge: 3 } })]);
    await missing.handlers.activateBattlefieldAbility({ gameId: missing.gameId, permanentId: SRC, abilityId: 'src_card-ability-1' });
    expect(missing.errors).toEqual(['X_VALUE_REQUIRED']);
    expect(byId(missing.g, SRC).tapped).toBe(false);
    expect(pool(missing.g).colorless).toBe(9);
    await resetGame(missing.gameId);
  });

  it('Night Dealings: removes X theft counters and searches for a nonland card with mana value X', async () => {
    const library = [
      libCard('l_zero', 'Zero Drop', 'Artifact', 0),
      libCard('l_land', 'Two Land', 'Land', 2),
      libCard('l_three', 'Three Drop', 'Artifact', 3),
      libCard('l_two_a', 'Two Drop', 'Artifact', 2),
      libCard('l_two_c', 'Two Creature', 'Creature \u2014 Bear', 2),
    ];
    const { gameId, g, handlers, errors } = await run('Night', [perm(SRC, 'Night Dealings', 'Enchantment', NIGHT, { counters: { theft: 3 } })], library);
    await handlers.activateBattlefieldAbility({ gameId, permanentId: SRC, abilityId: 'src_card-ability-0', xValue: 9 });
    expect(errors).toEqual(['INSUFFICIENT_COUNTERS']);
    expect(byId(g, SRC).counters.theft).toBe(3);

    await handlers.activateBattlefieldAbility({ gameId, permanentId: SRC, abilityId: 'src_card-ability-0', xValue: 2 });
    expect(errors).toEqual(['INSUFFICIENT_COUNTERS']);
    expect(byId(g, SRC).counters.theft).toBe(1);
    expect((g.state.stack || []).length).toBe(1);
    expect(pool(g)).toMatchObject({ black: 7, colorless: 7 });
    g.resolveTopOfStack();
    const step = firstStep(gameId);
    expect(step?.type, JSON.stringify(step).slice(0, 400)).toBe('library_search');
    expect((step.availableCards || []).map((c: any) => c.name).sort()).toEqual(['Two Creature', 'Two Drop']);
    await resetGame(gameId);
  });

  it("Quillmane Baku: returns only a creature with mana value X or less, and pays nothing when none qualifies", async () => {
    const board = () => [
      perm(SRC, 'Quillmane Baku', 'Creature \u2014 Spirit', BAKU, { counters: { ki: 3 } }),
      creature('big', 'Big Bear', 4), creature('small', 'Small Bear', 1),
    ];
    const { gameId, g, handlers, errors } = await run('Baku', board());
    await handlers.activateBattlefieldAbility({ gameId, permanentId: SRC, abilityId: 'src_card-ability-0', xValue: 1 });
    expect(errors).toEqual([]);
    const step = firstStep(gameId);
    expect((step.validTargets || []).map((t: any) => t.id)).toEqual(['small']);
    await handlers.submitResolutionResponse({ gameId, stepId: String(step.id), selections: ['small'] });
    expect(byId(g, SRC).counters.ki).toBe(2);
    expect(byId(g, SRC).tapped).toBe(true);
    expect((g.state.stack || []).length).toBe(1);
    g.resolveTopOfStack();
    expect(byId(g, 'small')).toBeUndefined();
    expect(byId(g, 'big')).toBeTruthy();
    await resetGame(gameId);

    const none = await run('BakuNone', board());
    await none.handlers.activateBattlefieldAbility({ gameId: none.gameId, permanentId: SRC, abilityId: 'src_card-ability-0', xValue: 0 });
    expect(none.errors).toEqual(['NO_VALID_TARGETS']);
    expect(byId(none.g, SRC).tapped).toBe(false);
    expect(byId(none.g, SRC).counters.ki).toBe(3);
    await resetGame(none.gameId);
  });

  it('Talon of Pain: pays {X} and removes X charge counters; more X than counters is rejected untouched', async () => {
    const { gameId, g, handlers, errors } = await run('Talon', [perm(SRC, 'Talon of Pain', 'Artifact', TALON, { counters: { charge: 3 } }), creature('vic', 'Victim', 2)]);
    await handlers.activateBattlefieldAbility({ gameId, permanentId: SRC, abilityId: 'src_card-ability-0', xValue: 9 });
    expect(errors).toEqual(['INSUFFICIENT_COUNTERS']);
    expect(byId(g, SRC).tapped).toBe(false);
    expect(pool(g).colorless).toBe(9);
    await handlers.activateBattlefieldAbility({ gameId, permanentId: SRC, abilityId: 'src_card-ability-0', xValue: 2 });
    const step = firstStep(gameId);
    await handlers.submitResolutionResponse({ gameId, stepId: String(step.id), selections: ['vic'] });
    expect(byId(g, SRC).counters.charge).toBe(1);
    expect(byId(g, SRC).tapped).toBe(true);
    expect(pool(g).colorless).toBe(7);
    g.resolveTopOfStack();
    expect(byId(g, 'vic')?.damage).toBe(2);
    await resetGame(gameId);

    const empty = await run('TalonEmpty', [perm(SRC, 'Talon of Pain', 'Artifact', TALON, {}), creature('vic', 'Victim', 2)]);
    await empty.handlers.activateBattlefieldAbility({ gameId: empty.gameId, permanentId: SRC, abilityId: 'src_card-ability-0', xValue: 1 });
    expect(empty.errors).toEqual(['INSUFFICIENT_COUNTERS']);
    expect(byId(empty.g, SRC).tapped).toBe(false);
    await resetGame(empty.gameId);
  });

  it('Suncrusher: "Remove a +1/+1 counter" needs a counter; with one it returns to hand', async () => {
    const none = await run('SuncrusherNone', [perm(SRC, 'Suncrusher', 'Artifact Creature \u2014 Construct', SUNCRUSHER, {})]);
    await none.handlers.activateBattlefieldAbility({ gameId: none.gameId, permanentId: SRC, abilityId: 'src_card-ability-1' });
    expect(none.errors).toEqual(['INSUFFICIENT_COUNTERS']);
    expect(byId(none.g, SRC)).toBeTruthy();
    expect(pool(none.g).colorless).toBe(9);
    await resetGame(none.gameId);

    const one = await run('SuncrusherOne', [perm(SRC, 'Suncrusher', 'Artifact Creature \u2014 Construct', SUNCRUSHER, { counters: { '+1/+1': 1 } })]);
    await one.handlers.activateBattlefieldAbility({ gameId: one.gameId, permanentId: SRC, abilityId: 'src_card-ability-1' });
    expect(one.errors).toEqual([]);
    expect(pool(one.g).colorless).toBe(7);
    one.g.resolveTopOfStack();
    expect(byId(one.g, SRC)).toBeUndefined();
    await resetGame(one.gameId);
  });
});