import { describe, expect, it } from 'vitest';
import type { GameState, PlayerID } from '../../shared/src';
import { parseOracleTextToIR } from '../src/oracleIRParser';
import { applyOracleIRStepsToGameState } from '../src/oracleIRExecutor';

const LIVE = {
  ozolith: {
    name: 'The Ozolith',
    oracle: 'Whenever a creature you control leaves the battlefield, if it had counters on it, put those counters on The Ozolith.\nAt the beginning of combat on your turn, if The Ozolith has counters on it, you may move all counters from The Ozolith onto target creature.',
  },
  lizrog: {
    name: 'Galloping Lizrog',
    oracle: 'Trample\nWhen this creature enters, you may remove any number of +1/+1 counters from among creatures you control. If you do, put twice that many +1/+1 counters on this creature.',
  },
  wiitigo: {
    name: 'Shape of the Wiitigo',
    oracle: 'Enchant creature\nWhen this Aura enters, put six +1/+1 counters on enchanted creature.\nAt the beginning of your upkeep, put a +1/+1 counter on enchanted creature if it attacked or blocked since your last upkeep. Otherwise, remove a +1/+1 counter from it.',
  },
  lily: {
    name: 'Lily Bowen, Raging Grandma',
    oracle: 'Vigilance\nLily Bowen enters with two +1/+1 counters on it.\nAt the beginning of your upkeep, double the number of +1/+1 counters on Lily Bowen if its power is 16 or less. Otherwise, remove all but one +1/+1 counter from it, then you gain 1 life for each +1/+1 counter removed this way.',
  },
  parallax: {
    name: 'Parallax Tide',
    oracle: "Fading 5 (This enchantment enters with five fade counters on it. At the beginning of your upkeep, remove a fade counter from it. If you can't, sacrifice it.)\nRemove a fade counter from this enchantment: Exile target land.\nWhen this enchantment leaves the battlefield, each player returns to the battlefield all cards they own exiled with it.",
  },
  pyrrhic: {
    name: 'Pyrrhic Revival',
    oracle: 'Each player returns each creature card from their graveyard to the battlefield with an additional -1/-1 counter on it.',
  },
  storrev: {
    name: 'Storrev, Devkarin Lich',
    oracle: "Trample\nWhenever Storrev deals combat damage to a player or planeswalker, return to your hand target creature or planeswalker card in your graveyard that wasn't put there this combat.",
  },
  trial: {
    name: 'Trial of a Time Lord',
    oracle: '(As this Saga enters and after your draw step, add a lore counter. Sacrifice after IV.)\nI, II, III — Exile target nontoken creature an opponent controls until this Saga leaves the battlefield.\nIV — Starting with you, each player votes for innocent or guilty. If guilty gets more votes, the owner of each card exiled with this Saga puts that card on the bottom of their library.',
  },
  noetic: {
    name: 'Noetic Scales',
    oracle: "At the beginning of each player's upkeep, return to its owner's hand each creature that player controls with power greater than the number of cards in their hand.",
  },
  profaner: {
    name: 'Profaner of the Dead',
    oracle: "Exploit (When this creature enters, you may sacrifice a creature.)\nWhen this creature exploits a creature, return to their owners' hands all creatures your opponents control with toughness less than the exploited creature's toughness.",
  },
  bolas: {
    name: 'Nicol Bolas, Dragon-God',
    oracle: "Nicol Bolas has all loyalty abilities of all other planeswalkers on the battlefield.\n[+1]: You draw a card. Each opponent exiles a card from their hand or a permanent they control.\n[−3]: Destroy target creature or planeswalker.\n[−8]: Each opponent who doesn't control a legendary creature or planeswalker loses the game.",
  },
  yuna: {
    name: 'Yuna, Hope of Spira',
    oracle: 'During your turn, Yuna and enchantment creatures you control have trample, lifelink, and ward {2}.\nAt the beginning of your end step, return up to one target enchantment card from your graveyard to the battlefield with a finality counter on it. (If a permanent with a finality counter on it would be put into a graveyard from the battlefield, exile it instead.)',
  },
};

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

describe('follow next residual rewrites', () => {
  it('rewrites leftover live dumps off residual grants', () => {
    for (const card of Object.values(LIVE)) {
      expect(residualDumps(card.name, card.oracle), card.name).toEqual([]);
    }
  });

  it('moves Ozolith counters from the leaving creature', () => {
    const steps = stepsOf(LIVE.ozolith.name, LIVE.ozolith.oracle).filter((step) => step.kind === 'move_counters');
    expect(steps.length).toBeGreaterThan(0);
    const move = steps.find((step) => /this permanent/i.test(String(step.to?.text || ''))) || steps[0];
    const state = {
      players: [{ id: 'p1' }],
      battlefield: [
        { id: 'ozo1', controller: 'p1', card: { name: 'The Ozolith', type_line: 'Artifact' }, counters: {} },
        { id: 'bear1', controller: 'p1', card: { name: 'Grizzly Bears', type_line: 'Creature — Bear' }, counters: { '+1/+1': 2 } },
      ],
    } as unknown as GameState;
    const result = applyOracleIRStepsToGameState(state, move ? [move] : [], {
      controllerId: 'p1' as PlayerID,
      sourceId: 'ozo1',
      sourceName: LIVE.ozolith.name,
      targetCreatureId: 'bear1',
      selectorContext: { targetCreatureId: 'bear1' },
    } as any);
    const ozolith = ((result.state.battlefield || []) as any[]).find((perm) => perm.id === 'ozo1');
    expect(Number(ozolith?.counters?.['+1/+1'] || 0)).toBe(2);
  });

  it('puts twice that many counters on Galloping Lizrog', () => {
    const steps = stepsOf(LIVE.lizrog.name, LIVE.lizrog.oracle).filter((step) => step.kind === 'add_counter');
    const twice = steps.find((step) => /twice that many/i.test(String(step.amount?.raw || step.raw || '')));
    expect(twice).toBeTruthy();
    const state = {
      players: [{ id: 'p1' }],
      battlefield: [
        { id: 'liz1', controller: 'p1', card: { name: 'Galloping Lizrog', type_line: 'Creature — Frog Lizard' }, counters: {} },
      ],
    } as unknown as GameState;
    const result = applyOracleIRStepsToGameState(state, twice ? [twice] : [], {
      controllerId: 'p1' as PlayerID,
      sourceId: 'liz1',
      sourceName: LIVE.lizrog.name,
      referenceAmount: 3,
    } as any);
    const lizrog = ((result.state.battlefield || []) as any[]).find((perm) => perm.id === 'liz1');
    expect(Number(lizrog?.counters?.['+1/+1'] || 0)).toBe(6);
  });

  it('removes a +1/+1 counter for Shape of the Wiitigo otherwise', () => {
    const steps = flatten(stepsOf(LIVE.wiitigo.name, LIVE.wiitigo.oracle)).filter((step) => step.kind === 'remove_counter');
    expect(steps).toHaveLength(1);
    const state = {
      players: [{ id: 'p1' }],
      battlefield: [
        { id: 'ench1', controller: 'p1', card: { name: 'Grizzly Bears', type_line: 'Creature — Bear' }, counters: { '+1/+1': 3 } },
      ],
    } as unknown as GameState;
    const result = applyOracleIRStepsToGameState(state, steps, {
      controllerId: 'p1' as PlayerID,
      sourceId: 'aura1',
      sourceName: LIVE.wiitigo.name,
      targetCreatureId: 'ench1',
      selectorContext: { targetCreatureId: 'ench1', enchantedCreatureId: 'ench1' },
    } as any);
    const bear = ((result.state.battlefield || []) as any[]).find((perm) => perm.id === 'ench1');
    expect(Number(bear?.counters?.['+1/+1'] || 0)).toBe(2);
  });

  it('leaves one +1/+1 counter on Lily Bowen otherwise', () => {
    const steps = flatten(stepsOf(LIVE.lily.name, LIVE.lily.oracle)).filter((step) => step.kind === 'remove_counter');
    expect(steps).toHaveLength(1);
    const state = {
      players: [{ id: 'p1' }],
      battlefield: [
        { id: 'lily1', controller: 'p1', card: { name: 'Lily Bowen, Raging Grandma', type_line: 'Legendary Creature — Human Citizen' }, counters: { '+1/+1': 5 } },
      ],
    } as unknown as GameState;
    const result = applyOracleIRStepsToGameState(state, steps, {
      controllerId: 'p1' as PlayerID,
      sourceId: 'lily1',
      sourceName: LIVE.lily.name,
    } as any);
    const lily = ((result.state.battlefield || []) as any[]).find((perm) => perm.id === 'lily1');
    expect(Number(lily?.counters?.['+1/+1'] || 0)).toBe(1);
  });

  it('returns Parallax Tide exiled lands to the battlefield', () => {
    const steps = stepsOf(LIVE.parallax.name, LIVE.parallax.oracle).filter((step) =>
      step.kind === 'move_zone' && /all cards exiled with it/i.test(String(step.what?.text || '')),
    );
    expect(steps).toHaveLength(1);
    const state = {
      players: [
        { id: 'p1', exile: [] },
        { id: 'p2', exile: [{ id: 'land2', name: 'Island', type_line: 'Basic Land — Island', owner: 'p2', exiledWithSourceId: 'tide1', exiledWith: 'tide1' }] },
      ],
      battlefield: [
        { id: 'tide1', controller: 'p1', owner: 'p1', card: { name: 'Parallax Tide', type_line: 'Enchantment' } },
      ],
    } as unknown as GameState;
    const result = applyOracleIRStepsToGameState(state, steps, {
      controllerId: 'p1' as PlayerID,
      sourceId: 'tide1',
      sourceName: LIVE.parallax.name,
    } as any);
    expect(((result.state.battlefield || []) as any[]).some((perm) => String(perm?.card?.name || perm?.name) === 'Island')).toBe(true);
  });

  it('returns Pyrrhic Revival creatures with a -1/-1 counter', () => {
    const steps = stepsOf(LIVE.pyrrhic.name, LIVE.pyrrhic.oracle).filter((step) => step.kind === 'move_zone');
    expect(steps).toHaveLength(1);
    const state = {
      players: [
        { id: 'p1', graveyard: [{ id: 'g1', name: 'Grizzly Bears', type_line: 'Creature — Bear' }] },
        { id: 'p2', graveyard: [{ id: 'g2', name: 'Runeclaw Bear', type_line: 'Creature — Bear' }] },
      ],
      battlefield: [],
    } as unknown as GameState;
    const result = applyOracleIRStepsToGameState(state, steps, {
      controllerId: 'p1' as PlayerID,
      sourceName: LIVE.pyrrhic.name,
    } as any);
    const names = ((result.state.battlefield || []) as any[]).map((perm) => String(perm?.card?.name || perm?.name));
    expect(names).toEqual(expect.arrayContaining(['Grizzly Bears', 'Runeclaw Bear']));
    for (const perm of (result.state.battlefield || []) as any[]) {
      expect(Number(perm?.counters?.['-1/-1'] || 0)).toBe(1);
    }
  });

  it('returns Storrev graveyard creature to hand', () => {
    const steps = stepsOf(LIVE.storrev.name, LIVE.storrev.oracle).filter((step) => step.kind === 'move_zone');
    expect(steps).toHaveLength(1);
    const state = {
      players: [{ id: 'p1', hand: [], graveyard: [{ id: 'gy1', name: 'Grizzly Bears', type_line: 'Creature — Bear' }] }],
      battlefield: [],
    } as unknown as GameState;
    const result = applyOracleIRStepsToGameState(state, steps, {
      controllerId: 'p1' as PlayerID,
      sourceName: LIVE.storrev.name,
      selectorContext: { chosenObjectIds: ['gy1'] },
      chosenObjectIds: ['gy1'],
    } as any);
    expect((((result.state.players || [])[0] as any).hand || []).some((card: any) => card.id === 'gy1' || card.name === 'Grizzly Bears')).toBe(true);
  });

  it('puts Trial of a Time Lord exiled cards on library bottom', () => {
    const steps = stepsOf(LIVE.trial.name, LIVE.trial.oracle).filter((step) =>
      step.kind === 'move_zone' && step.to === 'library',
    );
    expect(steps.length).toBeGreaterThan(0);
    const state = {
      players: [
        { id: 'p1', library: [{ id: 'lib1', name: 'Forest' }], exile: [] },
        { id: 'p2', library: [{ id: 'lib2', name: 'Island' }], exile: [{ id: 'ex1', name: 'Grizzly Bears', type_line: 'Creature — Bear', exiledWithSourceId: 'saga1', exiledWith: 'saga1' }] },
      ],
      battlefield: [
        { id: 'saga1', controller: 'p1', card: { name: 'Trial of a Time Lord', type_line: 'Enchantment — Saga' } },
      ],
    } as unknown as GameState;
    const result = applyOracleIRStepsToGameState(state, steps, {
      controllerId: 'p1' as PlayerID,
      sourceId: 'saga1',
      sourceName: LIVE.trial.name,
    } as any);
    const p2Lib = (((result.state.players || [])[1] as any).library || []) as any[];
    expect(p2Lib[p2Lib.length - 1]?.id || p2Lib[p2Lib.length - 1]?.name).toBeTruthy();
    expect(p2Lib.some((card) => card.id === 'ex1' || card.name === 'Grizzly Bears')).toBe(true);
    expect(((((result.state.players || [])[1] as any).exile || []) as any[]).length).toBe(0);
  });

  it('bounces Noetic Scales creatures bigger than hand size', () => {
    const steps = stepsOf(LIVE.noetic.name, LIVE.noetic.oracle).filter((step) => step.kind === 'move_zone');
    expect(steps).toHaveLength(1);
    const state = {
      players: [
        { id: 'p1', hand: [{ id: 'h1', name: 'Forest' }, { id: 'h2', name: 'Plains' }] },
        { id: 'p2', hand: [] },
      ],
      battlefield: [
        { id: 'small', controller: 'p1', owner: 'p1', card: { name: 'Elite Vanguard', type_line: 'Creature — Human Soldier', power: '2' }, power: 2, basePower: 2 },
        { id: 'big', controller: 'p2', owner: 'p2', card: { name: 'Craw Wurm', type_line: 'Creature — Wurm', power: '6' }, power: 6, basePower: 6 },
      ],
    } as unknown as GameState;
    const result = applyOracleIRStepsToGameState(state, steps, {
      controllerId: 'p1' as PlayerID,
      sourceName: LIVE.noetic.name,
    } as any);
    const ids = ((result.state.battlefield || []) as any[]).map((perm) => perm.id);
    expect(ids).toContain('small');
    expect(ids).not.toContain('big');
  });

  it('bounces Profaner creatures smaller than exploited toughness', () => {
    const steps = stepsOf(LIVE.profaner.name, LIVE.profaner.oracle).filter((step) => step.kind === 'move_zone');
    expect(steps).toHaveLength(1);
    const state = {
      players: [{ id: 'p1', hand: [] }, { id: 'p2', hand: [] }],
      battlefield: [
        { id: 'mine', controller: 'p1', owner: 'p1', card: { name: 'Elite Vanguard', type_line: 'Creature — Human Soldier', toughness: '1' }, toughness: 1, baseToughness: 1 },
        { id: 'small', controller: 'p2', owner: 'p2', card: { name: 'Elite Vanguard', type_line: 'Creature — Human Soldier', toughness: '1' }, toughness: 1, baseToughness: 1 },
        { id: 'big', controller: 'p2', owner: 'p2', card: { name: 'Craw Wurm', type_line: 'Creature — Wurm', toughness: '6' }, toughness: 6, baseToughness: 6 },
      ],
    } as unknown as GameState;
    const result = applyOracleIRStepsToGameState(state, steps, {
      controllerId: 'p1' as PlayerID,
      sourceName: LIVE.profaner.name,
      lastSacrificedPermanents: [{ id: 'sac1', toughness: 3, baseToughness: 3, card: { toughness: '3' } }],
    } as any);
    const ids = ((result.state.battlefield || []) as any[]).map((perm) => perm.id);
    expect(ids).toContain('mine');
    expect(ids).toContain('big');
    expect(ids).not.toContain('small');
  });

  it('makes Bolas opponents without a legendary lose the game', () => {
    const steps = stepsOf(LIVE.bolas.name, LIVE.bolas.oracle).filter((step) => step.kind === 'lose_game');
    expect(steps).toHaveLength(1);
    const state = {
      players: [{ id: 'p1' }, { id: 'p2' }, { id: 'p3' }],
      battlefield: [
        { id: 'leg1', controller: 'p2', card: { name: 'Isamaru, Hound of Konda', type_line: 'Legendary Creature — Dog' } },
      ],
    } as unknown as GameState;
    const result = applyOracleIRStepsToGameState(state, steps, {
      controllerId: 'p1' as PlayerID,
      sourceName: LIVE.bolas.name,
    } as any);
    expect(((result.state.players || []) as any[]).find((player) => player.id === 'p2')?.hasLost).not.toBe(true);
    expect(((result.state.players || []) as any[]).find((player) => player.id === 'p3')?.hasLost).toBe(true);
  });
});
