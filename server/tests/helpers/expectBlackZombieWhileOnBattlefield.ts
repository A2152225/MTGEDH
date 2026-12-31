import { expect } from 'vitest';
import { permanentHasCreatureType } from '../../../shared/src/creatureTypes.js';
import { permanentHasCreatureTypeNow } from '../../src/state/creatureTypeNow.js';
import { getEffectiveColors } from '../../src/state/modules/effectiveColors.js';
import { syncDerivedContinuousEffects } from '../../src/state/modules/staticEffectSpec.js';
import { getCurrentPowerToughness } from '../../src/state/modules/currentPowerToughness.js';

/** "That creature is a black Zombie in addition to its other colors and types" on a 2/3 white Knight. */
export function expectBlackZombieWhileOnBattlefield(game: any, perm: any): void {
  const state = game.state;
  for (const type of ['Zombie', 'Knight']) {
    expect(permanentHasCreatureTypeNow(perm, type), type).toBe(true);
    expect(permanentHasCreatureType(perm, type), type).toBe(true);
  }
  expect([...getEffectiveColors(perm, state)].sort()).toEqual(['B', 'W']);

  const lord = (id: string, text: string) => {
    state.battlefield.push({ id, controller: perm.controller, owner: perm.controller, tapped: false, counters: {},
      card: { id: id + '_card', name: id, type_line: 'Enchantment', oracle_text: text, zone: 'battlefield' } });
    syncDerivedContinuousEffects(state);
  };
  const pt = () => { const r = getCurrentPowerToughness(perm, state); return [r?.power, r?.toughness]; };
  expect(pt()).toEqual([2, 3]);
  lord('zombie_lord', 'Zombie creatures you control get +1/+1.');
  expect(pt(), 'Zombie lord').toEqual([3, 4]);
  lord('black_lord', 'Black creatures you control get +1/+1.');
  expect(pt(), 'black lord').toEqual([4, 5]);

  // CR 400.7: the card in the graveyard is a new object with its printed characteristics.
  game.movePermanentToGraveyard(perm.id, true);
  const card = (state.zones[perm.owner]?.graveyard || []).find((c: any) => c.id === perm.card.id);
  expect(card).toBeDefined();
  expect(String(card.type_line)).not.toMatch(/zombie/i);
  expect(card.colors).toEqual(['W']);
}
