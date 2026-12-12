// Origin parent: targetingParseTargetRequirements.ts
// Cluster: "each of X targets" (Firestorm) — exactly that many any-targets.
// Public entry: parseEachOfCountedTargets.

const COUNT_WORDS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5 };

export function parseEachOfCountedTargets(oracleText: string): {
  needsTargets: true;
  targetTypes: string[];
  minTargets: number;
  maxTargets: number;
  minTargetsIsX?: boolean;
  maxTargetsIsX?: boolean;
  targetDescription: string;
} | null {
  const match = oracleText.match(/\beach of\s+(x|\d+|one|two|three|four|five)\s+targets?\b(?!\s+[a-z])/i);
  if (!match) return null;
  const numWord = String(match[1] || '').toLowerCase();
  const isXCount = numWord === 'x';
  const count = isXCount ? 0 : (COUNT_WORDS[numWord] ?? (parseInt(numWord, 10) || 1));
  return {
    needsTargets: true,
    targetTypes: ['any'],
    minTargets: isXCount ? 0 : count,
    maxTargets: isXCount ? 0 : count,
    targetDescription: `each of ${numWord} targets`,
    ...(isXCount ? { minTargetsIsX: true, maxTargetsIsX: true } : {}),
  };
}
