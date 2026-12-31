import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import { closeSweepTable, initOutcomeSweepHarness, installSweepConsoleCapture, openSweepTable, pendingSweepSteps } from '../scripts/outcome-sweep/sweepHarness.js';
import { answerSweepStep } from '../scripts/outcome-sweep/sweepResponder.js';
import { calibrateSweepNoise, sweepOneCard } from '../scripts/outcome-sweep/sweepDriver.js';

const cards = JSON.parse(fs.readFileSync('D:/tmp/mtgpatch/outcome-sweep/full_1230/cards.json', 'utf8'));

function cardByName(name: string): any {
  const card = cards.find((entry: any) => entry.name === name);
  if (!card) throw new Error('missing card ' + name);
  return card;
}

let index = 0;
const opened: string[] = [];
function open(card: any) {
  const gameId = 'am96_responder_' + Date.now() + '_' + (++index);
  opened.push(gameId);
  const table: any = openSweepTable(gameId, card);
  const answers: { type: string; selections: any; path: string }[] = [];
  for (const pid of Object.keys(table.handlers)) {
    const handler = table.handlers[pid];
    const original = handler.submitResolutionResponse;
    handler.submitResolutionResponse = async (...args: any[]) => {
      const step = pendingSweepSteps(gameId).find((entry: any) => String(entry.id) === String(args[0]?.stepId));
      answers.push({ type: String(step?.type || ''), selections: args[0]?.selections, path: 'submitted' });
      return original(...args);
    };
  }
  return { gameId, table, answers };
}

type Opened = ReturnType<typeof open>;

async function cast(run: Opened, preparePrompt?: (step: any) => void) {
  const { gameId, table } = run;
  await table.handlers.p1.requestCastSpell({ gameId, cardId: 'sweep_source' });
  const prepared = new Set<string>();
  let quiet = 0;
  for (let i = 0; i < 80; i++) {
    await new Promise((resolve) => setTimeout(resolve, 5));
    const steps = pendingSweepSteps(gameId);
    if (steps.length) {
      quiet = 0;
      const step: any = steps[0];
      if (preparePrompt && !prepared.has(String(step.id))) {
        prepared.add(String(step.id));
        preparePrompt(step);
      }
      await answerSweepStep(table, step, 1);
    } else if ((table.game.state.stack || []).length) {
      quiet = 0;
      await table.handlers[String(table.game.state.priority || 'p1')].passPriority({ gameId });
    } else if (++quiet >= 3) {
      break;
    }
  }
}

const answer = (run: Opened, type: string) => run.answers.find((entry) => entry.type === type)?.selections;
const describeRun = (run: Opened) => JSON.stringify({
  answers: run.answers,
  errors: run.table.emitted.filter((entry: any) => entry.event === 'error'),
  pending: pendingSweepSteps(run.gameId).map((step: any) => ({ type: step.type, description: step.description })),
});

function endStep(run: Opened) {
  run.table.game.state.phase = 'ending';
  run.table.game.state.step = 'END';
}

function genericCard(base: string, name: string, oracle: string) {
  return { ...cardByName(base), name, oracle_text: oracle };
}

beforeAll(async () => {
  process.env.SQLITE_FILE = ':memory:';
  installSweepConsoleCapture(false);
  await initOutcomeSweepHarness();
  await calibrateSweepNoise();
});

afterEach(() => {
  while (opened.length) closeSweepTable(opened.pop()!);
});

describe('outcome sweep resource choice responses', () => {
  let sweepIndex = 960000;
  for (const name of ['Necrologia', "Nahiri's Wrath"]) {
    it(name + ' produces an observable effect in the sweep', async () => {
      const result = await sweepOneCard(cardByName(name), { index: ++sweepIndex, timeoutMs: 20000 });
      expect(result.class, JSON.stringify(result)).toBe('ok');
    });
  }

  it('pays one life and draws one card', async () => {
    const run = open(cardByName('Necrologia'));
    endStep(run);
    const before = run.table.game.state.zones.p1.library.length;
    await cast(run);
    expect(answer(run, 'life_payment'), describeRun(run)).toBe(1);
    expect(run.table.game.state.life.p1, describeRun(run)).toBe(39);
    expect(run.table.game.state.zones.p1.library.length, describeRun(run)).toBe(before - 1);
  });

  it('pays a positive life amount for a differently named card with the same oracle pattern', async () => {
    const run = open(genericCard('Necrologia', 'Sweep Generic Life Cost', 'As an additional cost to cast this spell, pay X life.\nDraw X cards.'));
    await cast(run);
    expect(answer(run, 'life_payment'), describeRun(run)).toBe(1);
    expect(run.table.game.state.life.p1, describeRun(run)).toBe(39);
  });

  it('keeps a zero life payment when the prompt allows nothing positive', async () => {
    const run = open(cardByName('Necrologia'));
    endStep(run);
    await cast(run, (step) => { if (step.type === 'life_payment') step.maxPayment = 0; });
    expect(answer(run, 'life_payment'), describeRun(run)).toBe(0);
    expect(run.table.game.state.life.p1, describeRun(run)).toBe(40);
  });

  it('does not pay life down to zero', async () => {
    const run = open(cardByName('Necrologia'));
    endStep(run);
    run.table.game.state.life.p1 = 1;
    await cast(run);
    expect(answer(run, 'life_payment'), describeRun(run)).toBe(0);
  });

  it('discards a nonland card and deals damage equal to its mana value', async () => {
    const run = open(cardByName("Nahiri's Wrath"));
    await cast(run);
    const discarded = answer(run, 'additional_cost_payment');
    expect(discarded, describeRun(run)).toHaveLength(1);
    const card = run.table.game.state.zones.p1.graveyard.find((entry: any) => entry.id === discarded[0]);
    expect(card, describeRun(run)).toBeTruthy();
    expect(Number(card.cmc)).toBeGreaterThan(0);
    expect(String(card.type_line)).not.toMatch(/\bLand\b/);
    const walker = run.table.game.state.battlefield.find((perm: any) => perm.id === 'perm_p2_bf_walker');
    const loyalty = walker ? Number(walker.counters?.loyalty ?? walker.loyalty) : 0;
    expect(5 - loyalty, describeRun(run)).toBe(Number(card.cmc));
  });

  it('prefers nonland discards for a differently named damage-by-mana-value card', async () => {
    const run = open(genericCard("Nahiri's Wrath", 'Sweep Generic Discard Cost',
      "As an additional cost to cast this spell, discard X cards.\nSweep Generic Discard Cost deals damage equal to the total mana value of the discarded cards to each of up to X target creatures and/or planeswalkers."));
    await cast(run);
    const discarded = answer(run, 'additional_cost_payment');
    expect(discarded, describeRun(run)).toHaveLength(1);
    expect(discarded[0], describeRun(run)).not.toBe('p1_hand_0');
  });

  it('still discards a land when the prompt offers only a land', async () => {
    const run = open(cardByName("Nahiri's Wrath"));
    await cast(run, (step) => {
      if (step.type === 'additional_cost_payment') step.availableCards = step.availableCards.filter((card: any) => card.id === 'p1_hand_0');
    });
    expect(answer(run, 'additional_cost_payment'), describeRun(run)).toEqual(['p1_hand_0']);
    expect(run.table.game.state.zones.p1.graveyard.some((card: any) => card.id === 'p1_hand_0')).toBe(true);
  });

  it('leaves an unrelated discard cost on its default choice', async () => {
    const run = open(genericCard("Nahiri's Wrath", 'Sweep Plain Discard Cost',
      'As an additional cost to cast this spell, discard a card.\nDraw two cards.'));
    await cast(run);
    expect(answer(run, 'additional_cost_payment'), describeRun(run)).toEqual(['p1_hand_0']);
  });

  for (const name of ['Volrath the Fallen', 'Hecatomb', 'Bull Elephant']) {
    it(name + ' remains a reported failure', async () => {
      const result = await sweepOneCard(cardByName(name), { index: ++sweepIndex, timeoutMs: 20000 });
      expect(result.class, JSON.stringify(result)).toBe('noop');
    });
  }
});
