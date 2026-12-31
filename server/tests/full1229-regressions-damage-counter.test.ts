import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { closeSweepTable, initOutcomeSweepHarness, installSweepConsoleCapture, openSweepTable, pendingSweepSteps, sweepTick } from '../scripts/outcome-sweep/sweepHarness.js';
import { answerSweepStep } from '../scripts/outcome-sweep/sweepResponder.js';

// Live socket coverage for the damage and counterspell regressions seen in the full_1229 outcome sweep.
const CARDS: Record<string, any> = {
  "Calamity of Cinders": {
    "name": "Calamity of Cinders",
    "mana_cost": "{5}{R}{R}",
    "cmc": 7,
    "type_line": "Sorcery",
    "oracle_text": "Convoke (Your creatures can help cast this spell. Each creature you tap while casting this spell pays for {1} or one mana of that creature's color.)\nCalamity of Cinders deals 6 damage to each untapped creature.",
    "colors": [
      "R"
    ],
    "color_identity": [
      "R"
    ],
    "keywords": [
      "Convoke"
    ],
    "layout": "normal",
    "set": "blc"
  },
  "Evaporate": {
    "name": "Evaporate",
    "mana_cost": "{2}{R}",
    "cmc": 3,
    "type_line": "Sorcery",
    "oracle_text": "Evaporate deals 1 damage to each white and/or blue creature.",
    "colors": [
      "R"
    ],
    "color_identity": [
      "R"
    ],
    "keywords": [],
    "layout": "normal",
    "set": "hml"
  },
  "Warpath": {
    "name": "Warpath",
    "mana_cost": "{3}{R}",
    "cmc": 4,
    "type_line": "Instant",
    "oracle_text": "Warpath deals 3 damage to each blocking creature and each blocked creature.",
    "colors": [
      "R"
    ],
    "color_identity": [
      "R"
    ],
    "keywords": [],
    "layout": "normal",
    "set": "mmq"
  },
  "Scorch the Fields": {
    "name": "Scorch the Fields",
    "mana_cost": "{4}{R}",
    "cmc": 5,
    "type_line": "Sorcery",
    "oracle_text": "Destroy target land. Scorch the Fields deals 1 damage to each Human creature.",
    "colors": [
      "R"
    ],
    "color_identity": [
      "R"
    ],
    "keywords": [],
    "layout": "normal",
    "set": "dka"
  },
  "Swan Song": {
    "name": "Swan Song",
    "mana_cost": "{U}",
    "cmc": 1,
    "type_line": "Instant",
    "oracle_text": "Counter target enchantment, instant, or sorcery spell. Its controller creates a 2/2 blue Bird creature token with flying.",
    "colors": [
      "U"
    ],
    "color_identity": [
      "U"
    ],
    "keywords": [],
    "layout": "normal",
    "set": "eoc"
  },
  "Strix Serenade": {
    "name": "Strix Serenade",
    "mana_cost": "{U}",
    "cmc": 1,
    "type_line": "Instant",
    "oracle_text": "Counter target artifact, creature, or planeswalker spell. Its controller creates a 2/2 blue Bird creature token with flying.",
    "colors": [
      "U"
    ],
    "color_identity": [
      "U"
    ],
    "keywords": [],
    "layout": "normal",
    "set": "mh3"
  },
  "Assimilate Essence": {
    "name": "Assimilate Essence",
    "mana_cost": "{1}{U}",
    "cmc": 2,
    "type_line": "Instant",
    "oracle_text": "Counter target creature or battle spell unless its controller pays {4}. If they do, you incubate 2. (Create an Incubator token with two +1/+1 counters on it and \"{2}: Transform this token.\" It transforms into a 0/0 Phyrexian artifact creature.)",
    "colors": [
      "U"
    ],
    "color_identity": [
      "U"
    ],
    "keywords": [
      "Incubate",
      "Transform"
    ],
    "layout": "normal",
    "set": "mom"
  }
};

function synthetic(name: string, oracle: string, typeLine = 'Instant'): any {
  return { name, mana_cost: '{1}{R}', cmc: 2, type_line: typeLine, oracle_text: oracle, colors: ['R'], color_identity: ['R'], keywords: [], layout: 'normal', set: 'tst' };
}

let index = 880000;
const open: string[] = [];

type Answers = { picks?: string[]; pay?: 'pay' | 'decline' };

function table(card: any) {
  const gameId = 'am88_' + (++index);
  open.push(gameId);
  const t: any = openSweepTable(gameId, structuredClone(card), { placeOnBattlefield: false });
  const s = t.game.state;
  s.stack = [];
  const prompts: any[] = [];
  const info = { text: String(card.name) };
  const perm = (id: string) => (s.battlefield || []).find((p: any) => p.id === id);
  const creature = (id: string, pid: string, opts: { type?: string; colors?: string[]; flags?: any } = {}) => {
    const colors = opts.colors || ['G'];
    const p: any = {
      id, controller: pid, owner: pid, tapped: false, counters: {}, summoningSickness: false, basePower: 2, baseToughness: 9,
      card: { id: id + '_card', name: 'Test ' + id, mana_cost: '{2}{' + (colors[0] || '1') + '}', cmc: 3, type_line: 'Creature \u2014 ' + (opts.type || 'Bear'), oracle_text: '', power: '2', toughness: '9', colors, color_identity: colors, keywords: [], zone: 'battlefield' },
      ...(opts.flags || {}),
    };
    s.battlefield.push(p);
    return id;
  };
  const opponentSpell = (id: string, typeLine: string) => {
    const isCreature = /Creature/.test(typeLine);
    const stackId = 'sweep_stack_' + id;
    s.stack.push({ id: stackId, type: 'spell', controller: 'p2', canBeCountered: true, card: { id: id + '_card', name: 'Spell ' + id, mana_cost: '{1}{G}', cmc: 2, type_line: typeLine, oracle_text: /Instant|Sorcery/.test(typeLine) ? 'You gain 1 life.' : '', colors: ['G'], color_identity: ['G'], keywords: [], zone: 'stack', ...(isCreature ? { power: '2', toughness: '2' } : {}) } });
    return stackId;
  };
  const submit = (st: any, selections: any) => t.handlers[st.playerId].submitResolutionResponse({ gameId, stepId: String(st.id), selections, cancelled: false });
  const cast = async (a: Answers = {}) => {
    await t.handlers.p1.requestCastSpell({ gameId, cardId: 'sweep_source' });
    const picks = [...(a.picks || [])];
    const seen = new Map<string, number>();
    let idle = 0;
    for (let i = 0; i < 70; i++) {
      await sweepTick();
      const steps = pendingSweepSteps(gameId);
      if (steps.length) {
        const st: any = steps[0];
        const n = (seen.get(String(st.id)) || 0) + 1;
        seen.set(String(st.id), n);
        if (n > 3) throw new Error('repeated prompt: ' + st.type + ' ' + st.description);
        const valid = (st.validTargets || st.cards || []).map((v: any) => String(v?.id ?? v));
        const options = (st.options || []).map((o: any) => String(o?.id ?? o));
        const payOption = options.find((o: string) => /^pay/.test(o));
        prompts.push({ type: st.type, playerId: st.playerId, pay: Boolean(payOption), cost: st.optionalPaymentManaCost, valid, options });
        const chosen = picks.filter((id) => valid.includes(id));
        if (payOption && a.pay) {
          await submit(st, [a.pay === 'pay' ? payOption : (st.optionalPaymentDeclineChoiceId || options.find((o: string) => o !== payOption))]);
        } else if (chosen.length) {
          const take = chosen.slice(0, Math.max(1, Number(st.maxTargets || st.maxSelections || 1)));
          for (const id of take) picks.splice(picks.indexOf(id), 1);
          await submit(st, take);
        } else {
          await answerSweepStep(t, st, n);
        }
        continue;
      }
      const stack = s.stack || [];
      if (!stack.some((x: any) => !String(x.id).startsWith('sweep_stack_'))) break;
      const sig = stack.map((x: any) => x.id).join('|');
      await (t.handlers[String(s.priority || 'p1')] || t.handlers.p1).passPriority({ gameId });
      await sweepTick();
      if (sig === (s.stack || []).map((x: any) => x.id).join('|') && !pendingSweepSteps(gameId).length) {
        if (++idle >= 4) { t.game.resolveTopOfStack(); idle = 0; }
      } else idle = 0;
    }
    info.text = card.name + ' ' + JSON.stringify({ prompts, stack: (s.stack || []).map((x: any) => x.id), errors: t.emitted.filter((e: any) => e.event === 'error') });
  };
  return {
    s, prompts, info, perm, creature, opponentSpell, cast,
    damage: (id: string) => { const p = perm(id); return p ? Number(p.damage ?? p.damageMarked ?? p.markedDamage ?? 0) : -1; },
    stackIds: () => (s.stack || []).map((x: any) => x.id) as string[],
    tokens: (name: string) => (s.battlefield || []).filter((p: any) => p.isToken && String(p.card?.name || '').includes(name)),
    errors: () => t.emitted.filter((e: any) => e.event === 'error').map((e: any) => JSON.stringify(e.payload)) as string[],
  };
}

afterEach(() => { while (open.length) closeSweepTable(open.pop()!); });

beforeAll(async () => {
  process.env.SQLITE_FILE = ':memory:';
  installSweepConsoleCapture(false);
  await initOutcomeSweepHarness();
});

describe('full_1229 regressions: qualified mass damage', () => {
  it('Calamity of Cinders damages only untapped creatures', async () => {
    const b = table(CARDS['Calamity of Cinders']);
    const open1 = b.creature('t_open', 'p2');
    const mine = b.creature('t_mine', 'p1');
    const tapped = b.creature('t_tapped', 'p2', { flags: { tapped: true } });
    await b.cast();
    expect([b.damage(open1), b.damage(mine), b.damage(tapped)], b.info.text).toEqual([6, 6, 0]);
  });

  it('Evaporate damages white and blue creatures once each', async () => {
    const b = table(CARDS['Evaporate']);
    const w = b.creature('t_w', 'p2', { colors: ['W'] });
    const u = b.creature('t_u', 'p1', { colors: ['U'] });
    const wu = b.creature('t_wu', 'p2', { colors: ['W', 'U'] });
    const g = b.creature('t_g', 'p2', { colors: ['G'] });
    await b.cast();
    expect([w, u, wu, g].map(b.damage), b.info.text).toEqual([1, 1, 1, 0]);
  });

  it('Warpath damages blocking and blocked creatures only', async () => {
    const b = table(CARDS['Warpath']);
    const blocked = b.creature('t_blocked', 'p1', { flags: { attacking: 'p2', blockedBy: ['t_blocker'] } });
    const blocker = b.creature('t_blocker', 'p2', { flags: { blocking: ['t_blocked'] } });
    const unblocked = b.creature('t_unblocked', 'p1', { flags: { attacking: 'p2' } });
    const idle = b.creature('t_idle', 'p2');
    await b.cast();
    expect([blocked, blocker, unblocked, idle].map(b.damage), b.info.text).toEqual([3, 3, 0, 0]);
  });

  it('Scorch the Fields destroys the land and damages each Human creature', async () => {
    const b = table(CARDS['Scorch the Fields']);
    const h1 = b.creature('t_h1', 'p1', { type: 'Human Soldier' });
    const h2 = b.creature('t_h2', 'p2', { type: 'Human' });
    const bear = b.creature('t_bear', 'p2');
    await b.cast({ picks: ['perm_p2_bf_land_0'] });
    expect(b.perm('perm_p2_bf_land_0'), b.info.text).toBeUndefined();
    expect([h1, h2, bear].map(b.damage), b.info.text).toEqual([1, 1, 0]);
  });

  it('other subtype and qualifier phrases use the same path', async () => {
    const b = table(synthetic('Test Goblin Scorch', 'Test Goblin Scorch deals 2 damage to each Goblin creature your opponents control.'));
    const theirs = b.creature('t_gob', 'p2', { type: 'Goblin' });
    const mine = b.creature('t_mygob', 'p1', { type: 'Goblin' });
    const bear = b.creature('t_bear', 'p2');
    await b.cast();
    expect([theirs, mine, bear].map(b.damage), b.info.text).toEqual([2, 0, 0]);
  });

  it('a qualified mass damage phrase with no matching creature still resolves', async () => {
    const b = table(synthetic('Test Empty Scorch', 'Destroy target land. Test Empty Scorch deals 1 damage to each Sliver creature.'));
    await b.cast({ picks: ['perm_p2_bf_land_0'] });
    expect(b.perm('perm_p2_bf_land_0'), b.info.text).toBeUndefined();
    expect(JSON.stringify(b.s.oracleAutomationGaps || []), b.info.text).not.toContain('unsupported_permanent_types');
  });
});

describe('full_1229 regressions: typed counterspells', () => {
  for (const [name, legal, illegal] of [
    ['Swan Song', 'Sorcery', 'Creature \u2014 Bear'],
    ['Strix Serenade', 'Artifact', 'Sorcery'],
  ]) {
    it(name + ' counters a legal spell and gives its controller a Bird', async () => {
      const b = table(CARDS[name]);
      const bad = b.opponentSpell('bad', illegal);
      const good = b.opponentSpell('good', legal);
      await b.cast({ picks: [good] });
      const target = b.prompts.find((p) => p.type === 'target_selection');
      expect(target?.valid, b.info.text).toEqual([good]);
      expect(b.stackIds(), b.info.text).toEqual([bad]);
      expect(b.tokens('Bird').map((p: any) => p.controller), b.info.text).toEqual(['p2']);
    });

    it(name + ' cannot be cast without a legal spell to target', async () => {
      const b = table(CARDS[name]);
      await b.cast();
      expect(b.errors().join(' '), b.info.text).toContain('NO_VALID_TARGETS');
      expect(b.tokens('Bird'), b.info.text).toEqual([]);
    });
  }

  it('Assimilate Essence asks the targeted spell controller to pay and incubates when paid', async () => {
    const b = table(CARDS['Assimilate Essence']);
    const spell = b.opponentSpell('a', 'Creature \u2014 Bear');
    await b.cast({ picks: [spell], pay: 'pay' });
    expect(b.prompts.filter((p) => p.pay).map((p) => p.playerId), b.info.text).toEqual(['p2']);
    expect(b.stackIds(), b.info.text).toEqual([spell]);
    expect(b.tokens('Incubator').map((p: any) => [p.controller, p.counters?.['+1/+1']]), b.info.text).toEqual([['p1', 2]]);
  });

  it('Assimilate Essence counters the targeted spell when payment is declined', async () => {
    const b = table(CARDS['Assimilate Essence']);
    const other = b.opponentSpell('other', 'Creature \u2014 Bear');
    const spell = b.opponentSpell('a', 'Creature \u2014 Bear');
    await b.cast({ picks: [spell], pay: 'decline' });
    expect(b.prompts.filter((p) => p.pay).map((p) => p.playerId), b.info.text).toEqual(['p2']);
    expect(b.stackIds(), b.info.text).toEqual([other]);
  });

  for (const [phrase, typeLine] of [['creature or battle', 'Battle \u2014 Siege'], ['artifact or Vehicle', 'Artifact \u2014 Vehicle'], ['enchantment or Saga', 'Enchantment \u2014 Saga']]) {
    it('"Counter target ' + phrase + ' spell unless ..." keeps its announced target', async () => {
      const b = table(synthetic('Test Typed Tax', 'Counter target ' + phrase + ' spell unless its controller pays {2}.'));
      const spell = b.opponentSpell('a', typeLine);
      await b.cast({ picks: [spell], pay: 'decline' });
      expect(b.prompts.filter((p) => p.pay).map((p) => p.playerId), b.info.text).toEqual(['p2']);
      expect(b.stackIds(), b.info.text).toEqual([]);
    });
  }
});

describe('unless-pays counterspells: follow-ups conditioned on the payment', () => {
  const DIVERT = {"name":"Divert Disaster","mana_cost":"{1}{U}","cmc":2,"type_line":"Instant","oracle_text":"Counter target spell unless its controller pays {2}. If they do, you create a Lander token. (It's an artifact with \"{2}, {T}, Sacrifice this token: Search your library for a basic land card, put it onto the battlefield tapped, then shuffle.\")","colors":["U"],"color_identity":["U"],"keywords":[],"layout":"normal","set":"eoe"};
  const NO_MORE_LIES = {"name":"No More Lies","mana_cost":"{W}{U}","cmc":2,"type_line":"Instant","oracle_text":"Counter target spell unless its controller pays {3}. If that spell is countered this way, exile it instead of putting it into its owner's graveyard.","colors":["U","W"],"color_identity":["U","W"],"keywords":[],"layout":"normal","set":"mkm"};
  const LEAD = 'Counter target spell unless its controller pays {2}. ';
  const REMINDER = ' (Create an Incubator token with three +1/+1 counters on it and "{2}: Transform this token." It transforms into a 0/0 Phyrexian artifact creature.)';

  async function resolve(card: any, pay: 'pay' | 'decline') {
    const b = table(card);
    const spell = b.opponentSpell('a', 'Creature \u2014 Bear');
    const hand = b.s.zones.p1.hand.length;
    await b.cast({ picks: [spell], pay });
    expect(b.prompts.filter((p) => p.pay).map((p) => p.playerId), b.info.text).toEqual(['p2']);
    expect(b.stackIds(), b.info.text).toEqual(pay === 'pay' ? [spell] : []);
    return { b, drawn: b.s.zones.p1.hand.length - (hand - 1) };
  }

  it('Assimilate Essence: paying keeps the spell and incubates 2 once', async () => {
    const { b } = await resolve(CARDS['Assimilate Essence'], 'pay');
    expect(b.tokens('Incubator').map((p: any) => [p.controller, p.counters?.['+1/+1']]), b.info.text).toEqual([['p1', 2]]);
  });

  it('Assimilate Essence: declining counters the spell and makes no Incubator', async () => {
    const { b } = await resolve(CARDS['Assimilate Essence'], 'decline');
    expect(b.tokens('Incubator'), b.info.text).toEqual([]);
  });

  for (const pay of ['pay', 'decline'] as const) {
    const paid = pay === 'pay' ? 1 : 0;
    it('Divert Disaster makes a Lander only when paid (' + pay + ')', async () => {
      const { b } = await resolve(DIVERT, pay);
      expect(b.tokens('Lander').length, b.info.text).toBe(paid);
    });

    it('No More Lies exiles only a countered spell (' + pay + ')', async () => {
      const { b } = await resolve(NO_MORE_LIES, pay);
      expect((b.s.zones.p2.exile || []).some((c: any) => c.id === 'a_card'), b.info.text).toBe(!paid);
    });

    for (const [clause, token, whenPaid] of [
      ['If they do, you incubate 3.' + REMINDER, 'Incubator', true],
      ['If they do, you incubate 3.', 'Incubator', true],
      ["If they don't, you incubate 3." + REMINDER, 'Incubator', false],
      ['If that spell is countered this way, you incubate 3.' + REMINDER, 'Incubator', false],
      ["If they don't, create a Treasure token.", 'Treasure', false],
    ] as const) {
      it('"' + clause.slice(0, 55) + '" (' + pay + ')', async () => {
        const { b } = await resolve(synthetic('Test Followup Tax', LEAD + clause), pay);
        expect(b.tokens(token).length, b.info.text).toBe(whenPaid ? paid : 1 - paid);
      });
    }

    for (const [clause, whenPaid] of [
      ['If they do, you draw a card.', true],
      ["If they don't, you draw a card.", false],
      ["If that player doesn't, draw a card.", false],
      ['If that spell is countered this way, you draw a card.', false],
    ] as const) {
      it('"' + clause + '" (' + pay + ')', async () => {
        const { b, drawn } = await resolve(synthetic('Test Followup Tax', LEAD + clause), pay);
        expect(drawn, b.info.text).toBe(whenPaid ? paid : 1 - paid);
      });
    }
  }
});
