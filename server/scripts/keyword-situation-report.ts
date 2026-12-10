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
  keywordAbilitySituationSummary,
} from '../src/keywordSituation/runKeywordAbilitySituations.js';

const actions = keywordActionSituationSummary();
const abilities = keywordAbilitySituationSummary();
const actionsPassed = actions.results.filter((row) => row.ok);
const abilitiesPassed = abilities.results.filter((row) => row.ok);

console.log(`keyword actions: ${actionsPassed.length} pass, ${actions.failed.length} miss`);
for (const row of actions.failed) {
  console.log(`  miss ${row.name}: ${row.detail}`);
}
console.log(`keyword abilities: ${abilitiesPassed.length} pass, ${abilities.failed.length} miss`);
for (const row of abilities.failed) {
  console.log(`  miss ${row.name}: ${row.detail}`);
}

if (
  actions.failed.length > 0 || actions.missing.length > 0
  || abilities.failed.length > 0 || abilities.missing.length > 0
) {
  process.exit(1);
}
