import { describe, expect, it } from 'vitest';

import { createInitialGameState } from '../src/state/gameState.js';
import type { PlayerID } from '../../shared/src';
import { parseOracleTextToIR } from '../../rules-engine/src/oracleIRParserParseOracleTextToIR';

// CR 207.2: reminder text has no game function. A keyword's reminder after the keyword
// ("gains trample ... (It can deal excess combat damage ...)") must not become a step.

const p1 = 'p1' as PlayerID;
const p2 = 'p2' as PlayerID;

function stepKinds(text: string, name: string): string[] {
  return parseOracleTextToIR(text, name).abilities.flatMap((ability: any) => (ability.steps || []).map((step: any) => `${step.kind}:${step.raw}`));
}

describe('keyword reminder text is not a step', () => {
  it('trample reminder after a trample grant is dropped; the grant and pump stay', () => {
    const steps = stepKinds(
      "Creatures you control get +2/+2 and gain trample until end of turn. (Each of those creatures can deal excess combat damage to the player or planeswalker it's attacking.)",
      'Test Overrun',
    );
    expect(steps.some((s) => s.startsWith('modify_pt:'))).toBe(true);
    expect(steps.some((s) => s.startsWith('grant_temporary_ability:'))).toBe(true);
    expect(steps.some((s) => s.startsWith('deal_damage:'))).toBe(false);
  });

  it('fight, amass and populate reminders are dropped', () => {
    const fight = stepKinds('Target creature you control fights target creature you don\'t control. (Each deals damage equal to its power to the other.)', 'Test Brawl');
    expect(fight.filter((s) => s.startsWith('deal_damage:') && s.includes('('))).toEqual([]);
    const amass = stepKinds("Amass Zombies 2. (Put two +1/+1 counters on an Army you control. It's also a Zombie. If you don't control an Army, create a 0/0 black Zombie Army creature token first.)", 'Test Horde');
    expect(amass.filter((s) => s.includes('(Put'))).toEqual([]);
    const populate = stepKinds("Populate. Creatures you control gain indestructible until end of turn. (To populate, create a token that's a copy of a creature token you control.)", 'Test Bloom');
    expect(populate.filter((s) => s.includes('(To populate'))).toEqual([]);
    const incubate = stepKinds(
      'Target opponent reveals their hand. You may choose a creature or battle card from it. If you do, that player discards that card. If you don\'t, incubate 3. (Create an Incubator token with three +1/+1 counters on it and "{2}: Transform this token." It transforms into a 0/0 Phyrexian artifact creature.)',
      'Traumatic Revelation',
    );
    expect(incubate.filter((s) => s.startsWith('create_token:') && s.includes('(Create'))).toEqual([]);
    expect(incubate.filter((s) => /phyrexian|transform this token/i.test(s))).toEqual([]);
    expect(incubate.some((s) => s.startsWith('conditional:'))).toBe(true);
  });

  it('a parenthetical without its keyword before it is kept', () => {
    const steps = stepKinds("Target creature gets +1/+1 until end of turn. (It can deal excess combat damage to the player or planeswalker it's attacking.)", 'Test Odd');
    expect(steps.length).toBeGreaterThan(1);
  });

  it('live: a trample pump spell resolves with no automation gap', () => {
    const game = createInitialGameState('t_keyword_reminder_trample_live');
    game.applyEvent({ type: 'join', playerId: p1, name: 'P1' });
    game.applyEvent({ type: 'join', playerId: p2, name: 'P2' });
    (game.state as any).zones = {
      [p1]: { hand: [], handCount: 0, graveyard: [], graveyardCount: 0, library: [], libraryCount: 0, exile: [], exileCount: 0 },
      [p2]: { hand: [], handCount: 0, graveyard: [], graveyardCount: 0, library: [], libraryCount: 0, exile: [], exileCount: 0 },
    };
    (game.state as any).battlefield = [{
      id: 'bear_1', controller: p1, owner: p1, tapped: false, summoningSickness: false, counters: {},
      card: { id: 'bear_card', name: 'Grizzly Bears', type_line: 'Creature — Bear', power: '2', toughness: '2', oracle_text: '', zone: 'battlefield' },
    }];
    (game.state as any).stack = [{
      id: 'stack_overrun_1', type: 'spell', controller: p1, targets: [],
      card: {
        id: 'overrun_card', name: 'Test Overrun', type_line: 'Sorcery', mana_cost: '{2}{G}',
        oracle_text: "Creatures you control get +2/+2 and gain trample until end of turn. (Each of those creatures can deal excess combat damage to the player or planeswalker it's attacking.)",
      },
    }];
    game.resolveTopOfStack();
    const state = game.state as any;
    const gaps = (state.oracleAutomationGaps || []).filter((g: any) => g?.sourceName === 'Test Overrun');
    expect(gaps).toEqual([]);
    expect(state.zones[p1].graveyard.map((c: any) => c.id)).toContain('overrun_card');
  });
});
