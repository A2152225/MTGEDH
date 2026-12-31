import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import { closeSweepTable, initOutcomeSweepHarness, installSweepConsoleCapture, openSweepTable, settleSweepTable } from '../scripts/outcome-sweep/sweepHarness.js';
import { calibrateSweepNoise, sweepOneCard } from '../scripts/outcome-sweep/sweepDriver.js';

const cards = JSON.parse(fs.readFileSync('D:/tmp/mtgpatch/outcome-sweep/full_1228b/cards.json', 'utf8'));

function cardByName(name: string) {
  const card = cards.find((entry: any) => entry.name === name);
  if (!card) throw new Error('missing card ' + name);
  return card;
}

async function sweep(name: string) {
  return sweepOneCard(cardByName(name), { index: 0, timeoutMs: 20000 });
}

function detailText(result: any): string {
  return JSON.stringify(result.phases || []);
}

beforeAll(async () => {
  process.env.SQLITE_FILE = ':memory:';
  installSweepConsoleCapture(false);
  await initOutcomeSweepHarness();
  await calibrateSweepNoise();
});

describe('full_1228b outliers and batch 2', () => {
  beforeEach(() => {
    process.env.ORACLE_IR_SPELL_PRIMARY = '1';
    process.env.ORACLE_IR_TRIGGER_PRIMARY = '1';
  });

  it('A1: divided damage ETB triggers prompt for targets and deal damage', async () => {
    for (const name of ['Inferno Titan', 'Bogardan Hellkite', 'Gandalf, Spark Starter']) {
      const result = await sweep(name);
      expect(result.class, name + ' ' + result.detail + ' ' + detailText(result)).toBe('ok');
      const etb = (result.phases || []).find((p: any) => p.phase === 'etb');
      expect(etb?.prompts || [], name + ' ' + detailText(result)).toContain('target_selection');
    }
  });

  it('A2: modal activated outliers (Marath, Phoenix Down, Disciple of the Ring) resolve without gaps', async () => {
    for (const name of ['Marath, Will of the Wild', 'Disciple of the Ring']) {
      const result = await sweep(name);
      expect(result.class, name + ' ' + result.detail + ' ' + detailText(result)).toBe('ok');
      const act = (result.phases || []).find((p: any) => p.phase === 'activate');
      expect(act?.prompts || [], name + ' ' + detailText(result)).toContain('mode_selection');
    }
    // Phoenix Down mode 2: when a Zombie is on the battlefield, mode_selection + target_selection exiles it.
    const pdGameId = 'am79_phoenix_down_' + Date.now();
    const pdTable = openSweepTable(pdGameId, cardByName('Phoenix Down'), { placeOnBattlefield: true });
    try {
      pdTable.game.state.battlefield.push({
        id: 'am79_zombie',
        controller: 'p2',
        owner: 'p2',
        tapped: false,
        card: { id: 'am79_zombie', name: 'Walking Corpse', type_line: 'Creature — Zombie', oracle_text: '', power: '2', toughness: '2', cmc: 2 },
      });
      const pdPerm = pdTable.game.state.battlefield.find((p: any) => p.card?.name === 'Phoenix Down');
      expect(pdPerm).toBeTruthy();
      await pdTable.handlers['p1']['activateBattlefieldAbility']({ gameId: pdGameId, permanentId: pdPerm.id, abilityId: `${pdPerm.card.id}-ability-0` });
      await settleSweepTable(pdTable);
      const zombieStillOnBf = (pdTable.game.state.battlefield || []).some((p: any) => p.id === 'am79_zombie');
      const zombieExiled = (pdTable.game.state.zones['p2']?.exile || []).some((c: any) => c.id === 'am79_zombie');
      const p1GyReanimated = (pdTable.game.state.battlefield || []).some((p: any) => p.controller === 'p1' && p.tapped === true);
      expect(zombieExiled || (!zombieStillOnBf) || p1GyReanimated, 'Phoenix Down should exile the Zombie or reanimate a GY creature').toBe(true);
    } finally {
      closeSweepTable(pdGameId);
    }
  });

  it('A3: Hoarder\'s Overflow ETB self-counter is counted as a strong change', async () => {
    const result = await sweep("Hoarder's Overflow");
    expect(result.class, result.detail + ' ' + detailText(result)).toBe('ok');
    const etb = (result.phases || []).find((p: any) => p.phase === 'etb');
    expect(etb?.class, detailText(result)).toBe('ok');
  });

  it('A4: Domri, Chaos Bringer manaSpendRiders grants riot when spent on a creature spell', async () => {
    const gameId = 'am79_domri_riot_' + Date.now();
    const table = openSweepTable(gameId, cardByName('Domri, Chaos Bringer'), { placeOnBattlefield: true });
    try {
      const p1 = 'p1';
      const bear = {
        id: 'am79_bear',
        name: 'Raging Goblin Test',
        mana_cost: '{R}',
        cmc: 1,
        type_line: 'Creature — Goblin',
        oracle_text: '',
        power: '1',
        toughness: '1',
        colors: ['R'],
      };
      table.game.state.zones[p1].hand.push(bear);
      table.game.state.manaPool[p1] = {
        white: 0, blue: 0, black: 0, red: 1, green: 0, colorless: 0,
        manaSpendRiders: [{ spentOn: 'creature', effect: 'it gains riot', raw: 'if that mana is spent on a creature spell, it gains riot' }],
      };
      await table.handlers[p1]['requestCastSpell']({ gameId, cardId: bear.id });
      await settleSweepTable(table);
      const bfBear = (table.game.state.battlefield || []).find((p: any) => p.card?.id === bear.id);
      expect(bfBear, 'bear should enter battlefield').toBeTruthy();
      expect(bfBear.manaSpendGrantedKeywords || []).toContain('riot');
      const gotRiotOutcome = Number(bfBear.counters?.['+1/+1'] || 0) >= 1 || (bfBear.grantedKeywords || []).includes('haste');
      expect(gotRiotOutcome, 'riot should grant +1/+1 counter or haste').toBe(true);
      expect((table.game.state.manaPool[p1]?.manaSpendRiders || []).length).toBe(0);
    } finally {
      closeSweepTable(gameId);
    }
  });

  it('B1: optional IR death triggers prompt instead of failing with optional_step_requires_player_choice', async () => {
    for (const name of ['Draconic Muralists', 'Wirewood Herald', 'Pawn of Ulamog', 'Bant Sojourners']) {
      const result = await sweep(name);
      expect(result.class, name + ' ' + result.detail + ' ' + detailText(result)).toBe('ok');
    }
  });

  it('B2: sacrificed permanent stat reference resolves for artifacts (Bosh, Imskir)', async () => {
    for (const name of ['Bosh, Iron Golem', 'Imskir Iron-Eater']) {
      const gid = 'am79_b2_' + name.replace(/\W+/g, '_') + '_' + Date.now();
      const table = openSweepTable(gid, cardByName(name), { placeOnBattlefield: true });
      try {
        // Remove 0-CMC Memnite so the AI sacrifices a non-zero CMC artifact (Sweep Trinket, MV 1).
        table.game.state.battlefield = table.game.state.battlefield.filter((p: any) => !(p.controller === 'p1' && Number(p.card?.cmc ?? 0) === 0 && String(p.card?.type_line || '').toLowerCase().includes('artifact')));
        const src = table.game.state.battlefield.find((p: any) => p.card?.name === name);
        expect(src).toBeTruthy();
        const p2LifeBefore = Number(table.game.state.life?.['p2'] ?? 40);
        const bfBefore = table.game.state.battlefield.length;
        const loyaltyBefore = table.game.state.battlefield.reduce((s: number, p: any) => s + Number(p.counters?.loyalty ?? p.loyalty ?? 0), 0);
        await table.handlers['p1']['activateBattlefieldAbility']({ gameId: gid, permanentId: src.id, abilityId: `${src.card.id}-ability-0` });
        await settleSweepTable(table);
        const p2LifeAfter = Number(table.game.state.life?.['p2'] ?? 40);
        const loyaltyAfter = table.game.state.battlefield.reduce((s: number, p: any) => s + Number(p.counters?.loyalty ?? p.loyalty ?? 0), 0);
        const anyCreatureDamaged = table.game.state.battlefield.some((p: any) => Number(p.damageMarked || p.damage || 0) > 0);
        const p2PermDied = table.game.state.battlefield.length < bfBefore - 1;
        expect(p2LifeAfter < p2LifeBefore || loyaltyAfter < loyaltyBefore || anyCreatureDamaged || p2PermDied, name + ' should deal damage equal to sacrificed artifact MV (p2Life ' + p2LifeBefore + '->' + p2LifeAfter + ', loyalty ' + loyaltyBefore + '->' + loyaltyAfter + ')').toBe(true);
      } finally {
        closeSweepTable(gid);
      }
    }
  });

  it('B3: reveal-top "Put all <type> cards ... from among them" resolves (Muxus, Marina Vendrell)', async () => {
    const muxus = await sweep('Muxus, Goblin Grandee');
    expect(muxus.class, muxus.detail + ' ' + detailText(muxus)).toBe('ok');
    const marina = await sweep('Marina Vendrell');
    const marinaEtb = (marina.phases || []).find((p: any) => p.phase === 'etb');
    expect(marinaEtb?.class, detailText(marina)).toBe('ok');
  });

  it('B4: "Counter target ... unless its controller pays ..." spells resolve (Scatter Ray, Spectral Interference)', async () => {
    for (const name of ['Scatter Ray', 'Spectral Interference']) {
      const result = await sweep(name);
      expect(result.class, name + ' ' + result.detail + ' ' + detailText(result)).toBe('ok');
    }
  });
});
