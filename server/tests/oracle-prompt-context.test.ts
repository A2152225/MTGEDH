import { describe, expect, it } from 'vitest';

import {
  extractModalModesForSpellCast,
  extractModalModesFromOracleText,
} from '../src/utils/oraclePromptContext.js';

describe('extractModalModesFromOracleText', () => {
  it('parses single-line choose-one modal text separated by semicolon-or branches', () => {
    const modalInfo = extractModalModesFromOracleText(
      'Choose one - Target opponent discards two cards and loses 2 life; or return target creature card with mana value 3 or less from your graveyard to your hand.'
    );

    expect(modalInfo).toBeDefined();
    expect(modalInfo?.minModes).toBe(1);
    expect(modalInfo?.maxModes).toBe(1);
    expect(modalInfo?.options.map((option) => option.raw)).toEqual([
      'Target opponent discards two cards and loses 2 life',
      'return target creature card with mana value 3 or less from your graveyard to your hand',
    ]);
  });

  it('parses Season {P}-budget modes with repeats', () => {
    const modalInfo = extractModalModesFromOracleText(
      'Choose up to five {P} worth of modes. You may choose the same mode more than once.\n{P} — Put a +1/+1 counter on a creature you control. It gains vigilance and trample until end of turn.\n{P}{P} — Choose artifact or enchantment. Destroy all permanents of the chosen type.\n{P}{P}{P} — Draw cards equal to the greatest power among creatures you control.',
    );

    expect(modalInfo?.pBudget).toBe(5);
    expect(modalInfo?.canRepeatModes).toBe(true);
    expect(modalInfo?.minModes).toBe(0);
    expect(modalInfo?.options.map((option) => option.pCost)).toEqual([1, 2, 3]);
  });
});

describe('extractModalModesForSpellCast Season {P}', () => {
  it('preserves pBudget/pCost under IR spell primary', () => {
    const previous = process.env.ORACLE_IR_SPELL_PRIMARY;
    process.env.ORACLE_IR_SPELL_PRIMARY = '1';
    try {
      const modalInfo = extractModalModesForSpellCast(
        'Choose up to five {P} worth of modes. You may choose the same mode more than once.\n{P} — Draw a card.\n{P}{P} — Create a 1/1 green Saproling creature token.\n{P}{P}{P} — You gain 5 life.',
        'Season of Gathering',
      );
      expect(modalInfo?.pBudget).toBe(5);
      expect(modalInfo?.canRepeatModes).toBe(true);
      expect(modalInfo?.options.every((option) => Number(option.pCost) > 0)).toBe(true);
    } finally {
      if (previous === undefined) delete process.env.ORACLE_IR_SPELL_PRIMARY;
      else process.env.ORACLE_IR_SPELL_PRIMARY = previous;
    }
  });
});

const HUNTED_ORACLE =
  "Choose up to four target creatures you don't control. For each of them, that creature's controller faces a villainous choice — That creature becomes a 1/1 white Human creature and loses all abilities, or you create a token that's a copy of it.";

const WILD_SHAPE_ORACLE =
  'Choose one. Until end of turn, target creature you control has that base power and toughness, becomes that creature type, and gains that ability.\n• 1/3 Turtle with hexproof.\n• 1/5 Spider with reach.\n• 3/3 Elephant with trample.';

describe('extractModalModesForSpellCast resolution vs cast modes', () => {
  it('does not treat a per-target villainous choice as a CAST modal spell', () => {
    const previous = process.env.ORACLE_IR_SPELL_PRIMARY;
    process.env.ORACLE_IR_SPELL_PRIMARY = '1';
    try {
      expect(extractModalModesFromOracleText(HUNTED_ORACLE)).toBeUndefined();
      expect(extractModalModesForSpellCast(HUNTED_ORACLE, 'Hunted by The Family')).toBeUndefined();
    } finally {
      if (previous === undefined) delete process.env.ORACLE_IR_SPELL_PRIMARY;
      else process.env.ORACLE_IR_SPELL_PRIMARY = previous;
    }
  });

  it('parses Wild Shape fragment modes under IR spell primary', () => {
    const previous = process.env.ORACLE_IR_SPELL_PRIMARY;
    process.env.ORACLE_IR_SPELL_PRIMARY = '1';
    try {
      const modalInfo = extractModalModesForSpellCast(WILD_SHAPE_ORACLE, 'Wild Shape');
      expect(modalInfo?.minModes).toBe(1);
      expect(modalInfo?.maxModes).toBe(1);
      expect(modalInfo?.options).toHaveLength(3);
      expect(modalInfo?.options.map((option) => option.raw)).toEqual([
        '1/3 Turtle with hexproof.',
        '1/5 Spider with reach.',
        '3/3 Elephant with trample.',
      ]);
    } finally {
      if (previous === undefined) delete process.env.ORACLE_IR_SPELL_PRIMARY;
      else process.env.ORACLE_IR_SPELL_PRIMARY = previous;
    }
  });
});
