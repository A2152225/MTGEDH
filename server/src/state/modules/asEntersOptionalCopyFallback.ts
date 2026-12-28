// server/src/state/modules/asEntersOptionalCopyFallback.ts
// Oracle-pattern fallback for optional "you may have this enter as a copy of
// any ..." replacements (Sculpting Steel, Mirror Image, Mirrormade, Copy
// Enchantment, Waxen Shapethief, and similar). Used when Oracle IR does not
// already produce a sufficiently specific copy_permanent requirement.
// Public: parseOptionalEntersAsCopyOracle, mergeOptionalEntersAsCopyFallback.

import { normalizeOraclePatternText } from './replacementEffectSpec-handlers/replacementEffectSpecOracleTextUtils.js';

export type OptionalEntersAsCopyFallback = {
  kind: 'copy_permanent';
  mandatory: false;
  reason: string;
  copyType: string;
  copyTypes: string[];
  controllerOnly: boolean;
  enterTappedIfCopied: boolean;
  copyFromGraveyard?: boolean;
};

const COPY_RE =
  /you may have (?:this (?:artifact|enchantment|creature|permanent|land|planeswalker)|.+?) enter(?:s)?(?:\s+tapped)? as a copy of (?:any )?([^.]+?)\./i;

function classify(raw: string): { copyType: string; copyTypes: string[]; controllerOnly: boolean; noun: string; copyFromGraveyard?: boolean } | null {
  const text = normalizeOraclePatternText(String(raw || '')).replace(/\u2019/g, "'").toLowerCase().trim();
  if (!text) return null;
  // Type words in "except ..." are the copy exception, not the thing being copied.
  const sourcePhrase = text.split(/,\s*except\b/)[0];
  // Body Double / Voq: copy a creature card in a graveyard. Exile/hand/library stay unsupported here.
  if (/\bgraveyard\b/.test(sourcePhrase) && /\bcreature\b/.test(sourcePhrase)) {
    return { copyType: 'creature', copyTypes: ['creature'], controllerOnly: false, noun: 'creature card', copyFromGraveyard: true };
  }
  if (/\b(?:exile|hand|library)\b/.test(sourcePhrase)) return null;
  const controllerOnly = /\byou control\b/.test(sourcePhrase);
  const nonland = /\bnonland\b/.test(sourcePhrase);
  const hasArtifact = /\bartifact\b/.test(sourcePhrase);
  const hasEnchantment = /\benchantment\b/.test(sourcePhrase);
  const hasCreature = /\bcreature\b/.test(sourcePhrase);
  const hasPlaneswalker = /\bplaneswalker\b/.test(sourcePhrase);
  const hasLand = /\bland\b/.test(sourcePhrase) && !nonland;
  const hasPermanent = /\bpermanent\b/.test(sourcePhrase);
  const types: string[] = [];
  if (hasArtifact) types.push('artifact');
  if (hasEnchantment) types.push('enchantment');
  if (hasCreature) types.push('creature');
  if (hasPlaneswalker) types.push('planeswalker');
  if (hasLand) types.push('land');
  if (!types.length && hasPermanent) {
    if (nonland) types.push('artifact', 'enchantment', 'creature', 'planeswalker', 'battle');
    else types.push('permanent');
  }
  if (!types.length) return null;
  let copyType = 'permanent';
  if (types.length === 1) copyType = types[0];
  else if (types.length === 2 && types.includes('artifact') && types.includes('enchantment')) {
    copyType = 'artifact-or-enchantment';
  }
  const noun = types.length === 1 ? types[0] : types.join(' or ');
  return { copyType, copyTypes: types, controllerOnly, noun };
}

export function parseOptionalEntersAsCopyOracle(oracleText: string): OptionalEntersAsCopyFallback | null {
  const text = normalizeOraclePatternText(String(oracleText || '')).replace(/\u2019/g, "'");
  const match = text.match(COPY_RE);
  if (!match) return null;
  const classified = classify(match[1] || '');
  if (!classified) return null;
  const enterTappedIfCopied = /enter(?:s)?\s+tapped\s+as\s+a\s+copy/i.test(text);
  const scope = classified.copyFromGraveyard
    ? `${classified.noun} in a graveyard`
    : classified.controllerOnly
      ? `${classified.noun} you control`
      : `${classified.noun} on the battlefield`;
  return {
    kind: 'copy_permanent',
    mandatory: false,
    reason: enterTappedIfCopied
      ? `You may have this enter tapped as a copy of any ${scope}`
      : `You may have this enter as a copy of any ${scope}`,
    copyType: classified.copyType,
    copyTypes: classified.copyTypes,
    controllerOnly: classified.controllerOnly,
    enterTappedIfCopied,
    ...(classified.copyFromGraveyard ? { copyFromGraveyard: true } : {}),
  };
}

export function mergeOptionalEntersAsCopyFallback<T extends { kind?: string }>(
  oracleText: string,
  requirements: T[],
): T[] {
  const fallback = parseOptionalEntersAsCopyOracle(oracleText);
  if (!fallback) return requirements;
  const without = (requirements || []).filter((req) => req.kind !== 'copy_permanent');
  return [...without, fallback as unknown as T];
}
