import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createGameIfNotExists, deleteGame, initDb } from '../src/db/index.js';
import { ensureGame } from '../src/socket/util.js';
import { initializePriorityResolutionHandler } from '../src/socket/resolution.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';
import { games } from '../src/socket/socket.js';
import { consumeDelayedSpellCopiesForCast } from '../src/socket/game-actions-handlers/gameActionsSpellCopyHeroicTriggers.js';
import { applyOracleIRStepsOnServer } from '../src/state/modules/oracleIrServerZoneSync.js';
import { collectOracleEffectSteps } from '../src/state/modules/trigger-runtime-wiring.js';
import { buildOracleIRExecutionContext } from '../../rules-engine/src/oracleIRExecutorExecutionContext.js';
import { getStackItems } from '../../rules-engine/src/stackOperations.js';
import '../src/state/modules/priority.js';

/**
 * AM-27 copy_spell riders through live server paths, in both IR modes:
 *  - "copy the next ... spell you cast this turn when you cast it" (Flamehold Grappler, Sea Gate Stormcaller)
 *    resolves from the trigger stack into next-cast copies and never copies a spell already on the stack;
 *    "If ~ was kicked, copy that spell twice instead" doubles them.
 *  - "copy target ... spell ... three times / twice" (Myojin of Cryptic Dreams, Venser, Fervent Forger) and a
 *    retarget rider inside a conditional (Lutri, the Spellchaser) through the server copy bridge.
 *  - "When ~ enters, attach all Equipment on the battlefield to it" (Vulshok Battlemaster).
 *  - "Exile two target ..., then return those cards to the battlefield under your control" (Ghostly Flicker).
 */
const io = { to: () => ({ emit: () => {} }), emit: () => {}, sockets: { sockets: new Map() } } as any;
const originalTrigger = process.env.ORACLE_IR_TRIGGER_PRIMARY;
const originalSpell = process.env.ORACLE_IR_SPELL_PRIMARY;
const FLAMEHOLD = 'copy the next spell with mana value 3 or less you cast this turn when you cast it. You may choose new targets for the copy.';
const SEA_GATE = 'copy the next instant or sorcery spell with mana value 2 or less you cast this turn when you cast it. If Sea Gate Stormcaller was kicked, copy that spell twice instead. You may choose new targets for the copies.';
let seq = 0;
const created: string[] = [];

function setupTrigger(mode: '1' | '0', name: string, effect: string, kicked = false) {
  process.env.ORACLE_IR_TRIGGER_PRIMARY = mode;
  seq += 1;
  const gameId = 'am27_copy_' + mode + '_' + seq;
  created.push(gameId);
  ResolutionQueueManager.removeQueue(gameId);
  games.delete(gameId as any);
  createGameIfNotExists(gameId, 'commander', 40);
  const game = ensureGame(gameId) as any;
  games.set(gameId as any, game);
  const s = game.state as any;
  s.players = [{ id: 'p1', name: 'P1', life: 40 }, { id: 'p2', name: 'P2', life: 40 }];
  s.zones = { p1: { hand: [], graveyard: [], exile: [], library: [] }, p2: { hand: [], graveyard: [], exile: [], library: [] } };
  s.turnPlayer = 'p1';
  s.activePlayer = 'p1';
  s.phase = 'main1';
  s.delayedSpellCopiesThisTurn = [];
  s.battlefield = [{
    id: 'src', controller: 'p1', owner: 'p1', counters: {}, tapped: false,
    card: { id: 'src_card', name, type_line: 'Creature — Wizard', oracle_text: 'When ' + name + ' enters, ' + effect, ...(kicked ? { wasKicked: true } : {}) },
    ...(kicked ? { wasKicked: true } : {}),
  }];
  s.stack = [
    { id: 'stk_old', type: 'spell', controller: 'p1', card: { id: 'old_card', name: 'Opt', type_line: 'Instant', oracle_text: 'Scry 1. Draw a card.', mana_cost: '{U}', cmc: 1 }, targets: [] },
    { id: 'trig_etb', type: 'triggered_ability', controller: 'p1', source: 'src', sourceName: name, description: effect, effect, triggerType: 'etb', mandatory: true },
  ];
  return { game, s, gameId };
}

function delayedList(game: any): any[] {
  const s = game.state as any;
  const fromState = Array.isArray(s.delayedSpellCopiesThisTurn) ? s.delayedSpellCopiesThisTurn : [];
  const fromGame = Array.isArray(game.delayedSpellCopiesThisTurn) ? game.delayedSpellCopiesThisTurn : [];
  return fromState.length >= fromGame.length ? fromState : fromGame;
}

function castInto(game: any, gameId: string, card: any, stackId: string): any[] {
  const s = game.state as any;
  s.stack.push({ id: stackId, type: 'spell', controller: 'p1', card, targets: [] });
  consumeDelayedSpellCopiesForCast(gameId, game, io, 'p1', card, stackId);
  return getStackItems(s.stack).filter((item: any) => item?.copiedFromStackItemId === stackId);
}

function copyProbe(name: string, text: string, kind: 'perm' | 'inst', targetController: string) {
  const tgt = kind === 'perm'
    ? { id: 'tcard', name: 'Grizzly Bears', type_line: 'Creature — Bear', oracle_text: '', power: '2', toughness: '2', mana_cost: '{1}{G}' }
    : { id: 'tcard', name: 'Opt', type_line: 'Instant', oracle_text: 'Scry 1. Draw a card.', mana_cost: '{U}' };
  seq += 1;
  const gameId = 'am27_copyir_' + seq;
  created.push(gameId);
  const state: any = {
    players: [{ id: 'p1', name: 'P1', hand: [], library: [], graveyard: [], life: 40 }, { id: 'p2', name: 'P2', hand: [], library: [], graveyard: [], life: 40 }],
    stack: [{ id: 'tstack', type: 'spell', controller: targetController, card: tgt, targets: [] }],
    battlefield: [{ id: 'srcperm', controller: 'p1', owner: 'p1', card: { id: 'srcc', name, type_line: 'Creature', oracle_text: text } }],
    zones: { p1: { hand: [], library: [], graveyard: [], exile: [] }, p2: { hand: [], library: [], graveyard: [], exile: [] } },
  };
  const ctx: any = { gameId, state, libraries: { p1: [], p2: [] }, bumpSeq: vi.fn(), io };
  const steps = collectOracleEffectSteps(text, name);
  const irCtx = buildOracleIRExecutionContext({ controllerId: 'p1', sourceId: 'srcperm', sourceName: name, sourceObjectType: 'ability', selectorContext: { targetSpellId: 'tstack', chosenObjectIds: ['tstack'] }, targetSpellId: 'tstack' } as any);
  const result = applyOracleIRStepsOnServer(ctx, state, steps, irCtx, { allowOptional: true }, { controller: 'p1', oracleText: text } as any);
  const copies = getStackItems(state.stack).filter((item: any) => item?.copiedFromStackItemId === 'tstack');
  return { steps, result, copies, state };
}

function findCopyStep(steps: readonly any[]): any {
  for (const step of steps) {
    if (step?.kind === 'copy_spell') return step;
    if (step?.kind === 'conditional') {
      const inner = findCopyStep(step.steps || []);
      if (inner) return inner;
    }
  }
  return undefined;
}

describe('AM-27 copy_spell riders (live)', () => {
  beforeAll(async () => { await initDb(); initializePriorityResolutionHandler(io); });
  afterEach(() => {
    process.env.ORACLE_IR_TRIGGER_PRIMARY = originalTrigger;
    if (originalSpell === undefined) delete process.env.ORACLE_IR_SPELL_PRIMARY; else process.env.ORACLE_IR_SPELL_PRIMARY = originalSpell;
    for (const id of created.splice(0)) {
      ResolutionQueueManager.removeQueue(id);
      games.delete(id as any);
      try { deleteGame(id); } catch {}
    }
  });

  for (const mode of ['1', '0'] as const) {
    describe('IR primary=' + mode, () => {
      it('Flamehold Grappler copies the next qualifying spell, not a spell already on the stack', () => {
        const { game, s, gameId } = setupTrigger(mode, 'Flamehold Grappler', FLAMEHOLD);
        game.resolveTopOfStack();
        expect(s.stack.some((item: any) => item.id === 'trig_etb')).toBe(false);
        expect(getStackItems(s.stack).filter((item: any) => item?.copiedFromStackItemId === 'stk_old')).toHaveLength(0);
        const list = delayedList(game);
        expect(list).toHaveLength(1);
        expect(list[0]).toMatchObject({ controllerId: 'p1', spellType: 'any', maxManaValue: 3, allowRetargeting: true });
        expect(castInto(game, gameId, { id: 'big', name: 'Hill Giant', type_line: 'Creature — Giant', cmc: 4 }, 'stk_big')).toHaveLength(0);
        expect(castInto(game, gameId, { id: 'shock', name: 'Shock', type_line: 'Instant', cmc: 1 }, 'stk_shock')).toHaveLength(1);
        expect(delayedList(game)).toHaveLength(0);
      });

      it('kicked Sea Gate Stormcaller copies the next small instant twice', () => {
        const { game, gameId } = setupTrigger(mode, 'Sea Gate Stormcaller', SEA_GATE, true);
        game.resolveTopOfStack();
        const list = delayedList(game);
        expect(list).toHaveLength(2);
        expect(list.every((entry: any) => entry.spellType === 'instant_or_sorcery' && entry.maxManaValue === 2 && entry.allowRetargeting === true)).toBe(true);
        expect(castInto(game, gameId, { id: 'bolt', name: 'Lightning Bolt', type_line: 'Instant', cmc: 1 }, 'stk_bolt')).toHaveLength(2);
      });

      it('unkicked Sea Gate Stormcaller copies once', () => {
        const { game, gameId } = setupTrigger(mode, 'Sea Gate Stormcaller', SEA_GATE);
        game.resolveTopOfStack();
        expect(delayedList(game)).toHaveLength(1);
        expect(castInto(game, gameId, { id: 'bolt', name: 'Lightning Bolt', type_line: 'Instant', cmc: 1 }, 'stk_bolt')).toHaveLength(1);
      });

      it('Vulshok Battlemaster attaches all Equipment on the battlefield to itself without changing control', () => {
        const effect = 'attach all Equipment on the battlefield to it.';
        const { game, s } = setupTrigger(mode, 'Vulshok Battlemaster', effect);
        s.stack = s.stack.filter((item: any) => item.id === 'trig_etb');
        s.battlefield.push(
          { id: 'bear', controller: 'p2', owner: 'p2', counters: {}, card: { id: 'bear_card', name: 'Opp Bear', type_line: 'Creature — Bear', oracle_text: '' } },
          { id: 'eq_mine', controller: 'p1', owner: 'p1', counters: {}, card: { id: 'eq_mine_card', name: 'Bonesplitter', type_line: 'Artifact — Equipment', oracle_text: 'Equipped creature gets +2/+0.\nEquip {1}' } },
          { id: 'eq_theirs', controller: 'p2', owner: 'p2', counters: {}, attachedTo: 'bear', card: { id: 'eq_theirs_card', name: 'Short Sword', type_line: 'Artifact — Equipment', oracle_text: 'Equipped creature gets +1/+1.\nEquip {1}' } },
        );
        (s.battlefield.find((p: any) => p.id === 'bear') as any).attachments = ['eq_theirs'];
        game.resolveTopOfStack();
        const byId = (id: string) => s.battlefield.find((p: any) => p.id === id) as any;
        expect(byId('eq_mine')?.attachedTo).toBe('src');
        expect(byId('eq_theirs')?.attachedTo).toBe('src');
        expect(byId('eq_theirs')?.controller).toBe('p2');
        expect(byId('bear')?.attachments || []).not.toContain('eq_theirs');
      });

      it('Myojin of Cryptic Dreams copies target permanent spell three times', () => {
        process.env.ORACLE_IR_SPELL_PRIMARY = mode;
        const { steps, copies } = copyProbe('Myojin of Cryptic Dreams', 'Copy target permanent spell you control three times. (The copies become tokens.)', 'perm', 'p1');
        expect(findCopyStep(steps)?.copies).toEqual({ kind: 'number', value: 3 });
        expect(copies).toHaveLength(3);
      });

      it('Venser, Fervent Forger copies an opponent instant twice under your control', () => {
        process.env.ORACLE_IR_SPELL_PRIMARY = mode;
        const { steps, copies } = copyProbe('Venser, Fervent Forger', 'Copy target instant or sorcery spell an opponent controls twice. You may choose new targets for the copies.', 'inst', 'p2');
        expect(findCopyStep(steps)).toMatchObject({ copies: { kind: 'number', value: 2 }, allowNewTargets: true });
        expect(copies.map((copy: any) => copy.controller)).toEqual(['p1', 'p1']);
      });

      it('Lutri keeps the retarget rider inside its cast condition', () => {
        process.env.ORACLE_IR_SPELL_PRIMARY = mode;
        const { steps, copies, result } = copyProbe('Lutri, the Spellchaser', 'if you cast it, copy target instant or sorcery spell you control. You may choose new targets for the copy.', 'inst', 'p1');
        expect(steps.some((step: any) => step.kind === 'unknown')).toBe(false);
        expect(findCopyStep(steps)?.allowNewTargets).toBe(true);
        expect(result.appliedSteps.some((step: any) => step.kind === 'copy_spell')).toBe(true);
        expect(copies).toHaveLength(1);
      });
      it('Ghostly Flicker returns the two exiled permanents under your control', () => {
        process.env.ORACLE_IR_SPELL_PRIMARY = mode;
        const text = 'Exile two target artifacts, creatures, and/or lands you control, then return those cards to the battlefield under your control.';
        seq += 1;
        const gameId = 'am27_flicker_' + seq;
        created.push(gameId);
        const perm = (id: string, typeLine: string) => ({ id, controller: 'p1', owner: 'p1', counters: {}, tapped: true, card: { id: id + '_card', name: id, type_line: typeLine, oracle_text: '' } });
        const state: any = {
          players: [{ id: 'p1', name: 'P1', hand: [], library: [], graveyard: [], exile: [], life: 40 }, { id: 'p2', name: 'P2', hand: [], library: [], graveyard: [], exile: [], life: 40 }],
          stack: [{ id: 'flicker', type: 'spell', controller: 'p1', card: { id: 'flicker_card', name: 'Ghostly Flicker', type_line: 'Instant', oracle_text: text }, targets: ['relic', 'bear'] }],
          battlefield: [perm('relic', 'Artifact'), perm('bear', 'Creature — Bear'), perm('island', 'Basic Land — Island')],
          zones: { p1: { hand: [], library: [], graveyard: [], exile: [] }, p2: { hand: [], library: [], graveyard: [], exile: [] } },
        };
        const ctx: any = { gameId, state, libraries: { p1: [], p2: [] }, bumpSeq: vi.fn(), io };
        const steps = collectOracleEffectSteps(text, 'Ghostly Flicker');
        const irCtx = buildOracleIRExecutionContext({ controllerId: 'p1', sourceId: 'flicker', sourceName: 'Ghostly Flicker', sourceObjectType: 'spell', selectorContext: { chosenObjectIds: ['relic', 'bear'] } } as any);
        const result = applyOracleIRStepsOnServer(ctx, state, steps, irCtx, { allowOptional: true }, { controller: 'p1', sourceItem: state.stack[0], oracleText: text } as any);
        expect(result.skippedSteps.map((step: any) => step.raw)).toEqual([]);
        const names = state.battlefield.map((p: any) => p.card?.name).sort();
        expect(names).toEqual(['bear', 'island', 'relic']);
        expect(state.battlefield.filter((p: any) => p.card?.name === 'relic' || p.card?.name === 'bear').every((p: any) => p.controller === 'p1' && p.id !== p.card?.name)).toBe(true);
        expect((state.zones?.p1?.exile || []).length + (state.players[0].exile || []).length).toBe(0);
      });
    });
  }
});


