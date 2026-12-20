import { describe, expect, it } from 'vitest';
import type { GameState, PlayerID } from '../../shared/src';
import { parseOracleTextToIR } from '../src/oracleIRParser';
import { applyOracleIRStepsToGameState } from '../src/oracleIRExecutor';

const LIVE = {
  ritual: {
    name: 'Ritual of the Returned',
    oracle: "Exile target creature card from your graveyard. Create a black Zombie creature token. Its power is equal to that card's power and its toughness is equal to that card's toughness.",
  },
  kalitas: {
    name: 'Kalitas, Bloodchief of Ghet',
    oracle: "{B}{B}{B}, {T}: Destroy target creature. If that creature dies this way, create a black Vampire creature token. Its power is equal to that creature's power and its toughness is equal to that creature's toughness.",
  },
  gemini: {
    name: 'Gemini Engine',
    oracle: "Whenever this creature attacks, create a colorless Construct artifact creature token named Twin that's attacking. Its power is equal to this creature's power and its toughness is equal to this creature's toughness. Sacrifice the token at end of combat.",
  },
  everAfter: {
    name: 'Ever After',
    oracle: "Return up to two target creature cards from your graveyard to the battlefield. Each of those creatures is a black Zombie in addition to its other colors and types. Put Ever After on the bottom of its owner's library.",
  },
  agonizing: {
    name: 'Agonizing Memories',
    oracle: "Look at target player's hand and choose two cards from it. Put them on top of that player's library in any order.",
  },
  bamboozle: {
    name: 'Bamboozle',
    oracle: "Target player reveals the top four cards of their library. You choose two of those cards and put them into that player's graveyard. Put the rest on top of their library in any order.",
  },
  ransack: {
    name: 'Ransack',
    oracle: "Look at the top five cards of target player's library. Put any number of them on the bottom of that library in any order and the rest on top of the library in any order.",
  },
  drafna: {
    name: "Drafna's Restoration",
    oracle: "Put any number of target artifact cards from target player's graveyard on top of their library in any order.",
  },
  augermage: {
    name: 'Sadistic Augermage',
    oracle: 'When this creature dies, each player puts a card from their hand on top of their library.',
  },
  tales: {
    name: 'Tales of the Ancestors',
    oracle: 'Each player with fewer cards in hand than the player with the most cards in hand draws cards equal to the difference.\nForetell {1}{U} (During your turn, you may pay {2} and exile this card from your hand face down. Cast it on a later turn for its foretell cost.)',
  },
  clear: {
    name: 'Clear the Land',
    oracle: 'Each player reveals the top five cards of their library, puts all land cards revealed this way onto the battlefield tapped, and exiles the rest.',
  },
  doomsday: {
    name: 'Doomsday Excruciator',
    oracle: 'Flying\nWhen this creature enters, if it was cast, each player exiles all but the bottom six cards of their library face down.\nAt the beginning of your upkeep, draw a card.',
  },
  zack: {
    name: 'Zack Fair',
    oracle: "Zack Fair enters with a +1/+1 counter on it.\n{1}, Sacrifice Zack Fair: Target creature you control gains indestructible until end of turn. Put Zack Fair's counters on that creature and attach an Equipment that was attached to Zack Fair to that creature.",
  },
  infernal: {
    name: 'Infernal Offering',
    oracle: 'Choose an opponent. You and that player each sacrifice a creature. Each player who sacrificed a creature this way draws two cards.\nChoose an opponent. Return a creature card from your graveyard to the battlefield, then that player returns a creature card from their graveyard to the battlefield.',
  },
  mog: {
    name: 'Mog, Moogle Warrior',
    oracle: 'Lifelink\nDance — At the beginning of your end step, each player may discard a card. Each player who discarded a card this way draws a card. If a creature card was discarded this way, you create a 1/2 white Moogle creature token with lifelink. Then if a noncreature card was discarded this way, put a +1/+1 counter on each Moogle you control.',
  },
  city: {
    name: 'City on Fire',
    oracle: "Convoke (Your creatures can help cast this spell. Each creature you tap while casting this spell pays for {1} or one mana of that creature's color.)\nIf a source you control would deal damage to a permanent or player, it deals triple that damage instead.",
  },
  ghosts: {
    name: 'Ghosts of the Innocent',
    oracle: 'If a source would deal damage to a permanent or player, it deals half that damage, rounded down, to that permanent or player instead.',
  },
  doubling: {
    name: 'Doubling Season',
    oracle: 'If an effect would create one or more tokens under your control, it creates twice that many of those tokens instead.\nIf an effect would put one or more counters on a permanent you control, it puts twice that many of those counters on that permanent instead.',
  },
  cutpurse: {
    name: 'Crafty Cutpurse',
    oracle: "Flash\nWhen this creature enters, each token that would be created under an opponent's control this turn is created under your control instead.",
  },
  kaito: {
    name: 'Kaito, Bane of Nightmares',
    oracle: "Ninjutsu {1}{U}{B} ({1}{U}{B}, Return an unblocked attacker you control to hand: Put this card onto the battlefield from your hand tapped and attacking.)\nDuring your turn, as long as Kaito has one or more loyalty counters on him, he's a 3/4 Ninja creature and has hexproof.\n[+1]: You get an emblem with \"Ninjas you control get +1/+1.\"\n[0]: Surveil 2. Then draw a card for each opponent who lost life this turn.\n[−2]: Tap target creature. Put two stun counters on it.",
  },
  nyx: {
    name: 'Armament of Nyx',
    oracle: "Enchant creature\nEnchanted creature has double strike as long as it's an enchantment. Otherwise, prevent all damage that would be dealt by enchanted creature. (A creature with double strike deals both first-strike and regular combat damage.)",
  },
  pyxis: {
    name: 'Pyxis of Pandemonium',
    oracle: '{T}: Each player exiles the top card of their library face down.\n{7}, {T}, Sacrifice this artifact: Each player turns face up all cards they own exiled with this artifact, then puts all permanent cards among them onto the battlefield.',
  },
  grifter: {
    name: "Grifter's Blade",
    oracle: 'Flash\nAs this Equipment enters, choose a creature you control it could be attached to. If you do, it enters attached to that creature.\nEquipped creature gets +1/+1.\nEquip {1}',
  },
};

const CONVERTED_RAWS = [
  "Its power is equal to that card's power and its toughness is equal to that card's toughness",
  "Its power is equal to that creature's power and its toughness is equal to that creature's toughness",
  "Its power is equal to this creature's power and its toughness is equal to this creature's toughness",
  'Each of those creatures is a black Zombie in addition to its other colors and types',
  "Put them on top of that player's library in any order",
  'Put the rest on top of their library in any order',
  'Put any number of them on the bottom of that library in any order and the rest on top of the library in any order',
  "Put any number of target artifact cards from target player's graveyard on top of their library in any order",
  'each player puts a card from their hand on top of their library',
  'Each player with fewer cards in hand than the player with the most cards in hand draws cards equal to the difference',
  'Each player reveals the top five cards of their library, puts all land cards revealed this way onto the battlefield tapped, and exiles the rest',
  'each player exiles all but the bottom six cards of their library face down',
  "Put this permanent's counters on that creature and attach an Equipment that was attached to this permanent to that creature",
  'Each player who sacrificed a creature this way draws two cards',
  'Each player who discarded a card this way draws a card',
  'it deals triple that damage',
  'it deals half that damage, rounded down, to that permanent or player',
  'it puts twice that many of those counters on that permanent',
  "each token that would be created under an opponent's control this turn is created under your control instead",
  "During your turn, as long as this permanent has one or more loyalty counters on him, he's a 3/4 Ninja creature and has hexproof",
  'Otherwise, prevent all damage that would be dealt by enchanted creature',
  'Each player turns face up all cards they own exiled with this artifact',
  'it enters attached to that creature',
];

function flatten(steps: readonly any[]): any[] {
  const out: any[] = [];
  for (const step of steps || []) {
    out.push(step);
    if (Array.isArray(step.steps)) out.push(...flatten(step.steps));
    if (Array.isArray(step.elseSteps)) out.push(...flatten(step.elseSteps));
    if (Array.isArray(step.modes)) {
      for (const mode of step.modes) out.push(...flatten(mode.steps || []));
    }
  }
  return out;
}

function residualDumps(name: string, oracle: string): any[] {
  return flatten(parseOracleTextToIR(oracle, name).abilities.flatMap((ability) => ability.steps || []))
    .filter((step) => {
      if (step.kind === 'unknown') return true;
      if (step.kind !== 'grant_static_ability') return false;
      return /residual/i.test(String(step.target?.text || step.target?.raw || ''));
    });
}

function stepsOf(name: string, oracle: string): any[] {
  return flatten(parseOracleTextToIR(oracle, name).abilities.flatMap((ability) => ability.steps || []));
}

describe('after follow next residual rewrites', () => {
  it('rewrites leftover live dumps off residual grants', () => {
    for (const card of Object.values(LIVE)) {
      const leftover = residualDumps(card.name, card.oracle)
        .map((step) => String(step.raw || '').replace(/[.]+$/g, '').trim());
      for (const raw of CONVERTED_RAWS) {
        expect(leftover, `${card.name}: ${raw}`).not.toContain(raw);
      }
    }
  });

  it('creates a Ritual of the Returned Zombie with the exiled card P/T', () => {
    const steps = stepsOf(LIVE.ritual.name, LIVE.ritual.oracle).filter((step) =>
      step.kind === 'move_zone' || step.kind === 'create_token',
    );
    expect(steps.some((step) => step.kind === 'create_token')).toBe(true);
    const state = {
      players: [{ id: 'p1', graveyard: [{ id: 'g1', name: 'Craw Wurm', type_line: 'Creature — Wurm', power: '6', toughness: '4' }] }],
      battlefield: [],
    } as unknown as GameState;
    const result = applyOracleIRStepsToGameState(state, steps, {
      controllerId: 'p1' as PlayerID,
      sourceName: LIVE.ritual.name,
      targetCardId: 'g1',
      selectorContext: { chosenObjectIds: ['g1'], targetCardId: 'g1' },
    } as any);
    const token = ((result.state.battlefield || []) as any[]).find((perm) => /zombie/i.test(String(perm?.card?.name || perm?.name || perm?.card?.type_line || '')));
    expect(token).toBeTruthy();
    expect(Number(token?.power ?? token?.basePower ?? token?.card?.power)).toBe(6);
    expect(Number(token?.toughness ?? token?.baseToughness ?? token?.card?.toughness)).toBe(4);
  });

  it('creates a Gemini Engine Twin with this creature P/T', () => {
    const steps = stepsOf(LIVE.gemini.name, LIVE.gemini.oracle).filter((step) => step.kind === 'create_token');
    expect(steps).toHaveLength(1);
    const state = {
      players: [{ id: 'p1' }],
      battlefield: [
        { id: 'gem1', controller: 'p1', card: { name: 'Gemini Engine', type_line: 'Artifact Creature — Construct', power: '3', toughness: '3' }, power: 3, toughness: 3, basePower: 3, baseToughness: 3 },
      ],
    } as unknown as GameState;
    const result = applyOracleIRStepsToGameState(state, steps, {
      controllerId: 'p1' as PlayerID,
      sourceId: 'gem1',
      sourceName: LIVE.gemini.name,
    } as any);
    const token = ((result.state.battlefield || []) as any[]).find((perm) => perm.id !== 'gem1');
    expect(token).toBeTruthy();
    expect(Number(token?.power ?? token?.basePower ?? token?.card?.power)).toBe(3);
    expect(Number(token?.toughness ?? token?.baseToughness ?? token?.card?.toughness)).toBe(3);
  });

  it('returns Ever After creatures as black Zombies', () => {
    const steps = stepsOf(LIVE.everAfter.name, LIVE.everAfter.oracle).filter((step) =>
      step.kind === 'move_zone' && step.to === 'battlefield',
    );
    expect(steps).toHaveLength(1);
    expect(steps[0].battlefieldAddTypes).toEqual(['Zombie']);
    const state = {
      players: [{ id: 'p1', graveyard: [{ id: 'g1', name: 'Grizzly Bears', type_line: 'Creature — Bear', power: '2', toughness: '2' }] }],
      battlefield: [],
    } as unknown as GameState;
    const result = applyOracleIRStepsToGameState(state, steps, {
      controllerId: 'p1' as PlayerID,
      sourceName: LIVE.everAfter.name,
      selectorContext: { chosenObjectIds: ['g1'] },
    } as any);
    const bear = ((result.state.battlefield || []) as any[]).find((perm) => /grizzly bears/i.test(String(perm?.card?.name || perm?.name || '')));
    expect(bear).toBeTruthy();
    const typeLine = String(bear?.card?.type_line || bear?.type_line || '');
    const granted = Array.isArray(bear?.grantedTypes) ? bear.grantedTypes.join(' ') : '';
    expect(`${typeLine} ${granted}`).toMatch(/Zombie/i);
  });

  it('puts Agonizing Memories cards on top of the target library', () => {
    const steps = stepsOf(LIVE.agonizing.name, LIVE.agonizing.oracle).filter((step) => step.kind === 'move_zone');
    expect(steps).toHaveLength(1);
    const state = {
      players: [
        { id: 'p1', hand: [], library: [{ id: 'l1', name: 'Forest' }] },
        { id: 'p2', hand: [{ id: 'h1', name: 'Shock' }, { id: 'h2', name: 'Giant Growth' }], library: [{ id: 'l2', name: 'Island' }] },
      ],
      battlefield: [],
    } as unknown as GameState;
    const result = applyOracleIRStepsToGameState(state, steps, {
      controllerId: 'p1' as PlayerID,
      sourceName: LIVE.agonizing.name,
      targetPlayerId: 'p2',
      selectorContext: { targetPlayerId: 'p2', chosenObjectIds: ['h1', 'h2'] },
    } as any);
    const p2 = ((result.state.players || []) as any[]).find((player) => player.id === 'p2');
    expect((p2.hand || []).length).toBe(0);
    expect((p2.library || []).slice(0, 2).map((card: any) => card.id).sort()).toEqual(['h1', 'h2']);
  });

  it('draws Tales of the Ancestors up to the largest hand', () => {
    const steps = stepsOf(LIVE.tales.name, LIVE.tales.oracle).filter((step) => step.kind === 'draw');
    expect(steps).toHaveLength(1);
    const state = {
      players: [
        { id: 'p1', hand: [{ id: 'a1', name: 'A' }, { id: 'a2', name: 'B' }, { id: 'a3', name: 'C' }], library: [{ id: 'd1', name: 'Draw1' }, { id: 'd2', name: 'Draw2' }] },
        { id: 'p2', hand: [{ id: 'b1', name: 'D' }], library: [{ id: 'e1', name: 'E1' }, { id: 'e2', name: 'E2' }, { id: 'e3', name: 'E3' }] },
      ],
      battlefield: [],
    } as unknown as GameState;
    const result = applyOracleIRStepsToGameState(state, steps, {
      controllerId: 'p1' as PlayerID,
      sourceName: LIVE.tales.name,
    } as any);
    const p1 = ((result.state.players || []) as any[]).find((player) => player.id === 'p1');
    const p2 = ((result.state.players || []) as any[]).find((player) => player.id === 'p2');
    expect((p1.hand || []).length).toBe(3);
    expect((p2.hand || []).length).toBe(3);
  });

  it('puts Clear the Land lands onto the battlefield tapped', () => {
    const steps = stepsOf(LIVE.clear.name, LIVE.clear.oracle).filter((step) => step.kind === 'reveal_top');
    expect(steps).toHaveLength(1);
    const state = {
      players: [
        { id: 'p1', library: [{ id: 'p1l', name: 'Forest', type_line: 'Basic Land — Forest' }, { id: 'p1s', name: 'Shock', type_line: 'Instant' }] },
        { id: 'p2', library: [{ id: 'p2l', name: 'Island', type_line: 'Basic Land — Island' }, { id: 'p2c', name: 'Bear', type_line: 'Creature — Bear' }] },
      ],
      battlefield: [],
    } as unknown as GameState;
    const result = applyOracleIRStepsToGameState(state, steps, {
      controllerId: 'p1' as PlayerID,
      sourceName: LIVE.clear.name,
    } as any);
    const names = ((result.state.battlefield || []) as any[]).map((perm) => String(perm?.card?.name || perm?.name || ''));
    expect(names).toEqual(expect.arrayContaining(['Forest', 'Island']));
    const p1 = ((result.state.players || []) as any[]).find((player) => player.id === 'p1');
    expect((p1.exile || []).some((card: any) => card.id === 'p1s')).toBe(true);
  });

  it('exiles all but the bottom six for Doomsday Excruciator', () => {
    const steps = stepsOf(LIVE.doomsday.name, LIVE.doomsday.oracle).filter((step) => step.kind === 'exile');
    expect(steps.length).toBeGreaterThan(0);
    const library = Array.from({ length: 8 }, (_, index) => ({ id: `c${index}`, name: `Card ${index}` }));
    const state = {
      players: [
        { id: 'p1', library: [...library], exile: [] },
        { id: 'p2', library: [...library.map((card) => ({ ...card, id: `o${card.id}` }))], exile: [] },
      ],
      battlefield: [],
    } as unknown as GameState;
    const result = applyOracleIRStepsToGameState(state, steps, {
      controllerId: 'p1' as PlayerID,
      sourceName: LIVE.doomsday.name,
    } as any);
    const p1 = ((result.state.players || []) as any[]).find((player) => player.id === 'p1');
    expect((p1.library || []).length).toBe(6);
    expect((p1.exile || []).length).toBe(2);
  });

  it('moves Zack Fair counters onto the target creature', () => {
    const steps = stepsOf(LIVE.zack.name, LIVE.zack.oracle).filter((step) => step.kind === 'move_counters');
    expect(steps).toHaveLength(1);
    const state = {
      players: [{ id: 'p1' }],
      battlefield: [
        { id: 'bear1', controller: 'p1', card: { name: 'Grizzly Bears', type_line: 'Creature — Bear' }, counters: {} },
      ],
    } as unknown as GameState;
    const result = applyOracleIRStepsToGameState(state, steps, {
      controllerId: 'p1' as PlayerID,
      sourceId: 'zack1',
      sourceName: LIVE.zack.name,
      targetCreatureId: 'bear1',
      selectorContext: { targetCreatureId: 'bear1' },
      sourceLastKnownPermanent: { id: 'zack1', counters: { '+1/+1': 1 } },
    } as any);
    const bear = ((result.state.battlefield || []) as any[]).find((perm) => perm.id === 'bear1');
    expect(Number(bear?.counters?.['+1/+1'] || 0)).toBe(1);
  });
});
