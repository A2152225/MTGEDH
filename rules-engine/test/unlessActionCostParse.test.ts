import { describe, expect, it } from 'vitest';

import {
  evaluateUnlessStateClause,
  listUnlessActionCostCandidates,
  parseUnlessActionCost,
} from '../src/oracleIRExecutorUnlessActionCost';

// Every "sacrifice it unless you <action cost>" cost in the E-sacrifice-unless-cost cluster parses generically,
// filters match the right objects, and a "return an enchantment" cost without "you control" may use any
// player's permanent (Drake Familiar).

const CLUSTER_COSTS: Record<string, string> = {
  "Avatar of Discord": "you discard two cards",
  "Balduvian Horde": "you discard a card at random",
  "Bull Elephant": "you return two Forests you control to their owner's hand",
  "Command Bridge": "you tap an untapped permanent you control",
  "Coral Atoll": "you return an untapped Island you control to its owner's hand",
  "Crosis's Catacombs": "you return a non-Lair land you control to its owner's hand",
  "Drake Familiar": "you return an enchantment to its owner's hand",
  "Drekavac": "you discard a noncreature card",
  "Faerie Impostor": "you return another creature you control to its owner's hand",
  "Fallow Wurm": "you discard a land card",
  "Glint Hawk": "you return an artifact you control to its owner's hand",
  "Harvest Wurm": "you return a basic land card from your graveyard to your hand",
  "Hecatomb": "you sacrifice four creatures",
  "Hidden Horror": "you discard a creature card",
  "Jokulmorder": "you sacrifice five lands",
  "Mold Demon": "you sacrifice two Swamps",
  "Ovinomancer": "you return three basic lands you control to their owner's hand",
  "Phyrexian Dreadnought": "you sacrifice any number of creatures with total power 12 or greater",
  "Plant Elemental": "you sacrifice a Forest",
  "Primeval Force": "you sacrifice three Forests",
  "Public Thoroughfare": "you tap an untapped artifact or land you control",
  "Scythe Tiger": "you sacrifice a land",
  "Vulshok War Boar": "you sacrifice an artifact",
  "Wormfang Drake": "you exile a creature you control other than this creature"
};

const perm = (id: string, controller: string, typeLine: string, extra: any = {}) => ({
  id, controller, owner: controller, tapped: false, card: { id, name: id, type_line: typeLine, power: extra.power ?? '0' }, ...extra,
});

describe('unless action cost parsing', () => {
  it.each(Object.entries(CLUSTER_COSTS))('%s parses', (_name, raw) => {
    expect(parseUnlessActionCost(raw)).not.toBeNull();
  });

  it('reads counts, zones and modifiers', () => {
    expect(parseUnlessActionCost(CLUSTER_COSTS['Ovinomancer'])).toMatchObject({ verb: 'return', count: 3, zone: 'battlefield', filter: 'basic lands' });
    expect(parseUnlessActionCost(CLUSTER_COSTS['Harvest Wurm'])).toMatchObject({ verb: 'return', count: 1, zone: 'graveyard' });
    expect(parseUnlessActionCost(CLUSTER_COSTS['Balduvian Horde'])).toMatchObject({ verb: 'discard', zone: 'hand', random: true });
    expect(parseUnlessActionCost(CLUSTER_COSTS['Command Bridge'])).toMatchObject({ verb: 'tap', untapped: true });
    expect(parseUnlessActionCost(CLUSTER_COSTS['Phyrexian Dreadnought'])).toMatchObject({ verb: 'sacrifice', totalPowerAtLeast: 12 });
    expect(parseUnlessActionCost('you discard your hand')).toBeNull();
  });

  it('matches filters against the controller\'s objects', () => {
    const state: any = {
      battlefield: [
        perm('src', 'p1', 'Land \u2014 Lair'),
        perm('lair2', 'p1', 'Land \u2014 Lair'),
        perm('isl', 'p1', 'Basic Land \u2014 Island'),
        perm('art', 'p1', 'Artifact'),
        perm('ench_opp', 'p2', 'Enchantment'),
        perm('bear', 'p1', 'Creature \u2014 Bear', { power: '2' }),
      ],
    };
    const ids = (raw: string) => listUnlessActionCostCandidates(state, 'p1', parseUnlessActionCost(raw)!, 'src').map((c) => c.id).sort();
    expect(ids(CLUSTER_COSTS["Crosis's Catacombs"])).toEqual(['isl']);
    expect(ids(CLUSTER_COSTS['Public Thoroughfare'])).toEqual(['art', 'isl', 'lair2']);
    expect(ids(CLUSTER_COSTS['Wormfang Drake'])).toEqual(['bear']);
    expect(ids(CLUSTER_COSTS['Glint Hawk'])).toEqual(['art']);
    expect(ids(CLUSTER_COSTS['Drake Familiar'])).toEqual(['ench_opp']);
  });

  it('reads opponent damage this turn from state', () => {
    const state: any = { players: [{ id: 'p1' }, { id: 'p2' }], damageTakenThisTurnByPlayer: { p1: 4 } };
    expect(evaluateUnlessStateClause('an opponent was dealt damage this turn', state, 'p1')).toBe(false);
    state.damageTakenThisTurnByPlayer.p2 = 1;
    expect(evaluateUnlessStateClause('an opponent was dealt damage this turn', state, 'p1')).toBe(true);
  });
});
