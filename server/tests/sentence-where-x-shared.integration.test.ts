import { describe, expect, it } from 'vitest';

import { createInitialGameState } from '../src/state/gameState.js';
import type { PlayerID } from '../../shared/src';
import { parseOracleTextToIR } from '../../rules-engine/src/oracleIRParserParseOracleTextToIR';

// "where X is ..." defines X for every X in its sentence, not only the last clause.

const p1 = 'p1' as PlayerID;
const p2 = 'p2' as PlayerID;
const DRAIN = 'Each opponent loses X life and you gain X life, where X is the number of creatures you control.';

function steps(text: string, name: string): any[] {
  return parseOracleTextToIR(text, name).abilities.flatMap((ability: any) => ability.steps || []);
}

describe('sentence where-X definition is shared', () => {
  it('the lose_life clause gets the where-X of the gain_life clause', () => {
    const parsed = steps(DRAIN, 'Test Drain');
    const lose = parsed.find((step) => step.kind === 'lose_life');
    const gain = parsed.find((step) => step.kind === 'gain_life');
    expect(gain?.whereX?.raw).toMatch(/number of creatures you control/i);
    expect(lose?.whereX?.raw).toBe(gain?.whereX?.raw);
  });

  it('an X in another sentence is not bound', () => {
    const parsed = steps('Target player loses X life. You gain X life, where X is the number of creatures you control.', 'Test Split');
    const lose = parsed.find((step) => step.kind === 'lose_life');
    expect(lose?.whereX).toBeUndefined();
  });

  it('live: each opponent loses and you gain the where-X amount, with no automation gap', () => {
    const game = createInitialGameState('t_shared_where_x_drain_live');
    game.applyEvent({ type: 'join', playerId: p1, name: 'P1' });
    game.applyEvent({ type: 'join', playerId: p2, name: 'P2' });
    (game.state as any).zones = {
      [p1]: { hand: [], handCount: 0, graveyard: [], graveyardCount: 0, library: [], libraryCount: 0, exile: [], exileCount: 0 },
      [p2]: { hand: [], handCount: 0, graveyard: [], graveyardCount: 0, library: [], libraryCount: 0, exile: [], exileCount: 0 },
    };
    const bear = (id: string) => ({
      id, controller: p1, owner: p1, tapped: false, summoningSickness: false, counters: {},
      card: { id: `${id}_card`, name: 'Grizzly Bears', type_line: 'Creature — Bear', power: '2', toughness: '2', oracle_text: '', zone: 'battlefield' },
    });
    (game.state as any).battlefield = [bear('bear_1'), bear('bear_2')];
    (game.state as any).stack = [{
      id: 'stack_drain_1', type: 'spell', controller: p1, targets: [],
      card: { id: 'drain_card', name: 'Test Drain', type_line: 'Sorcery', mana_cost: '{2}{B}', oracle_text: DRAIN },
    }];
    const life = () => ({ ...((game.state as any).life || {}) });
    const before = life();
    game.resolveTopOfStack();
    const after = life();
    expect(Number(after[p2]) - Number(before[p2])).toBe(-2);
    expect(Number(after[p1]) - Number(before[p1])).toBe(2);
    const gaps = ((game.state as any).oracleAutomationGaps || []).filter((g: any) => g?.sourceName === 'Test Drain');
    expect(gaps).toEqual([]);
  });
});

const SPRY =
  "Choose exactly two creatures you control. You draw X cards and the chosen creatures get +X/+X and gain trample until end of turn, where X is the difference between the chosen creatures' powers.";
const PACT =
  'Choose a creature type. Target player draws X cards and loses X life, where X is the number of creatures they control of the chosen type.';
const GUIDED =
  'Reveal the cards in your library. An opponent chooses from among them a creature card, a land card, and a noncreature, nonland card. You put the chosen cards into your hand. Then shuffle.';

describe('s11 compound where-X and put-into-hand repairs', () => {
  it('Spry and Mighty attaches the power-difference where-X and drops the leftover draw', () => {
    const ir = parseOracleTextToIR(SPRY, 'Spry and Mighty');
    const allSteps = ir.abilities.flatMap((ability: any) => ability.steps || []);
    const leftover = allSteps.find((step: any) =>
      step.kind === 'draw' && /and the chosen creatures get/i.test(String(step.raw || '')),
    );
    expect(leftover).toBeUndefined();
    const draw = allSteps.find((step: any) => step.kind === 'draw');
    const modify = allSteps.find((step: any) => step.kind === 'modify_pt');
    const trample = allSteps.find((step: any) => step.kind === 'grant_temporary_ability');
    expect(draw?.amount?.kind).toBe('x');
    expect(draw?.whereX?.raw).toMatch(/difference between the chosen creatures'? powers/i);
    expect(modify?.powerUsesX).toBe(true);
    expect(modify?.whereX?.raw).toBe(draw?.whereX?.raw);
    expect(trample?.abilities).toEqual(expect.arrayContaining(['trample']));
  });

  it('Pact of the Serpent is target-player draw X and lose X with the chosen-type where-X', () => {
    const parsed = steps(PACT, 'Pact of the Serpent');
    expect(parsed.some((step) => step.kind === 'choose_creature_type')).toBe(true);
    const draw = parsed.find((step) => step.kind === 'draw');
    const lose = parsed.find((step) => step.kind === 'lose_life');
    expect(draw?.who?.kind).toBe('target_player');
    expect(lose?.who?.kind).toBe('target_player');
    expect(draw?.amount?.kind).toBe('x');
    expect(lose?.amount?.kind).toBe('x');
    expect(draw?.whereX?.raw).toMatch(/creatures they control of the chosen type/i);
    expect(lose?.whereX?.raw).toBe(draw?.whereX?.raw);
  });

  it('Guided Passage puts the chosen cards into hand rather than drawing them', () => {
    const parsed = steps(GUIDED, 'Guided Passage');
    const put = parsed.find((step) => /put the chosen cards into your hand/i.test(String(step.raw || '')));
    expect(put?.kind).toBe('move_zone');
    expect(put?.to).toBe('hand');
    expect(parsed.filter((step) => step.kind === 'draw' && /chosen cards/i.test(String(step.raw || '')))).toEqual([]);
  });

  it('live: Pact draws and drains X for the target player\'s chosen-type creatures', () => {
    const game = createInitialGameState('t_pact_chosen_type_draw_lose');
    game.applyEvent({ type: 'join', playerId: p1, name: 'P1' });
    game.applyEvent({ type: 'join', playerId: p2, name: 'P2' });
    const lib = (owner: string, n: number) =>
      Array.from({ length: n }, (_, i) => ({
        id: `${owner}_lib_${i + 1}`,
        name: `Lib ${i + 1}`,
        type_line: 'Instant',
        zone: 'library',
        owner,
      }));
    (game.state as any).zones = {
      [p1]: { hand: [], handCount: 0, graveyard: [], graveyardCount: 0, library: lib('p1', 6), libraryCount: 6, exile: [], exileCount: 0 },
      [p2]: { hand: [], handCount: 0, graveyard: [], graveyardCount: 0, library: lib('p2', 6), libraryCount: 6, exile: [], exileCount: 0 },
    };
    const elf = (id: string) => ({
      id, controller: p2, owner: p2, tapped: false, summoningSickness: false, counters: {},
      card: { id: `${id}_card`, name: 'Llanowar Elves', type_line: 'Creature — Elf Druid', power: '1', toughness: '1', oracle_text: '', zone: 'battlefield' },
    });
    (game.state as any).battlefield = [elf('elf_1'), elf('elf_2'), elf('elf_3')];
    (game.state as any).life = { p1: 40, p2: 40 };
    (game.state as any).stack = [{
      id: 'stack_pact_1', type: 'spell', controller: p1,
      targets: [p2],
      targetPlayerId: p2,
      chosenCreatureType: 'Elf',
      selectorContext: { targetPlayerId: p2, chosenCreatureType: 'Elf' },
      card: {
        id: 'pact_card', name: 'Pact of the Serpent', type_line: 'Sorcery', mana_cost: '{2}{B}', oracle_text: PACT,
      },
    }];
    game.resolveTopOfStack();
    const st = game.state as any;
    expect(Number(st.life?.[p2])).toBe(37);
    expect((st.zones?.[p2]?.hand || []).length).toBe(3);
    const pactGaps = (st.oracleAutomationGaps || []).filter((g: any) => g?.sourceName === 'Pact of the Serpent');
    expect(pactGaps).toEqual([]);
  });
});
