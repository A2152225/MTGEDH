
import { beforeAll, describe, expect, it } from 'vitest';
import {
  closeSweepTable,
  initOutcomeSweepHarness,
  openSweepTable,
  pendingSweepSteps,
  sweepTick,
  type SweepTable,
} from '../scripts/outcome-sweep/sweepHarness.js';
import { SWEEP_P1, SWEEP_P2, SWEEP_SOURCE_CARD_ID, type SweepCard } from '../scripts/outcome-sweep/sweepBoard.js';
import { answerSweepStep } from '../scripts/outcome-sweep/sweepResponder.js';
import { getCurrentPowerToughness } from '../src/state/modules/currentPowerToughness.js';

process.env.SQLITE_FILE = ':memory:';

beforeAll(async () => {
  process.env.SQLITE_FILE = ':memory:';
  await initOutcomeSweepHarness();
});

let seq = 0;
const census = process.env.ORACLE_IR_CENSUS_RUN === '1' && process.env.ORACLE_IR_CENSUS_PRIMARY === '1';
const mode = census ? 'census' : 'default';

type Prompt = { type: string; validIds: string[]; description: string };

/** Drives the table until it is idle; answers prompts, preferring the ids in "prefer" when legal. */
async function drive(table: SweepTable, prefer: string[] = []): Promise<Prompt[]> {
  const prompts: Prompt[] = [];
  for (let i = 0; i < 80; i++) {
    await sweepTick();
    const pending = pendingSweepSteps(table.gameId);
    if (pending.length) {
      const step: any = pending[0];
      const validIds = (step.validTargets || []).map((t: any) => String(t?.id ?? t));
      prompts.push({ type: String(step.type), validIds, description: String(step.description || '') });
      const pick = prefer.find((id) => validIds.includes(id));
      if (pick && step.type === 'target_selection') {
        await table.handlers[String(step.playerId || SWEEP_P1)].submitResolutionResponse({
          gameId: table.gameId, stepId: String(step.id), selections: [pick], cancelled: false,
        });
      } else {
        await answerSweepStep(table, step, 1);
      }
      continue;
    }
    const stack = table.game.state.stack || [];
    if (stack.length === 0) {
      await sweepTick();
      if ((table.game.state.stack || []).length === 0 && pendingSweepSteps(table.gameId).length === 0) return prompts;
      continue;
    }
    const holder = String(table.game.state.priority || SWEEP_P1);
    await (table.handlers[holder] || table.handlers[SWEEP_P1]).passPriority({ gameId: table.gameId });
  }
  throw new Error('Resolution did not finish');
}

const perm = (table: SweepTable, id: string) => (table.game.state.battlefield || []).find((p: any) => String(p.id) === id);
const redMana = (table: SweepTable) => Number(table.game.state.manaPool?.[SWEEP_P1]?.red ?? 0);

const KJELDORAN: SweepCard = {
  name: 'Kjeldoran Pride', mana_cost: '{1}{W}', cmc: 2, type_line: 'Enchantment \u2014 Aura', colors: ['W'],
  oracle_text: 'Enchant creature\nEnchanted creature gets +1/+2.\n{2}{U}: Attach this Aura to target creature other than enchanted creature.',
};
const BRIGHTSTONE: SweepCard = {
  name: 'Brightstone Ritual', mana_cost: '{R}', cmc: 1, type_line: 'Instant', colors: ['R'],
  oracle_text: 'Add {R} for each Goblin on the battlefield.',
};
const FELL: SweepCard = {
  name: 'Fell the Mighty', mana_cost: '{4}{W}', cmc: 5, type_line: 'Sorcery', colors: ['W'],
  oracle_text: "Destroy all creatures with power greater than target creature's power.",
};

function creature(id: string, name: string, controller: string, power: number, toughness: number, subtype: string) {
  return {
    id, controller, owner: controller, tapped: false, summoningSickness: false, counters: {},
    card: { id: id + '_card', name, type_line: 'Creature \u2014 ' + subtype, power: String(power), toughness: String(toughness), colors: [] },
  };
}

describe('AM-95 Kjeldoran Pride: activated "attach this Aura to target creature other than enchanted creature"', () => {
  it('moves the Aura (and its +1/+2) onto the chosen creature [' + mode + ']', async () => {
    const gameId = 'am95_kjeldoran_' + (++seq);
    const table = openSweepTable(gameId, KJELDORAN, { placeOnBattlefield: true });
    try {
      const state: any = table.game.state;
      const aura = state.battlefield.find((p: any) => p.card?.name === 'Kjeldoran Pride');
      expect(aura).toBeDefined();
      const bears = perm(table, 'perm_p1_bf_creature');
      aura.attachedTo = bears.id;
      bears.attachments = [...(bears.attachments || []), aura.id];
      expect(getCurrentPowerToughness(bears, state)).toEqual({ power: 3, toughness: 4 });

      await table.handlers[SWEEP_P1].activateBattlefieldAbility({
        gameId, permanentId: aura.id, abilityId: SWEEP_SOURCE_CARD_ID + '-ability-0',
      });
      const prompts = await drive(table, ['perm_p1_bf_artifact']);
      const targetPrompt = prompts.find((p) => p.type === 'target_selection');
      expect(targetPrompt, JSON.stringify(prompts)).toBeDefined();
      // "other than enchanted creature": the current host is not a legal target.
      expect(targetPrompt!.validIds, JSON.stringify(prompts)).not.toContain(bears.id);
      expect(targetPrompt!.validIds).toContain('perm_p1_bf_artifact');

      const moved = perm(table, aura.id);
      expect(moved, 'Kjeldoran Pride should stay on the battlefield').toBeDefined();
      expect(moved.attachedTo).toBe('perm_p1_bf_artifact');
      expect(perm(table, 'perm_p1_bf_artifact')?.attachments || []).toContain(aura.id);
      expect(perm(table, bears.id)?.attachments || []).not.toContain(aura.id);
      // The +1/+2 follows the Aura.
      expect(getCurrentPowerToughness(perm(table, bears.id), table.game.state)).toEqual({ power: 2, toughness: 2 });
      expect(getCurrentPowerToughness(perm(table, 'perm_p1_bf_artifact'), table.game.state)).toEqual({ power: 2, toughness: 3 });
    } finally {
      closeSweepTable(gameId);
    }
  }, 60000);

  it('can move the Aura onto an opponent\'s creature [' + mode + ']', async () => {
    const gameId = 'am95_kjeldoran_opp_' + (++seq);
    const table = openSweepTable(gameId, KJELDORAN, { placeOnBattlefield: true });
    try {
      const state: any = table.game.state;
      const aura = state.battlefield.find((p: any) => p.card?.name === 'Kjeldoran Pride');
      const bears = perm(table, 'perm_p1_bf_creature');
      aura.attachedTo = bears.id;
      bears.attachments = [...(bears.attachments || []), aura.id];

      await table.handlers[SWEEP_P1].activateBattlefieldAbility({
        gameId, permanentId: aura.id, abilityId: SWEEP_SOURCE_CARD_ID + '-ability-0',
      });
      await drive(table, ['perm_p2_bf_creature']);
      expect(perm(table, aura.id)?.attachedTo).toBe('perm_p2_bf_creature');
      expect(perm(table, 'perm_p2_bf_creature')?.attachments || []).toContain(aura.id);
      expect(perm(table, bears.id)?.attachments || []).not.toContain(aura.id);
    } finally {
      closeSweepTable(gameId);
    }
  }, 60000);
});

describe('AM-95 Brightstone Ritual: "Add {R} for each Goblin on the battlefield"', () => {
  async function castWithGoblins(goblins: number) {
    const gameId = 'am95_brightstone_' + goblins + '_' + (++seq);
    const table = openSweepTable(gameId, BRIGHTSTONE);
    try {
      for (let g = 0; g < goblins; g++) {
        table.game.state.battlefield.push(creature('am95_goblin_' + g, 'Goblin', g % 2 ? SWEEP_P2 : SWEEP_P1, 1, 1, 'Goblin') as any);
      }
      const before = redMana(table);
      await table.handlers[SWEEP_P1].requestCastSpell({ gameId, cardId: SWEEP_SOURCE_CARD_ID });
      await drive(table);
      const gy = (table.game.state.zones?.[SWEEP_P1]?.graveyard || []).map((c: any) => c.name);
      expect(gy).toContain('Brightstone Ritual');
      return { before, after: redMana(table) };
    } finally {
      closeSweepTable(gameId);
    }
  }

  it('adds no mana when there are no Goblins [' + mode + ']', async () => {
    const { before, after } = await castWithGoblins(0);
    // Pays {R}, adds 0.
    expect(after).toBe(before - 1);
  }, 60000);

  it('adds {R} for each of two Goblins (both players) [' + mode + ']', async () => {
    const { before, after } = await castWithGoblins(2);
    // Pays {R}, adds {R}{R}.
    expect(after).toBe(before - 1 + 2);
  }, 60000);
});

describe('AM-95 "for each" mana abilities still count correctly', () => {
  async function activate(card: SweepCard, setup: (table: SweepTable) => void, color: string) {
    const gameId = 'am95_mana_' + card.name.replace(/\W/g, '') + '_' + (++seq);
    const table = openSweepTable(gameId, card, { placeOnBattlefield: true });
    try {
      setup(table);
      const source = table.game.state.battlefield.find((p: any) => p.card?.name === card.name);
      expect(source).toBeDefined();
      const pool = () => Number(table.game.state.manaPool?.[SWEEP_P1]?.[color] ?? 0);
      const before = pool();
      await table.handlers[SWEEP_P1].activateBattlefieldAbility({
        gameId, permanentId: source.id, abilityId: SWEEP_SOURCE_CARD_ID + '-ability-0',
      });
      await drive(table);
      return pool() - before;
    } finally {
      closeSweepTable(gameId);
    }
  }

  it("Gaea's Cradle adds {G} for each creature you control [" + mode + ']', async () => {
    let expected = 0;
    const delta = await activate({
      name: "Gaea's Cradle", mana_cost: '', cmc: 0, type_line: 'Legendary Land', colors: [],
      oracle_text: '{T}: Add {G} for each creature you control.',
    }, (table) => {
      expected = table.game.state.battlefield.filter((p: any) => p.controller === SWEEP_P1 && /\bCreature\b/.test(p.card?.type_line || '')).length;
    }, 'green');
    expect(expected).toBeGreaterThan(0);
    expect(delta).toBe(expected);
  }, 60000);

  it('Priest of Titania adds {G} for each Elf on the battlefield [' + mode + ']', async () => {
    const delta = await activate({
      name: 'Priest of Titania', mana_cost: '{1}{G}', cmc: 2, type_line: 'Creature \u2014 Elf Druid', colors: ['G'],
      oracle_text: '{T}: Add {G} for each Elf on the battlefield.',
    }, (table) => {
      table.game.state.battlefield.push(creature('am95_elf_1', 'Llanowar Elves', SWEEP_P1, 1, 1, 'Elf Druid') as any);
      table.game.state.battlefield.push(creature('am95_elf_2', 'Elvish Warrior', SWEEP_P2, 2, 3, 'Elf Warrior') as any);
    }, 'green');
    // Priest of Titania itself plus two Elves.
    expect(delta).toBe(3);
  }, 60000);

  it('Elvish Archdruid adds {G} for each Elf you control [' + mode + ']', async () => {
    const delta = await activate({
      name: 'Elvish Archdruid', mana_cost: '{1}{G}{G}', cmc: 3, type_line: 'Creature \u2014 Elf Druid', colors: ['G'],
      oracle_text: 'Other Elf creatures you control get +1/+1.\n{T}: Add {G} for each Elf you control.',
    }, (table) => {
      table.game.state.battlefield.push(creature('am95_elf_1', 'Llanowar Elves', SWEEP_P1, 1, 1, 'Elf Druid') as any);
      table.game.state.battlefield.push(creature('am95_elf_2', 'Elvish Warrior', SWEEP_P2, 2, 3, 'Elf Warrior') as any);
    }, 'green');
    // Elvish Archdruid plus your Llanowar Elves; the opponent's Elf does not count.
    expect(delta).toBe(2);
  }, 60000);

  it('Cabal Coffers adds {B} for each Swamp you control [' + mode + ']', async () => {
    let expected = 0;
    const delta = await activate({
      name: 'Cabal Coffers', mana_cost: '', cmc: 0, type_line: 'Land', colors: [],
      oracle_text: '{2}, {T}: Add {B} for each Swamp you control.',
    }, (table) => {
      expected = table.game.state.battlefield.filter((p: any) => p.controller === SWEEP_P1 && /\bSwamp\b/.test(p.card?.type_line || '')).length;
    }, 'black');
    expect(expected).toBeGreaterThan(0);
    expect(delta).toBe(expected);
  }, 60000);
});

describe("AM-95 Fell the Mighty: target inside the filter clause (target creature's power)", () => {
  it('asks for the target creature and destroys creatures with greater power [' + mode + ']', async () => {
    const gameId = 'am95_fell_' + (++seq);
    const table = openSweepTable(gameId, FELL);
    try {
      table.game.state.battlefield.push(creature('am95_power5', 'Sweep Power 5', SWEEP_P2, 5, 5, 'Giant') as any);
      await table.handlers[SWEEP_P1].requestCastSpell({ gameId, cardId: SWEEP_SOURCE_CARD_ID });
      const prompts = await drive(table, ['perm_p1_bf_artifact']);
      const targetPrompt = prompts.find((p) => p.type === 'target_selection');
      expect(targetPrompt, 'Fell the Mighty must ask for its target creature: ' + JSON.stringify(prompts)).toBeDefined();
      expect(targetPrompt!.validIds).toContain('perm_p1_bf_artifact');

      const ids = new Set((table.game.state.battlefield || []).map((p: any) => String(p.id)));
      // Target Memnite is 1/1: Grizzly Bears (2), Hill Giant (3) and Sweep Power 5 are destroyed.
      expect(ids.has('perm_p1_bf_creature')).toBe(false);
      expect(ids.has('perm_p2_bf_creature')).toBe(false);
      expect(ids.has('am95_power5')).toBe(false);
      // Power 1 is not greater than 1.
      expect(ids.has('perm_p1_bf_artifact')).toBe(true);
      expect(ids.has('perm_p2_bf_artifact')).toBe(true);
    } finally {
      closeSweepTable(gameId);
    }
  }, 60000);

  it("Mandate of Abaddon still targets your creature and destroys weaker creatures [" + mode + ']', async () => {
    const gameId = 'am95_mandate_' + (++seq);
    const table = openSweepTable(gameId, {
      name: 'Mandate of Abaddon', mana_cost: '{3}{B}', cmc: 4, type_line: 'Sorcery', colors: ['B'],
      oracle_text: "Choose target creature you control. Destroy all creatures with power less than that creature's power.",
    });
    try {
      await table.handlers[SWEEP_P1].requestCastSpell({ gameId, cardId: SWEEP_SOURCE_CARD_ID });
      const prompts = await drive(table, ['perm_p1_bf_creature']);
      expect(prompts.some((p) => p.type === 'target_selection'), JSON.stringify(prompts)).toBe(true);
      const ids = new Set((table.game.state.battlefield || []).map((p: any) => String(p.id)));
      // Target Grizzly Bears 2/2: both Memnites (1/1) are destroyed, Hill Giant (3/3) stays.
      expect(ids.has('perm_p1_bf_artifact')).toBe(false);
      expect(ids.has('perm_p2_bf_artifact')).toBe(false);
      expect(ids.has('perm_p1_bf_creature')).toBe(true);
      expect(ids.has('perm_p2_bf_creature')).toBe(true);
    } finally {
      closeSweepTable(gameId);
    }
  }, 60000);
});

