// Split compound add_counter targets the clause parser kept whole:
//   "put five +1/+1 counters on X and five loyalty counters on Y"  -> two add_counter steps (Ajani Unyielding, Drillworks Mole)
//   "put a charge counter on X or remove one from it"               -> choose_mode add/remove (Jinxed Choker, Plague Boiler)
//   "put a +1/+1 counter on this permanent and <action>"           -> add_counter + parsed action (Fractal Harness)
// Public entry: splitCompoundAddCounterStep (used by oracleIRParserPostprocessAddCounterGainLifeSplit.ts).

import type { OracleEffectStep } from './oracleIR.js';
import { parseObjectSelector } from './oracleIRParserUtils.js';
import { normalizeCounterName } from './oracleIRParserSacrificeHelpers.js';
import { parseCounterQuantity } from './oracleIRParserSimpleActionHelpers.js';
import { tryParseSimpleActionClause } from './oracleIRParserSimpleActionClauses.js';

const AMOUNT = '(?:a|an|\\d+|x|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)';
const SIMPLE_OBJECT = /^(?:~|it|them|this [a-z]+|that [a-z]+|target [a-z ,'-]+)$/i;

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function withTarget(step: any, text: string, raw: string): OracleEffectStep {
  return { ...step, target: parseObjectSelector(text), raw } as OracleEffectStep;
}

export function splitCompoundAddCounterStep(step: OracleEffectStep): OracleEffectStep[] | null {
  if (step.kind !== 'add_counter') return null;
  const addStep = step as any;
  const targetText = String(addStep.target?.text || '').trim().replace(/[.]+$/, '');
  if (!targetText || addStep.target?.kind !== 'raw') return null;
  const counter = String(addStep.counter || '');
  const raw = String(addStep.raw || '').trim();
  const rawHead = raw.replace(new RegExp('\\s+on\\s+' + escapeRegExp(targetText) + '\\.?$', 'i'), '');

  const second = targetText.match(new RegExp('^(.+?)\\s+and\\s+(' + AMOUNT + ')\\s+(?:(.+?)\\s+)?counters?\\s+on\\s+(.+)$', 'i'));
  // Both halves targeted (Filigree Vector): targets are chosen for the whole clause; leave it to that path.
  if (second && !/\btarget\b/i.test(second[1])) {
    const firstTarget = second[1].trim();
    const secondCounter = second[3] ? normalizeCounterName(second[3]) : counter;
    const secondRaw = `put ${second[2]} ${second[3] || counter} counter${/^(?:a|an|one)$/i.test(second[2]) ? '' : 's'} on ${second[4].trim()}`;
    return [
      withTarget(addStep, firstTarget, `${rawHead} on ${firstTarget}`),
      { kind: 'add_counter', amount: parseCounterQuantity(second[2]), counter: secondCounter, target: parseObjectSelector(second[4].trim()), raw: secondRaw } as OracleEffectStep,
    ];
  }

  const removeChoice = targetText.match(/^(.+?)\s+or\s+remove\s+(?:a|an|one)(?:\s+(.+?)\s+counter)?\s+from\s+(?:it|them)$/i);
  if (removeChoice && SIMPLE_OBJECT.test(removeChoice[1].trim())) {
    const subject = removeChoice[1].trim();
    const removeCounter = removeChoice[2] ? normalizeCounterName(removeChoice[2]) : counter;
    if (removeCounter !== counter) return null;
    const addLabel = `${rawHead} on ${subject}`;
    const removeLabel = `remove a ${counter} counter from ${subject}`;
    return [{
      kind: 'choose_mode',
      minModes: 1,
      maxModes: 1,
      modes: [
        { label: addLabel, raw: addLabel, steps: [withTarget(addStep, subject, addLabel)] },
        { label: removeLabel, raw: removeLabel, steps: [{ kind: 'remove_counter', amount: { kind: 'number', value: 1 }, counter, target: parseObjectSelector(subject), raw: removeLabel }] },
      ],
      raw,
    } as unknown as OracleEffectStep];
  }

  const action = targetText.match(/^(.+?)\s+and\s+(.+)$/i);
  if (action && SIMPLE_OBJECT.test(action[1].trim())) {
    const clause = action[2].trim();
    const attach = clause.match(/^attach\s+(.+?)\s+to\s+(.+)$/i);
    const parsed = attach
      ? ({ kind: 'attach', attachment: parseObjectSelector(attach[1].trim()), to: parseObjectSelector(attach[2].trim()), raw: clause } as OracleEffectStep)
      : tryParseSimpleActionClause({ clause, rawClause: clause, withMeta: (s) => s });
    if (!parsed || parsed.kind === 'unknown' || parsed.kind === 'add_counter') return null;
    const subject = action[1].trim();
    return [withTarget(addStep, subject, `${rawHead} on ${subject}`), parsed];
  }
  return null;
}
