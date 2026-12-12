import { describe, expect, it } from 'vitest';
import type { PlayerID } from '../../shared/src';
import { resolveOracleQuantity } from '../src/oracleIRExecutorResolveQuantity';
import { resolveTokenAmount } from '../src/oracleIRExecutorTokenAmountResolution';
import { applyDealDamageStep } from '../src/oracleIRExecutorDamageStepHandlers';
import { tryApplyExileLookedContextualStep } from '../src/oracleIRExecutorExileLookedContextualHandlers';
import { resolveDirectBattlefieldPermanents } from '../src/oracleIRExecutorBattlefieldPermanentSelectors';
import { resolveMassBattlefieldSelector } from '../src/oracleIRExecutorMassBattlefieldSelectorResolver';
import { resolveDestroyTargets } from '../src/oracleIRExecutorBattlefieldDestroyTargets';
import { resolveRevealUntilReferenceAmountForPlayer } from '../src/oracleIRExecutorRevealUntilReferenceAmount';

const p1 = 'p1' as PlayerID;
const p2 = 'p2' as PlayerID;

describe('referenced amounts the later sentence already named', () => {
  it('reads half of the target opponent life, rounded up', () => {
    const state = { players: [{ id: p2, life: 40 }], battlefield: [], life: { [p2]: 40 } };
    expect(resolveOracleQuantity(
      state as any,
      p1,
      { kind: 'reference_amount', raw: 'half their life rounded up' },
      { controllerId: p1, selectorContext: { targetOpponentId: p2 } } as any,
    )).toBe(20);
  });

  it('gains 1 life for each player', () => {
    expect(resolveOracleQuantity(
      { players: [{ id: p1 }, { id: p2 }], battlefield: [] } as any,
      p1,
      { kind: 'reference_amount', raw: '1 life for each player' },
      { controllerId: p1 } as any,
    )).toBe(2);
  });

  it('counts creatures with defender you control', () => {
    const state = {
      players: [],
      battlefield: [
        { id: 'pile', controller: p1, card: { type_line: 'Creature — Plant Wall' }, keywords: ['defender'] },
        { id: 'bear', controller: p1, card: { type_line: 'Creature — Bear' } },
      ],
    };
    expect(resolveOracleQuantity(
      state as any,
      p1,
      { kind: 'x' },
      { controllerId: p1 } as any,
      { whereX: { kind: 'where', raw: 'the number of creatures with defender you control' } },
    )).toBe(1);
  });

  it('counts basic land types among lands the target player controls', () => {
    const state = {
      players: [],
      battlefield: [
        { id: 'island', controller: p2, card: { type_line: 'Basic Land — Island' } },
        { id: 'forest', controller: p2, card: { type_line: 'Basic Land — Forest' } },
        { id: 'swamp', controller: p1, card: { type_line: 'Basic Land — Swamp' } },
      ],
    };
    expect(resolveOracleQuantity(
      state as any,
      p1,
      { kind: 'reference_amount', raw: 'a card for each basic land type among lands they control' },
      { controllerId: p1, selectorContext: { targetPlayerId: p2 } } as any,
    )).toBe(2);
  });

  it('uses the destroyed artifact mana value for the token count', () => {
    const state = {
      players: [{ id: p2, graveyard: [{ id: 'memnite', name: 'Memnite', cmc: 0, type_line: 'Artifact Creature — Myr' }] }],
      battlefield: [],
    };
    expect(resolveTokenAmount(
      state as any,
      {
        kind: 'create_token',
        who: { kind: 'you' },
        amount: { kind: 'x' },
        token: '1/1 green Saproling',
        raw: "Create X 1/1 green Saproling creature tokens, where X is that artifact's mana value",
      } as any,
      { controllerId: p1, targetPermanentId: 'memnite' } as any,
    )).toBe(0);
  });

  it('mills cards equal to the destroyed creature power', () => {
    const state = {
      players: [{ id: p2, graveyard: [{ id: 'giant', name: 'Hill Giant', power: 3, type_line: 'Creature — Giant' }] }],
      battlefield: [],
    };
    expect(resolveOracleQuantity(
      state as any,
      p1,
      { kind: 'reference_amount', raw: "cards equal to that creature's power" },
      { controllerId: p1, targetCreatureId: 'giant' } as any,
    )).toBe(3);
  });

  it('counts Zubera that died this turn', () => {
    const state = {
      players: [{ id: p1, graveyard: [{ id: 'zubera', name: 'Ashen-Skin Zubera', type_line: 'Creature — Zubera Spirit' }] }],
      battlefield: [],
      creaturesDiedThisTurnIds: ['zubera'],
    };
    expect(resolveOracleQuantity(
      state as any,
      p1,
      { kind: 'reference_amount', raw: 'a card for each zubera that died this turn' },
      { controllerId: p1 } as any,
    )).toBe(1);
  });

  it('reads the enchanted creature power for an aura', () => {
    const state = {
      players: [],
      battlefield: [
        { id: 'aura', controller: p1, attachedTo: 'giant', card: { type_line: 'Enchantment — Aura' } },
        { id: 'giant', controller: p2, power: 3, card: { name: 'Hill Giant', type_line: 'Creature — Giant', power: 3 } },
      ],
    };
    expect(resolveOracleQuantity(
      state as any,
      p1,
      { kind: 'object_stat', subject: 'it', stat: 'power' },
      { controllerId: p1, sourceId: 'aura' } as any,
    )).toBe(3);
  });

  it('deals 2 damage from each enchantment to its controller', () => {
    const state = {
      players: [{ id: p2, life: 40 }],
      battlefield: [
        { id: 'ench', controller: p2, card: { type_line: 'Enchantment' } },
        { id: 'aura', controller: p2, attachedTo: 'bear', card: { type_line: 'Enchantment — Aura' } },
      ],
      life: { [p2]: 40 },
    };
    const result = applyDealDamageStep(state as any, {
      kind: 'deal_damage',
      amount: { kind: 'number', value: 2 },
      target: { kind: 'raw', text: 'its controller' },
      raw: 'Each enchantment deals 2 damage to its controller',
    } as any, { controllerId: p1 } as any);
    expect(result.applied).toBe(true);
    if (result.applied) expect((result.state as any).life[p2]).toBe(36);
  });

  it('exiles one chosen creature and leaves the hand alone', () => {
    const state = {
      players: [{ id: p1, hand: [{ id: 'island', name: 'Island' }], graveyard: [], exile: [], library: [] }],
      battlefield: [
        { id: 'bear', controller: p1, card: { type_line: 'Creature — Bear' } },
        { id: 'giant', controller: p1, card: { type_line: 'Creature — Giant' } },
      ],
    };
    const result = tryApplyExileLookedContextualStep(state as any, {
      kind: 'exile',
      target: { kind: 'raw', text: 'one of those creatures' },
      raw: 'Exile one of those creatures',
    } as any, { controllerId: p1, selectorContext: { chosenObjectIds: ['bear', 'giant'] } } as any);
    expect(result?.applied).toBe(true);
    if (result && result.applied) {
      expect(result.state.players[0].hand).toHaveLength(1);
      expect(result.state.battlefield.map((perm: any) => perm.id)).toEqual(['giant']);
    }
  });

  it('puts counters on the creature that was not exiled', () => {
    const battlefield = [
      { id: 'giant', controller: p1, card: { type_line: 'Creature — Giant' } },
    ];
    const matches = resolveDirectBattlefieldPermanents(
      battlefield as any,
      { kind: 'raw', text: 'the other' },
      { controllerId: p1, selectorContext: { chosenObjectIds: ['bear', 'giant'] } } as any,
    );
    expect(matches.map((perm: any) => perm.id)).toEqual(['giant']);
  });

  it('uses 3 plus other damage from sources of the same name', () => {
    expect(resolveOracleQuantity(
      { players: [], battlefield: [] } as any,
      p1,
      { kind: 'x' },
      { controllerId: p1 } as any,
      { whereX: { kind: 'where', raw: '3 plus the amount of damage dealt to this creature this turn by other sources named Blazing Effigy' } },
    )).toBe(3);
  });

  it('counts tapped artifacts the chosen player controls, including zero', () => {
    const state = {
      players: [],
      battlefield: [
        { id: 'rock', controller: p2, card: { type_line: 'Artifact' }, tapped: true },
        { id: 'open', controller: p2, card: { type_line: 'Artifact' } },
      ],
    };
    expect(resolveOracleQuantity(
      state as any,
      p1,
      { kind: 'reference_amount', raw: '1 life for each tapped artifact they control' },
      { controllerId: p1, selectorContext: { targetPlayerId: p2 } } as any,
    )).toBe(1);
  });

  it('draws one card per Mountain or red card in the revealed hand', () => {
    expect(resolveOracleQuantity(
      { players: [], battlefield: [] } as any,
      p1,
      { kind: 'reference_amount', raw: 'a card for each Mountain and red card in it' },
      {
        controllerId: p1,
        lastRevealedCards: [
          { name: 'Island', type_line: 'Basic Land — Island' },
          { name: 'Lightning Bolt', type_line: 'Instant', colors: ['R'] },
          { name: 'Mountain', type_line: 'Basic Land — Mountain', colors: ['R'] },
        ],
      } as any,
    )).toBe(2);
  });

  it('reads power from the source after it has left the battlefield', () => {
    expect(resolveOracleQuantity(
      { players: [], battlefield: [] } as any,
      p1,
      { kind: 'source_power' },
      { controllerId: p1, sourceId: 'spider', sourceLastKnownPermanent: { id: 'spider', power: 4 } } as any,
    )).toBe(4);
  });

  it('creates one treasure for each nontoken creature destroyed this way', () => {
    expect(resolveTokenAmount(
      { players: [], battlefield: [] } as any,
      {
        kind: 'create_token',
        amount: { kind: 'x' },
        token: 'Treasure',
        raw: 'For each nontoken creature destroyed this way, you create a tapped Treasure token',
      } as any,
      {
        controllerId: p1,
        lastMovedCards: [
          { id: 'bear', type_line: 'Creature — Bear' },
          { id: 'soldier', type_line: 'Creature — Soldier', isToken: true },
          { id: 'aura', type_line: 'Enchantment — Aura' },
        ],
      } as any,
    )).toBe(1);
  });

  it('creates one role for each chosen creature', () => {
    expect(resolveTokenAmount(
      { players: [], battlefield: [] } as any,
      {
        kind: 'create_token',
        amount: { kind: 'x' },
        token: 'Monster Role',
        raw: 'For each of those creatures, create a Monster Role token attached to it',
      } as any,
      { controllerId: p1, selectorContext: { chosenObjectIds: ['bear', 'giant'] } } as any,
    )).toBe(2);
  });

  it('shrinks creatures that are not the chosen type and leaves changelings', () => {
    const matches = resolveMassBattlefieldSelector(
      {
        battlefield: [
          { id: 'bear', card: { type_line: 'Creature — Bear' } },
          { id: 'giant', card: { type_line: 'Creature — Giant' } },
          { id: 'change', card: { type_line: 'Creature — Shapeshifter' }, keywords: ['changeling'] },
        ],
      } as any,
      "creatures that aren't of the chosen type",
      { selectorContext: { chosenCreatureType: 'Bear' } } as any,
    );
    expect(matches?.map((perm) => perm.id)).toEqual(['giant']);
  });

  it('destroys the only aura attached to a creature when none was chosen', () => {
    const battlefield = [
      { id: 'bear', card: { type_line: 'Creature — Bear' } },
      { id: 'aura', card: { type_line: 'Enchantment — Aura' }, attachedTo: 'bear' },
    ];
    const matches = resolveDestroyTargets(
      battlefield as any,
      { kind: 'destroy', target: { kind: 'raw', text: 'target Aura attached to a creature' }, raw: 'Destroy target Aura attached to a creature' } as any,
      { controllerId: p1 } as any,
    );
    expect(matches.map((perm) => perm.id)).toEqual(['aura']);
  });

  it('gains 1 life for each color of the permanent that just left', () => {
    expect(resolveOracleQuantity(
      { players: [], battlefield: [] } as any,
      p1,
      { kind: 'reference_amount', raw: '1 life for each of its colors' },
      { controllerId: p1, lastMovedCards: [{ mana_cost: '{G}{W}', colors: ['G', 'W'] }] } as any,
    )).toBe(2);
  });

  it('reads life lost this turn, including zero', () => {
    expect(resolveOracleQuantity(
      { players: [{ id: p1 }], battlefield: [] } as any,
      p1,
      { kind: 'reference_amount', raw: "the life you've lost this turn" },
      { controllerId: p1 } as any,
    )).toBe(0);
  });

  it('reveals until two land cards', () => {
    const revealed = resolveRevealUntilReferenceAmountForPlayer(
      {
        players: [{
          id: p1,
          library: [
            { name: 'Lightning Bolt', type_line: 'Instant' },
            { name: 'Forest', type_line: 'Basic Land — Forest' },
            { name: 'Grizzly Bears', type_line: 'Creature — Bear' },
            { name: 'Island', type_line: 'Basic Land — Island' },
          ],
        }],
      } as any,
      p1,
      { kind: 'reference_amount', raw: 'until you reveal two land cards' },
    );
    expect(revealed?.count).toBe(4);
  });

  it("reads the revealed card's mana value", () => {
    const ctx = { controllerId: p1, lastRevealedCards: [{ mana_cost: '{1}{G}', cmc: 2 }] } as any;
    expect(resolveOracleQuantity(
      { players: [], battlefield: [] } as any,
      p1,
      { kind: 'reference_amount', raw: "the revealed card's mana value" },
      ctx,
    )).toBe(2);
    expect(resolveOracleQuantity(
      { players: [], battlefield: [] } as any,
      p1,
      { kind: 'x' },
      ctx,
      { whereX: { kind: 'where', raw: "the revealed card's mana value" } },
    )).toBe(2);
  });

  it("adds that creature's power and toughness", () => {
    expect(resolveOracleQuantity(
      { players: [], battlefield: [{ id: 'bear', controller: p1, power: 2, toughness: 2 }] } as any,
      p1,
      { kind: 'reference_amount', raw: "that creature's power plus its toughness" },
      { controllerId: p1, targetPermanentId: 'bear' } as any,
    )).toBe(4);
  });

  it('draws one card for each different power among creatures you control', () => {
    expect(resolveOracleQuantity(
      {
        players: [],
        battlefield: [
          { id: 'bear', controller: p1, power: 2, card: { type_line: 'Creature — Bear' } },
          { id: 'memnite', controller: p1, power: 1, card: { type_line: 'Artifact Creature — Myr' } },
        ],
      } as any,
      p1,
      { kind: 'reference_amount', raw: 'a card for each different power among creatures you control' },
      { controllerId: p1 } as any,
    )).toBe(2);
  });

  it('draws one card for each creature you control with base power and toughness 2/2', () => {
    expect(resolveOracleQuantity(
      {
        players: [],
        battlefield: [
          { id: 'bear', controller: p1, power: 2, toughness: 2, card: { name: 'Grizzly Bears', type_line: 'Creature — Bear', power: '2', toughness: '2' } },
          { id: 'memnite', controller: p1, power: 1, toughness: 1, card: { name: 'Memnite', type_line: 'Artifact Creature — Myr', power: '1', toughness: '1' } },
        ],
      } as any,
      p1,
      { kind: 'reference_amount', raw: 'a card for each creature you control with base power and toughness 2/2' },
      { controllerId: p1 } as any,
    )).toBe(1);
  });

  it('draws one card for each counter on the source', () => {
    expect(resolveOracleQuantity(
      {
        players: [],
        battlefield: [{ id: 'rex', controller: p1, counters: { flying: 1 }, card: { name: 'Indominus Rex, Alpha', type_line: 'Legendary Creature — Dinosaur Mutant' } }],
      } as any,
      p1,
      { kind: 'reference_amount', raw: 'a card for each counter on it' },
      { controllerId: p1, sourceId: 'rex' } as any,
    )).toBe(1);
  });

  it('gains life equal to the greatest power among creatures put into the graveyard this way', () => {
    expect(resolveOracleQuantity(
      { players: [], battlefield: [] } as any,
      p1,
      { kind: 'reference_amount', raw: 'the greatest power among creature cards put into your graveyard this way' },
      {
        controllerId: p1,
        lastMovedCards: [
          { name: 'Plains', type_line: 'Basic Land — Plains', zone: 'graveyard' },
          { name: 'Grizzly Bears', type_line: 'Creature — Bear', power: '2', zone: 'graveyard' },
          { name: 'Hill Giant', type_line: 'Creature — Giant', power: '4', zone: 'hand' },
        ],
      } as any,
    )).toBe(2);
  });

  it('reveals until X land cards, where X was chosen', () => {
    const revealed = resolveRevealUntilReferenceAmountForPlayer(
      {
        players: [{
          id: p1,
          library: [
            { name: 'Plains', type_line: 'Basic Land — Plains' },
            { name: 'Grizzly Bears', type_line: 'Creature — Bear' },
          ],
        }],
      } as any,
      p1,
      { kind: 'reference_amount', raw: 'until you reveal X land cards' },
      { controllerId: p1, xValue: 1 } as any,
    );
    expect(revealed?.count).toBe(1);
  });

  it('draws nothing when the target opponent discarded no cards this turn', () => {
    expect(resolveOracleQuantity(
      { players: [{ id: p2 }], battlefield: [] } as any,
      p1,
      { kind: 'reference_amount', raw: 'the number of cards target opponent discarded this turn' },
      { controllerId: p1, selectorContext: { targetOpponentId: p2 } } as any,
    )).toBe(0);
  });

  it('gains life equal to the number of counters on the permanent that left', () => {
    expect(resolveOracleQuantity(
      { players: [], battlefield: [] } as any,
      p1,
      { kind: 'reference_amount', raw: 'the number of counters on it' },
      { controllerId: p1, lastMovedCards: [{ name: 'Sweep Walker', counters: { loyalty: 5 } }] } as any,
    )).toBe(5);
  });

  it('counts creatures you control whose toughness is greater than their power', () => {
    expect(resolveOracleQuantity(
      {
        players: [],
        battlefield: [
          { id: 'plagon', controller: p1, power: 0, toughness: 3, card: { type_line: 'Creature — Starfish' } },
          { id: 'bear', controller: p1, power: 2, toughness: 2, card: { type_line: 'Creature — Bear' } },
        ],
      } as any,
      p1,
      { kind: 'reference_amount', raw: 'a card for each creature you control with toughness greater than its power' },
      { controllerId: p1 } as any,
    )).toBe(1);
  });

  it('mills a number of cards equal to your life total', () => {
    expect(resolveOracleQuantity(
      { players: [{ id: p1, life: 40 }], battlefield: [] } as any,
      p1,
      { kind: 'reference_amount', raw: 'cards equal to your life total' },
      { controllerId: p1 } as any,
    )).toBe(40);
  });

  it('discards half a hand, rounded up', () => {
    expect(resolveOracleQuantity(
      { players: [{ id: p2, hand: [{}, {}, {}] }], battlefield: [], zones: { [p2]: { hand: [{}, {}, {}] } } } as any,
      p1,
      { kind: 'reference_amount', raw: 'half_hand_rounded_up' },
      { controllerId: p1, selectorContext: { targetPlayerId: p2 } } as any,
    )).toBe(2);
  });

  it('counts the cards in your hand', () => {
    expect(resolveOracleQuantity(
      { players: [{ id: p1 }], battlefield: [], zones: { [p1]: { hand: [{}, {}, {}] } } } as any,
      p1,
      { kind: 'reference_amount', raw: 'the number of cards in your hand' },
      { controllerId: p1 } as any,
    )).toBe(3);
  });

  it('scryes 0 when no snow mana was spent', () => {
    expect(resolveOracleQuantity(
      { players: [{ id: p1 }], battlefield: [] } as any,
      p1,
      { kind: 'x' },
      { controllerId: p1 } as any,
      { whereX: { kind: 'where', raw: 'the amount of {S} spent to cast this spell' } },
    )).toBe(0);
  });

  it('draws the greatest power among creatures you controlled as you cast this spell', () => {
    expect(resolveOracleQuantity(
      {
        players: [],
        battlefield: [
          { id: 'bear', controller: p1, power: 2, card: { type_line: 'Creature — Bear' } },
          { id: 'memnite', controller: p1, power: 1, card: { type_line: 'Artifact Creature — Construct' } },
        ],
      } as any,
      p1,
      { kind: 'x' },
      { controllerId: p1 } as any,
      { whereX: { kind: 'where', raw: 'the greatest power among creatures you controlled as you cast this spell' } },
    )).toBe(2);
  });

  it('reads its power from the source after it has left the battlefield', () => {
    expect(resolveOracleQuantity(
      { players: [{ id: p1 }], battlefield: [] } as any,
      p1,
      { kind: 'x' },
      {
        controllerId: p1,
        sourceId: 'faerie',
        sourceLastKnownPermanent: { id: 'faerie', power: 2, toughness: 2, card: { power: '2', toughness: '2' } },
      } as any,
      { whereX: { kind: 'where', raw: 'its power' } },
    )).toBe(2);
  });

  it('draws half the target library, rounded up', () => {
    const library = Array.from({ length: 16 }, (_, index) => ({ id: `c${index}` }));
    expect(resolveOracleQuantity(
      { players: [{ id: p2, library }], battlefield: [], zones: { [p2]: { library } } } as any,
      p1,
      { kind: 'reference_amount', raw: 'half the number of cards in their library rounded up' },
      { controllerId: p1, selectorContext: { targetPlayerId: p2 } } as any,
    )).toBe(8);
  });

  it('discards one card for each card drawn this way', () => {
    expect(resolveOracleQuantity(
      { players: [{ id: p1 }], battlefield: [] } as any,
      p1,
      { kind: 'reference_amount', raw: 'a card for each card drawn this way' },
      { controllerId: p1, referenceAmount: 3 } as any,
    )).toBe(3);
  });

  it('loses half their life when the phrase keeps the comma', () => {
    expect(resolveOracleQuantity(
      { players: [{ id: p2, life: 40 }], battlefield: [], life: { [p2]: 40 } } as any,
      p1,
      { kind: 'reference_amount', raw: 'half their life, rounded up' },
      { controllerId: p1, selectorContext: { targetPlayerId: p2 } } as any,
    )).toBe(20);
  });

  it('loses a third of their life, rounded up', () => {
    expect(resolveOracleQuantity(
      { players: [{ id: p2, life: 40 }], battlefield: [], life: { [p2]: 40 } } as any,
      p1,
      { kind: 'reference_amount', raw: 'a third of their life, rounded up' },
      { controllerId: p1, selectorContext: { targetPlayerId: p2 } } as any,
    )).toBe(14);
  });

  it("reads that card's mana value from the card that just moved", () => {
    expect(resolveOracleQuantity(
      { players: [], battlefield: [] } as any,
      p1,
      { kind: 'reference_amount', raw: "that card's mana value" },
      { controllerId: p1, lastMovedCards: [{ mana_cost: '{2}{R}', cmc: 3 }] } as any,
    )).toBe(3);
  });

  it('reads the greatest mana value among creatures you control', () => {
    expect(resolveOracleQuantity(
      {
        players: [],
        battlefield: [
          { id: 'bear', controller: p1, card: { type_line: 'Creature — Bear', cmc: 2 } },
          { id: 'memnite', controller: p1, card: { type_line: 'Artifact Creature — Construct', cmc: 0 } },
          { id: 'giant', controller: p2, card: { type_line: 'Creature — Giant', cmc: 4 } },
        ],
      } as any,
      p1,
      { kind: 'reference_amount', raw: 'the greatest mana value among creatures you control' },
      { controllerId: p1 } as any,
    )).toBe(2);
  });

  it('counts mountains put into a graveyard this way', () => {
    expect(resolveOracleQuantity(
      { players: [], battlefield: [] } as any,
      p1,
      { kind: 'reference_amount', raw: 'the number of mountains put into a graveyard this way' },
      {
        controllerId: p1,
        lastMovedCards: [
          { type_line: 'Basic Land — Mountain' },
          { type_line: 'Creature — Bear' },
        ],
      } as any,
    )).toBe(1);
  });

  it('counts zero colors when mana was spent and none of it was colored', () => {
    expect(resolveOracleQuantity(
      { players: [{ id: p1 }], battlefield: [] } as any,
      p1,
      { kind: 'x' },
      { controllerId: p1, sourceId: 'together', sourceManaSpentTotal: 6 } as any,
      { whereX: { kind: 'where', raw: 'the number of colors of mana spent to cast this spell' } },
    )).toBe(0);
  });
});
