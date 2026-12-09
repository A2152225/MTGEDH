/**
 * Keyword abilities (CR 702) that already have a situation board.
 * Combat evasion, damage, and targeting: keyword-situation-boards.unit.test.ts.
 * Declare attackers and declare blockers: keyword-combat-declaration.integration.test.ts.
 * A name missing from this list still needs a board. The situation report prints that list.
 */
import { COMPREHENSIVE_RULES_KEYWORD_ABILITIES } from '../../../rules-engine/src/comprehensiveRulesKeywordAbilities.js';

export const KEYWORD_ABILITIES_ON_A_BOARD: readonly { name: string; board: string }[] = [
  { name: 'flying', board: 'keyword-situation-boards' },
  { name: 'reach', board: 'keyword-situation-boards' },
  { name: 'shadow', board: 'keyword-situation-boards' },
  { name: 'horsemanship', board: 'keyword-situation-boards' },
  { name: 'protection', board: 'keyword-situation-boards' },
  { name: 'landwalk', board: 'keyword-situation-boards' },
  { name: 'defender', board: 'keyword-situation-boards' },
  { name: 'haste', board: 'keyword-situation-boards' },
  { name: 'vigilance', board: 'keyword-situation-boards' },
  { name: 'deathtouch', board: 'keyword-situation-boards' },
  { name: 'lifelink', board: 'keyword-situation-boards' },
  { name: 'trample', board: 'keyword-situation-boards' },
  { name: 'first strike', board: 'keyword-situation-boards' },
  { name: 'double strike', board: 'keyword-situation-boards' },
  { name: 'infect', board: 'keyword-situation-boards' },
  { name: 'wither', board: 'keyword-situation-boards' },
  { name: 'toxic', board: 'keyword-situation-boards' },
  { name: 'hexproof', board: 'keyword-situation-boards' },
  { name: 'shroud', board: 'keyword-situation-boards' },
  { name: 'ward', board: 'keyword-situation-boards' },
  { name: 'exalted', board: 'keyword-combat-declaration' },
  { name: 'mentor', board: 'keyword-combat-declaration' },
  { name: 'training', board: 'keyword-combat-declaration' },
  { name: 'boast', board: 'keyword-combat-declaration' },
  { name: 'myriad', board: 'keyword-combat-declaration' },
  { name: 'fear', board: 'keyword-combat-declaration' },
  { name: 'intimidate', board: 'keyword-combat-declaration' },
  { name: 'skulk', board: 'keyword-combat-declaration' },
  { name: 'menace', board: 'keyword-combat-declaration' },
];

export function keywordAbilitiesStillNeedingABoard(): string[] {
  const covered = new Set(KEYWORD_ABILITIES_ON_A_BOARD.map((entry) => entry.name));
  return COMPREHENSIVE_RULES_KEYWORD_ABILITIES.filter((name) => !covered.has(name));
}
