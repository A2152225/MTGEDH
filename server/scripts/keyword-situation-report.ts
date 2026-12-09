/**
 * Keyword situation report for bug hunting.
 *
 * From server/: npm run keyword:situations
 *
 * Exits 1 when a keyword action's outcome is missed. Prints keyword abilities
 * that still have no board. Known action misses are the work list; a miss that
 * is not in that list also fails server/tests/keyword-action-situations.unit.test.ts.
 */
import {
  keywordActionSituationSummary,
} from '../src/keywordSituation/runKeywordActionSituations.js';
import {
  KEYWORD_ABILITIES_ON_A_BOARD,
  keywordAbilitiesStillNeedingABoard,
} from '../src/keywordSituation/keywordAbilityBoards.js';

const summary = keywordActionSituationSummary();
const passed = summary.results.filter((row) => row.ok);
const needing = keywordAbilitiesStillNeedingABoard();

console.log(`keyword actions: ${passed.length} pass, ${summary.failed.length} miss`);
for (const row of summary.failed) {
  console.log(`  miss ${row.name}: ${row.detail}`);
}
console.log(`keyword abilities on a board: ${KEYWORD_ABILITIES_ON_A_BOARD.length}`);
console.log(`keyword abilities still needing a board: ${needing.length}`);
if (needing.length > 0) {
  console.log(`  ${needing.join(', ')}`);
}

if (summary.failed.length > 0 || summary.missing.length > 0) {
  process.exit(1);
}
