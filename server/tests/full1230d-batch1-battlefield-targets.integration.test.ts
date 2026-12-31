import { beforeAll, describe, expect, it } from 'vitest';
import {
  closeSweepTable,
  initOutcomeSweepHarness,
  openSweepTable,
  pendingSweepSteps,
  sweepTick,
} from '../scripts/outcome-sweep/sweepHarness.js';
import { SWEEP_P1, SWEEP_SOURCE_CARD_ID, refillManaPool, type SweepCard } from '../scripts/outcome-sweep/sweepBoard.js';
import { answerSweepStep } from '../scripts/outcome-sweep/sweepResponder.js';

process.env.SQLITE_FILE = ':memory:';

beforeAll(async () => {
  await initOutcomeSweepHarness();
});

let seq = 0;

const cards: Record<string, SweepCard> = {
  'Wings of Hubris': {
    name: 'Wings of Hubris', mana_cost: '{1}', cmc: 1, type_line: 'Artifact — Equipment', colors: [],
    oracle_text: "Equipped creature has flying.\nSacrifice this Equipment: Equipped creature can't be blocked this turn. Sacrifice it at the beginning of the next end step.\nEquip {1} ({1}: Attach to target creature you control. Equip only as a sorcery.)",
  } as any,
  'Crown of Ascension': {
    name: 'Crown of Ascension', mana_cost: '{U}', cmc: 1, type_line: 'Enchantment — Aura', colors: ['U'],
    oracle_text: 'Enchant creature\nEnchanted creature has flying.\nSacrifice this Aura: Enchanted creature and other creatures that share a creature type with it gain flying until end of turn.',
  } as any,
  'Crown of Awe': {
    name: 'Crown of Awe', mana_cost: '{W}', cmc: 1, type_line: 'Enchantment — Aura', colors: ['W'],
    oracle_text: 'Enchant creature\nEnchanted creature has protection from black and from red.\nSacrifice this Aura: Enchanted creature and other creatures that share a creature type with it gain protection from black and from red until end of turn.',
  } as any,
};

function creature(id: string, name: string, typeLine: string) {
  return { id, controller: SWEEP_P1, owner: SWEEP_P1, tapped: false, counters: {}, card: { id: id + '_card', name, type_line: typeLine, oracle_text: '', power: '2', toughness: '2' }, basePower: 2, baseToughness: 2 };
}

function grantedText(perm: any): string {
  return JSON.stringify([perm?.grantedAbilities || [], perm?.temporaryEffects || []]).toLowerCase();
}

async function activateSacrifice(card: SweepCard, aura: boolean) {
  const gameId = 'am108_eq_' + (++seq);
  const table: any = openSweepTable(gameId, card);
  try {
    const s = table.game.state;
    refillManaPool(s, SWEEP_P1);
    const host: any = creature('host_perm', 'Grizzly Bears', 'Creature — Bear');
    const otherBear: any = creature('other_bear', 'Runeclaw Bear', 'Creature — Bear');
    const elf: any = creature('other_elf', 'Llanowar Elves', 'Creature — Elf Druid');
    const src: any = { id: 'src_perm', controller: SWEEP_P1, owner: SWEEP_P1, tapped: false, counters: {}, attachedTo: 'host_perm', card: { ...card, id: SWEEP_SOURCE_CARD_ID } };
    host.attachments = ['src_perm'];
    if (aura) host.enchantedBy = ['src_perm']; else host.equippedBy = ['src_perm'];
    s.battlefield.push(host, otherBear, elf, src);
    await table.handlers[SWEEP_P1].activateBattlefieldAbility({ gameId, permanentId: 'src_perm', abilityId: 'src_perm-ability-0' });
    const prompts: any[] = [];
    for (let i = 0; i < 80; i++) {
      await sweepTick();
      const pending = pendingSweepSteps(gameId);
      if (pending.length) {
        const step: any = pending[0];
        prompts.push(step.type + ':' + step.description);
        await answerSweepStep(table, step, 1);
        continue;
      }
      if ((s.stack || []).length === 0) {
        await sweepTick();
        if ((s.stack || []).length === 0 && pendingSweepSteps(gameId).length === 0) break;
        continue;
      }
      const holder = String(s.priority || SWEEP_P1);
      await (table.handlers[holder] || table.handlers[SWEEP_P1]).passPriority({ gameId });
    }
    const snap = JSON.parse(JSON.stringify({ battlefield: s.battlefield || [], gaps: s.oracleAutomationGaps || [], delayed: s.delayedTriggerRegistry || null }));
    return { ...snap, prompts, errors: table.emitted.filter((e: any) => e.event === 'error').map((e: any) => e.payload) };
  } finally {
    closeSweepTable(gameId);
  }
}

const find = (r: any, id: string) => r.battlefield.find((p: any) => p.id === id);

describe('full_1230d batch1: sacrificed Aura/Equipment referring to equipped/enchanted creature', () => {
  it("Wings of Hubris: sacrificed Equipment makes the creature it was attached to unable to be blocked this turn", async () => {
    const r = await activateSacrifice(cards['Wings of Hubris'], false);
    expect(r.errors).toEqual([]);
    expect(r.battlefield.some((p: any) => p.id === 'src_perm')).toBe(false);
    expect(grantedText(find(r, 'host_perm'))).toContain("can't be blocked");
    const delayedText = JSON.stringify(r.delayed || {});
    expect(delayedText).toContain('host_perm');
    expect(delayedText.toLowerCase()).toContain('sacrifice');
    expect(r.gaps.map((g: any) => g.raw || '').filter((raw: string) => /can't be blocked/i.test(raw))).toEqual([]);
  });

  it('Crown of Ascension: sacrificed Aura gives flying to the enchanted creature and other creatures sharing its type', async () => {
    const r = await activateSacrifice(cards['Crown of Ascension'], true);
    expect(r.errors).toEqual([]);
    expect(r.gaps.map((g: any) => g.raw || g.message || g)).toEqual([]);
    expect(grantedText(find(r, 'host_perm'))).toContain('flying');
    expect(grantedText(find(r, 'other_bear'))).toContain('flying');
    expect(grantedText(find(r, 'other_elf'))).not.toContain('flying');
  });

  it('Crown of Awe: sacrificed Aura gives protection from black and red to the enchanted creature and others sharing its type', async () => {
    const r = await activateSacrifice(cards['Crown of Awe'], true);
    expect(r.errors).toEqual([]);
    expect(r.gaps.map((g: any) => g.raw || g.message || g)).toEqual([]);
    expect(grantedText(find(r, 'host_perm'))).toContain('protection from black and from red');
    expect(grantedText(find(r, 'other_bear'))).toContain('protection from black and from red');
    expect(grantedText(find(r, 'other_elf'))).not.toContain('protection from black');
  });
});
