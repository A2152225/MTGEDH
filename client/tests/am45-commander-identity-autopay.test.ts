import { describe, expect, it } from 'vitest';
import { buildAvailableManaSourcesForPlayer, buildSuggestedPaymentItems } from '../src/utils/manaSourceBuilder';
import { parseManaCost } from '../src/utils/manaUtils';
import {
  getClientCommanderColorIdentity,
  restrictManaSourcesToCommanderColorIdentity,
} from '../src/utils/manaSourceCommanderColorIdentity';

function perm(id: string, name: string, typeLine: string, oracleText: string) {
  return { id, controller: 'p1', owner: 'p1', tapped: false, card: { id: id + '_card', name, type_line: typeLine, oracle_text: oracleText } };
}

const SPHERE = perm('sphere', "Commander's Sphere", 'Artifact', "{T}: Add one mana of any color in your commander's color identity.\nSacrifice this artifact: Draw a card.");
const SIGNET = perm('signet', 'Arcane Signet', 'Artifact', "{T}: Add one mana of any color in your commander's color identity.");
const TOWER = perm('tower', 'Command Tower', 'Land', "{T}: Add one mana of any color in your commander's color identity.");
const OPAL = perm('opal', 'Opal Palace', 'Land', "{T}: Add {C}.\n{1}, {T}: Add one mana of any color in your commander's color identity. Put a +1/+1 counter on your commander if you spend this mana to cast it.");
const PATH = perm('path', 'Path of Ancestry', 'Land', "This land enters tapped.\n{T}: Add one mana of any color in your commander's color identity. When that mana is spent to cast a creature spell that shares a creature type with your commander, scry 1.");
const BIRDS = perm('birds', 'Birds of Paradise', 'Creature \u2014 Bird', 'Flying\n{T}: Add one mana of any color.');
const ISLAND = perm('island', 'Island', 'Basic Land \u2014 Island', '({T}: Add {U}.)');
const SOL = perm('sol', 'Sol Ring', 'Artifact', '{T}: Add {C}{C}.');

const sourcesFor = (battlefield: any[], commandZoneInfo: any) => restrictManaSourcesToCommanderColorIdentity(
  buildAvailableManaSourcesForPlayer('p1', battlefield as any),
  getClientCommanderColorIdentity(commandZoneInfo),
);
const picardTroi = { commanderCards: [
  { id: 'picard', name: 'Jean-Luc Picard, Luminary', mana_cost: '{1}{U}{R}{W}', color_identity: ['W', 'U', 'R'] },
  { id: 'troi', name: 'Cmdr. Troi, Outgoing Empath', mana_cost: '{2}{U}{R}', color_identity: ['U', 'R'] },
] };

describe('commander color identity mana sources in payment auto-pay', () => {
  it('reads partner commander identities, mana cost, oracle symbols and color indicator', () => {
    expect(getClientCommanderColorIdentity(picardTroi)).toEqual(['W', 'U', 'R']);
    expect(getClientCommanderColorIdentity({ commanderCards: [{ name: 'Krenko, Mob Boss', mana_cost: '{2}{R}{R}' }] })).toEqual(['R']);
    expect(getClientCommanderColorIdentity({ commanderCards: [{ name: 'Griselbrand', mana_cost: '{4}{B}{B}{B}{B}', oracle_text: 'Flying, lifelink\nPay 7 life: Draw seven cards.' }] })).toEqual(['B']);
    expect(getClientCommanderColorIdentity({ commanderCards: [{ name: 'Hybrid', mana_cost: '{W/U}{W/U}' }] })).toEqual(['W', 'U']);
    expect(getClientCommanderColorIdentity({ commanderCards: [{ name: 'Indicator', mana_cost: '', color_indicator: ['G'] }] })).toEqual(['G']);
    expect(getClientCommanderColorIdentity({ commanderCards: [{ name: 'Kozilek', mana_cost: '{10}', color_identity: [] }] })).toEqual([]);
    expect(getClientCommanderColorIdentity(undefined)).toBeNull();
    expect(getClientCommanderColorIdentity({ commanderNames: ['Unknown'] })).toBeNull();
  });

  it('limits every commander-identity source to the commander colors and leaves other sources alone', () => {
    const sources = sourcesFor([SPHERE, SIGNET, TOWER, OPAL, PATH, BIRDS], picardTroi);
    for (const name of ["Commander's Sphere", 'Arcane Signet', 'Command Tower', 'Path of Ancestry']) {
      const rows = sources.filter((s) => s.name === name);
      expect(rows.length, name).toBeGreaterThan(0);
      for (const row of rows) expect(row.options.filter((c) => c !== 'C'), name).toEqual(['W', 'U', 'R']);
    }
    const opalIdentity = sources.filter((s) => s.name === 'Opal Palace' && /color identity/i.test(String(s.label || '')));
    for (const row of opalIdentity) expect(row.options.filter((c) => c !== 'C')).toEqual(['W', 'U', 'R']);
    expect(sources.find((s) => s.name === 'Birds of Paradise')?.options).toEqual(['W', 'U', 'B', 'R', 'G']);
  });

  it('auto-pay picks the needed color from a commander-identity source when casting a commander', () => {
    const sources = sourcesFor([SPHERE, ISLAND, SOL], picardTroi);
    const items = buildSuggestedPaymentItems(parseManaCost('{2}{U}{R}') as any, sources as any, new Set() as any, undefined, {});
    const sphere = items.find((item) => item.permanentId === 'sphere');
    expect(sphere?.mana).toBe('R');
    expect(items.map((item) => item.permanentId).sort()).toEqual(['island', 'sol', 'sphere']);
  });

  it('auto-pay never assigns an off-identity color for generic mana (mono-red commander)', () => {
    const krenko = { commanderCards: [{ id: 'krenko', name: 'Krenko, Mob Boss', mana_cost: '{2}{R}{R}', color_identity: ['R'] }] };
    const mountains = ['m1', 'm2', 'm3'].map((id) => perm(id, 'Mountain', 'Basic Land \u2014 Mountain', '({T}: Add {R}.)'));
    const sources = sourcesFor([SIGNET, ...mountains], krenko);
    expect(sources.find((s) => s.name === 'Arcane Signet')?.options).toEqual(['R']);
    const items = buildSuggestedPaymentItems(parseManaCost('{2}{R}{R}') as any, sources as any, new Set() as any, undefined, {});
    const signet = items.find((item) => item.permanentId === 'signet');
    expect(signet?.mana).toBe('R');
  });

  it('drops commander-identity sources for a colorless commander identity and keeps sources when identity is unknown', () => {
    const colorless = sourcesFor([SPHERE, TOWER, ISLAND], { commanderCards: [{ name: 'Kozilek', mana_cost: '{10}', color_identity: [] }] });
    expect(colorless.map((s) => s.name)).toEqual(['Island']);
    const unknown = sourcesFor([SPHERE], undefined);
    expect(unknown.find((s) => s.name === "Commander's Sphere")?.options).toEqual(['W', 'U', 'B', 'R', 'G']);
  });
});
