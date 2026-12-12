import { describe, expect, it } from 'vitest';

import { parseNumberWord, parseSacrificeCost } from '../../shared/src/textUtils.js';

describe('shared text utils', () => {
  it('translates thirteen through twenty', () => {
    expect(parseNumberWord('thirteen')).toBe(13);
    expect(parseNumberWord('fourteen')).toBe(14);
    expect(parseNumberWord('fifteen')).toBe(15);
    expect(parseNumberWord('sixteen')).toBe(16);
    expect(parseNumberWord('seventeen')).toBe(17);
    expect(parseNumberWord('eighteen')).toBe(18);
    expect(parseNumberWord('nineteen')).toBe(19);
    expect(parseNumberWord('twenty')).toBe(20);
    expect(parseSacrificeCost('Sacrifice thirteen other creatures')).toMatchObject({ sacrificeCount: 13 });
    expect(parseSacrificeCost('Sacrifice twenty creatures')).toMatchObject({ sacrificeCount: 20 });
  });

  it('treats singular "Sacrifice another ..." costs as one required other sacrifice', () => {
    expect(parseSacrificeCost('Sacrifice another artifact')).toMatchObject({
      requiresSacrifice: true,
      sacrificeType: 'artifact',
      sacrificeCount: 1,
      mustBeOther: true,
    });
  });

  it('parses artifact-or-creature and nonland permanent sacrifice costs', () => {
    expect(parseSacrificeCost('As an additional cost to cast this spell, sacrifice an artifact or creature.')).toMatchObject({
      requiresSacrifice: true,
      sacrificeType: 'artifact_or_creature',
      sacrificeCount: 1,
    });

    expect(parseSacrificeCost('As an additional cost to cast this spell, sacrifice a nonland permanent.')).toMatchObject({
      requiresSacrifice: true,
      sacrificeType: 'nonland_permanent',
      sacrificeCount: 1,
    });
  });

  it('keeps color, untapped, counted, and token-artifact sacrifice costs', () => {
    expect(parseSacrificeCost('Sacrifice three other creatures')).toMatchObject({
      sacrificeType: 'creature',
      sacrificeCount: 3,
      mustBeOther: true,
    });
    expect(parseSacrificeCost('Sacrifice an untapped creature')).toMatchObject({
      sacrificeType: 'creature',
      sacrificeCount: 1,
    });
    expect(parseSacrificeCost('Sacrifice another black creature')).toMatchObject({
      sacrificeType: 'creature',
      sacrificeCount: 1,
      mustBeOther: true,
    });
    expect(parseSacrificeCost('Sacrifice a Food')).toMatchObject({
      sacrificeType: 'artifact',
      creatureSubtype: 'Food',
    });
    expect(parseSacrificeCost('Sacrifice a Goblin')).toMatchObject({
      sacrificeType: 'creature',
      creatureSubtype: 'Goblin',
    });
  });
});