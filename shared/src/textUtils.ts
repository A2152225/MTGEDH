/**
 * Shared utility functions for parsing text
 */

/**
 * Word to number mapping for parsing oracle text
 * Supports common English number words used in Magic cards
 */
export const WORD_TO_NUMBER: Readonly<Record<string, number>> = {
  'zero': 0,
  'one': 1, 'two': 2, 'three': 3, 'four': 4, 'five': 5,
  'six': 6, 'seven': 7, 'eight': 8, 'nine': 9, 'ten': 10,
  'eleven': 11, 'twelve': 12, 'thirteen': 13, 'fourteen': 14, 'fifteen': 15,
  'sixteen': 16, 'seventeen': 17, 'eighteen': 18, 'nineteen': 19, 'twenty': 20,
  'thirty': 30,
  'a': 1, 'an': 1,
};

/** Longest word first so "thirteen" is not consumed as "three". Covers thirteen through twenty. */
export const NUMBER_WORD_PATTERN = Object.keys(WORD_TO_NUMBER)
  .sort((a, b) => b.length - a.length)
  .join('|');

/** Word or digits to a number. "thirteen" is 13 and "twenty" is 20. Unknown text returns null. */
export function parseNumberWord(text: string): number | null {
  const lower = String(text || '').trim().toLowerCase();
  if (!lower) return null;
  if (Object.prototype.hasOwnProperty.call(WORD_TO_NUMBER, lower)) return WORD_TO_NUMBER[lower];
  if (/^\d+$/.test(lower)) {
    const value = parseInt(lower, 10);
    return Number.isFinite(value) ? value : null;
  }
  return null;
}

/**
 * Parse a number from text (supports both numeric and word forms).
 * @param text The text to parse (e.g., "three", "thirteen", "20")
 * @param defaultValue Value to return if parsing fails (default: 1)
 */
export function parseNumberFromText(text: string, defaultValue: number = 1): number {
  return parseNumberWord(text) ?? defaultValue;
}

/**
 * Types of permanents that can be sacrificed
 */
export type SacrificeType = 'creature' | 'artifact' | 'enchantment' | 'land' | 'permanent' | 'nonland_permanent' | 'self' | 'artifact_or_creature';

/**
 * Result of parsing sacrifice requirements from a cost string
 */
export interface SacrificeCostInfo {
  requiresSacrifice: boolean;
  sacrificeType?: SacrificeType;
  sacrificeCount?: number;
  /**
   * For creature subtypes like Soldier, Goblin, etc.
   * If set, the sacrifice must be a creature of this subtype.
   * This is used for cards like "Sacrifice a Soldier" or "Sacrifice a Goblin".
   */
  creatureSubtype?: string;
  /**
   * Whether the sacrifice must be "other" permanents (not the source itself)
   * Example: "Sacrifice two other artifacts and/or creatures"
   */
  mustBeOther?: boolean;
}

/** Artifact subtypes named by "sacrifice a Food/Clue/Treasure/…" costs. */
export const SACRIFICE_ARTIFACT_SUBTYPES = ['food', 'clue', 'treasure', 'blood', 'gold', 'map', 'junk', 'powerstone', 'role'] as const;

const SACRIFICE_COUNT = String.raw`\d+|${NUMBER_WORD_PATTERN}`;
/** "untapped" and a color word sit between the count and the card type. */
const SACRIFICE_MOD = String.raw`(?:(?:un)?tapped\s+)?(?:(?:white|blue|black|red|green|colorless)\s+)?`;

/**
 * Parse sacrifice requirements from a cost string
 * Detects patterns like "Sacrifice a creature", "Sacrifice an artifact", etc.
 * Also handles creature subtypes like "Sacrifice a Soldier".
 * Handles compound types like "artifacts and/or creatures".
 *
 * @param costStr The cost portion of an activated ability (e.g., "Sacrifice a creature")
 * @returns Information about the sacrifice requirement
 */
export function parseSacrificeCost(costStr: string): SacrificeCostInfo {
  const lowerCost = costStr.toLowerCase();
  
  if (!/\bsacrifice\b/i.test(costStr)) {
    return { requiresSacrifice: false };
  }
  
  const result: SacrificeCostInfo = { requiresSacrifice: true };
  
  // Check for "other" modifier, including singular "another".
  result.mustBeOther = new RegExp(String.raw`sacrifice\s+(?:(?:${SACRIFICE_COUNT})\s+other\b|another\b)`, 'i').test(lowerCost);
  
  // "Sacrifice ~" or "sacrifice this" = sacrifice self
  if (lowerCost.includes('sacrifice ~') || lowerCost.includes('sacrifice this')) {
    result.sacrificeType = 'self';
    return result;
  }
  
  // Handle compound types: "artifacts and/or creatures" (Mondrak, Dominus pattern)
  // Pattern structure:
  //   - "sacrifice" keyword
  //   - count: number (1-5) or "a/an"
  //   - optional "other" modifier
  //   - type combination: "artifacts and/or creatures" OR "creatures and/or artifacts"
  // Examples: "Sacrifice two other artifacts and/or creatures"
  const artifactOrCreatureMatch = lowerCost.match(
    new RegExp(String.raw`sacrifice\s+(${SACRIFICE_COUNT})\s+(?:other\s+)?(?:artifacts?\s+and\/or\s+creatures?|creatures?\s+and\/or\s+artifacts?)`, 'i'),
  );
  if (artifactOrCreatureMatch) {
    result.sacrificeType = 'artifact_or_creature';
    result.sacrificeCount = parseNumberFromText(artifactOrCreatureMatch[1]);
    return result;
  }

  // Singular compound types: "sacrifice an artifact or creature".
  const singularArtifactOrCreatureMatch = lowerCost.match(
    new RegExp(String.raw`sacrifice\s+(${SACRIFICE_COUNT})\s+(?:other\s+)?(?:artifacts?\s+or\s+creatures?|creatures?\s+or\s+artifacts?)`, 'i'),
  );
  if (singularArtifactOrCreatureMatch) {
    result.sacrificeType = 'artifact_or_creature';
    result.sacrificeCount = parseNumberFromText(singularArtifactOrCreatureMatch[1]);
    return result;
  }
  
  const typedSacrifice = (typeName: string) => new RegExp(
    String.raw`sacrifice\s+(?:a|an|another|\d+|one|two|three|four|five|six|seven|eight|nine|ten)\s+${SACRIFICE_MOD}${typeName}\b`,
    'i',
  );
  // "Sacrifice a/an X" patterns - first check for permanent types.
  // A color or "untapped" may sit between the article and the type.
  if (typedSacrifice('creature').test(lowerCost)) {
    result.sacrificeType = 'creature';
  } else if (typedSacrifice('artifact').test(lowerCost)) {
    result.sacrificeType = 'artifact';
  } else if (typedSacrifice('enchantment').test(lowerCost)) {
    result.sacrificeType = 'enchantment';
  } else if (typedSacrifice('land').test(lowerCost)) {
    result.sacrificeType = 'land';
  } else if (typedSacrifice('nonland\\s+permanent').test(lowerCost)) {
    result.sacrificeType = 'nonland_permanent';
  } else if (typedSacrifice('permanent').test(lowerCost)) {
    result.sacrificeType = 'permanent';
  } else {
    // Check for creature subtypes dynamically using regex
    // Pattern: "Sacrifice a/an [Subtype]" where Subtype is a capitalized word
    // Examples: "Sacrifice a Soldier", "Sacrifice a Goblin", "Sacrifice an Elf"
    const subtypeMatch = costStr.match(/sacrifice\s+(?:a|an|another)\s+([A-Z][a-z]+(?:\s+[A-Z][a-z]+)?)\b/i);
    if (subtypeMatch) {
      const potentialSubtype = subtypeMatch[1].trim();
      // Verify it's not a card type (case-insensitive check)
      const cardTypes = ['creature', 'artifact', 'enchantment', 'land', 'permanent', 'nonland permanent', 'planeswalker', 'instant', 'sorcery'];
      const subtypeLower = potentialSubtype.toLowerCase();
      if ((SACRIFICE_ARTIFACT_SUBTYPES as readonly string[]).includes(subtypeLower)) {
        result.sacrificeType = 'artifact';
        result.creatureSubtype = potentialSubtype;
      } else if (subtypeLower === 'token') {
        result.sacrificeType = 'creature';
        result.creatureSubtype = potentialSubtype;
      } else if (/\s+creatures?$/.test(subtypeLower) && !cardTypes.includes(subtypeLower.replace(/\s+creatures?$/, ''))) {
        // "Sacrifice a Cleric creature" (Starlit Sanctum): the trailing "creature" is the card type, not part of the subtype.
        result.sacrificeType = 'creature';
        result.creatureSubtype = potentialSubtype.replace(/\s+creatures?$/i, '');
      } else if (!cardTypes.includes(subtypeLower)) {
        // This is a creature subtype
        result.sacrificeType = 'creature';
        result.creatureSubtype = potentialSubtype;
      }
    }
  }

  if (result.mustBeOther && result.sacrificeCount == null && /sacrifice\s+another\b/i.test(lowerCost)) {
    result.sacrificeCount = 1;
  }
  
  // "Sacrifice X creatures/artifacts/etc" (multiple)
  // Pattern: "sacrifice [count] [other] creatures" where count is number word or digit
  const countedType = (typeName: string, sacrificeType: SacrificeCostInfo['sacrificeType']) => {
    const countMatch = lowerCost.match(new RegExp(
      String.raw`sacrifice\s+(${SACRIFICE_COUNT})\s+(?:other\s+)?${SACRIFICE_MOD}${typeName}`,
      'i',
    ));
    if (!countMatch) return;
    result.sacrificeType = sacrificeType;
    result.sacrificeCount = parseNumberFromText(countMatch[1]);
  };
  countedType('creatures?', 'creature');
  countedType('artifacts?', 'artifact');
  countedType('enchantments?', 'enchantment');
  countedType('lands?', 'land');
  countedType('nonland\\s+permanents?', 'nonland_permanent');
  
  return result;
}
