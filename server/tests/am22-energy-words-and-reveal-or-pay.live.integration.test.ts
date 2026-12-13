import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createGameIfNotExists, deleteGame, initDb } from '../src/db/index.js';
import { registerGameActions } from '../src/socket/game-actions.js';
import { registerInteractionHandlers } from '../src/socket/interaction.js';
import { initializePriorityResolutionHandler, registerResolutionHandlers } from '../src/socket/resolution.js';
import { games } from '../src/socket/socket.js';
import { ensureGame } from '../src/socket/util.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';
import '../src/state/modules/priority.js';

// "Pay fifty {E}" (Aetherflux Conduit): energy counts written as words past ten were not read, so the clause was left
// as an unsupported cost. "Reveal a Merfolk card from your hand or pay {3}" (Silvergill Adept and its cycle):
// the "or pay" half was dropped, so a hand without the creature type made the spell uncastable (CR 601.2f/h).

const SILVERGILL = { id: 'adept', name: 'Silvergill Adept', mana_cost: '{1}{U}', type_line: 'Creature \u2014 Merfolk Wizard', cmc: 2, power: '2', toughness: '1',
  oracle_text: 'As an additional cost to cast this spell, reveal a Merfolk card from your hand or pay {3}.\nWhen this creature enters, draw a card.' };
const MERFOLK_CARD = { id: 'merf', name: 'Lord of Atlantis', mana_cost: '{U}{U}', type_line: 'Creature \u2014 Merfolk', cmc: 2, power: '2', toughness: '2', oracle_text: '' };
const OGRE = { id: 'ogre', name: 'Hand Ogre', mana_cost: '{2}{R}', type_line: 'Creature \u2014 Ogre', cmc: 3, power: '3', toughness: '3', oracle_text: '' };
const pool = (m: Record<string, number> = {}) => ({ white: 0, blue: 0, black: 0, red: 0, green: 0, colorless: 0, ...m });

describe.each([['legacy', '0'], ['IR primary', '1']] as const)('energy number words and reveal-or-pay cast costs (live, %s)', (_m, primary) => {
  const gameId = `test_am22_energy_reveal_${primary}`;
  let emitted: Array<{ event: string; payload: any }> = [];
  let handlers: Record<string, Function> = {};
  beforeAll(async () => { await initDb(); });
  beforeEach(async () => {
    process.env.ORACLE_IR_SPELL_PRIMARY = primary; process.env.ORACLE_IR_TRIGGER_PRIMARY = primary;
    ResolutionQueueManager.removeQueue(gameId); games.delete(gameId as any); await deleteGame(gameId);
  });

  function setup(hand: any[], mana: Record<string, number>, battlefield: any[] = [], energy = 0) {
    createGameIfNotExists(gameId, 'commander', 40, undefined, 'p1');
    const game: any = ensureGame(gameId); const s = game.state;
    s.players = [{ id: 'p1', name: 'P1', spectator: false, life: 40 }, { id: 'p2', name: 'P2', spectator: false, life: 40 }];
    s.life = { p1: 40, p2: 40 }; s.phase = 'precombatMain'; s.step = 'MAIN1';
    s.turnPlayer = 'p1'; s.activePlayer = 'p1'; s.priority = 'p1'; s.stack = [];
    s.manaPool = { p1: pool(mana), p2: pool() }; s.energy = { p1: energy };
    s.battlefield = battlefield;
    s.zones = {
      p1: { hand: hand.map((c) => ({ ...c, zone: 'hand' })), handCount: hand.length, graveyard: [], graveyardCount: 0, exile: [],
        library: Array.from({ length: 10 }, (_, i) => ({ id: 'lib' + i, name: 'Library ' + i, type_line: 'Instant' })), libraryCount: 10 },
      p2: { hand: [], handCount: 0, graveyard: [], graveyardCount: 0, exile: [], library: [], libraryCount: 0 },
    };
    emitted = []; handlers = {};
    const push = (event: string, payload: any) => emitted.push({ event, payload });
    const socket: any = { id: 'p1_socket', data: { playerId: 'p1', spectator: false, gameId }, rooms: new Set([gameId]),
      on: (ev: string, fn: Function) => { handlers[ev] = fn; }, emit: push, to: () => ({ emit: push }) };
    const io: any = { to: () => ({ emit: push }), emit: push, sockets: { sockets: new Map([[socket.id, socket]]) } };
    initializePriorityResolutionHandler(io);
    registerResolutionHandlers(io, socket); registerGameActions(io, socket); registerInteractionHandlers(io, socket);
    return game;
  }
  const errors = () => emitted.filter((e) => e.event === 'error').map((e) => e.payload);
  const pending = () => (ResolutionQueueManager.getQueue(gameId)?.steps || []).filter((st: any) => st.status === 'pending') as any[];
  const answer = (step: any, selections: any) => handlers.submitResolutionResponse({ gameId, stepId: step.id, selections });

  it('"{T}, Pay fifty {E}" spends fifty energy and puts the ability on the stack', async () => {
    const conduit = { id: 'conduit', controller: 'p1', owner: 'p1', tapped: false, summoningSickness: false, counters: {},
      card: { id: 'conduit_card', name: 'Aetherflux Conduit', type_line: 'Artifact', oracle_text: '{T}, Pay fifty {E}: Draw seven cards.' } };
    const game = setup([], {}, [conduit], 55);
    await handlers.activateBattlefieldAbility({ gameId, permanentId: 'conduit', abilityId: 'conduit_card-ability-0' });
    expect(errors(), JSON.stringify(errors())).toEqual([]);
    expect(game.state.energy.p1).toBe(5);
    expect(game.state.battlefield[0].tapped).toBe(true);
    expect(game.state.stack.length).toBe(1);
  });

  it('"Pay fifty {E}" with 49 energy is refused and spends nothing', async () => {
    const conduit = { id: 'conduit', controller: 'p1', owner: 'p1', tapped: false, summoningSickness: false, counters: {},
      card: { id: 'conduit_card', name: 'Aetherflux Conduit', type_line: 'Artifact', oracle_text: '{T}, Pay fifty {E}: Draw seven cards.' } };
    const game = setup([], {}, [conduit], 49);
    await handlers.activateBattlefieldAbility({ gameId, permanentId: 'conduit', abilityId: 'conduit_card-ability-0' });
    expect(errors().map((e: any) => e.code)).toContain('INSUFFICIENT_ENERGY');
    expect(game.state.energy.p1).toBe(49);
    expect(game.state.battlefield[0].tapped).toBe(false);
    expect(game.state.stack.length).toBe(0);
  });

  it('reveal-or-pay with no Merfolk in hand offers paying {3}, which is added to the cost', async () => {
    const game = setup([SILVERGILL, OGRE], { blue: 1, colorless: 4 });
    await handlers.requestCastSpell({ gameId, cardId: 'adept' });
    expect(errors(), JSON.stringify(errors())).toEqual([]);
    const choice = pending()[0];
    expect(choice?.spellAdditionalCostOrPayChoice).toBe(true);
    expect(choice.options.map((o: any) => o.id)).toEqual(['pay_instead']);
    await answer(choice, ['pay_instead']);
    const paymentStep = pending()[0];
    expect(paymentStep?.type).toBe('mana_payment_choice');
    expect(String(paymentStep?.manaCost || '')).toContain('{3}');
    await answer(paymentStep, { payment: [] });
    expect(errors(), JSON.stringify(errors())).toEqual([]);
    expect(game.state.stack.map((item: any) => item.card?.id)).toEqual(['adept']);
    expect(game.state.manaPool.p1).toEqual(pool());
  });

  it('reveal-or-pay with a Merfolk in hand offers both ways; revealing pays only the printed cost', async () => {
    const game = setup([SILVERGILL, MERFOLK_CARD], { blue: 1, colorless: 1 });
    await handlers.requestCastSpell({ gameId, cardId: 'adept' });
    expect(errors(), JSON.stringify(errors())).toEqual([]);
    const choice = pending()[0];
    expect(choice?.spellAdditionalCostOrPayChoice).toBe(true);
    expect(choice.options.map((o: any) => o.id)).toEqual(['pay_additional_cost', 'pay_instead']);
    await answer(choice, ['pay_additional_cost']);
    const reveal = pending()[0];
    expect(reveal?.type).toBe('additional_cost_payment');
    expect((reveal.availableCards || []).map((c: any) => c.id)).toEqual(['merf']);
    await answer(reveal, ['merf']);
    const paymentStep = pending()[0];
    expect(paymentStep?.type).toBe('mana_payment_choice');
    expect(String(paymentStep?.manaCost || '')).not.toContain('{3}');
    await answer(paymentStep, { payment: [] });
    expect(errors(), JSON.stringify(errors())).toEqual([]);
    expect(game.state.stack.map((item: any) => item.card?.id)).toEqual(['adept']);
    expect(game.state.zones.p1.hand.map((c: any) => c.id)).toEqual(['merf']);
  });
});
