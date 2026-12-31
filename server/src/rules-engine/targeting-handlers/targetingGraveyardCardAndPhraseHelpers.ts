// Extracted from targetingParseTargetRequirements.ts (file-size split, no behavior change).
// Graveyard card target type helpers, target type phrase parsing, and requiresTargeting.

import { isCreatureTypeWord } from '../../../../shared/src/creatureTypes.js';
import { inferManaValueConstraintFromText, type DynamicManaValueContext } from '../../state/modules/graveyard-mana-value.js';
import { stripTargetTypeRestrictionSuffix } from './targetingParseTargetRequirementRestrictions.js';

export function buildGraveyardCardTargetType(rawTargetType: string | undefined): string {
  const normalized = String(rawTargetType || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '_');
  return normalized ? `graveyard_${normalized}_card` : 'graveyard_card';
}

export function isPermanentCardTypeLine(typeLine: string): boolean {
  return typeLine.includes('artifact')
    || typeLine.includes('battle')
    || typeLine.includes('creature')
    || typeLine.includes('enchantment')
    || typeLine.includes('land')
    || typeLine.includes('planeswalker');
}

export function escapeTargetTypeWord(value: string): string {
  return String(value || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function matchesCompoundGraveyardCardTargetType(typeLine: string, rawRequirement: string): boolean {
  const requirements = String(rawRequirement || '')
    .split('_')
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);

  if (requirements.length === 0) {
    return false;
  }

  return requirements.every((requirement) => {
    switch (requirement) {
      case 'permanent':
        return isPermanentCardTypeLine(typeLine);
      case 'nonland':
        return !/\bland\b/i.test(typeLine);
      case 'noncreature':
        return !/\bcreature\b/i.test(typeLine);
      case 'historic':
        return /\bartifact\b/i.test(typeLine) || /\blegendary\b/i.test(typeLine) || /\bsaga\b/i.test(typeLine);
      default: {
        const nonMatch = requirement.match(/^non(legendary|artifact|enchantment|aura|basic|planeswalker|saga|battle|instant|sorcery|historic)$/);
        if (nonMatch) {
          return !matchesCompoundGraveyardCardTargetType(typeLine, nonMatch[1]);
        }
        return new RegExp(`\\b${escapeTargetTypeWord(requirement)}\\b`, 'i').test(typeLine);
      }
    }
  });
}

export function matchesGraveyardCardTargetType(card: any, rawTargetType: string): boolean {
  const targetType = String(rawTargetType || '').trim().toLowerCase();
  const typeLine = String(card?.type_line || '').toLowerCase();

  // Generic non-<subtype> exclusion (e.g. "graveyard_non-dragon_creature_card",
  // "graveyard_non-zombie_card"). The subtype must NOT appear anywhere in the
  // card's type line; the remaining tokens (if any) form the base requirement.
  const nonSubtypeMatch = targetType.match(/^graveyard_non-([a-z][a-z0-9'-]*)(?:_(.+?))?_card$/);
  if (nonSubtypeMatch) {
    const excludedSubtype = String(nonSubtypeMatch[1] || '').toLowerCase();
    if (excludedSubtype && typeLine.includes(excludedSubtype)) return false;
    const remainder = String(nonSubtypeMatch[2] || '').trim();
    if (!remainder) return true;
    return matchesGraveyardCardTargetType(card, `graveyard_${remainder}_card`);
  }

  switch (targetType) {
    case 'graveyard_card':
      return true;
    case 'graveyard_permanent_card':
      return isPermanentCardTypeLine(typeLine);
    case 'graveyard_battle_card':
      return typeLine.includes('battle');
    case 'graveyard_creature_card':
      return typeLine.includes('creature');
    case 'graveyard_artifact_card':
      return typeLine.includes('artifact');
    case 'graveyard_enchantment_card':
      return typeLine.includes('enchantment');
    case 'graveyard_land_card':
      return typeLine.includes('land');
    case 'graveyard_instant_card':
      return typeLine.includes('instant');
    case 'graveyard_sorcery_card':
      return typeLine.includes('sorcery');
    case 'graveyard_planeswalker_card':
      return typeLine.includes('planeswalker');
    case 'graveyard_nonland_card':
      return !typeLine.includes('land');
    case 'graveyard_noncreature_card':
      return !typeLine.includes('creature');
    default:
      {
        const compoundMatch = targetType.match(/^graveyard_(.+)_card$/);
        if (!compoundMatch?.[1]) {
          return false;
        }
        return matchesCompoundGraveyardCardTargetType(typeLine, compoundMatch[1]);
      }
  }
}

export function buildGraveyardCardTargetTypes(rawTargetType: string | undefined): string[] {
  const normalized = String(rawTargetType || '').trim().toLowerCase();
  if (!normalized) {
    return ['graveyard_card'];
  }

  const hasListSeparators = /,|\bor\b|\band\/or\b/i.test(normalized);
  if (!hasListSeparators) {
    return [buildGraveyardCardTargetType(normalized)];
  }

  const matchedTypes = Array.from(new Set(
    (normalized.match(/\b(?:permanent|battle|creature|artifact|enchantment|land|instant|sorcery|planeswalker|nonland|noncreature)\b/g) || [])
      .map((piece) => piece.trim().toLowerCase())
      .filter(Boolean)
  ));

  if (matchedTypes.length === 0) {
    return [buildGraveyardCardTargetType(normalized)];
  }

  return matchedTypes.map((typeName) => buildGraveyardCardTargetType(typeName));
}

export function buildGraveyardCardTargetDescription(
  rawTargetType: string,
  scope: 'your' | 'opponent' | 'any',
  prefix: string,
): string {
  const typeLabel = rawTargetType ? `${rawTargetType} card` : 'card';
  const graveyardLabel = scope === 'your' ? 'your graveyard' : scope === 'opponent' ? "an opponent's graveyard" : 'a graveyard';
  return `${prefix} ${typeLabel} in ${graveyardLabel}`;
}

export function buildManaValueConstraintSuffix(exactManaValue?: number, maxManaValue?: number, minManaValue?: number): string {
  if (typeof exactManaValue === 'number' && Number.isFinite(exactManaValue)) {
    return ` with mana value ${exactManaValue}`;
  }
  if (typeof maxManaValue === 'number' && Number.isFinite(maxManaValue)) {
    return ` with mana value ${maxManaValue} or less`;
  }
  if (typeof minManaValue === 'number' && Number.isFinite(minManaValue)) {
    return ` with mana value ${minManaValue} or greater`;
  }
  return '';
}

export function buildManaValueConstraintFromClause(rawClause: string | undefined, context?: DynamicManaValueContext): { targetFilterExactManaValue?: number; targetFilterMinManaValue?: number; targetFilterMaxManaValue?: number } {
  const clauseText = String(rawClause || '').trim();
  if (!clauseText) {
    return {};
  }

  return inferManaValueConstraintFromText(clauseText, context);
}

const KNOWN_TARGET_TYPE_PATTERN = /\b(?:nonland\s+permanents?|noncreature\s+permanents?|noncreature\s+spells?|creature\s+spells?|instant\s+or\s+sorcery\s+spells?|instant\s+spells?|sorcery\s+spells?|nonland|noncreature|permanents?|creatures?|artifacts?|enchantments?|lands?|battles?|planeswalkers?|players?|opponents?|spells?)\b/gi;

export function canonicalizeParsedTargetType(raw: string): string {
  return String(raw || '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/s$/, '');
}

export function parseTargetTypePhrase(rawTargetType: string | undefined): string[] {
  const normalized = stripTargetTypeRestrictionSuffix(String(rawTargetType || '')
    .toLowerCase()
    .replace(/\band\/or\b/g, 'or')
    .replace(/[.,]/g, ' ')
    .replace(/\btarget\b/g, ' ')
    .replace(/\bthat player controls\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim());

  if (!normalized) return [];

  KNOWN_TARGET_TYPE_PATTERN.lastIndex = 0;
  const knownTypes = Array.from(new Set(
    (normalized.match(KNOWN_TARGET_TYPE_PATTERN) || [])
      .map((entry) => canonicalizeParsedTargetType(entry))
      .filter(Boolean),
  ));
  if (knownTypes.length > 0) return knownTypes;

  const pieces = normalized
    .split(/\s+or\s+/)
    .map((piece) => piece.trim())
    .filter(Boolean);

  return pieces.length > 0 ? pieces : [normalized];
}

/**
 * Detect if a spell requires targets based on oracle text
 * This is a comprehensive check that looks for ANY "target" pattern in the spell text
 * 
 * MTG Rules 601.2c: The player announces targets for the spell.
 * Targets must be chosen before costs are paid.
 */
export function requiresTargeting(oracleText?: string): boolean {
  if (!oracleText) return false;
  const t = oracleText.toLowerCase();
  
  // Skip if this is an enchant aura (handled separately)
  if (/^enchant\s+/.test(t)) return false;
  
  // Check for "target" keyword followed by a valid target type
  // This catches ALL spells that require targets
  const targetPatterns = [
    /target\s+(?:(?:tapped|untapped|attacking or blocking|attacking|blocking)\s+)?(?:creature|permanent|artifact|enchantment|land|battle|player|opponent|planeswalker)/i,
    /any\s+target/i,
    /target\s+spell/i,
    /target\s+(?:instant|sorcery)(?:\s+or\s+(?:instant|sorcery))?\s+spell/i,
    /counter\s+target\s+(?:instant|sorcery|spell|activated|triggered)/i,
    /target\s+(?:(?:activated|triggered)\s+or\s+(?:activated|triggered)\s+ability|(?:activated|triggered)\s+ability)/i,
    /target\s+ability\b/i,
    /up\s+to\s+\w+\s+target/i,
    /target\s+(?:nonland|noncreature|nonartifact)/i,
    /target\s+(?:non\w+[\s,]+)+permanent/i,
    /each\s+target/i,
  ];
  
  return targetPatterns.some(pattern => pattern.test(t));
}
