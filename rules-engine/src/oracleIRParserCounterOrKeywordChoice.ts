/**
 * Origin parent: oracleIRParserSimpleActionCounterSearch.ts
 * Cluster: "put a counter on <subject> or <subject> gains <keyword>, <keyword>, or <keyword>".
 * Public entry: tryParseCounterOrKeywordChoiceClause.
 */

import type { OracleEffectStep } from './oracleIR';
import { isGrantableKeywordAbility } from './comprehensiveRulesKeywordAbilities.js';
import { parseObjectSelector } from './oracleIRParserUtils';
import { normalizeCounterName } from './oracleIRParserSacrificeHelpers';
import type { SimpleActionClauseParseArgs } from './oracleIRParserSimpleActionHelpers';

const INDEFINITE_REMINDER = /\s*\(\s*this\s+effect\s+lasts\s+indefinitely\.?\s*\)\s*$/i;

function splitKeywordChoices(gainsRaw: string): string[][] | null {
  const alternatives = String(gainsRaw || '')
    .replace(/[.]+$/g, '')
    .trim()
    .split(/\s*,\s*or\s+|\s+or\s+|,\s*/i)
    .map((part) => part.trim())
    .filter(Boolean);
  if (alternatives.length === 0) return null;

  const groups: string[][] = [];
  for (const alternative of alternatives) {
    const keywords = alternative
      .split(/\s+and\s+/i)
      .map((part) => part.trim().toLowerCase())
      .filter(Boolean);
    if (keywords.length === 0 || keywords.some((keyword) => !isGrantableKeywordAbility(keyword))) return null;
    groups.push(keywords);
  }
  return groups;
}

export function tryParseCounterOrKeywordChoiceClause(
  args: SimpleActionClauseParseArgs,
): OracleEffectStep | null {
  const clause = String(args.clause || '')
    .replace(INDEFINITE_REMINDER, '')
    .replace(/[.]+$/g, '')
    .trim();
  const match = clause.match(
    /^put\s+(a|an|one)\s+(.+?)\s+counters?\s+on\s+(.+?)\s+or\s+\3\s+gains?\s+(.+)$/i,
  );
  if (!match) return null;

  const subject = String(match[3] || '').trim();
  const keywordGroups = splitKeywordChoices(String(match[4] || ''));
  if (!subject || !keywordGroups || keywordGroups.length === 0) return null;

  const counter = normalizeCounterName(String(match[2] || ''));
  const counterLabel = `Put a ${counter} counter on ${subject}`;
  const counterStep = {
    kind: 'add_counter' as const,
    amount: { kind: 'number' as const, value: 1 },
    counter,
    target: parseObjectSelector(subject),
    raw: counterLabel,
  };
  const keywordModes = keywordGroups.map((keywords) => {
    const label = `${subject} gains ${keywords.join(' and ')}`;
    return {
      label,
      raw: label,
      steps: [{
        kind: 'grant_temporary_ability' as const,
        target: parseObjectSelector(subject),
        abilities: keywords,
        duration: 'indefinite' as const,
        raw: label,
      }],
    };
  });

  return args.withMeta({
    kind: 'choose_mode',
    minModes: 1,
    maxModes: 1,
    modes: [
      { label: counterLabel, raw: counterLabel, steps: [counterStep] },
      ...keywordModes,
    ],
    raw: String(args.rawClause || clause).replace(INDEFINITE_REMINDER, '').trim(),
  } as unknown as OracleEffectStep);
}
