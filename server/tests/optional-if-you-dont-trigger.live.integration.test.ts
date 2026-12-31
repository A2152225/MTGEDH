import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { closeSweepTable, initOutcomeSweepHarness, installSweepConsoleCapture, openSweepTable, pendingSweepSteps, sweepTick } from '../scripts/outcome-sweep/sweepHarness.js';
import { answerSweepStep } from '../scripts/outcome-sweep/sweepResponder.js';

// "You may X. If you don't, Y" on a trigger: declining the optional action still performs Y.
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

async function play(effect: string, picks: string[]) {
  const gameId = 'optional_if_you_dont_' + (++index);
  tables.push(gameId);
  const card = { name: 'Test Optional Followup', mana_cost: '{B}', cmc: 1, type_line: 'Enchantment', oracle_text: 'When this enchantment enters, ' + effect, colors: ['B'], color_identity: ['B'], keywords: [], layout: 'normal', set: 'tst' };
  const t: any = openSweepTable(gameId, card, { placeOnBattlefield: false });
  const s = t.game.state;
  s.stack = [];
  s.battlefield = s.battlefield.filter((perm: any) => !/Creature/.test(perm.card?.type_line || ''));
  s.battlefield.push(creature('p1c0', 'p1'), creature('p1c1', 'p1'));
  const lifeBefore = Number(s.life.p1);
  const librarySize = (state: any) => (state.players.find((p: any) => p.id === 'p1')?.library || []).length;
  const libraryBefore = librarySize(s);
  const queue = [...picks];
  const prompts: string[] = [];
  await t.handlers.p1.requestCastSpell({ gameId, cardId: 'sweep_source' });
  let idle = 0;
  for (let i = 0; i < 60; i++) {
    await sweepTick();
    const step: any = pendingSweepSteps(gameId)[0];
    if (step) {
      const ids = [...(step.validTargets || []), ...(step.options || [])].map((o: any) => String(o?.id ?? o));
      const at = queue.findIndex((pick) => ids.includes(pick));
      if (step.type !== 'mana_payment_choice') prompts.push(String(step.type));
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
  return { prompts, counters, life: Number(state.life.p1) - lifeBefore, drew: libraryBefore - librarySize(state), tokens, unanswered: queue.length };
}

describe('legacy trigger "you may X. If you don\'t, Y"', () => {
  it('loses life when the optional draw is declined', async () => {
    const r = await play("you may draw a card. If you don't, you lose 3 life.", ['no']);
    expect(r.prompts).toEqual(['option_choice']);
    expect(r.life).toBe(-3);
  });

  it('does not lose life when the optional draw is accepted', async () => {
    const r = await play("you may draw a card. If you don't, you lose 3 life.", ['yes']);
    expect(r.life).toBe(0);
  });

  it('creates the decline token when optional blight is declined', async () => {
    const r = await play("you may blight 2. If you don't, create a 1/1 red Goblin creature token.", ['no']);
    expect(r.counters).toEqual({});
    expect(r.tokens).toBe(1);
  });

  it('loses life when optional blight is declined with several creatures', async () => {
    const r = await play("you may blight 2. If you don't, you lose 3 life.", ['no']);
    expect(r.counters).toEqual({});
    expect(r.life).toBe(-3);
  });

  it('blights and skips the decline branch when optional blight is accepted', async () => {
    const r = await play("you may blight 2. If you don't, you lose 3 life.", ['yes', 'p1c0']);
    expect(r.counters).toEqual({ p1c0: 2 });
    expect(r.life).toBe(0);
  });

  it('still runs an "if you do" follow-up only when accepted', async () => {
    const accepted = await play('you may draw a card. If you do, you gain 5 life.', ['yes']);
    expect(accepted.life).toBe(5);
    const declined = await play('you may draw a card. If you do, you gain 5 life.', ['no']);
    expect(declined.life).toBe(0);
  });
});
