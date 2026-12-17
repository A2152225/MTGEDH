import { describe, expect, it } from 'vitest';
import {
  detectAttackTriggers,
  getAttackTriggersForCreatures,
} from '../src/state/modules/triggers/combat.js';

// IR owns printed attack lines, so the emitter queues them as parsed_attacks; the legacy detector type name is also accepted.
function isAttackTrigger(trigger: any, legacyType: string): boolean {
  return trigger.triggerType === legacyType || trigger.triggerType === 'parsed_attacks';
}

function makeCtx(battlefield: any[], extraState: Record<string, unknown> = {}) {
  const state = {
    seq: 1,
    stack: [],
    battlefield,
    players: [{ id: 'p1' }, { id: 'p2' }],
    commandZone: {},
    ...extraState,
  };
  return {
    state,
    gameId: 'attack_emitter_parity',
    bumpSeq() {
      state.seq = Number(state.seq || 0) + 1;
    },
    isReplaying: false,
  } as any;
}

function perm(id: string, controller: string, card: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  return {
    id,
    controller,
    owner: controller,
    tapped: false,
    counters: {},
    card: { id: `${id}_card`, ...card },
    ...extra,
  };
}

function collect(
  battlefield: any[],
  attackers: any[],
  attackingPlayer = 'p1',
  defendingPlayer = 'p2',
) {
  return getAttackTriggersForCreatures(
    makeCtx(battlefield),
    attackers,
    attackingPlayer,
    defendingPlayer,
  );
}

describe('attack emitter — detector watchers fire for generic attack templates', () => {
  it('detects a typed subtype attack watcher', () => {
    const triggers = detectAttackTriggers({
      name: 'Sample Hellkite',
      type_line: 'Creature — Dragon',
      oracle_text: 'Whenever a Dragon you control attacks, create a 6/6 red Dragon creature token with flying.',
    }, { id: 'hellkite_1', controller: 'p1' });
    const found = triggers.find((trigger) => isAttackTrigger(trigger, 'typed_subtype_attacks'));
    expect(found).toBeDefined();
    expect(String(found?.requiredTypePhrase || '')).toMatch(/dragon/i);
  });

  it('queues a typed Dragon watcher when a Dragon you control attacks', () => {
    const watcher = perm('hellkite_1', 'p1', {
      name: 'Sample Hellkite',
      type_line: 'Creature — Dragon',
      oracle_text: 'Whenever a Dragon you control attacks, create a 6/6 red Dragon creature token with flying.',
    });
    const dragon = perm('dragon_1', 'p1', {
      name: 'Sample Dragon',
      type_line: 'Creature — Dragon',
      oracle_text: 'Flying',
      power: '4',
      toughness: '4',
    }, { attacking: 'p2' });
    const triggers = collect([watcher, dragon], [dragon]);
    expect(triggers.some((trigger) => (
      trigger.permanentId === watcher.id
      && isAttackTrigger(trigger, 'typed_subtype_attacks')
      && /dragon creature token/i.test(String(trigger.effect || trigger.description || ''))
    ))).toBe(true);
  });

  it('does not queue a typed Dragon watcher when a Bear attacks', () => {
    const watcher = perm('hellkite_1', 'p1', {
      name: 'Sample Hellkite',
      type_line: 'Creature — Dragon',
      oracle_text: 'Whenever a Dragon you control attacks, create a 6/6 red Dragon creature token with flying.',
    });
    const bear = perm('bear_1', 'p1', {
      name: 'Sample Bear',
      type_line: 'Creature — Bear',
      oracle_text: '',
      power: '2',
      toughness: '2',
    }, { attacking: 'p2' });
    const triggers = collect([watcher, bear], [bear]);
    expect(triggers.some((trigger) => trigger.permanentId === watcher.id)).toBe(false);
  });

  it('queues another-creature watchers for other attackers, not the source', () => {
    const watcher = perm('chieftain_1', 'p1', {
      name: 'Sample Chieftain',
      type_line: 'Creature — Minotaur',
      oracle_text: 'Whenever another creature you control attacks, it gains trample and indestructible until end of turn.',
      power: '8',
      toughness: '8',
    }, { attacking: 'p2' });
    const bear = perm('bear_1', 'p1', {
      name: 'Sample Bear',
      type_line: 'Creature — Bear',
      oracle_text: '',
      power: '2',
      toughness: '2',
    }, { attacking: 'p2' });
    const triggers = collect([watcher, bear], [watcher, bear]);
    const queued = triggers.filter((trigger) => (
      trigger.permanentId === watcher.id && isAttackTrigger(trigger, 'another_creature_attacks')
    ));
    expect(queued).toHaveLength(1);
    expect((queued[0] as any).value?.attackingCreatureId).toBe(bear.id);
  });

  it('queues any-creature attack watchers when an opponent attacks', () => {
    const watcher = perm('cause_1', 'p1', {
      name: 'Sample Cause',
      type_line: 'Enchantment',
      oracle_text: 'Whenever a creature attacks, you gain 1 life.',
    });
    const bear = perm('bear_1', 'p2', {
      name: 'Sample Bear',
      type_line: 'Creature — Bear',
      oracle_text: '',
      power: '2',
      toughness: '2',
    }, { attacking: 'p1' });
    const triggers = collect([watcher, bear], [bear], 'p2', 'p1');
    expect(triggers.some((trigger) => (
      trigger.permanentId === watcher.id
      && isAttackTrigger(trigger, 'any_creature_attacks')
    ))).toBe(true);
  });

  it('queues opponent-creature watchers only when an opponent attacks', () => {
    const watcher = perm('sentry_1', 'p1', {
      name: 'Sample Sentry',
      type_line: 'Creature — Human Soldier',
      oracle_text: 'Whenever a creature an opponent controls attacks, tap that creature.',
    });
    const enemy = perm('bear_1', 'p2', {
      name: 'Sample Bear',
      type_line: 'Creature — Bear',
      oracle_text: '',
      power: '2',
      toughness: '2',
    }, { attacking: 'p1' });
    const friend = perm('bear_2', 'p1', {
      name: 'Sample Ally',
      type_line: 'Creature — Bear',
      oracle_text: '',
      power: '2',
      toughness: '2',
    }, { attacking: 'p2' });

    const whenOpponentAttacks = collect([watcher, enemy], [enemy], 'p2', 'p1');
    expect(whenOpponentAttacks.some((trigger) => isAttackTrigger(trigger, 'opponent_creature_attacks'))).toBe(true);

    const whenYouAttack = collect([watcher, friend], [friend], 'p1', 'p2');
    expect(whenYouAttack.some((trigger) => isAttackTrigger(trigger, 'opponent_creature_attacks'))).toBe(false);
  });

  it('queues creature-attacks-alone only when exactly one creature attacks', () => {
    const watcher = perm('banner_1', 'p1', {
      name: 'Sample Banner',
      type_line: 'Enchantment',
      oracle_text: 'Whenever a creature you control attacks alone, it gets +1/+1 until end of turn.',
    });
    const bear = perm('bear_1', 'p1', {
      name: 'Sample Bear',
      type_line: 'Creature — Bear',
      oracle_text: '',
      power: '2',
      toughness: '2',
    }, { attacking: 'p2' });
    const extra = perm('bear_2', 'p1', {
      name: 'Sample Ally',
      type_line: 'Creature — Bear',
      oracle_text: '',
      power: '2',
      toughness: '2',
    }, { attacking: 'p2' });

    // Attacks-alone is IR-owned (parsed_attacks); the legacy duplicate is retired, so exactly one fires.
    const fromWatcher = (list: any[]) => list.filter((trigger: any) => trigger.permanentId === 'banner_1');
    expect(fromWatcher(collect([watcher, bear], [bear]))).toHaveLength(1);
    expect(fromWatcher(collect([watcher, bear, extra], [bear, extra]))).toHaveLength(0);
  });

  it('queues +1/+1-counter attack watchers only for creatures with those counters', () => {
    const watcher = perm('inkcaster_1', 'p1', {
      name: 'Sample Inkcaster',
      type_line: 'Creature — Horror',
      oracle_text: 'Whenever a creature you control with a +1/+1 counter on it attacks, each opponent loses 1 life and you gain 1 life.',
    });
    const pumped = perm('bear_1', 'p1', {
      name: 'Sample Bear',
      type_line: 'Creature — Bear',
      oracle_text: '',
      power: '2',
      toughness: '2',
    }, { attacking: 'p2', counters: { '+1/+1': 1 } });
    const plain = perm('bear_2', 'p1', {
      name: 'Sample Ally',
      type_line: 'Creature — Bear',
      oracle_text: '',
      power: '2',
      toughness: '2',
    }, { attacking: 'p2' });

    const withCounter = collect([watcher, pumped], [pumped]);
    expect(withCounter.some((trigger) => isAttackTrigger(trigger, 'counter_creature_attacks'))).toBe(true);

    const withoutCounter = collect([watcher, plain], [plain]);
    expect(withoutCounter.some((trigger) => isAttackTrigger(trigger, 'counter_creature_attacks'))).toBe(false);
  });

  it('queues modified-creature attack watchers for equipped attackers', () => {
    const watcher = perm('captain_1', 'p1', {
      name: 'Sample Captain',
      type_line: 'Creature — Human Knight',
      oracle_text: 'Whenever a modified creature you control attacks, double the number of each kind of counter on it.',
    });
    const attacker = perm('bear_1', 'p1', {
      name: 'Sample Bear',
      type_line: 'Creature — Bear',
      oracle_text: '',
      power: '2',
      toughness: '2',
    }, { attacking: 'p2' });
    const sword = perm('sword_1', 'p1', {
      name: 'Sample Sword',
      type_line: 'Artifact — Equipment',
      oracle_text: 'Equipped creature gets +2/+2.',
    }, { attachedTo: 'bear_1' });

    const triggers = collect([watcher, attacker, sword], [attacker]);
    expect(triggers.some((trigger) => isAttackTrigger(trigger, 'modified_creature_attacks'))).toBe(true);
  });

  it('queues low-power attack watchers only when power is at or below the printed threshold', () => {
    const watcher = perm('marshal_1', 'p1', {
      name: 'Sample Marshal',
      type_line: 'Creature — Human Soldier',
      oracle_text: 'Whenever a creature you control with power 2 or less attacks, you gain 1 life.',
    });
    const small = perm('bear_1', 'p1', {
      name: 'Sample Bear',
      type_line: 'Creature — Bear',
      oracle_text: '',
      power: '2',
      toughness: '2',
    }, { attacking: 'p2', basePower: 2, baseToughness: 2 });
    const large = perm('ogre_1', 'p1', {
      name: 'Sample Ogre',
      type_line: 'Creature — Ogre',
      oracle_text: '',
      power: '5',
      toughness: '5',
    }, { attacking: 'p2', basePower: 5, baseToughness: 5 });

    expect(collect([watcher, small], [small]).some((trigger) => isAttackTrigger(trigger, 'low_power_creature_attacks'))).toBe(true);
    expect(collect([watcher, large], [large]).some((trigger) => isAttackTrigger(trigger, 'low_power_creature_attacks'))).toBe(false);
  });

  it('queues curse attack watchers when the enchanted player is attacked', () => {
    const curse = perm('curse_1', 'p1', {
      name: 'Sample Curse',
      type_line: 'Enchantment — Aura Curse',
      oracle_text: 'Enchant player\nWhenever a player attacks enchanted player with one or more creatures, that attacking player may tap or untap target permanent.',
    }, { attachedTo: 'p2' });
    const bear = perm('bear_1', 'p1', {
      name: 'Sample Bear',
      type_line: 'Creature — Bear',
      oracle_text: '',
      power: '2',
      toughness: '2',
    }, { attacking: 'p2' });
    const triggers = collect([curse, bear], [bear]);
    expect(triggers.some((trigger) => isAttackTrigger(trigger, 'curse_attack'))).toBe(true);
  });

  it('queues two-or-more opponent-creature attack watchers once', () => {
    const watcher = perm('warden_1', 'p1', {
      name: 'Sample Warden',
      type_line: 'Creature — Human Soldier',
      oracle_text: 'Whenever two or more creatures your opponents control attack, draw a card.',
    });
    const a = perm('bear_1', 'p2', {
      name: 'Sample Bear',
      type_line: 'Creature — Bear',
      oracle_text: '',
      power: '2',
      toughness: '2',
    }, { attacking: 'p1' });
    const b = perm('bear_2', 'p2', {
      name: 'Sample Ally',
      type_line: 'Creature — Bear',
      oracle_text: '',
      power: '2',
      toughness: '2',
    }, { attacking: 'p1' });

    const two = collect([watcher, a, b], [a, b], 'p2', 'p1').filter((trigger) => (
      isAttackTrigger(trigger, 'opponents_two_or_more_creatures_attack')
    ));
    expect(two).toHaveLength(1);

    const one = collect([watcher, a], [a], 'p2', 'p1');
    expect(one.some((trigger) => isAttackTrigger(trigger, 'opponents_two_or_more_creatures_attack'))).toBe(false);
  });

  it('detects self attacks-or-blocks without collapsing it to a generic attacks trigger', () => {
    const triggers = detectAttackTriggers({
      name: 'Sample Giant',
      type_line: 'Creature — Giant',
      oracle_text: 'Whenever this creature attacks or blocks, mill a card.',
    }, { id: 'giant_1', controller: 'p1' });
    expect(triggers.some((trigger) => trigger.triggerType === 'attacks_or_blocks')).toBe(true);
    expect(triggers.some((trigger) => trigger.triggerType === 'attacks')).toBe(false);
  });

  it('queues chosen-type enters-or-attacks watchers for the chosen creature type', () => {
    const watcher = perm('kindred_1', 'p1', {
      name: 'Sample Discovery',
      type_line: 'Enchantment',
      oracle_text: 'As this enchantment enters, choose a creature type.\nWhenever a creature you control of the chosen type enters or attacks, draw a card.',
    }, { chosenCreatureType: 'Merfolk' });
    const merfolk = perm('merfolk_1', 'p1', {
      name: 'Sample Looter',
      type_line: 'Creature — Merfolk',
      oracle_text: '',
      power: '1',
      toughness: '1',
    }, { attacking: 'p2' });
    const human = perm('human_1', 'p1', {
      name: 'Sample Soldier',
      type_line: 'Creature — Human Soldier',
      oracle_text: '',
      power: '1',
      toughness: '1',
    }, { attacking: 'p2' });

    const triggers = collect([watcher, merfolk, human], [merfolk, human]);
    const queued = triggers.filter((trigger) => isAttackTrigger(trigger, 'chosen_type_creature_etb_or_attack'));
    expect(queued).toHaveLength(1);
    expect((queued[0] as any).value?.attackingCreatureId).toBe(merfolk.id);
  });

  it('grants quoted commander attack abilities without a card-name check', () => {
    const commander = perm('commander_1', 'p1', {
      name: 'Sample Commander',
      type_line: 'Legendary Creature — Elf Shaman',
      oracle_text: 'Choose a Background',
      power: '2',
      toughness: '5',
    }, { isCommander: true, attacking: 'p2' });
    const background = perm('background_1', 'p1', {
      name: 'Sample Background',
      type_line: 'Legendary Enchantment — Background',
      oracle_text: 'Commander creatures you own have "Whenever this creature attacks a player, if no opponent has more life than that player, put a +1/+1 counter on this creature."',
    });
    const triggers = collect([commander, background], [commander]);
    expect(triggers.some((trigger) => (
      trigger.permanentId === commander.id
      && isAttackTrigger(trigger, 'attacks')
      && /put a \+1\/\+1 counter/i.test(String(trigger.description || ''))
    ))).toBe(true);
  });

  it('still queues "whenever a creature you control attacks" once per attacker', () => {
    const watcher = perm('general_1', 'p1', {
      name: 'Sample General',
      type_line: 'Creature — Human Soldier',
      oracle_text: 'Whenever a creature you control attacks, you gain 1 life.',
    });
    const a = perm('bear_1', 'p1', {
      name: 'Sample Bear',
      type_line: 'Creature — Bear',
      oracle_text: '',
      power: '2',
      toughness: '2',
    }, { attacking: 'p2' });
    const b = perm('bear_2', 'p1', {
      name: 'Sample Ally',
      type_line: 'Creature — Bear',
      oracle_text: '',
      power: '2',
      toughness: '2',
    }, { attacking: 'p2' });
    const queued = collect([watcher, a, b], [a, b]).filter((trigger) => isAttackTrigger(trigger, 'creature_attacks'));
    expect(queued).toHaveLength(2);
  });

  it('queues goaded-creature attack watchers only for goaded attackers', () => {
    const ancestor = perm('ancestor_1', 'p1', {
      name: 'Vengeful Ancestor',
      type_line: 'Creature — Spirit Dragon',
      oracle_text:
        'Flying\nWhenever this creature enters or attacks, goad target creature. (Until your next turn, that creature attacks each combat if able and attacks a player other than you if able.)\nWhenever a goaded creature attacks, it deals 1 damage to its controller.',
    });
    const goaded = perm('bear_1', 'p2', {
      name: 'Sample Bear',
      type_line: 'Creature — Bear',
      oracle_text: '',
      power: '2',
      toughness: '2',
    }, { attacking: 'p1', goadedBy: ['p1'], goadedUntil: { p1: 9 } });
    const ungoaded = perm('bear_2', 'p2', {
      name: 'Sample Ally',
      type_line: 'Creature — Bear',
      oracle_text: '',
      power: '2',
      toughness: '2',
    }, { attacking: 'p1' });

    const whenGoadedAttacks = collect([ancestor, goaded], [goaded], 'p2', 'p1');
    const goadedQueued = whenGoadedAttacks.filter((trigger) => isAttackTrigger(trigger, 'goaded_creature_attacks'));
    expect(goadedQueued).toHaveLength(1);
    expect(goadedQueued[0]?.permanentId).toBe(ancestor.id);
    expect((goadedQueued[0] as any).value?.attackingCreatureId).toBe(goaded.id);

    const whenUngoadedAttacks = collect([ancestor, ungoaded], [ungoaded], 'p2', 'p1');
    expect(whenUngoadedAttacks.some((trigger) => isAttackTrigger(trigger, 'goaded_creature_attacks'))).toBe(false);
  });

  it('queues one-or-more goaded creatures attack once per wave (Kang)', () => {
    // Oracle: Whenever one or more goaded creatures attack, put a +1/+1 counter on target creature you control.
    const kang = perm('kang_1', 'p1', {
      name: 'Kang, Suspicious Captain',
      type_line: 'Legendary Creature — Klingon Warrior Officer',
      oracle_text:
        'When Kang enters, choose target creature an opponent controls. Kang and that creature are goaded for as long as you control Kang.\nWhenever one or more goaded creatures attack, put a +1/+1 counter on target creature you control.',
    });
    const goaded = perm('bear_1', 'p2', {
      name: 'Sample Bear',
      type_line: 'Creature — Bear',
      oracle_text: '',
      power: '2',
      toughness: '2',
    }, { attacking: 'p1', goadedBy: ['p1'], goadedUntil: { p1: 9 } });
    const goaded2 = perm('bear_2', 'p2', {
      name: 'Sample Ally',
      type_line: 'Creature — Bear',
      oracle_text: '',
      power: '2',
      toughness: '2',
    }, { attacking: 'p1', goadedBy: ['p1'], goadedUntil: { p1: 9 } });

    const whenGoadedAttacks = collect([kang, goaded, goaded2], [goaded, goaded2], 'p2', 'p1');
    const queued = whenGoadedAttacks.filter((trigger) =>
      isAttackTrigger(trigger, 'one_or_more_goaded_creatures_attack'),
    );
    expect(queued).toHaveLength(1);
    expect(queued[0]?.permanentId).toBe(kang.id);
    expect(queued[0]?.effect).toMatch(/put a \+1\/\+1 counter/i);
  });

  it('parses Kang ETB linked goad into goadedBy on both creatures', async () => {
    process.env.ORACLE_IR_TRIGGER_PRIMARY = '1';
    const { parseOracleTextToIR } = await import('../../rules-engine/src/oracleIRParser.js');
    const { isGoaded } = await import('../../rules-engine/src/actions/combat.js');
    const { createInitialGameState } = await import('../src/state/gameState.js');
    const { executeTriggerEffect } = await import('../src/state/modules/stackExecuteTriggerEffectUtils.js');
    const ORACLE =
      'When Kang enters, choose target creature an opponent controls. Kang and that creature are goaded for as long as you control Kang.\nWhenever one or more goaded creatures attack, put a +1/+1 counter on target creature you control.';
    const ir = parseOracleTextToIR(ORACLE, 'Kang, Suspicious Captain');
    const etbSteps = ir.abilities[0]?.steps || [];
    expect(etbSteps.map((s: any) => s.kind)).toEqual(['choose_target_creature', 'goad']);

    const game = createInitialGameState('kang_linked_goad');
    game.applyEvent!({ type: 'join', playerId: 'p1', name: 'P1' } as any);
    game.applyEvent!({ type: 'join', playerId: 'p2', name: 'P2' } as any);
    const state = game.state as any;
    state.turnNumber = 5;
    state.battlefield = [
      {
        id: 'kang_1',
        controller: 'p1',
        owner: 'p1',
        card: { name: 'Kang, Suspicious Captain', type_line: 'Legendary Creature — Klingon', oracle_text: ORACLE },
      },
      {
        id: 'bear_1',
        controller: 'p2',
        owner: 'p2',
        card: { name: 'Grizzly Bears', type_line: 'Creature — Bear', oracle_text: '' },
      },
    ];
    executeTriggerEffect(game as any, 'p1' as any, 'Kang, Suspicious Captain',
      'choose target creature an opponent controls. Kang and that creature are goaded for as long as you control Kang.', {
        type: 'triggered_ability',
        controller: 'p1',
        source: 'kang_1',
        permanentId: 'kang_1',
        sourceName: 'Kang, Suspicious Captain',
        id: 'kang_etb',
        targets: ['bear_1'],
      });
    const kang = state.battlefield.find((p: any) => p.id === 'kang_1');
    const bear = state.battlefield.find((p: any) => p.id === 'bear_1');
    expect(isGoaded(kang, 5, state.battlefield)).toBe(true);
    expect(isGoaded(bear, 5, state.battlefield)).toBe(true);
  });

  it('queues flying-creature watchers for any attacking flyer, not just yours', () => {
    const well = perm('well_1', 'p1', {
      name: 'Gravity Well',
      type_line: 'Enchantment',
      oracle_text: 'Whenever a creature with flying attacks, it loses flying until end of turn.',
    });
    const flyer = perm('bird_1', 'p2', {
      name: 'Sample Bird',
      type_line: 'Creature — Bird',
      oracle_text: 'Flying',
      keywords: ['Flying'],
      power: '1',
      toughness: '1',
    }, { attacking: 'p1' });
    const grounded = perm('bear_1', 'p2', {
      name: 'Sample Bear',
      type_line: 'Creature — Bear',
      oracle_text: '',
      power: '2',
      toughness: '2',
    }, { attacking: 'p1' });

    const whenFlyerAttacks = collect([well, flyer], [flyer], 'p2', 'p1');
    expect(whenFlyerAttacks.some((trigger) => (
      isAttackTrigger(trigger, 'flying_creature_attacks') && (trigger as any).value?.attackingCreatureId === flyer.id
    ))).toBe(true);

    const whenGroundedAttacks = collect([well, grounded], [grounded], 'p2', 'p1');
    expect(whenGroundedAttacks.some((trigger) => isAttackTrigger(trigger, 'flying_creature_attacks'))).toBe(false);
  });

  it('queues typed color-creature watchers only for matching attackers you control', () => {
    const linden = perm('linden_1', 'p1', {
      name: 'Linden, the Steadfast Queen',
      type_line: 'Legendary Creature — Human Noble',
      oracle_text: 'Whenever a white creature you control attacks, you gain 1 life.',
    });
    const white = perm('soldier_1', 'p1', {
      name: 'Sample Soldier',
      type_line: 'Creature — Human Soldier',
      colors: ['W'],
      oracle_text: '',
      power: '2',
      toughness: '2',
    }, { attacking: 'p2' });
    const red = perm('goblin_1', 'p1', {
      name: 'Sample Goblin',
      type_line: 'Creature — Goblin',
      colors: ['R'],
      oracle_text: '',
      power: '1',
      toughness: '1',
    }, { attacking: 'p2' });

    const detected = detectAttackTriggers(linden.card, linden);
    expect(String(detected.find((trigger) => trigger.triggerType === 'typed_creature_attacks')?.requiredTypePhrase || '')).toMatch(/white/i);

    const queued = collect([linden, white, red], [white, red]).filter((trigger) => isAttackTrigger(trigger, 'typed_creature_attacks'));
    expect(queued).toHaveLength(1);
    expect((queued[0] as any).value?.attackingCreatureId).toBe(white.id);
  });

  it('queues one-or-more typed attacks once for Goblins, not Bears', () => {
    const watcher = perm('warchief_1', 'p1', {
      name: 'Sample Warchief',
      type_line: 'Creature — Goblin Warrior',
      oracle_text: 'Whenever one or more Goblins you control attack, draw a card.',
    });
    const goblin = perm('goblin_1', 'p1', {
      name: 'Sample Goblin',
      type_line: 'Creature — Goblin',
      oracle_text: '',
      power: '1',
      toughness: '1',
    }, { attacking: 'p2' });
    const extraGoblin = perm('goblin_2', 'p1', {
      name: 'Sample Lackey',
      type_line: 'Creature — Goblin',
      oracle_text: '',
      power: '1',
      toughness: '1',
    }, { attacking: 'p2' });
    const bear = perm('bear_1', 'p1', {
      name: 'Sample Bear',
      type_line: 'Creature — Bear',
      oracle_text: '',
      power: '2',
      toughness: '2',
    }, { attacking: 'p2' });

    const withGoblins = collect([watcher, goblin, extraGoblin], [goblin, extraGoblin])
      .filter((trigger) => isAttackTrigger(trigger, 'one_or_more_typed_attack'));
    expect(withGoblins).toHaveLength(1);

    const withBear = collect([watcher, bear], [bear]);
    expect(withBear.some((trigger) => isAttackTrigger(trigger, 'one_or_more_typed_attack'))).toBe(false);
  });

  it('queues multi-typed you-control attacks for Elf or Goblin, not Bears', () => {
    const watcher = perm('realmwalker_1', 'p1', {
      name: 'Sample Chorus',
      type_line: 'Creature — Elf',
      oracle_text: 'Whenever an Elf, Goblin, or Orc you control attacks, draw a card.',
    });
    const elf = perm('elf_1', 'p1', {
      name: 'Sample Elf',
      type_line: 'Creature — Elf',
      oracle_text: '',
      power: '1',
      toughness: '1',
    }, { attacking: 'p2' });
    const bear = perm('bear_1', 'p1', {
      name: 'Sample Bear',
      type_line: 'Creature — Bear',
      oracle_text: '',
      power: '2',
      toughness: '2',
    }, { attacking: 'p2' });

    const detected = detectAttackTriggers(watcher.card, watcher);
    expect(String(detected.find((trigger) => trigger.triggerType === 'multi_typed_you_control_attacks')?.requiredTypePhrase || '')).toMatch(/elf/i);

    const queued = collect([watcher, elf, bear], [elf, bear]).filter((trigger) => isAttackTrigger(trigger, 'multi_typed_you_control_attacks'));
    expect(queued).toHaveLength(1);
    expect((queued[0] as any).value?.attackingCreatureId).toBe(elf.id);
  });
});
