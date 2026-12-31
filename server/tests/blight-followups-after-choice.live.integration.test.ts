import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { closeSweepTable, initOutcomeSweepHarness, installSweepConsoleCapture, openSweepTable, pendingSweepSteps, sweepTick } from '../scripts/outcome-sweep/sweepHarness.js';
import { answerSweepStep } from '../scripts/outcome-sweep/sweepResponder.js';

// Live socket coverage: choices made for blight must not drop the rest of the effect.
const tables: string[] = [];
let index = 0;

beforeAll(async () => {
  process.env.SQLITE_FILE = ':memory:';
  installSweepConsoleCapture(false);
  await initOutcomeSweepHarness();
});
afterEach(() => { while (tables.length) closeSweepTable(tables.pop()!); });

function creature(id: string, pid: string) {
  return {
    id, controller: pid, owner: pid, tapped: false, counters: {}, summoningSickness: false, basePower: 4, baseToughness: 4,
    card: { id: id + '_card', name: 'Creature ' + id, mana_cost: '{2}', cmc: 2, type_line: 'Creature', oracle_text: '', power: '4', toughness: '4', colors: [], color_identity: [], keywords: [], zone: 'battlefield' },
  };
}

async function play(oracle: string, board: Record<string, number>, picks: string[], typeLine = 'Sorcery') {
  const gameId = 'blight_followups_' + (++index);
  tables.push(gameId);
  const card = { name: 'Test Blight Followup', mana_cost: '{B}', cmc: 1, type_line: typeLine, oracle_text: oracle, colors: ['B'], color_identity: ['B'], keywords: [], layout: 'normal', set: 'tst' };
  const t: any = openSweepTable(gameId, card, { placeOnBattlefield: false });
  const s = t.game.state;
  s.stack = [];
  s.battlefield = s.battlefield.filter((perm: any) => !/Creature/.test(perm.card?.type_line || ''));
  for (const [pid, n] of Object.entries(board)) for (let i = 0; i < n; i++) s.battlefield.push(creature(pid + 'c' + i, pid));
  const lifeBefore = Number(s.life.p1);
  const gained = () => Number(t.game.state.life.p1) - lifeBefore;
  const queue = [...picks];
  const prompts: { player: string; kind: string; gainedBefore: number }[] = [];
  await t.handlers.p1.requestCastSpell({ gameId, cardId: 'sweep_source' });
  let idle = 0;
  for (let i = 0; i < 60; i++) {
    await sweepTick();
    const step: any = pendingSweepSteps(gameId)[0];
    if (step) {
      const ids = [...(step.validTargets || []), ...(step.options || [])].map((o: any) => String(o?.id ?? o));
      const at = queue.findIndex((pick) => ids.includes(pick));
      if (step.type !== 'mana_payment_choice') prompts.push({ player: String(step.playerId), kind: step.keywordBlight ? 'blight' : String(step.type), gainedBefore: gained() });
      if (at >= 0) {
        const [pick] = queue.splice(at, 1);
        await t.handlers[step.playerId].submitResolutionResponse({ gameId, stepId: String(step.id), selections: [pick], cancelled: false });
      } else {
        await answerSweepStep(t, step, 1);
      }
      continue;
    }
    const state = t.game.state;
    if (!(state.stack || []).length) { if (++idle > 2) break; continue; }
    idle = 0;
    await (t.handlers[String(state.priority || 'p1')] || t.handlers.p1).passPriority({ gameId });
  }
  const state = t.game.state;
  const counters: Record<string, number> = {};
  for (const perm of state.battlefield) if (perm.counters?.['-1/-1']) counters[perm.id] = perm.counters['-1/-1'];
  const tokens = state.battlefield.filter((perm: any) => perm.isToken && /Goblin/.test(perm.card?.name || '')).length;
  return { prompts, counters, gained: gained(), tokens, stack: (state.stack || []).length };
}

describe('blight follow-ups after the creature choice', () => {
  it('runs the rest of the spell after the chosen creature is blighted', async () => {
    const r = await play('Blight 1. You gain 5 life.', { p1: 2 }, ['p1c1']);
    expect(r.prompts).toEqual([{ player: 'p1', kind: 'blight', gainedBefore: 0 }]);
    expect(r.counters).toEqual({ p1c1: 1 });
    expect(r.gained).toBe(5);
    expect(r.stack).toBe(0);
  });

  it('runs the rest of a triggered ability after the opponent chooses', async () => {
    const r = await play('When this enchantment enters, each opponent blights 1. You gain 5 life.', { p2: 2 }, ['p2c1'], 'Enchantment');
    expect(r.prompts.map((p) => p.player + ':' + p.kind)).toEqual(['p2:blight']);
    expect(r.counters).toEqual({ p2c1: 1 });
    expect(r.gained).toBe(5);
  });

  it('waits for every player and then continues exactly once', async () => {
    const r = await play('Each player blights 1. You gain 5 life.', { p1: 2, p2: 2 }, ['p1c1', 'p2c1']);
    expect(r.prompts).toEqual([{ player: 'p1', kind: 'blight', gainedBefore: 0 }, { player: 'p2', kind: 'blight', gainedBefore: 0 }]);
    expect(r.counters).toEqual({ p1c1: 1, p2c1: 1 });
    expect(r.gained).toBe(5);
  });

  it('continues through a second blight choice', async () => {
    const r = await play('Blight 1. Blight 2. You gain 5 life.', { p1: 2 }, ['p1c0', 'p1c1']);
    expect(r.prompts.map((p) => p.kind)).toEqual(['blight', 'blight']);
    expect(r.counters).toEqual({ p1c0: 1, p1c1: 2 });
    expect(r.gained).toBe(5);
  });
});
