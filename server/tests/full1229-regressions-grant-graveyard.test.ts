import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { closeSweepTable, initOutcomeSweepHarness, installSweepConsoleCapture, openSweepTable, pendingSweepSteps, sweepTick } from '../scripts/outcome-sweep/sweepHarness.js';
import { answerSweepStep } from '../scripts/outcome-sweep/sweepResponder.js';
import { permanentHasCreatureTypeNow } from '../src/state/creatureTypeNow.js';
import { getEffectiveColors } from '../src/state/modules/effectiveColors.js';
import { applyBattlefieldPermanentReplayPatch } from '../src/state/effects/battlefieldPermanentReplayPersistence.js';
import { getEvents } from '../src/db/index.js';
import { getCurrentPowerToughness } from '../src/state/modules/currentPowerToughness.js';

const CARDS: Record<string, any> = {
  "Grub, Storied Matriarch // Grub, Notorious Auntie": {
    "name": "Grub, Storied Matriarch // Grub, Notorious Auntie",
    "cmc": 3,
    "type_line": "Legendary Creature \u2014 Goblin Warlock // Legendary Creature \u2014 Goblin Warrior",
    "color_identity": [
      "B",
      "R"
    ],
    "keywords": [
      "Blight",
      "Transform",
      "Menace"
    ],
    "layout": "transform",
    "set": "ecl",
    "card_faces": [
      {
        "name": "Grub, Storied Matriarch",
        "mana_cost": "{2}{B}",
        "type_line": "Legendary Creature \u2014 Goblin Warlock",
        "oracle_text": "Menace\nWhenever this creature enters or transforms into Grub, Storied Matriarch, return up to one target Goblin card from your graveyard to your hand.\nAt the beginning of your first main phase, you may pay {R}. If you do, transform Grub.",
        "power": "2",
        "toughness": "1",
        "colors": [
          "B"
        ]
      },
      {
        "name": "Grub, Notorious Auntie",
        "mana_cost": "",
        "type_line": "Legendary Creature \u2014 Goblin Warrior",
        "oracle_text": "Menace\nWhenever Grub attacks, you may blight 1. If you do, create a tapped and attacking token that's a copy of the blighted creature, except it has \"At the beginning of the end step, sacrifice this token.\"\nAt the beginning of your first main phase, you may pay {B}. If you do, transform Grub.",
        "power": "2",
        "toughness": "1",
        "colors": [
          "R"
        ]
      }
    ]
  },
  "Orc General": {
    "name": "Orc General",
    "mana_cost": "{2}{R}",
    "cmc": 3,
    "type_line": "Creature \u2014 Orc Warrior",
    "oracle_text": "{T}, Sacrifice another Orc or Goblin: Other Orc creatures get +1/+1 until end of turn.",
    "power": "2",
    "toughness": "2",
    "colors": [
      "R"
    ],
    "color_identity": [
      "R"
    ],
    "keywords": [],
    "layout": "normal",
    "set": "me2"
  },
  "Captain America, Unbowed": {
    "name": "Captain America, Unbowed",
    "mana_cost": "{3}{W}",
    "cmc": 4,
    "type_line": "Legendary Creature \u2014 Human Soldier Hero",
    "oracle_text": "Flash\nWhen Captain America enters, Soldiers and Heroes you control gain indestructible until end of turn.",
    "power": "3",
    "toughness": "4",
    "colors": [
      "W"
    ],
    "color_identity": [
      "W"
    ],
    "keywords": [
      "Flash"
    ],
    "layout": "normal",
    "set": "msc"
  },
  "Abyssal Harvester": {
    "name": "Abyssal Harvester",
    "mana_cost": "{1}{B}{B}",
    "cmc": 3,
    "type_line": "Creature \u2014 Demon Warlock",
    "oracle_text": "{T}: Exile target creature card from a graveyard that was put there this turn. Create a token that's a copy of it, except it's a Nightmare in addition to its other types. Then exile all other Nightmare tokens you control.",
    "power": "3",
    "toughness": "2",
    "colors": [
      "B"
    ],
    "color_identity": [
      "B"
    ],
    "keywords": [],
    "layout": "normal",
    "set": "fdn"
  },
  "Phyrexian Driver": {
    "name": "Phyrexian Driver",
    "mana_cost": "{2}{B}",
    "cmc": 3,
    "type_line": "Creature \u2014 Phyrexian Zombie Mercenary",
    "oracle_text": "When this creature enters, other Mercenary creatures get +1/+1 until end of turn.",
    "power": "1",
    "toughness": "1",
    "colors": [
      "B"
    ],
    "color_identity": [
      "B"
    ],
    "keywords": [],
    "layout": "normal",
    "set": "nem"
  },
  "Peacewalker Colossus": {
    "name": "Peacewalker Colossus",
    "mana_cost": "{3}",
    "cmc": 3,
    "type_line": "Artifact \u2014 Vehicle",
    "oracle_text": "{1}{W}: Another target Vehicle you control becomes an artifact creature until end of turn.\nCrew 4 (Tap any number of creatures you control with total power 4 or more: This Vehicle becomes an artifact creature until end of turn.)",
    "power": "6",
    "toughness": "6",
    "colors": [],
    "color_identity": [
      "W"
    ],
    "keywords": [
      "Crew"
    ],
    "layout": "normal",
    "set": "nec"
  },
  "Rise from the Grave": { name: 'Rise from the Grave', mana_cost: '{4}{B}', cmc: 5, type_line: 'Sorcery', oracle_text: 'Put target creature card from a graveyard onto the battlefield under your control. That creature is a black Zombie in addition to its other colors and types.', colors: ['B'], color_identity: ['B'], keywords: [], layout: 'normal' },
  "Unsummon": { name: 'Unsummon', mana_cost: '{U}', cmc: 1, type_line: 'Instant', oracle_text: "Return target creature to its owner's hand.", colors: ['U'], color_identity: ['U'], keywords: [], layout: 'normal' },
  "Murder": {
    "name": "Murder",
    "mana_cost": "{1}{B}{B}",
    "cmc": 3,
    "type_line": "Instant",
    "oracle_text": "Destroy target creature.",
    "colors": [
      "B"
    ],
    "color_identity": [
      "B"
    ],
    "keywords": [],
    "layout": "normal",
    "set": "j25"
  }
};
const GRUB = 'Grub, Storied Matriarch // Grub, Notorious Auntie';

function cardByName(name: string): any {
  const card = CARDS[name];
  if (!card) throw new Error('missing card ' + name);
  return structuredClone(card);
}

function fixture(typeLine: string, oracle = ''): any {
  return { name: 'Fixture ' + typeLine, mana_cost: '{2}', cmc: 2, type_line: typeLine, oracle_text: oracle, power: '2', toughness: '2', colors: [], color_identity: [], keywords: [], layout: 'normal' };
}

let index = 890000;
const open: string[] = [];
afterEach(() => { while (open.length) closeSweepTable(open.pop()!); });

function table(name: string, onBoard = false, text?: string) {
  const gameId = 'am89_reg_' + (++index);
  open.push(gameId);
  const t: any = openSweepTable(gameId, text ? { ...cardByName(name), oracle_text: text } : cardByName(name), { placeOnBattlefield: onBoard });
  const s = t.game.state;
  s.stack = [];
  const prompts: any[] = [];
  const effects: string[] = [];
  const info = { text: name };
  const perm = (id: string) => s.battlefield.find((p: any) => p.id === id);
  const add = (typeLine: string, pid: string, id: string, oracle = '') => {
    const p: any = { id, controller: pid, owner: pid, tapped: false, counters: {}, summoningSickness: false, basePower: 2, baseToughness: 2, card: { ...fixture(typeLine, oracle), id: id + '_card', zone: 'battlefield' } };
    s.battlefield.push(p);
    return p;
  };
  async function settle(picks: string[] = []) {
    const left = [...picks];
    const seen = new Map<string, number>();
    let idle = 0;
    for (let i = 0; i < 70; i++) {
      await sweepTick();
      for (const x of s.stack || []) if (x.effect && !effects.includes(x.effect)) effects.push(String(x.effect));
      const steps = pendingSweepSteps(gameId);
      if (steps.length) {
        const st: any = steps[0];
        const n = (seen.get(String(st.id)) || 0) + 1;
        seen.set(String(st.id), n);
        if (n > 3) throw new Error('repeated prompt: ' + st.type + ' ' + st.description);
        const valid = (st.validTargets || st.cards || []).map((v: any) => String(v?.id ?? v));
        prompts.push({ type: st.type, valid, description: st.description });
        const chosen = left.filter((id) => valid.includes(id)).slice(0, Math.max(1, Number(st.maxTargets || st.maxSelections || 1)));
        if (chosen.length) {
          for (const id of chosen) left.splice(left.indexOf(id), 1);
          await t.handlers[st.playerId].submitResolutionResponse({ gameId, stepId: String(st.id), selections: chosen, cancelled: false });
        } else {
          await answerSweepStep(t, st, n);
        }
        continue;
      }
      const stack = s.stack || [];
      if (!stack.length) break;
      const sig = stack.map((x: any) => x.id).join('|');
      await (t.handlers[String(s.priority || 'p1')] || t.handlers.p1).passPriority({ gameId });
      await sweepTick();
      if (sig === (s.stack || []).map((x: any) => x.id).join('|') && !pendingSweepSteps(gameId).length) {
        if (++idle >= 4) { t.game.resolveTopOfStack(); idle = 0; }
      } else idle = 0;
    }
    info.text = name + ' ' + JSON.stringify({ prompts, effects, errors: errors() });
  }
  const errors = () => t.emitted.filter((e: any) => e.event === 'error');
  const cast = async (picks: string[] = []) => {
    await t.handlers.p1.requestCastSpell({ gameId, cardId: 'sweep_source' });
    await settle(picks);
  };
  const castExtra = async (cardName: string, picks: string[]) => {
    const id = 'am89_extra_' + (++index);
    s.zones.p1.hand.push({ ...cardByName(cardName), id, zone: 'hand' });
    s.zones.p1.handCount = s.zones.p1.hand.length;
    await t.handlers.p1.requestCastSpell({ gameId, cardId: id });
    await settle(picks);
  };
  const src = s.battlefield.find((p: any) => p.card?.id === 'sweep_source');
  if (src) { src.tapped = false; src.summoningSickness = false; }
  const activate = async (picks: string[] = []) => {
    await t.handlers.p1.activateBattlefieldAbility({ gameId, permanentId: src.id, abilityId: 'sweep_source-ability-0' });
    await settle(picks);
  };
  return {
    t, s, src, prompts, effects, info, perm, add, cast, castExtra, activate, errors,
    source: () => s.battlefield.find((p: any) => p.card?.id === 'sweep_source'),
    pt: (id: string) => { const r = getCurrentPowerToughness(perm(id), s); return r ? [r.power, r.toughness] : null; },
    offered: () => prompts.filter((p) => p.type === 'target_selection' || p.type === 'graveyard_selection').flatMap((p) => p.valid) as string[],
    zone: (pid: string, z: string): string[] => (s.zones[pid]?.[z] || []).map((c: any) => String(c.id)),
  };
}
type Table = ReturnType<typeof table>;
const granted = (p: any): string[] => (p?.grantedAbilities || []).map((a: any) => String(a).toLowerCase());
const BEARS = 'perm_p1_bf_creature';
const GIANT = 'perm_p2_bf_creature';

beforeAll(async () => {
  process.env.SQLITE_FILE = ':memory:';
  installSweepConsoleCapture(false);
  await initOutcomeSweepHarness();
});

describe('full_1229 until-end-of-turn grants', () => {
  it('Captain America, Unbowed grants indestructible to Soldiers and Heroes you control', async () => {
    const b = table('Captain America, Unbowed');
    b.add('Creature \u2014 Human Soldier', 'p1', 'soldier');
    b.add('Creature \u2014 Hero', 'p1', 'hero');
    b.add('Creature \u2014 Soldier', 'p2', 'enemy');
    await b.cast();
    expect(granted(b.perm('soldier')), b.info.text).toContain('indestructible');
    expect(granted(b.perm('hero')), b.info.text).toContain('indestructible');
    expect(granted(b.source()), b.info.text).toContain('indestructible');
    expect(granted(b.perm('enemy'))).not.toContain('indestructible');
    expect(granted(b.perm(BEARS))).not.toContain('indestructible');
    await b.castExtra('Murder', ['soldier']);
    expect(b.perm('soldier'), b.info.text).toBeTruthy();
  });

  it('Phyrexian Driver pumps other Mercenaries by exactly +1/+1', async () => {
    const b = table('Phyrexian Driver');
    b.add('Creature \u2014 Human Mercenary', 'p1', 'merc');
    b.add('Creature \u2014 Mercenary', 'p2', 'merc2');
    await b.cast();
    expect(b.pt('merc'), b.info.text).toEqual([3, 3]);
    expect(b.pt('merc2'), b.info.text).toEqual([3, 3]);
    expect(b.pt(b.source().id)).toEqual([1, 1]);
    expect(b.pt(BEARS)).toEqual([2, 2]);
  });

  it('Orc General can sacrifice another Orc or Goblin and pumps other Orcs once', async () => {
    const b = table('Orc General', true);
    b.s.battlefield = b.s.battlefield.filter((p: any) => !String(p.id).includes('_sac_'));
    b.add('Creature \u2014 Orc', 'p1', 'orc');
    b.add('Creature \u2014 Goblin', 'p1', 'gob');
    expect(b.pt('orc'), 'no static anthem before activation').toEqual([2, 2]);
    await b.activate(['gob']);
    expect(b.offered().sort(), b.info.text).toEqual(['gob', 'orc']);
    expect(b.perm('gob'), b.info.text).toBeUndefined();
    expect(b.pt('orc'), b.info.text).toEqual([3, 3]);
    expect(b.pt(b.src.id)).toEqual([2, 2]);
  });

  it('a real static "other <type> creatures get +1/+1" lord still applies', () => {
    const b = table('Phyrexian Driver', true, 'Other Mercenary creatures get +1/+1.');
    b.add('Creature \u2014 Mercenary', 'p1', 'merc');
    expect(b.pt('merc')).toEqual([3, 3]);
  });

  it('Peacewalker Colossus turns another target Vehicle into an artifact creature', async () => {
    const b = table('Peacewalker Colossus', true);
    b.add('Artifact \u2014 Vehicle', 'p1', 'veh');
    b.add('Artifact \u2014 Vehicle', 'p2', 'enemyveh');
    await b.activate(['veh']);
    expect(b.offered(), b.info.text).toEqual(['veh']);
    const line = String(b.perm('veh').card.type_line);
    expect(line, b.info.text).toMatch(/Artifact Creature/);
    expect(line).toMatch(/Vehicle/);
    expect(String(b.src.card.type_line)).not.toMatch(/Creature/);
    await b.castExtra('Murder', ['veh']);
    expect(b.perm('veh'), b.info.text).toBeUndefined();
    expect(b.zone('p1', 'graveyard')).toContain('veh_card');
  });
});

describe('reanimation characteristic grants last only on the battlefield', () => {
  for (const [removal, zone] of [['Murder', 'graveyard'], ['Unsummon', 'hand']]) {
    it('Rise from the Grave grant ends when ' + removal + ' removes the creature', async () => {
      const b = table('Rise from the Grave');
      const printed = { ...fixture('Creature \u2014 Human Knight'), id: 'knight', colors: ['W'], zone: 'graveyard' };
      b.s.zones.p2.graveyard.push({ ...printed });
      await b.cast(['knight']);
      const p = b.s.battlefield.find((x: any) => x.card?.id === 'knight');
      expect(p, b.info.text).toBeTruthy();
      expect(permanentHasCreatureTypeNow(p, 'Zombie'), b.info.text).toBe(true);
      expect([...getEffectiveColors(p, b.s)].sort()).toEqual(['B', 'W']);
      const replayed: any = { id: p.id, card: { ...printed, zone: 'battlefield' } };
      for (const e of getEvents(b.t.gameId) as any[]) if (e.type === 'battlefieldPermanentPatch' && e.payload?.permanentId === p.id) applyBattlefieldPermanentReplayPatch(replayed, e.payload.patch);
      expect(permanentHasCreatureTypeNow(replayed, 'Zombie'), 'replay').toBe(true);
      expect([...getEffectiveColors(replayed)].sort()).toEqual(['B', 'W']);
      await b.castExtra(removal, [p.id]);
      const card = b.s.zones.p2[zone].find((c: any) => c.id === 'knight');
      expect(card, b.info.text).toBeTruthy();
      expect(card.type_line).toBe(printed.type_line);
      expect(card.colors).toEqual(['W']);
    });
  }
});

describe('full_1229 graveyard targets', () => {
  async function harvester(): Promise<Table> {
    const b = table('Abyssal Harvester', true);
    b.add('Creature \u2014 Ogre', 'p2', 'dead');
    await b.t.game.movePermanentToGraveyard('dead', true);
    return b;
  }

  it('Abyssal Harvester only targets creature cards put into a graveyard this turn', async () => {
    const b = await harvester();
    await b.activate(['dead_card']);
    expect(b.offered(), b.info.text).toEqual(['dead_card']);
  });

  it('Abyssal Harvester cannot be activated when no creature card was put into a graveyard this turn', async () => {
    const b = table('Abyssal Harvester', true);
    await b.activate();
    expect(b.offered(), b.info.text).toEqual([]);
    expect(b.perm(b.src.id).tapped, b.info.text).toBe(false);
    expect(b.zone('p1', 'exile').concat(b.zone('p2', 'exile')), b.info.text).toEqual([]);
  });

  it('"put there from the battlefield this turn" excludes cards put there from elsewhere', async () => {
    const b = table('Abyssal Harvester', true, '{T}: Return target creature card in your graveyard that was put there from the battlefield this turn to your hand.');
    b.s.zones.p1.graveyard.push({ ...fixture('Creature \u2014 Elf'), id: 'milled', zone: 'graveyard', putIntoGraveyardTurn: b.s.turnNumber, putIntoGraveyardFrom: 'library' });
    b.add('Creature \u2014 Ogre', 'p1', 'dead');
    await b.t.game.movePermanentToGraveyard('dead', true);
    await b.activate(['dead_card']);
    expect(b.offered(), b.info.text).toEqual(['dead_card']);
    expect(b.zone('p1', 'hand'), b.info.text).toContain('dead_card');
  });

  it('Abyssal Harvester keeps the new Nightmare copy and exiles older Nightmare tokens', async () => {
    const b = await harvester();
    const old = b.add('Token Creature \u2014 Nightmare', 'p1', 'old');
    old.isToken = true;
    await b.activate(['dead_card']);
    expect(b.zone('p2', 'exile'), b.info.text).toContain('dead_card');
    expect(b.perm('old'), b.info.text).toBeUndefined();
    const copies = b.s.battlefield.filter((p: any) => p.isToken && /Nightmare/.test(p.card?.type_line || ''));
    expect(copies.length, b.info.text).toBe(1);
    expect(copies[0].controller).toBe('p1');
    expect(copies[0].card.type_line).toMatch(/Ogre/);
  });

  it('Abyssal Harvester keeps the copy when there are no older Nightmare tokens', async () => {
    const b = await harvester();
    await b.activate(['dead_card']);
    expect(b.s.battlefield.filter((p: any) => p.isToken && /Nightmare/.test(p.card?.type_line || '')).length, b.info.text).toBe(1);
  });

  it('Grub, Storied Matriarch returns a Goblin card despite the comma in its name', async () => {
    const b = table(GRUB);
    b.s.zones.p1.graveyard.push({ ...fixture('Creature \u2014 Goblin'), id: 'gy_gob', zone: 'graveyard' });
    await b.cast(['gy_gob']);
    expect(b.offered(), b.info.text).toEqual(['gy_gob']);
    expect(b.effects.some((e) => /^Storied Matriarch/.test(e)), b.info.text).toBe(false);
    expect(b.zone('p1', 'hand'), b.info.text).toContain('gy_gob');
    expect(b.s.oracleAutomationGaps || [], b.info.text).toEqual([]);
  });

  it('any comma-containing name after "enters or transforms into" stays in the trigger condition', async () => {
    const b = table('Phyrexian Driver', false, 'Whenever this creature enters or transforms into Zara, Keeper of Tests, you gain 3 life.');
    await b.cast();
    expect(b.s.life.p1, b.info.text).toBe(43);
    expect(b.effects.some((e) => /^Keeper/.test(e)), b.info.text).toBe(false);
  });
});
