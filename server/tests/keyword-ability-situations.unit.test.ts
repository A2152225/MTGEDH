/**
 * Every CR 702 keyword ability has a situation row. A new miss fails here.
 * A known miss stays listed in KNOWN_KEYWORD_ABILITY_DEFECTS until its outcome is real.
 */
import { describe, expect, it } from 'vitest';
import { COMPREHENSIVE_RULES_KEYWORD_ABILITIES } from '../../rules-engine/src/comprehensiveRulesKeywordAbilities.js';
import { KEYWORD_ABILITIES_ON_A_BOARD } from '../src/keywordSituation/keywordAbilityBoards.js';
import { ABILITY_SITUATION_SPECS } from '../src/keywordSituation/keywordAbilitySituationSpecs.js';
import {
  KNOWN_KEYWORD_ABILITY_DEFECTS,
  keywordAbilitySituationSummary,
} from '../src/keywordSituation/runKeywordAbilitySituations.js';

describe('keyword ability situations', () => {
  const summary = keywordAbilitySituationSummary();

  it('has a row for every keyword ability', () => {
    expect(summary.missing).toEqual([]);
    const specNames = ABILITY_SITUATION_SPECS.map((spec) => spec.split('|')[0]);
    const boardNames = KEYWORD_ABILITIES_ON_A_BOARD.map((entry) => entry.name);
    const covered = new Set([...specNames, ...boardNames]);
    expect(COMPREHENSIVE_RULES_KEYWORD_ABILITIES.filter((name) => !covered.has(name))).toEqual([]);
    expect(new Set(specNames).size).toBe(specNames.length);
  });

  it('fails only on the known misses', () => {
    expect(summary.unexpected.map((row) => `${row.name}: ${row.detail}`)).toEqual([]);
    expect(summary.fixed).toEqual([]);
    expect(summary.failed.map((row) => row.name).sort()).toEqual([...KNOWN_KEYWORD_ABILITY_DEFECTS].sort());
  });
});
