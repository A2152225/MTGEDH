import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createGameIfNotExists, deleteGame, initDb } from '../src/db/index.js';
import { ensureGame } from '../src/socket/util.js';
import '../src/state/modules/priority.js';
import { registerInteractionHandlers } from '../src/socket/interaction.js';
import { initializePriorityResolutionHandler, registerResolutionHandlers } from '../src/socket/resolution.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';
import { games } from '../src/socket/socket.js';

// AM-42: generic activated-ability cost families that were rejected as UNSUPPORTED_COST, driven through the
// live activateBattlefieldAbility socket path (and the cost prompts it queues).

type GameKey = Parameters<typeof games.delete>[0];
const io: any = { to: () => ({ emit: () => {} }), emit: () => {}, sockets: { sockets: new Map() } };

type CardSpec = { name: string; type_line: string; oracle_text?: string; mana_cost?: string; cmc?: number; power?: string; toughness?: string; colors?: string[] };

const card = (id: string, spec: CardSpec) => ({ id, oracle_text: '', mana_cost: '', ...spec });
const BEAR: CardSpec = { name: 'Runeclaw Bear', type_line: 'Creature \u2014 Bear', mana_cost: '{1}{G}', cmc: 2, power: '2', toughness: '2', colors: ['G'] };
const GIANT: CardSpec = { name: 'Hill Giant', type_line: 'Creature \u2014 Giant', mana_cost: '{3}{R}', cmc: 4, power: '3', toughness: '3', colors: ['R'] };
const SHOCK: CardSpec = { name: 'Shock', type_line: 'Instant', mana_cost: '{R}', cmc: 1, colors: ['R'] };
const OPT: CardSpec = { name: 'Opt', type_line: 'Instant', mana_cost: '{U}', cmc: 1, colors: ['U'] };
const FOREST: CardSpec = { name: 'Forest', type_line: 'Basic Land \u2014 Forest' };
const RING: CardSpec = { name: 'Sol Ring', type_line: 'Artifact', mana_cost: '{1}', cmc: 1 };
const TRINKET: CardSpec = { name: 'Bone Trinket', type_line: 'Artifact', mana_cost: '{2}', cmc: 2 };

describe.each([['legacy', '0'], ['IR primary', '1']] as const)('AM-42 unsupported activation costs (live, %s)', (_m, primary) => {
  const gameId = 'test_am42_unsupported_costs_' + primary;
  let emitted: Array<{ event: string; payload: any }> = [];
  let handlers: Record<string, Function> = {};
  async function reset() { ResolutionQueueManager.removeQueue(gameId); games.delete(gameId as GameKey); await deleteGame(gameId); }
  beforeAll(async () => { await initDb(); initializePriorityResolutionHandler(io); });
  beforeEach(async () => {
    if (primary === '1') {
      process.env.ORACLE_IR_SPELL_PRIMARY = '1'; process.env.ORACLE_IR_TRIGGER_PRIMARY = '1';
    } else {
      process.env.ORACLE_IR_SPELL_PRIMARY = '0'; process.env.ORACLE_IR_TRIGGER_PRIMARY = '0';
    }
    await reset();
  });

  function perm(id: string, spec: CardSpec, controller = 'p1', extra: Record<string, unknown> = {}) {
    return { id, controller, owner: controller, tapped: false, summoningSickness: false, counters: {}, card: card(id + '_card', spec), ...extra };
  }

  function seed(source: CardSpec, opts: { counters?: Record<string, number>; battlefield?: any[]; hand?: CardSpec[]; graveyard?: CardSpec[]; life?: number; attachedTo?: string; energy?: number } = {}) {
    createGameIfNotExists(gameId, 'commander', 40, undefined, 'p1');
    const g: any = ensureGame(gameId); g.gameId = gameId; games.set(gameId as GameKey, g);
    const life = opts.life ?? 40;
    g.state.players = [{ id: 'p1', name: 'P1', spectator: false, life }, { id: 'p2', name: 'P2', spectator: false, life: 40 }];
    g.state.life = { p1: life, p2: 40 };
    g.state.turnPlayer = 'p1'; g.state.priority = 'p1'; g.state.phase = 'precombatMain'; g.state.step = 'MAIN1'; g.state.stack = [];
    const src: any = { id: 'src', controller: 'p1', owner: 'p1', tapped: false, summoningSickness: false, counters: { ...(opts.counters || {}) }, card: card('src_card', source) };
    if (opts.attachedTo) src.attachedTo = opts.attachedTo;
    g.state.battlefield = [src, ...(opts.battlefield || [])];
    g.state.manaPool = { p1: { white: 9, blue: 9, black: 9, red: 9, green: 9, colorless: 9 } };
    if (opts.energy !== undefined) g.state.energy = { p1: opts.energy };
    const hand = (opts.hand || [BEAR, SHOCK, OPT, GIANT]).map((c, i) => card('h' + (i + 1), c));
    const graveyard = (opts.graveyard || [BEAR, SHOCK, GIANT, { ...BEAR, name: 'Grizzly Bears' }]).map((c, i) => card('gy' + (i + 1), c));
    const library = [OPT, OPT, OPT, OPT, OPT, OPT].map((c, i) => card('l' + (i + 1), c));
    g.state.zones = {
      p1: { hand, handCount: hand.length, library, libraryCount: library.length, exile: [], graveyard, graveyardCount: graveyard.length },
      p2: { hand: [], handCount: 0, library: [], libraryCount: 0, exile: [], graveyard: [], graveyardCount: 0 },
    };
    emitted = []; handlers = {};
    const socket: any = { data: { playerId: 'p1', spectator: false, gameId }, rooms: new Set([gameId]),
      on: (ev: string, fn: Function) => { handlers[ev] = fn; }, emit: (event: string, payload: any) => emitted.push({ event, payload }) };
    // Errors sent with emitToPlayer go to the player's connected sockets.
    io.sockets.sockets = new Map([['p1_socket', socket]]);
    registerInteractionHandlers(io, socket); registerResolutionHandlers(io, socket);
    return g;
  }
  const errors = () => emitted.filter((e) => e.event === 'error').map((e) => e.payload);
  const errorCodes = () => errors().map((e: any) => e?.code);
  const pending = () => ((ResolutionQueueManager.getQueue(gameId)?.steps || []) as any[]).filter((s: any) => !(s.completed || s.resolved));
  const stepOf = (type: string) => pending().find((s: any) => s.type === type);
  const onBattlefield = (g: any, id: string) => (g.state.battlefield || []).some((p: any) => p?.id === id);
  const bf = (g: any, id: string) => (g.state.battlefield || []).find((p: any) => p?.id === id);
  const stackSize = (g: any) => (g.state.stack || []).length;
  const activate = (ability = 0, extra: Record<string, unknown> = {}) => handlers['activateBattlefieldAbility']({ gameId, permanentId: 'src', abilityId: 'src_card-ability-' + ability, ...extra });
  const answer = (step: any, selections: any[], extra: Record<string, unknown> = {}) => handlers['submitResolutionResponse']({ gameId, stepId: step.id, selections, ...extra });
  const ids = (arr: any) => (Array.isArray(arr) ? arr : []).map((x: any) => typeof x === 'string' ? x : String(x?.id ?? ''));

  it('Phyrexian mana + discard: "{1}{R/P}{R/P}, Discard two cards" pays mana and discards', async () => {
    const g = seed({ name: 'Solphim, Mayhem Dominus', type_line: 'Legendary Creature \u2014 Phyrexian Horror',
      oracle_text: '{1}{R/P}{R/P}, Discard two cards: Put an indestructible counter on Solphim. ({R/P} can be paid with either {R} or 2 life.)' });
    await activate(0);
    expect(errors(), JSON.stringify(errors())).toEqual([]);
    const step = stepOf('discard_selection');
    expect(step, 'discard step').toBeTruthy();
    await answer(step, ['h1', 'h2']);
    expect(errors(), JSON.stringify(errors())).toEqual([]);
    expect(g.state.zones.p1.hand.length).toBe(2);
    expect(stackSize(g)).toBe(1);
  });

  it('Phyrexian mana + exile from graveyard: "{B/P}{B/P}, Exile three creature cards from your graveyard"', async () => {
    const g = seed({ name: 'Drivnod, Carnage Dominus', type_line: 'Legendary Creature \u2014 Phyrexian Horror',
      oracle_text: '{B/P}{B/P}, Exile three creature cards from your graveyard: Put an indestructible counter on Drivnod. ({B/P} can be paid with either {B} or 2 life.)' });
    await activate(0);
    expect(errors(), JSON.stringify(errors())).toEqual([]);
    const step = stepOf('graveyard_selection');
    expect(step, 'graveyard step').toBeTruthy();
    await answer(step, ['gy1', 'gy3', 'gy4']);
    expect(errors(), JSON.stringify(errors())).toEqual([]);
    expect(g.state.zones.p1.exile.length).toBe(3);
    expect(stackSize(g)).toBe(1);
  });

  it('Announced {X} + return a land: "{X}{W}, Return a land you control to its owner\'s hand"', async () => {
    const g = seed({ name: 'Tameshi, Reality Architect', type_line: 'Legendary Creature \u2014 Moonfolk Wizard',
      oracle_text: "{X}{W}, Return a land you control to its owner's hand: Return target artifact or enchantment card with mana value X or less from your graveyard to the battlefield. Activate only as a sorcery." },
      { battlefield: [perm('land1', FOREST)] });
    await activate(0, { xValue: 2 });
    expect(errors(), JSON.stringify(errors())).toEqual([]);
    const step = stepOf('target_selection');
    expect(step, 'return-land cost step').toBeTruthy();
    await answer(step, ['land1']);
    expect(errors(), JSON.stringify(errors())).toEqual([]);
    expect(onBattlefield(g, 'land1')).toBe(false);
    // The ability itself still needs its graveyard target.
    const target = stepOf('target_selection');
    if (target) await answer(target, ['gy3']);
    expect(errors(), JSON.stringify(errors())).toEqual([]);
    expect(stackSize(g)).toBe(1);
  });

  it('"{X}, {T}, Tap X untapped artifacts you control": X is the number tapped', async () => {
    const g = seed({ name: 'Necron Overlord', type_line: 'Artifact Creature \u2014 Necron Noble',
      oracle_text: 'Relentless March \u2014 {X}, {T}, Tap X untapped artifacts you control: Target opponent loses X life.' },
      { battlefield: [perm('art1', RING), perm('art2', RING)] });
    await activate(0);
    expect(errors(), JSON.stringify(errors())).toEqual([]);
    const target = stepOf('target_selection');
    expect(target, 'opponent target step').toBeTruthy();
    await answer(target, ['p2']);
    expect(errors(), JSON.stringify(errors())).toEqual([]);
    const tap = stepOf('tap_untap_target');
    expect(tap, 'tap cost step').toBeTruthy();
    await answer(tap, ['art1', 'art2'], { action: 'tap' });
    expect(errors(), JSON.stringify(errors())).toEqual([]);
    expect(bf(g, 'art1').tapped).toBe(true);
    expect(bf(g, 'art2').tapped).toBe(true);
    expect(stackSize(g)).toBe(1);
  });

  it('"Pay N life for each <kind> counter on this enchantment" pays life scaled by the counters', async () => {
    const g = seed({ name: 'Tornado', type_line: 'Enchantment',
      oracle_text: '{2}{G}, Pay 3 life for each velocity counter on this enchantment: Destroy target permanent and put a velocity counter on this enchantment. Activate only once each turn.' },
      { counters: { velocity: 2 }, battlefield: [perm('opp1', BEAR, 'p2')] });
    await activate(0);
    expect(errorCodes()).not.toContain('UNSUPPORTED_COST');
    const target = stepOf('target_selection');
    if (target) await answer(target, ['opp1']);
    expect(errors(), JSON.stringify(errors())).toEqual([]);
    expect(stackSize(g)).toBe(1);
    expect(g.state.life.p1).toBe(34);
  });

  it('"Pay 1 life, Blight 2" pays the life and puts two -1/-1 counters on a chosen creature', async () => {
    const g = seed({ name: 'Champion of the Weird', type_line: 'Creature \u2014 Goblin Berserker',
      oracle_text: 'Pay 1 life, Blight 2: Target opponent blights 2. Activate only as a sorcery.' },
      { battlefield: [perm('bear1', GIANT)] });
    await activate(0);
    expect(errors(), JSON.stringify(errors())).toEqual([]);
    const blight = pending().find((s: any) => s.keywordBlight === true);
    expect(blight, 'blight cost step').toBeTruthy();
    await answer(blight, ['bear1']);
    expect(errors(), JSON.stringify(errors())).toEqual([]);
    expect(Number(bf(g, 'bear1')?.counters?.['-1/-1'] || 0)).toBe(2);
    const target = stepOf('target_selection');
    if (target) await answer(target, ['p2']);
    expect(errors(), JSON.stringify(errors())).toEqual([]);
    expect(g.state.life.p1).toBe(39);
    expect(stackSize(g)).toBe(1);
  });

  it('"{1}{W}, Blight 1, Sacrifice this Aura" blights, then sacrifices the Aura', async () => {
    const g = seed({ name: 'Spiral into Solitude', type_line: 'Enchantment \u2014 Aura',
      oracle_text: '{1}{W}, Blight 1, Sacrifice this Aura: Exile enchanted creature. (To blight 1, put a -1/-1 counter on a creature you control.)' },
      { battlefield: [perm('bear1', GIANT), perm('opp1', BEAR, 'p2')], attachedTo: 'opp1' });
    await activate(0);
    expect(errors(), JSON.stringify(errors())).toEqual([]);
    const blight = pending().find((s: any) => s.keywordBlight === true);
    expect(blight, 'blight cost step').toBeTruthy();
    await answer(blight, ['bear1']);
    expect(errors(), JSON.stringify(errors())).toEqual([]);
    expect(Number(bf(g, 'bear1')?.counters?.['-1/-1'] || 0)).toBe(1);
    expect(onBattlefield(g, 'src')).toBe(false);
    expect(stackSize(g)).toBe(1);
  });

  it('Keyword reminder cost "Transfigure {1}{B}{B}" is "{1}{B}{B}, Sacrifice this creature"', async () => {
    const g = seed({ name: 'Fleshwrither', type_line: 'Creature \u2014 Horror',
      oracle_text: 'Transfigure {1}{B}{B} ({1}{B}{B}, Sacrifice this creature: Search your library for a creature card with the same mana value as this creature, put that card onto the battlefield, then shuffle. Transfigure only as a sorcery.)' });
    await activate(0);
    expect(errorCodes()).not.toContain('UNSUPPORTED_COST');
    for (let i = 0; i < 4 && pending().length; i++) {
      const s = pending()[0];
      await answer(s, ids(s.validCards || s.cards || s.validTargets).slice(0, 1));
    }
    expect(errors(), JSON.stringify(errors())).toEqual([]);
    expect(onBattlefield(g, 'src')).toBe(false);
  });

  it('"Exile a creature card from your graveyard and pay its mana cost" pays the exiled card\'s mana cost', async () => {
    const g = seed({ name: 'Back from the Brink', type_line: 'Enchantment',
      oracle_text: "Exile a creature card from your graveyard and pay its mana cost: Create a token that's a copy of that card. Activate only as a sorcery." },
      { graveyard: [GIANT, SHOCK] });
    g.state.manaPool.p1 = { white: 0, blue: 0, black: 0, red: 0, green: 0, colorless: 0 };
    await activate(0);
    expect(errors(), JSON.stringify(errors())).toEqual([]);
    const step = stepOf('graveyard_selection');
    expect(step, 'graveyard step').toBeTruthy();
    await answer(step, ['gy1']);
    // Hill Giant costs {3}{R}; with an empty pool the activation cannot be paid and nothing is exiled.
    expect(errorCodes()).toContain('INSUFFICIENT_MANA');
    expect(g.state.zones.p1.exile.length).toBe(0);

    await reset();
    const g2 = seed({ name: 'Back from the Brink', type_line: 'Enchantment',
      oracle_text: "Exile a creature card from your graveyard and pay its mana cost: Create a token that's a copy of that card. Activate only as a sorcery." },
      { graveyard: [GIANT, SHOCK] });
    g2.state.manaPool.p1 = { white: 0, blue: 0, black: 0, red: 1, green: 0, colorless: 3 };
    await activate(0);
    const step2 = stepOf('graveyard_selection');
    expect(step2, 'graveyard step').toBeTruthy();
    await answer(step2, ['gy1']);
    expect(errors(), JSON.stringify(errors())).toEqual([]);
    expect(g2.state.zones.p1.exile.map((c: any) => c.id)).toEqual(['gy1']);
    expect(stackSize(g2)).toBe(1);
    const pool = g2.state.manaPool.p1;
    expect(Number(pool.red || 0) + Number(pool.colorless || 0)).toBe(0);
  });

  it('"Tap two untapped creatures you control, Sacrifice this land" taps the chosen creatures and sacrifices the land', async () => {
    const g = seed({ name: 'Grove of the Guardian', type_line: 'Land',
      oracle_text: '{T}: Add {C}.\n{3}{G}{W}, {T}, Tap two untapped creatures you control, Sacrifice this land: Create an 8/8 green and white Elemental creature token with vigilance.' },
      { battlefield: [perm('bear1', BEAR), perm('bear2', GIANT)] });
    await activate(1);
    expect(errors(), JSON.stringify(errors())).toEqual([]);
    const tap = stepOf('tap_untap_target');
    expect(tap, 'tap cost step').toBeTruthy();
    await answer(tap, ['bear1', 'bear2'], { action: 'tap' });
    expect(errors(), JSON.stringify(errors())).toEqual([]);
    expect(bf(g, 'bear1').tapped).toBe(true);
    expect(onBattlefield(g, 'src')).toBe(false);
    expect(stackSize(g)).toBe(1);
  });

  it('"Remove a +1/+1 counter or a charge counter from a permanent you control" accepts either kind', async () => {
    const g = seed({ name: 'Ion Storm', type_line: 'Enchantment',
      oracle_text: '{1}{R}, Remove a +1/+1 counter or a charge counter from a permanent you control: This enchantment deals 2 damage to any target.' },
      { battlefield: [perm('engine', RING, 'p1', { counters: { charge: 2 } }), perm('opp1', BEAR, 'p2')] });
    await activate(0);
    expect(errors(), JSON.stringify(errors())).toEqual([]);
    const cost = pending().find((s: any) => s.removeCountersAbilityAsCost === true);
    expect(cost, 'remove-counter cost step').toBeTruthy();
    await answer(cost, ['engine']);
    expect(errors(), JSON.stringify(errors())).toEqual([]);
    expect(Number(bf(g, 'engine')?.counters?.charge || 0)).toBe(1);
    const target = stepOf('target_selection');
    if (target) await answer(target, ['opp1']);
    expect(errors(), JSON.stringify(errors())).toEqual([]);
    expect(stackSize(g)).toBe(1);
  });

  it('"{B}, Pay 1 life, Mill a card, Discard a card, Sacrifice this enchantment" pays every part', async () => {
    const g = seed({ name: 'Sinister Concoction', type_line: 'Enchantment',
      oracle_text: '{B}, Pay 1 life, Mill a card, Discard a card, Sacrifice this enchantment: Destroy target creature.' },
      { battlefield: [perm('opp1', BEAR, 'p2')] });
    await activate(0);
    const target = stepOf('target_selection');
    if (target) await answer(target, ['opp1']);
    const disc = stepOf('discard_selection');
    if (disc) await answer(disc, ['h1']);
    const target2 = stepOf('target_selection');
    if (target2) await answer(target2, ['opp1']);
    expect(errors(), JSON.stringify(errors())).toEqual([]);
    expect(g.state.zones.p1.hand.length).toBe(3);
    expect(g.state.zones.p1.library.length).toBe(5);
    expect(g.state.life.p1).toBe(39);
    expect(onBattlefield(g, 'src')).toBe(false);
    expect(stackSize(g)).toBe(1);
  });

  it('"Sacrifice an artifact or discard a nonland card" offers both costs; sacrificing pays the chosen one', async () => {
    const g = seed({ name: 'Bullseye, Death Dealer', type_line: 'Legendary Creature - Human Assassin Villain',
      oracle_text: 'When Bullseye enters, you may sacrifice an artifact or discard a nonland card. When you do, Bullseye deals 2 damage to any target.\n{3}, {T}, Sacrifice an artifact or discard a nonland card: Bullseye deals 2 damage to any target.' },
      { battlefield: [perm('art1', RING), perm('opp1', BEAR, 'p2')] });
    await activate(1);
    expect(errors(), JSON.stringify(errors())).toEqual([]);
    const target = pending().find((s: any) => s.preCostAbilityTargetSelection === true);
    expect(target, 'target first').toBeTruthy();
    await answer(target, ['opp1']);
    const choice = pending().find((s: any) => s.sacrificeOrDiscardAlternativeCostChoice === true);
    expect(choice, 'alternative cost choice').toBeTruthy();
    expect(choice.options.map((o: any) => o.id)).toEqual(['alt_0', 'alt_1']);
    await answer(choice, ['alt_0']);
    expect(errors(), JSON.stringify(errors())).toEqual([]);
    const sac = pending().find((s: any) => s.sacrificeAbilityAsCost === true);
    expect(sac, 'sacrifice cost step (no repeated target prompt)').toBeTruthy();
    await answer(sac, ['art1']);
    expect(errors(), JSON.stringify(errors())).toEqual([]);
    expect(onBattlefield(g, 'art1')).toBe(false);
    expect(g.state.zones.p1.hand.length).toBe(4);
    expect(bf(g, 'src').tapped).toBe(true);
    expect(stackSize(g)).toBe(1);
    expect((g.state.stack[0] as any)?.targets ?? ['opp1']).toContain('opp1');
  });

  it('"Sacrifice an artifact or discard a nonland card" can be paid by discarding', async () => {
    const g = seed({ name: 'Bullseye, Death Dealer', type_line: 'Legendary Creature - Human Assassin Villain',
      oracle_text: '{3}, {T}, Sacrifice an artifact or discard a nonland card: Bullseye deals 2 damage to any target.' },
      { battlefield: [perm('art1', RING), perm('opp1', BEAR, 'p2')] });
    await activate(0);
    const target = pending().find((s: any) => s.preCostAbilityTargetSelection === true);
    if (target) await answer(target, ['opp1']);
    const choice = pending().find((s: any) => s.sacrificeOrDiscardAlternativeCostChoice === true);
    expect(choice, 'alternative cost choice').toBeTruthy();
    await answer(choice, ['alt_1']);
    expect(errors(), JSON.stringify(errors())).toEqual([]);
    const disc = stepOf('discard_selection');
    expect(disc, 'discard cost step').toBeTruthy();
    await answer(disc, ['h1']);
    expect(errors(), JSON.stringify(errors())).toEqual([]);
    expect(g.state.zones.p1.hand.length).toBe(3);
    expect(onBattlefield(g, 'art1')).toBe(true);
    expect(bf(g, 'src').tapped).toBe(true);
    expect(stackSize(g)).toBe(1);
  });

  it('"Sacrifice an artifact or discard a nonland card" skips the choice when only a discard is possible', async () => {
    const g = seed({ name: 'Bullseye, Death Dealer', type_line: 'Legendary Creature - Human Assassin Villain',
      oracle_text: '{3}, {T}, Sacrifice an artifact or discard a nonland card: Bullseye deals 2 damage to any target.' },
      { battlefield: [perm('opp1', BEAR, 'p2')] });
    await activate(0);
    const target = pending().find((s: any) => s.preCostAbilityTargetSelection === true);
    if (target) await answer(target, ['opp1']);
    expect(pending().find((s: any) => s.sacrificeOrDiscardAlternativeCostChoice === true)).toBeFalsy();
    const disc = stepOf('discard_selection');
    expect(disc, 'discard cost step').toBeTruthy();
    if (disc) await answer(disc, ['h2']);
    const afterDiscard = stepOf('target_selection');
    if (afterDiscard) await answer(afterDiscard, ['opp1']);
    expect(errors(), JSON.stringify(errors())).toEqual([]);
    expect(g.state.zones.p1.hand.length).toBe(3);
    expect(stackSize(g)).toBe(1);
  });

  it('"Sacrifice two artifact tokens, Exile an artifact or creature card from your graveyard" pays both parts', async () => {
    const TOKEN_RING: CardSpec = { name: 'Treasure', type_line: 'Token Artifact - Treasure' };
    const g = seed({ name: 'Tawnos, Solemn Survivor', type_line: 'Legendary Creature - Human Artificer',
      oracle_text: "{2}, {T}: Create a token that's a copy of up to one target artifact token you control. Mill two cards.\n{1}{W}{U}{B}, {T}, Sacrifice two artifact tokens, Exile an artifact or creature card from your graveyard: Create a token that's a copy of the exiled card, except it's an artifact in addition to its other types. Activate only as a sorcery." },
      { battlefield: [perm('tokA', TOKEN_RING, 'p1', { isToken: true }), perm('tokB', TOKEN_RING, 'p1', { isToken: true }), perm('art1', RING)] });
    await activate(1);
    expect(errors(), JSON.stringify(errors())).toEqual([]);
    const gy = pending().find((s: any) => s.graveyardExileAbilityAsCost === true);
    expect(gy, 'graveyard exile cost step').toBeTruthy();
    expect(gy.validTargets.map((t: any) => t.id).sort()).toEqual(['gy1', 'gy3', 'gy4']);
    await answer(gy, ['gy1']);
    expect(errors(), JSON.stringify(errors())).toEqual([]);
    expect(g.state.zones.p1.exile.map((c: any) => c.id)).toEqual(['gy1']);
    const sac = pending().find((s: any) => s.sacrificeAbilityAsCost === true);
    expect(sac, 'sacrifice follow-up step').toBeTruthy();
    expect(sac.validTargets.map((t: any) => t.id).sort()).toEqual(['tokA', 'tokB']);
    await answer(sac, ['tokA', 'tokB']);
    expect(errors(), JSON.stringify(errors())).toEqual([]);
    expect(onBattlefield(g, 'tokA')).toBe(false);
    expect(onBattlefield(g, 'tokB')).toBe(false);
    expect(onBattlefield(g, 'art1')).toBe(true);
    expect(bf(g, 'src').tapped).toBe(true);
    expect(stackSize(g)).toBe(1);
    const pool = g.state.manaPool.p1;
    expect(Number(pool.white || 0) + Number(pool.blue || 0) + Number(pool.black || 0) + Number(pool.colorless || 0)).toBe(9 * 4 - 4);
  });

  it('"Tap two untapped creatures you control that share a creature type" offers the creatures', async () => {
    const g = seed({ name: 'Weight of Conscience', type_line: 'Enchantment - Aura',
      oracle_text: "Enchant creature\nEnchanted creature can't attack.\nTap two untapped creatures you control that share a creature type: Exile enchanted creature." },
      { battlefield: [perm('bear1', BEAR), perm('bear2', BEAR), perm('opp1', BEAR, 'p2')], attachedTo: 'opp1' });
    await activate(0);
    const tap = stepOf('tap_untap_target');
    expect(tap, 'tap cost step').toBeTruthy();
    await answer(tap, ['bear1', 'bear2'], { action: 'tap' });
    expect(errors(), JSON.stringify(errors())).toEqual([]);
    expect(bf(g, 'bear1').tapped).toBe(true);
    expect(bf(g, 'bear2').tapped).toBe(true);
    expect(stackSize(g)).toBe(1);
  });
});
