/**
 * Every CR 701 keyword action has a situation row. A new miss fails here.
 * A known miss stays listed in KNOWN_KEYWORD_ACTION_DEFECTS until its outcome is real.
 */
import { describe, expect, it } from 'vitest';
import { COMPREHENSIVE_RULES_KEYWORD_ABILITIES } from '../../rules-engine/src/comprehensiveRulesKeywordAbilities.js';
import {
  KEYWORD_ABILITIES_ON_A_BOARD,
  keywordAbilitiesStillNeedingABoard,
} from '../src/keywordSituation/keywordAbilityBoards.js';
import {
  KNOWN_KEYWORD_ACTION_DEFECTS,
  keywordActionSituationSummary,
} from '../src/keywordSituation/runKeywordActionSituations.js';

describe('keyword action situations', () => {
  const summary = keywordActionSituationSummary();

  it('has a row for every keyword action', () => {
    expect(summary.missing).toEqual([]);
  });

  it('fails only on the known misses', () => {
    expect(summary.unexpected.map((row) => `${row.name}: ${row.detail}`)).toEqual([]);
    expect(summary.fixed).toEqual([]);
    expect(summary.failed.map((row) => row.name).sort()).toEqual([...KNOWN_KEYWORD_ACTION_DEFECTS].sort());
  });

  it('does not drop a keyword ability that already has a board', () => {
    const names = KEYWORD_ABILITIES_ON_A_BOARD.map((entry) => entry.name);
    expect(new Set(names).size).toBe(names.length);
    for (const name of names) {
      expect(COMPREHENSIVE_RULES_KEYWORD_ABILITIES, name).toContain(name);
    }
    expect(keywordAbilitiesStillNeedingABoard()).not.toEqual(expect.arrayContaining(names));
  });
});
