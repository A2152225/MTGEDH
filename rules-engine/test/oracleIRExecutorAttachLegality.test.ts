import { describe, expect, it } from 'vitest';
import { auraEnchantAllows, canPermanentLegallyAttachTo } from '../src/oracleIRExecutorAttachLegality';

function perm(id: string, controller: string, typeLine: string, extra: Record<string, unknown> = {}, card: Record<string, unknown> = {}): any {
  return { id, controller, owner: controller, tapped: false, ...extra, card: { id: id + '_card', name: id, type_line: typeLine, oracle_text: '', colors: [], ...card } };
}

const bear = perm('bear', 'p1', 'Creature \u2014 Bear', {}, { colors: ['G'] });
const forest = perm('forest', 'p1', 'Basic Land \u2014 Forest');
const oppBear = perm('opp_bear', 'p2', 'Creature \u2014 Bear', {}, { colors: ['G'] });
const aura = (oracle: string, colors: string[] = []) => perm('aura', 'p1', 'Enchantment \u2014 Aura', {}, { oracle_text: oracle, colors });

describe('attach legality (CR 701.3b, 303.4a, 301.5c)', () => {
  it('follows the Aura\'s enchant ability', () => {
    expect(canPermanentLegallyAttachTo(aura('Enchant creature\nEnchanted creature gets +1/+1.'), bear)).toBe(true);
    expect(canPermanentLegallyAttachTo(aura('Enchant land\nEnchanted land has "{T}: Add {G}{G}."'), bear)).toBe(false);
    expect(canPermanentLegallyAttachTo(aura('Enchant land'), forest)).toBe(true);
    expect(canPermanentLegallyAttachTo(aura('Enchant Forest'), forest)).toBe(true);
    expect(canPermanentLegallyAttachTo(aura('Enchant creature you control'), oppBear)).toBe(false);
    expect(canPermanentLegallyAttachTo(aura('Enchant creature an opponent controls'), oppBear)).toBe(true);
    expect(canPermanentLegallyAttachTo(aura('Enchant nongreen creature'), bear)).toBe(false);
    expect(canPermanentLegallyAttachTo(aura('Enchant artifact or creature'), bear)).toBe(true);
    expect(canPermanentLegallyAttachTo(aura('Enchant player'), bear)).toBe(false);
    expect(canPermanentLegallyAttachTo(aura('Enchant creature card in a graveyard'), bear)).toBe(false);
    expect(auraEnchantAllows(aura('Enchant creature with power 2 or less'), bear)).toBe(true);
  });

  it('refuses protection and equipment mismatches', () => {
    const proWhite = perm('pro_white', 'p1', 'Creature \u2014 Knight', {}, { oracle_text: 'Protection from white', colors: ['B'] });
    expect(canPermanentLegallyAttachTo(aura('Enchant creature', ['W']), proWhite)).toBe(false);
    expect(canPermanentLegallyAttachTo(aura('Enchant creature', ['U']), proWhite)).toBe(true);
    const sword = perm('sword', 'p1', 'Artifact \u2014 Equipment', {}, { oracle_text: 'Equip {1}' });
    expect(canPermanentLegallyAttachTo(sword, bear)).toBe(true);
    expect(canPermanentLegallyAttachTo(sword, forest)).toBe(false);
    const proArtifacts = perm('pro_art', 'p1', 'Creature \u2014 Golem', {}, { oracle_text: 'Protection from artifacts' });
    expect(canPermanentLegallyAttachTo(sword, proArtifacts)).toBe(false);
    const equipmentCreature = perm('eq_creature', 'p1', 'Artifact Creature \u2014 Equipment Lizard', {}, { oracle_text: 'Equip {2}' });
    expect(canPermanentLegallyAttachTo(equipmentCreature, bear)).toBe(false);
    const reconfigure = perm('reconfig', 'p1', 'Artifact Creature \u2014 Equipment Rabbit', {}, { oracle_text: 'Reconfigure {2}' });
    expect(canPermanentLegallyAttachTo(reconfigure, bear)).toBe(true);
    expect(canPermanentLegallyAttachTo(perm('fort', 'p1', 'Artifact \u2014 Fortification'), forest)).toBe(true);
    expect(canPermanentLegallyAttachTo(perm('fort', 'p1', 'Artifact \u2014 Fortification'), bear)).toBe(false);
  });
});
