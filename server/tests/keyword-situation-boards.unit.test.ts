/**
 * One shared board per keyword situation. Each row names a keyword and the
 * outcome that situation must produce. A miss is that keyword, not "something changed".
 *
 * Attack triggers (exalted, mentor, training, boast, myriad) and the block
 * restrictions that run only while blockers are declared (fear, intimidate,
 * skulk, menace) are in keyword-combat-declaration.integration.test.ts.
 */
import { describe, expect, it } from 'vitest';
import { applyOracleIRStepsToGameState } from '../../rules-engine/src/oracleIRExecutor.js';
import { parseOracleTextToIR } from '../../rules-engine/src/oracleIRParser.js';
import { canTargetPermanent } from '../../rules-engine/src/permanentTargeting.js';
import { canBlockAttacker, canPermanentAttack } from '../src/socket/combat-handlers/combatLegalityGates.js';
import { getCombatDamageSourceCharacteristics } from '../src/state/modules/combat-damage-processing.js';
import { parseCreatureKeywords } from '../src/state/modules/combat-mechanics.js';
import { getPermanentWardCost } from '../src/state/modules/faceDownWardKeyword.js';
import {
  permanentHasKeyword,
  permanentHasSummoningSickness,
} from '../src/socket/game-actions-handlers/gameActionsPermanentKeywordGrants.js';

function withCard(id: string, controller: string, oracle: string, extra: Record<string, unknown> = {}) {
  const { colors, type_line, power, toughness, ...rest } = extra as any;
  return {
    id,
    controller,
    owner: controller,
    tapped: false,
    summoningSickness: false,
    basePower: Number(power ?? 2),
    baseToughness: Number(toughness ?? 2),
    ...rest,
    card: {
      id: `${id}_card`,
      name: id,
      type_line: type_line || 'Creature — Bear',
      oracle_text: oracle,
      power: String(power ?? 2),
      toughness: String(toughness ?? 2),
      ...(colors ? { colors } : {}),
    },
  };
}

function combatBoard(attackerOracle: string, blockerOracle: string, extras: any[] = []) {
  const attacker = withCard('attacker', 'p1', attackerOracle);
  const blocker = withCard('blocker', 'p2', blockerOracle);
  const battlefield = [attacker, blocker, ...extras];
  return { attacker, blocker, battlefield, state: { battlefield } };
}

describe('combat evasion board', () => {
  const rows: Array<{ keyword: string; attacker: string; blocker: string; legal: boolean; extras?: any[] }> = [
    { keyword: 'flying', attacker: 'Flying', blocker: '', legal: false },
    { keyword: 'flying', attacker: 'Flying', blocker: 'Flying', legal: true },
    { keyword: 'reach', attacker: 'Flying', blocker: 'Reach', legal: true },
    { keyword: 'shadow', attacker: 'Shadow', blocker: '', legal: false },
    { keyword: 'shadow', attacker: 'Shadow', blocker: 'Shadow', legal: true },
    { keyword: 'horsemanship', attacker: 'Horsemanship', blocker: '', legal: false },
    { keyword: 'horsemanship', attacker: 'Horsemanship', blocker: 'Horsemanship', legal: true },
  ];

  it.each(rows)('$keyword: blocker legal=$legal', ({ attacker, blocker, legal, extras }) => {
    const board = combatBoard(attacker, blocker, extras);
    const result = canBlockAttacker(board.blocker, board.attacker, board.battlefield, 'p2', board.state);
    expect(result.canBlock, result.reason).toBe(legal);
  });

  it('protection: a green creature cannot block protection from green', () => {
    const attacker = withCard('attacker', 'p1', 'Protection from green');
    const blocker = withCard('blocker', 'p2', '', { colors: ['G'] });
    const battlefield = [attacker, blocker];
    const blocked = canBlockAttacker(blocker, attacker, battlefield, 'p2', { battlefield });
    expect(blocked.canBlock, blocked.reason).toBe(false);
    const red = withCard('red', 'p2', '', { colors: ['R'] });
    const allowed = canBlockAttacker(red, attacker, [attacker, red], 'p2', { battlefield: [attacker, red] });
    expect(allowed.canBlock, allowed.reason).toBe(true);
  });

  it('islandwalk: the defending player\'s Island makes the attacker unblockable', () => {
    const attacker = withCard('attacker', 'p1', 'Islandwalk');
    const blocker = withCard('blocker', 'p2', '');
    const island = withCard('island', 'p2', '', { type_line: 'Basic Land — Island' });
    const withIsland = [attacker, blocker, island];
    expect(canBlockAttacker(blocker, attacker, withIsland, 'p2', { battlefield: withIsland }).canBlock).toBe(false);
    const open = [attacker, blocker];
    expect(canBlockAttacker(blocker, attacker, open, 'p2', { battlefield: open }).canBlock).toBe(true);
  });
});

describe('combat permission board', () => {
  it('defender cannot attack', () => {
    const wall = withCard('wall', 'p1', 'Defender');
    const result = canPermanentAttack(wall, [wall], 'p1', { battlefield: [wall] });
    expect(result.canAttack, result.reason).toBe(false);
    const bear = withCard('bear', 'p1', '');
    expect(canPermanentAttack(bear, [bear], 'p1', { battlefield: [bear] }).canAttack).toBe(true);
  });

  it('haste lets a summoning-sick creature attack', () => {
    const sick = withCard('sick', 'p1', '', { summoningSickness: true });
    const hasty = withCard('hasty', 'p1', 'Haste', { summoningSickness: true });
    expect(permanentHasSummoningSickness(sick, [sick], 'p1')).toBe(true);
    expect(permanentHasSummoningSickness(hasty, [hasty, sick], 'p1')).toBe(false);
  });

  it('vigilance is the keyword that lets a tapped creature attack', () => {
    const tapped = withCard('tapped', 'p1', '', { tapped: true });
    const vigilant = withCard('vigilant', 'p1', 'Vigilance', { tapped: true });
    expect(permanentHasKeyword(tapped, [tapped], 'p1', 'vigilance')).toBe(false);
    expect(permanentHasKeyword(vigilant, [vigilant], 'p1', 'vigilance')).toBe(true);
  });
});

describe('combat damage keyword board', () => {
  const assignment: Array<{ keyword: string; oracle: string; flag: keyof ReturnType<typeof parseCreatureKeywords> }> = [
    { keyword: 'deathtouch', oracle: 'Deathtouch', flag: 'deathtouch' },
    { keyword: 'lifelink', oracle: 'Lifelink', flag: 'lifelink' },
    { keyword: 'trample', oracle: 'Trample', flag: 'trample' },
    { keyword: 'first strike', oracle: 'First strike', flag: 'firstStrike' },
    { keyword: 'double strike', oracle: 'Double strike', flag: 'doubleStrike' },
  ];

  it.each(assignment)('$keyword is read when combat damage is assigned', ({ oracle, flag }) => {
    const perm = withCard('src', 'p1', oracle);
    const parsed = parseCreatureKeywords(perm.card, perm, { battlefield: [perm] });
    expect(parsed[flag]).toBe(true);
    const plain = withCard('plain', 'p1', '');
    expect(parseCreatureKeywords(plain.card, plain, { battlefield: [plain] })[flag]).toBe(false);
  });

  const replacement: Array<{ keyword: string; oracle: string; flag: 'hasInfect' | 'hasWither' | 'hasLifelink' | 'hasDeathtouch' }> = [
    { keyword: 'infect', oracle: 'Infect', flag: 'hasInfect' },
    { keyword: 'wither', oracle: 'Wither', flag: 'hasWither' },
  ];

  it.each(replacement)('$keyword changes how damage is dealt', ({ oracle, flag }) => {
    const perm = withCard('src', 'p1', oracle);
    const traits = getCombatDamageSourceCharacteristics(perm, { battlefield: [perm] });
    expect(traits[flag]).toBe(true);
  });

  it('toxic 2 adds that many poison counters on combat damage', () => {
    const perm = withCard('src', 'p1', 'Toxic 2');
    const traits = getCombatDamageSourceCharacteristics(perm, { battlefield: [perm] });
    expect(traits.hasToxic).toBe(true);
    expect(traits.toxicValue).toBe(2);
  });
});

describe('targeting board', () => {
  function target(oracle: string) {
    return withCard('host', 'p2', oracle);
  }

  it('hexproof stops an opponent and allows the controller', () => {
    const host = target('Hexproof');
    const state = { battlefield: [host] } as any;
    const opponent = canTargetPermanent(host, { controllerId: 'p1', objectType: 'spell', colors: ['R'] }, state);
    const own = canTargetPermanent(host, { controllerId: 'p2', objectType: 'spell', colors: ['G'] }, state);
    expect(opponent.canTarget, opponent.reason).toBe(false);
    expect(own.canTarget, own.reason).toBe(true);
  });

  it('shroud stops every player', () => {
    const host = target('Shroud');
    const state = { battlefield: [host] } as any;
    const opponent = canTargetPermanent(host, { controllerId: 'p1', objectType: 'spell' }, state);
    const own = canTargetPermanent(host, { controllerId: 'p2', objectType: 'spell' }, state);
    expect(opponent.canTarget, opponent.reason).toBe(false);
    expect(own.canTarget, own.reason).toBe(false);
  });

  it('protection from red stops a red spell', () => {
    const host = target('Protection from red');
    const state = { battlefield: [host] } as any;
    const red = canTargetPermanent(host, { controllerId: 'p1', objectType: 'spell', colors: ['R'] }, state);
    const blue = canTargetPermanent(host, { controllerId: 'p1', objectType: 'spell', colors: ['U'] }, state);
    expect(red.canTarget, red.reason).toBe(false);
    expect(blue.canTarget, blue.reason).toBe(true);
  });

  it('ward {2} is the cost an opponent must pay', () => {
    const host = target('Ward {2}');
    expect(getPermanentWardCost(host)).toBe('{2}');
    expect(getPermanentWardCost(withCard('plain', 'p2', ''))).toBeNull();
  });
});

function libraryCards() {
  return [
    { id: 'top', name: 'Forest', type_line: 'Basic Land — Forest', manaValue: 0 },
    { id: 'mid', name: 'Grizzly Bears', type_line: 'Creature — Bear', manaValue: 2 },
    { id: 'bot', name: 'Lightning Bolt', type_line: 'Instant', manaValue: 1 },
  ];
}

function actionState(extra: Record<string, unknown> = {}) {
  return {
    id: 'kw',
    players: [{
      id: 'p1',
      name: 'P1',
      seat: 0,
      life: 40,
      library: libraryCards(),
      hand: [],
      graveyard: [],
      exile: [],
    }],
    battlefield: [],
    stack: [],
    turnPlayer: 'p1',
    priority: 'p1',
    ...extra,
  } as any;
}

function runOracle(text: string, state: any, ctx: Record<string, unknown> = {}) {
  const ir = parseOracleTextToIR(text, 'Keyword Probe');
  const steps = ir.abilities.flatMap((ability) => ability.steps || []);
  return {
    steps,
    result: applyOracleIRStepsToGameState(state, steps, { controllerId: 'p1', sourceId: 'src', ...ctx }),
  };
}

describe('keyword action board', () => {
  it('mill moves that many cards from library to graveyard', () => {
    const { result } = runOracle('Mill two cards.', actionState());
    const player = result.state.players.find((entry: any) => entry.id === 'p1');
    expect(player.library).toHaveLength(1);
    expect(player.graveyard).toHaveLength(2);
    expect(result.automationGaps || []).toEqual([]);
  });

  it('scry asks the player instead of guessing an order', () => {
    const { result } = runOracle('Scry 1.', actionState());
    const gap = (result.automationGaps || [])[0];
    expect(gap?.reasonCode).toBe('player_choice_required');
    expect(gap?.classification).toBe('player_choice');
  });

  it('surveil asks the player instead of guessing an order', () => {
    const { result } = runOracle('Surveil 1.', actionState());
    const gap = (result.automationGaps || [])[0];
    expect(gap?.reasonCode).toBe('player_choice_required');
    expect(gap?.classification).toBe('player_choice');
  });

  it('incubate creates one Incubator and drops the reminder token', () => {
    const text = 'Incubate 1. (Create an Incubator token with a +1/+1 counter on it and "{2}: Transform this token." It transforms into a 0/0 Phyrexian artifact creature.)';
    const { result } = runOracle(text, actionState());
    const tokens = (result.state.battlefield || []).filter((perm: any) => /incubator/i.test(String(perm?.card?.name || perm?.name || '')));
    expect(tokens).toHaveLength(1);
    expect(Number(tokens[0]?.counters?.['+1/+1'] || 0)).toBe(1);
    expect(result.automationGaps || []).toEqual([]);
  });

  it('explore on this creature puts a land from the top into the hand', () => {
    const explorer = withCard('src', 'p1', 'When this creature enters, it explores.');
    const { result } = runOracle(explorer.card.oracle_text, actionState({ battlefield: [explorer] }), { sourceId: 'src' });
    const player = result.state.players.find((entry: any) => entry.id === 'p1');
    expect(player.hand.map((card: any) => card.id)).toContain('top');
    expect(player.library.map((card: any) => card.id)).not.toContain('top');
    expect(result.automationGaps || []).toEqual([]);
  });
});
