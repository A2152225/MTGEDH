import { describe, expect, it } from 'vitest';

import { parseOracleTextToIR } from '../../rules-engine/src/oracleIRParser.js';
import type { OracleEffectStep, OracleIRAbility } from '../../rules-engine/src/oracleIR.js';

type MoveZoneStep = Extract<OracleEffectStep, { kind: 'move_zone' }>;

function triggeredAbilities(text: string, name: string): OracleIRAbility[] {
  return parseOracleTextToIR(text, name).abilities.filter((ability) => ability.type === 'triggered');
}

function diesAbilities(text: string, name: string): OracleIRAbility[] {
  return triggeredAbilities(text, name).filter((ability) =>
    /dies|put into a graveyard from anywhere/i.test(String(ability.triggerCondition || ability.text || '')),
  );
}

function moveSteps(ability: OracleIRAbility | undefined): MoveZoneStep[] {
  return ((ability?.steps || []) as OracleEffectStep[]).filter((step): step is MoveZoneStep => step.kind === 'move_zone');
}

function whatText(step: MoveZoneStep): string {
  const what = step.what as { kind?: string; text?: string; raw?: string };
  return String(what?.text || what?.raw || what?.kind || '').trim();
}

describe('death-to-library move_zone parse (shuffle / put on top or bottom / Nth from the top)', () => {
  it('parses "shuffle it into its owner\'s library" as move_zone of it to the owner\'s library', () => {
    const [ability] = diesAbilities(
      "When this creature dies, shuffle it into its owner's library.",
      'Library Warden',
    );
    expect(ability, 'expected a dies trigger').toBeTruthy();
    expect(String(ability.triggerCondition)).toMatch(/dies/i);
    const [move] = moveSteps(ability);
    expect(move, `steps=${JSON.stringify(ability.steps)}`).toBeTruthy();
    expect(whatText(move).toLowerCase()).toBe('it');
    expect(move.to).toBe('library');
    expect(String(move.toRaw)).toMatch(/its owner's library/i);
    expect(String(move.raw)).toMatch(/^shuffle it into its owner's library/i);
    expect(move.optional).not.toBe(true);
  });

  it('parses a named-card dies shuffle the same way (Alabaster Dragon)', () => {
    const [ability] = diesAbilities(
      "Flying\nWhen Alabaster Dragon dies, shuffle it into its owner's library.",
      'Alabaster Dragon',
    );
    const [move] = moveSteps(ability);
    expect(move, `steps=${JSON.stringify(ability?.steps)}`).toBeTruthy();
    expect(whatText(move).toLowerCase()).toBe('it');
    expect(move.to).toBe('library');
    expect(String(move.toRaw)).toMatch(/its owner's library/i);
    expect(String(move.raw)).toMatch(/shuffle it into its owner's library/i);
  });

  it('parses "put into a graveyard from anywhere" shuffle-into-library as the same move_zone', () => {
    const [ability] = diesAbilities(
      "When this creature is put into a graveyard from anywhere, shuffle it into its owner's library.",
      'Dread',
    );
    expect(String(ability?.triggerCondition)).toMatch(/graveyard from anywhere/i);
    const [move] = moveSteps(ability);
    expect(move).toBeTruthy();
    expect(whatText(move).toLowerCase()).toBe('it');
    expect(move.to).toBe('library');
    expect(String(move.toRaw)).toMatch(/its owner's library/i);
  });

  it('parses optional "you may shuffle it into its owner\'s library"', () => {
    const [ability] = diesAbilities(
      "Flying\nWhen Angel of Fury dies, you may shuffle it into its owner's library.",
      'Angel of Fury',
    );
    const [move] = moveSteps(ability);
    expect(move, `steps=${JSON.stringify(ability?.steps)}`).toBeTruthy();
    expect(move.optional).toBe(true);
    expect(whatText(move).toLowerCase()).toBe('it');
    expect(move.to).toBe('library');
    expect(String(move.toRaw)).toMatch(/its owner's library/i);
  });

  it('parses shuffle-into-library followed by scry 2 (Cavalier of Gales)', () => {
    const abilities = diesAbilities(
      "Flying\nWhen Cavalier of Gales enters, draw three cards, then put two cards from your hand on top of your library.\nWhen Cavalier of Gales dies, shuffle it into its owner's library, then scry 2.",
      'Cavalier of Gales',
    );
    expect(abilities.length, `dies abilities=${JSON.stringify(abilities)}`).toBe(1);
    const kinds = (abilities[0].steps || []).map((step) => step.kind);
    expect(kinds, `steps=${JSON.stringify(abilities[0].steps)}`).toEqual(['move_zone', 'scry']);
    const move = abilities[0].steps[0] as MoveZoneStep;
    expect(whatText(move).toLowerCase()).toBe('it');
    expect(move.to).toBe('library');
    expect(String(move.toRaw)).toMatch(/its owner's library/i);
    const scry = abilities[0].steps[1] as { kind: string; amount?: { value?: number } };
    expect(Number(scry.amount?.value)).toBe(2);
  });

  it('parses "put it on top of its owner\'s library"', () => {
    const [ability] = diesAbilities(
      "Flying\nWhen Dark Revenant dies, put it on top of its owner's library.",
      'Dark Revenant',
    );
    const [move] = moveSteps(ability);
    expect(move, `steps=${JSON.stringify(ability?.steps)}`).toBeTruthy();
    expect(whatText(move).toLowerCase()).toBe('it');
    expect(move.to).toBe('library');
    expect(String(move.toRaw)).toMatch(/top of its owner's library/i);
  });

  it('parses "put it on the bottom of its owner\'s library"', () => {
    const [ability] = diesAbilities(
      "When Fell Horseman dies, put it on the bottom of its owner's library.",
      'Fell Horseman',
    );
    const [move] = moveSteps(ability);
    expect(move, `steps=${JSON.stringify(ability?.steps)}`).toBeTruthy();
    expect(whatText(move).toLowerCase()).toBe('it');
    expect(move.to).toBe('library');
    expect(String(move.toRaw)).toMatch(/bottom of its owner's library/i);
  });

  it('parses optional "you may put it on top of its owner\'s library"', () => {
    const [ability] = diesAbilities(
      "When this creature dies, you may put it on top of its owner's library.",
      'Avenging Angel',
    );
    const [move] = moveSteps(ability);
    expect(move, `steps=${JSON.stringify(ability?.steps)}`).toBeTruthy();
    expect(move.optional).toBe(true);
    expect(move.to).toBe('library');
    expect(String(move.toRaw)).toMatch(/top of its owner's library/i);
  });

  it('parses "put it into its owner\'s library fifth from the top" as an indexed library move', () => {
    const [ability] = diesAbilities(
      "When this creature dies, put it into its owner's library fifth from the top.",
      'Grey Pilgrim',
    );
    const [move] = moveSteps(ability);
    expect(move, `steps=${JSON.stringify(ability?.steps)}`).toBeTruthy();
    expect(whatText(move).toLowerCase()).toBe('it');
    expect(move.to).toBe('library');
    expect(
      String(move.toRaw),
      `expected an intact "fifth from the top" destination; toRaw=${JSON.stringify(move.toRaw)} raw=${JSON.stringify(move.raw)}`,
    ).toMatch(/its owner's library fifth from the top/i);
    expect(String(move.raw)).toMatch(/fifth from the top/i);
  });
});
