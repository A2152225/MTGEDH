// server/src/rules-engine/targeting-handlers/targetingSpellOrPermanentUnion.ts
// Origin parent: server/src/rules-engine/targeting-handlers/targetingParseTargetRequirements.ts
// Cluster moved: the "target spell or nonland permanent" cast requirement, plus
//   "target spell or permanent" (Jeskai Revelation).
// Public entry symbols: matchSpellOrPermanentUnionTarget.
// Must run before the generic "target spell" matcher, which would drop the permanent.

export function matchSpellOrPermanentUnionTarget(text: string): {
  needsTargets: true;
  targetTypes: string[];
  minTargets: number;
  maxTargets: number;
  targetDescription: string;
  targetControllerConstraint?: 'you' | 'opponent';
} | null {
  const source = String(text || '');
  const nonland = source.match(
    /target\s+spell\s+or\s+nonland\s+permanent(?:\s+(an\s+opponent\s+controls|you\s+control))?/i,
  );
  if (nonland) {
    const scope = String(nonland[1] || '').trim().toLowerCase();
    return {
      needsTargets: true,
      targetTypes: ['spell', 'nonland permanent'],
      minTargets: 1,
      maxTargets: 1,
      targetDescription: `target spell or nonland permanent${scope ? ` ${scope}` : ''}`,
      ...(scope === 'you control' ? { targetControllerConstraint: 'you' as const } : {}),
      ...(scope === 'an opponent controls' ? { targetControllerConstraint: 'opponent' as const } : {}),
    };
  }

  const permanent = source.match(
    /target\s+spell\s+or\s+permanent(?:\s+(an\s+opponent\s+controls|you\s+control))?/i,
  );
  if (!permanent) return null;
  const scope = String(permanent[1] || '').trim().toLowerCase();
  return {
    needsTargets: true,
    targetTypes: ['spell', 'permanent'],
    minTargets: 1,
    maxTargets: 1,
    targetDescription: `target spell or permanent${scope ? ` ${scope}` : ''}`,
    ...(scope === 'you control' ? { targetControllerConstraint: 'you' as const } : {}),
    ...(scope === 'an opponent controls' ? { targetControllerConstraint: 'opponent' as const } : {}),
  };
}
