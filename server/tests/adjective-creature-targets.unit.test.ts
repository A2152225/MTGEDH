import { describe, expect, it } from 'vitest';
import {
  parseAdjectiveCreatureTarget,
  permanentMatchesAdjectiveCreatureTarget,
} from '../src/socket/interaction-handlers/activatedAdjectiveCreatureTargets';

function perm(extra: any): any {
  return {
    id: 'p',
    type_line: extra.type_line,
    card: { type_line: extra.type_line, power: extra.power, toughness: extra.toughness, colors: extra.colors, mana_cost: extra.mana_cost },
    attacking: extra.attacking,
    tapped: extra.tapped,
  };
}

describe('adjective creature targets', () => {
  it('reads color, power/toughness, and attacking subtype targets', () => {
    expect(parseAdjectiveCreatureTarget('{G}: Target green creature gets +1/+1 until end of turn.')).toMatchObject({
      colors: ['G'],
    });
    expect(parseAdjectiveCreatureTarget('{U}: Target green or blue creature gets +0/+1 until end of turn.')).toMatchObject({
      colors: ['G', 'U'],
    });
    expect(parseAdjectiveCreatureTarget('{T}: Target 1/1 creature gets +1/+2 until end of turn.')).toMatchObject({
      power: 1,
      toughness: 1,
    });
    expect(parseAdjectiveCreatureTarget('{T}: Target attacking Human gets +1/+1 until end of turn.')).toMatchObject({
      status: 'attacking',
      typeWords: ['human'],
    });
    expect(parseAdjectiveCreatureTarget('Target creature gets +1/+1 until end of turn.')).toBeNull();
    expect(parseAdjectiveCreatureTarget('{T}: Create a token that\'s a copy of target nonlegendary creature you control, except it has haste.')).toMatchObject({
      excludeLegendary: true,
      controller: 'you',
    });
  });

  it('keeps only the creatures the adjective names', () => {
    const green = parseAdjectiveCreatureTarget('Target green creature gets +1/+1 until end of turn.');
    const oneOne = parseAdjectiveCreatureTarget('Target 1/1 creature gets +1/+2 until end of turn.');
    expect(permanentMatchesAdjectiveCreatureTarget(perm({ type_line: 'Creature — Bear', power: '2', toughness: '2', colors: ['G'] }), green!)).toBe(true);
    expect(permanentMatchesAdjectiveCreatureTarget(perm({ type_line: 'Creature — Giant', power: '3', toughness: '3', colors: ['R'] }), green!)).toBe(false);
    expect(permanentMatchesAdjectiveCreatureTarget(perm({ type_line: 'Artifact Creature — Construct', power: '1', toughness: '1' }), oneOne!)).toBe(true);
    expect(permanentMatchesAdjectiveCreatureTarget(perm({ type_line: 'Creature — Bear', power: '2', toughness: '2', colors: ['G'] }), oneOne!)).toBe(false);
    const nonlegendary = parseAdjectiveCreatureTarget('{T}: Create a token that\'s a copy of target nonlegendary creature you control.');
    expect(permanentMatchesAdjectiveCreatureTarget(perm({ type_line: 'Creature — Bear' }), nonlegendary!)).toBe(true);
    expect(permanentMatchesAdjectiveCreatureTarget(perm({ type_line: 'Legendary Creature — Human Wizard' }), nonlegendary!)).toBe(false);
  });

  it('targets a nontoken creature of the printed type', () => {
    const rebel = parseAdjectiveCreatureTarget(
      "{3}: Put target nontoken Rebel on the bottom of its owner's library.",
    );
    expect(rebel).toMatchObject({ nontokenOnly: true, typeWords: ['rebel'] });
    expect(permanentMatchesAdjectiveCreatureTarget(perm({ type_line: 'Creature — Rebel' }), rebel!)).toBe(true);
    expect(permanentMatchesAdjectiveCreatureTarget({ ...perm({ type_line: 'Creature — Rebel' }), isToken: true }, rebel!)).toBe(false);
    expect(permanentMatchesAdjectiveCreatureTarget(perm({ type_line: 'Creature — Bear' }), rebel!)).toBe(false);
    const anyNontoken = parseAdjectiveCreatureTarget('{2}: Destroy target nontoken creature.');
    expect(anyNontoken).toMatchObject({ nontokenOnly: true });
    expect(anyNontoken?.typeWords).toBeUndefined();
    expect(permanentMatchesAdjectiveCreatureTarget(perm({ type_line: 'Creature — Bear' }), anyNontoken!)).toBe(true);
    expect(permanentMatchesAdjectiveCreatureTarget({ ...perm({ type_line: 'Creature — Bear' }), isToken: true }, anyNontoken!)).toBe(false);
  });

  it('treats colorless, face-down, blocked, and unblocked as creature properties', () => {
    const colorless = parseAdjectiveCreatureTarget('{T}: Target colorless creature gains haste until end of turn.');
    expect(colorless).toMatchObject({ colorlessOnly: true });
    expect(permanentMatchesAdjectiveCreatureTarget(perm({ type_line: 'Creature — Golem', colors: [] }), colorless!)).toBe(true);
    expect(permanentMatchesAdjectiveCreatureTarget(perm({ type_line: 'Creature — Bear', colors: ['G'] }), colorless!)).toBe(false);
    const facedown = parseAdjectiveCreatureTarget('{2}: Turn target face-down creature face up.');
    expect(facedown).toMatchObject({ faceDown: true });
    expect(permanentMatchesAdjectiveCreatureTarget({ ...perm({ type_line: 'Creature — Soldier' }), faceDown: true }, facedown!)).toBe(true);
    expect(permanentMatchesAdjectiveCreatureTarget(perm({ type_line: 'Creature — Soldier' }), facedown!)).toBe(false);
    const blocked = parseAdjectiveCreatureTarget('Target blocked creature gets +0/+1 until end of turn.');
    expect(permanentMatchesAdjectiveCreatureTarget({ ...perm({ type_line: 'Creature — Soldier' }), blocked: true }, blocked!)).toBe(true);
    expect(permanentMatchesAdjectiveCreatureTarget(perm({ type_line: 'Creature — Soldier' }), blocked!)).toBe(false);
  });
});
