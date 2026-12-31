import { beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import {
  closeSweepTable,
  initOutcomeSweepHarness,
  openSweepTable,
  pendingSweepSteps,
  sweepTick,
  type SweepTable,
} from '../scripts/outcome-sweep/sweepHarness.js';
import { SWEEP_P1, SWEEP_P2, SWEEP_SOURCE_CARD_ID, refillManaPool, type SweepCard } from '../scripts/outcome-sweep/sweepBoard.js';
import { answerSweepStep } from '../scripts/outcome-sweep/sweepResponder.js';
import { executeDeclareAttackers } from '../src/socket/combat.js';
import { checkPendingInteractions } from '../src/state/modules/turn-handlers/checkPendingInteractions.js';
import { executeDeclareBlockers } from '../src/socket/combat-handlers/combatDeclareBlockersRequest.js';

process.env.SQLITE_FILE = ':memory:';

const cards = JSON.parse(fs.readFileSync('D:/tmp/mtgpatch/outcome-sweep/full_1230e/cards.json', 'utf8'));
function cardByName(name: string): SweepCard {
  const card = cards.find((entry: any) => entry.name === name);
  if (!card) throw new Error('missing card ' + name);
  return card;
}

beforeAll(async () => {
  await initOutcomeSweepHarness();
});

let seq = 0;

function colorless(s: any, pid = SWEEP_P1): number {
  const pool = s.manaPool?.[pid] || {};
  return Number(pool.colorless ?? pool.C ?? 0) || 0;
}

async function settle(table: SweepTable, log: string[]) {
  const s: any = table.game.state;
  const gameId = table.gameId;
  for (let i = 0; i < 60; i++) {
    await sweepTick();
    const pending = pendingSweepSteps(gameId);
    if (pending.length) {
      log.push('prompt:' + pending[0].type + ':' + pending[0].description);
      await answerSweepStep(table, pending[0], 1);
      continue;
    }
    if ((s.stack || []).length > 0) {
      const holder = String(s.priority || SWEEP_P1);
      await (table.handlers[holder] || table.handlers[SWEEP_P1]).passPriority({ gameId });
      continue;
    }
    await sweepTick();
    if ((s.stack || []).length === 0 && pendingSweepSteps(gameId).length === 0) return;
  }
}

type Mark = { turn: number; step: string; phase: string; colorless: number; stack: string[] };

async function castAndAdvance(name: string, opts: { wizard: boolean; spent?: number }) {
  const gameId = 'am114_delayed_mana_' + (++seq);
  const table = openSweepTable(gameId, cardByName(name));
  const log: string[] = [];
  const marks: Mark[] = [];
  try {
    const s: any = table.game.state;
    refillManaPool(s, SWEEP_P1);
    if (opts.wizard) {
      s.battlefield.push({ id: 'wiz1', controller: SWEEP_P1, owner: SWEEP_P1, tapped: false, counters: {}, card: { id: 'wiz1c', name: 'Prodigal Sorcerer', type_line: 'Creature - Human Wizard', oracle_text: '', power: '1', toughness: '1' }, basePower: 1, baseToughness: 1 });
    }
    s.stack = s.stack || [];
    s.stack.push({ id: 'opp_spell', type: 'spell', controller: SWEEP_P2, owner: SWEEP_P2, ...(opts.spent !== undefined ? { manaSpentTotal: opts.spent } : {}), card: { id: 'opp_spell_c', name: 'Divination', type_line: 'Sorcery', mana_cost: '{2}{U}', cmc: 3, oracle_text: 'Draw two cards.' } });
    await table.handlers[SWEEP_P1].requestCastSpell({ gameId, cardId: SWEEP_SOURCE_CARD_ID });
    await settle(table, log);
    const countered = !(s.stack || []).some((x: any) => x.id === 'opp_spell');
    const scheduled = JSON.parse(JSON.stringify(s.delayedNextMainPhaseEffects || []));
    const castTurn = Number(s.turnNumber);
    let stuck = 0;
    let last = '';
    for (let i = 0; i < 80; i++) {
      const sig = s.turnNumber + '|' + s.step;
      stuck = sig === last ? stuck + 1 : 0;
      last = sig;
      const tp = String(s.turnPlayer);
      if (stuck >= 2 && /declare_?attackers/i.test(String(s.step))) {
        try { await executeDeclareAttackers(table.io as any, gameId, tp as any, []); } catch (e) { log.push('atk_err:' + String(e)); }
        log.push('declaredBy:' + JSON.stringify(s.attackersDeclaredBy));
        await settle(table, log);
      }
      if (stuck >= 2 && /declare_?blockers/i.test(String(s.step))) {
        await executeDeclareBlockers(table.io as any, gameId, (tp === SWEEP_P1 ? SWEEP_P2 : SWEEP_P1) as any, []);
        await settle(table, log);
        continue;
      }
      if (stuck >= 6) { log.push('stuck:' + sig); break; }
      if (stuck >= 2) log.push('pending:' + JSON.stringify(checkPendingInteractions(table.game as any)) + ' prio:' + String(s.priority) + ' stack:' + (s.stack || []).length + ' queue:' + JSON.stringify(pendingSweepSteps(gameId).map((x: any) => x.type)));
      table.game.nextStep();
      await settle(table, log);
      marks.push({ turn: Number(s.turnNumber), step: String(s.step), phase: String(s.phase), colorless: colorless(s), stack: (s.stack || []).map((x: any) => String(x.sourceName || x.card?.name || x.id)) });
      if (Number(s.turnNumber) > castTurn + 2) break;
    }
    const errors = table.emitted.filter((e: any) => e.event === 'error').map((e: any) => e.payload);
    return { countered, scheduled, marks, log, errors, castTurn };
  } finally {
    closeSweepTable(gameId);
  }
}

describe('AM-114 delayed mana at the beginning of your next main phase', () => {
  it('Mana Sculpt: with a Wizard, adds colorless equal to the mana spent on the countered spell at your next main phase', async () => {
    const r = await castAndAdvance('Mana Sculpt', { wizard: true, spent: 4 });
    const info = JSON.stringify(r);
    expect(r.countered, info).toBe(true);
    expect(r.scheduled.length, info).toBe(1);
    const nextMain = r.marks.find((m) => m.turn === r.castTurn && /MAIN2/i.test(m.step));
    expect(nextMain, info).toBeTruthy();
    expect(nextMain!.colorless, info).toBe(4);
  }, 60000);

  it('Mana Sculpt: without a Wizard, no delayed mana is scheduled or added', async () => {
    const r = await castAndAdvance('Mana Sculpt', { wizard: false, spent: 4 });
    const info = JSON.stringify(r);
    expect(r.countered, info).toBe(true);
    expect(r.scheduled.length, info).toBe(0);
    const nextMain = r.marks.find((m) => m.turn === r.castTurn && /MAIN2/i.test(m.step));
    expect(nextMain, info).toBeTruthy();
    expect(nextMain!.colorless, info).toBe(0);
  }, 60000);
});
