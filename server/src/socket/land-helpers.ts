/**
 * land-helpers.ts
 * 
 * Helper functions for land card processing in game actions.
 * 
 * This module contains:
 * - Land type detection (shock lands, bounce lands, etc.)
 * - ETB (Enter the Battlefield) pattern detection
 * - Conditional land entry logic
 * - Additional cost detection for spells
 */

import { debug, debugWarn, debugError } from "../utils/debug.js";
import type { GameContext } from "../state/context.js";
import { canPlayerPayLife } from "../state/modules/game-state-effects-handlers/gameStateEffectsLifeModifierOraclePatterns.js";
import { detectTeamworkAdditionalCost } from '../state/modules/marvelMechanicsHelpers.js';
import { parseSacrificeAdditionalCostFilter } from './additionalCostTypeFilter.js';
import { matchOpponentsControlLandsETB, isPayLifeOrEnterTapped } from '../../../rules-engine/src/oracleIREtbTappedPattern.js';

// ============================================================================
// Additional Cost Detection
// ============================================================================

/**
 * Result of detecting additional spell costs.
 * 
 * Used to describe what extra cost a player must pay when casting certain spells.
 * Examples include discarding cards (Faithless Looting), sacrificing permanents,
 * or paying life.
 * 
 * @property type - The type of additional cost required ('discard', 'sacrifice', 'pay_life', 'remove_counters', 'reveal', 'squad', 'strive', or 'teamwork')
 * @property amount - How many of the cost type must be paid (e.g., 1 card, 2 life)
 * @property filter - Optional filter for sacrifice costs (e.g., "creature", "artifact")
 * @property cost - For squad/strive: the mana cost to pay per copy/target (e.g., "{1}{W}")
 * @property canPayMultipleTimes - For squad: indicates the cost can be paid any number of times
 * @property costPerTarget - For strive: indicates this cost is per additional target beyond the first
 */
export interface AdditionalCostResult {
  type: 'discard' | 'sacrifice' | 'pay_life' | 'remove_counters' | 'reveal' | 'squad' | 'strive' | 'blight' | 'collect_evidence' | 'behold_chosen_type' | 'teamwork' | 'return' | 'exile_graveyard';
  amount: number;
  filter?: string;
  /** Alternative to a sacrifice type filter: "or pay N life". */
  orPayLife?: number;
  /** Alternative to a sacrifice type filter: "or pay {mana}". */
  orPayMana?: string;
  /** True when the additional cost is "pay X life". */
  payLifeIsX?: boolean;
  /** True when the additional cost is "discard X cards". */
  discardIsX?: boolean;
  /** True when the additional cost is "sacrifice X <permanents>". */
  sacrificeIsX?: boolean;
  counterType?: string;
  distributed?: boolean;
  cost?: string;
  canPayMultipleTimes?: boolean;
  costPerTarget?: boolean;  // For strive - indicates cost is per target beyond first

  // Blight additional-cost support
  blightN?: number;
  blightIsOptional?: boolean;
  blightOrPayCost?: string;
  blightIsX?: boolean;

  // Collect evidence additional-cost support
  collectEvidenceValue?: number;
  collectEvidenceIsOptional?: boolean;

  // Behold + chosen creature type additional-cost support
  beholdIsOptional?: boolean;

  // Teamwork additional-cost support (Marvel / CR 702.194)
  teamworkMinPower?: number;
  teamworkIsOptional?: boolean;
}

/**
 * Detect if a spell/permanent has additional costs like "discard a card" or "sacrifice a creature"
 * Returns the additional cost requirement if found.
 * 
 * This handles Seize the Spoils, Faithless Looting, Squad, Strive, and similar cards.
 * Pattern: "As an additional cost to cast this spell, discard a card"
 * Squad pattern: "Squad [cost]" which means "As an additional cost to cast this spell, you may pay [cost] any number of times"
 * Strive pattern: "Strive — This spell costs {X}{Y} more to cast for each target beyond the first"
 */
export function detectAdditionalCost(oracleText: string): AdditionalCostResult | null {
  const teamwork = detectTeamworkAdditionalCost(oracleText);
  if (teamwork) {
    return {
      type: 'teamwork',
      amount: 0,
      teamworkMinPower: teamwork.teamworkMinPower,
      teamworkIsOptional: teamwork.teamworkIsOptional,
    };
  }

  const lowerText = (oracleText || "").toLowerCase();

  // Collect evidence as an additional cost (MKM keyword action)
  // Examples:
  // - "As an additional cost to cast this spell, you may collect evidence 6."
  // - "As an additional cost to cast this spell, collect evidence 3."
  // Note: "collect evidence X" is currently not supported (needs dynamic value).
  const collectEvidenceMatch = (oracleText || '').match(/\bas an additional cost to cast this spell,\s*(you may\s+)?collect evidence\s*(\d+)\b[^.]*\./i);
  if (collectEvidenceMatch) {
    const optional = Boolean(collectEvidenceMatch[1]);
    const n = Number.parseInt(String(collectEvidenceMatch[2] || '0'), 10);
    if (Number.isFinite(n) && n > 0) {
      return {
        type: 'collect_evidence',
        amount: 0,
        collectEvidenceIsOptional: optional,
        collectEvidenceValue: n,
      };
    }
  }

  // Blight as an additional cost (new keyword-action cost)
  // Patterns observed in dataset:
  // - "As an additional cost to cast this spell, blight 1 or pay {3}."
  // - "As an additional cost to cast this spell, you may blight 1."
  // - "As an additional cost to cast this spell, blight X. ..."
  const blightMatch = (oracleText || '').match(/\bas an additional cost to cast this spell,\s*(you may\s+)?blight\s*(\d+|x)\b([^.]*)\./i);
  if (blightMatch) {
    const optional = Boolean(blightMatch[1]);
    const rawN = String(blightMatch[2] || '').trim();
    const isX = /^x$/i.test(rawN);
    const n = !isX ? Number.parseInt(rawN, 10) : NaN;

    // Optional "or pay {N}" clause
    const tail = String(blightMatch[3] || '');
    const orPay = tail.match(/\bor\s+pay\s+(\{[^}]+\})/i);

    return {
      type: 'blight',
      amount: 0,
      blightIsOptional: optional,
      blightIsX: isX,
      blightN: Number.isFinite(n) ? n : undefined,
      blightOrPayCost: orPay ? orPay[1].trim() : undefined,
    };
  }
  
  // Strive: "Strive — This spell costs {X}{Y} more to cast for each target beyond the first"
  // Pattern: "Strive — This spell costs {cost} more to cast for each target beyond the first"
  const striveMatch = oracleText.match(/\bStrive\s*[—\-]\s*This spell costs\s+(\{[^}]+\}(?:\s*\{[^}]+\})*)\s+more to cast for each target beyond the first/i);
  if (striveMatch) {
    return {
      type: 'strive',
      amount: 0, // Will be calculated based on number of targets
      cost: striveMatch[1].trim(),
      costPerTarget: true,
    };
  }
  
  // Squad: "Squad {cost}" - Rule 702.157
  // This is an additional cost that can be paid any number of times
  // Pattern: "Squad {X}{Y}" or "Squad — {cost}"
  const squadMatch = oracleText.match(/\bSquad\s+[—\-]?\s*(\{[^}]+\}(?:\s*\{[^}]+\})*)/i);
  if (squadMatch) {
    return {
      type: 'squad',
      amount: 0, // Will be determined by player choice
      cost: squadMatch[1].trim(),
      canPayMultipleTimes: true,
    };
  }
  
  // "As an additional cost to cast this spell, discard a card"
  // "... discard a creature card or pay {5}" (Lightning Axe): card-type filter and an or-pay alternative.
  const discardMatch = lowerText.match(/as an additional cost.*discard\s+(?:a|an|(\d+|x))\s+(?:((?:non)?(?:artifact|creature|enchantment|instant|sorcery|land|planeswalker|battle))\s+)?cards?/i);
  if (discardMatch) {
    const orPay = parseSacrificeAdditionalCostFilter(lowerText.slice((discardMatch.index || 0) + discardMatch[0].length).split(/[.;\n]/)[0]);
    const rawCount = String(discardMatch[1] || '').trim();
    const discardIsX = /^x$/i.test(rawCount);
    return {
      type: 'discard',
      amount: discardIsX ? 0 : (rawCount ? parseInt(rawCount, 10) : 1),
      ...(discardIsX ? { discardIsX: true } : {}),
      ...(discardMatch[2] ? { filter: discardMatch[2] } : {}),
      ...(orPay.orPayLife ? { orPayLife: orPay.orPayLife } : {}),
      ...(orPay.orPayMana ? { orPayMana: orPay.orPayMana } : {}),
    };
  }

  // Reminder text ("(To behold a Jace, ... or reveal a Jace card from your hand.)") is not the cost.
  const costText = lowerText.replace(/\([^)]*\)/g, ' ');

  // "behold a Jace or pay {1}" (Countersculpt): reveal a card of that name, or pay the mana instead.
  const beholdOrPay = costText.match(/\bas an additional cost(?: to cast this spell)?,\s*behold\s+(?:a|an)\s+([a-z][a-z'-]*)\s+or\s+pay\s+(\{[^}]+\})/i);
  if (beholdOrPay) {
    return {
      type: 'reveal',
      amount: 1,
      filter: beholdOrPay[1].trim(),
      orPayMana: beholdOrPay[2].toUpperCase(),
    };
  }

  // "As an additional cost to cast this spell, reveal a Dragon card from your hand"
  // "you may reveal" (Silumgar's Scorn) is optional, so failing to reveal must not stop the cast.
  const revealMatch = costText.match(/\bas an additional cost(?: to cast this spell)?,\s*(you may\s+)?reveal\s+(?:a|an|one|1)\s+([a-z\s-]+?)\s+card\s+from\s+your\s+hand/i);
  if (revealMatch && !revealMatch[1]) {
    // "reveal a Merfolk card from your hand or pay {3}" (Silvergill Adept): the mana is the other way to pay.
    const revealOrPay = costText.slice((revealMatch.index || 0) + revealMatch[0].length).match(/^\s*or\s+pay\s+((?:\{[^}]+\})+)/i);
    return {
      type: 'reveal',
      amount: 1,
      filter: revealMatch[2].trim(),
      ...(revealOrPay ? { orPayMana: revealOrPay[1].toUpperCase() } : {}),
    };
  }
  
  // "As an additional cost to cast this spell, exile a creature card from your graveyard"
  const exileGraveyardMatch = lowerText.match(/as an additional cost.*exile\s+(?:a|an|(\d+))\s+(?:((?:non)?(?:artifact|creature|enchantment|instant|sorcery|land|planeswalker|battle))\s+)?cards?\s+from\s+your\s+graveyard/i);
  if (exileGraveyardMatch) {
    const rawCount = String(exileGraveyardMatch[1] || '').trim();
    return {
      type: 'exile_graveyard',
      amount: rawCount ? parseInt(rawCount, 10) : 1,
      ...(exileGraveyardMatch[2] ? { filter: exileGraveyardMatch[2] } : {}),
    };
  }

  // "As an additional cost to cast this spell, sacrifice a creature"
  // Also "an artifact or creature", "a nonland permanent", "a creature or pay {1}".
  const sacrificeMatch = lowerText.match(/as an additional cost.*?sacrifice\s+(a|an|x|\d+|two|three|four|five)\s+([^.,;]+)/i);
  if (sacrificeMatch) {
    const rawCount = String(sacrificeMatch[1] || '').trim().toLowerCase();
    const sacrificeIsX = rawCount === 'x';
    const wordCount: Record<string, number> = { a: 1, an: 1, two: 2, three: 3, four: 4, five: 5 };
    const amount = sacrificeIsX ? 0 : (wordCount[rawCount] ?? Math.max(1, parseInt(rawCount, 10) || 1));
    const parsed = parseSacrificeAdditionalCostFilter(sacrificeMatch[2]);
    return {
      type: 'sacrifice',
      amount,
      ...(sacrificeIsX ? { sacrificeIsX: true } : {}),
      ...(parsed.filter ? { filter: parsed.filter } : {}),
      ...(parsed.orPayLife ? { orPayLife: parsed.orPayLife } : {}),
      ...(parsed.orPayMana ? { orPayMana: parsed.orPayMana } : {}),
    };
  }
  
  // "As an additional cost to cast this spell, pay 4 life" or "pay X life"
  const payLifeMatch = lowerText.match(/as an additional cost.*pay\s+(\d+|x)\s+life/i);
  if (payLifeMatch) {
    const rawAmount = String(payLifeMatch[1] || '').trim();
    if (/^x$/i.test(rawAmount)) {
      return {
        type: 'pay_life',
        amount: 0,
        payLifeIsX: true,
      };
    }
    return {
      type: 'pay_life',
      amount: parseInt(rawAmount, 10),
    };
  }

  // Behold + chosen creature type (Celestial Reunion and similar)
  const beholdMatch = (oracleText || '').match(
    /\bas an additional cost to cast this spell,\s*(you may\s+)?choose a creature type and behold\s+(\w+)\s+creatures? of that type/i,
  );
  if (beholdMatch) {
    const countWord = String(beholdMatch[2] || '').trim().toLowerCase();
    const count = countWord === 'two'
      ? 2
      : countWord === 'one'
        ? 1
        : countWord === 'three'
          ? 3
          : parseInt(countWord, 10);
    if (Number.isFinite(count) && count > 0) {
      return {
        type: 'behold_chosen_type',
        amount: count,
        beholdIsOptional: Boolean(beholdMatch[1]),
      };
    }
  }
  
  return null;
}

// ============================================================================
// Land Type Sets
// ============================================================================

/** Shock lands and similar "pay life or enter tapped" lands */
export const SHOCK_LANDS = new Set([
  "blood crypt",
  "breeding pool",
  "godless shrine",
  "hallowed fountain",
  "overgrown tomb",
  "sacred foundry",
  "steam vents",
  "stomping ground",
  "temple garden",
  "watery grave",
]);

/**
 * List of bounce lands (karoo lands / aqueducts) that return a land to hand
 * These tap for 2 mana of different colors and enter tapped
 */
export const BOUNCE_LANDS = new Set([
  // Ravnica bounce lands
  "azorius chancery", "boros garrison", "dimir aqueduct", "golgari rot farm",
  "gruul turf", "izzet boilerworks", "orzhov basilica", "rakdos carnarium",
  "selesnya sanctuary", "simic growth chamber",
  // Commander/other bounce lands
  "coral atoll", "dormant volcano", "everglades", "jungle basin", "karoo",
  // Guildless commons
  "guildless commons"
]);

// ============================================================================
// Land Type Detection
// ============================================================================

/** Check if a card name is a shock land */
export function isShockLand(cardName: string, oracleText?: string): boolean {
  const normalizedName = (cardName || "").toLowerCase().trim();
  if (SHOCK_LANDS.has(normalizedName)) {
    return true;
  }

  const normalizedOracleText = (oracleText || '').toLowerCase().replace(/\u2019/g, "'");
  return isPayLifeOrEnterTapped(normalizedOracleText);
}

/**
 * Shock-land "pay N life or enter tapped" option. Entering tapped stays legal
 * when this returns false (Angel of Jubilation / life-total-can't-change).
 */
export function canChooseShockLandPayLife(
  ctx: GameContext,
  playerId: string,
  amount = 2,
): boolean {
  if (!canPlayerPayLife(ctx, playerId)) return false;
  const currentLife = Number((ctx as any)?.state?.life?.[playerId] ?? (ctx as any)?.life?.[playerId] ?? 40);
  return Number.isFinite(currentLife) && currentLife >= amount;
}

/** Check if a card name is a bounce land */
export function isBounceLand(cardName: string): boolean {
  return BOUNCE_LANDS.has((cardName || "").toLowerCase().trim());
}

// ============================================================================
// ETB Pattern Detection
// ============================================================================

/**
 * Detect scry on ETB from oracle text.
 * Returns the scry amount if the land/permanent has "When ~ enters the battlefield, scry X"
 * 
 * This handles Temple of Malice and all other scry lands automatically.
 * Pattern: "When ~ enters the battlefield, scry X" or "enters the battlefield, scry X"
 */
export function detectScryOnETB(oracleText: string): number | null {
  const lowerText = (oracleText || "").toLowerCase();
  
  // Check for scry on ETB patterns
  // Matches various formats:
  // - "When this land enters, scry 1" (modern format without "the battlefield")
  // - "When ~ enters the battlefield, scry 1" (format using ~ for card name)
  // - "When this permanent enters, scry 1" (for non-lands)
  // The pattern makes "the battlefield" optional to handle both formats
  const scryPattern = /when\s+(?:~|this\s+(?:land|permanent|artifact|creature|enchantment))\s+enters(?:\s+the\s+battlefield)?,\s*scry\s+(\d+)/i;
  const match = lowerText.match(scryPattern);
  
  if (match) {
    return parseInt(match[1], 10);
  }
  
  return null;
}

/**
 * Check if a land has "sacrifice unless you pay" ETB trigger
 * Returns the mana cost to pay, or null if not applicable
 * 
 * This detection is purely oracle-text-based, no hardcoded card names.
 * Pattern: "When ~ enters the battlefield, sacrifice it unless you pay {X}"
 */
export function detectSacrificeUnlessPayETB(cardName: string, oracleText: string): string | null {
  const lowerText = (oracleText || "").toLowerCase();
  
  // Check oracle text for the "sacrifice unless you pay" pattern
  // This handles Transguild Promenade, Gateway Plaza, Rupture Spire, and any future cards
  const patterns = [
    // "When ~ enters the battlefield, sacrifice it unless you pay {1}"
    /when\s+(?:~|this\s+\w+)\s+enters\s+(?:the\s+battlefield)?,?\s*sacrifice\s+(?:~|it|this\s+\w+)\s+unless\s+you\s+pay\s+(\{[^}]+\})/i,
    // "sacrifice ~ unless you pay {1}" (without the "when enters" prefix)
    /sacrifice\s+(?:~|it|this\s+\w+)\s+unless\s+you\s+pay\s+(\{[^}]+\})/i,
  ];
  
  for (const pattern of patterns) {
    const match = lowerText.match(pattern);
    if (match) {
      return match[1];
    }
  }
  
  return null;
}

/**
 * Check if a land should always enter tapped based on oracle text patterns.
 * This detects common ETB-tapped land patterns like:
 * - "enters the battlefield tapped"
 * - "comes into play tapped"
 * - Conditional ETB tapped (unless you control X, etc.)
 * 
 * Returns:
 * - 'always': Always enters tapped (e.g., Temples, Gain lands, Guildgates)
 * - 'conditional': Has conditional entry (shock lands handled separately)
 * - 'never': Normal entry
 */
export function detectETBTappedPattern(oracleText: string): 'always' | 'conditional' | 'never' {
  const text = (oracleText || '').toLowerCase();
  
  // Check for "enters the battlefield tapped" or "comes into play tapped"
  const etbTappedMatch = 
    text.includes('enters the battlefield tapped') ||
    text.includes('enters tapped') ||
    text.includes('comes into play tapped');
  
  if (!etbTappedMatch) {
    return 'never';
  }
  
  // Find the sentence containing "enters the battlefield tapped" to check conditionals
  // IMPORTANT: Only check for conditionals in the ETB sentence, not the entire oracle text
  // For example, Emeria, the Sky Ruin has "enters the battlefield tapped." as one sentence
  // and "if you control seven or more Plains" in a different (upkeep trigger) sentence.
  // We should NOT consider it conditional just because another sentence has "if you control".
  const sentences = text.split(/[.!]/);
  const etbSentence = sentences.find(s => 
    s.includes('enters the battlefield tapped') ||
    s.includes('enters tapped') ||
    s.includes('comes into play tapped')
  ) || '';
  
  // Check for conditional patterns ONLY in the ETB sentence
  const conditionalPatterns = [
    'unless you',           // "unless you control" / "unless you pay"
    'unless your',          // "unless your opponents control eight or more lands"
    'you may pay',          // Shock lands
    'if you control',       // Checklands
    'if you don\'t',        // Various conditionals
    'if an opponent',       // Fast lands (sort of)
  ];
  
  for (const pattern of conditionalPatterns) {
    if (etbSentence.includes(pattern)) {
      return 'conditional';
    }
  }
  
  // Unconditional ETB tapped
  return 'always';
}

/**
 * Result of evaluating conditional land ETB (Enter the Battlefield) effects.
 * 
 * Used to determine whether a land should enter tapped and what prompts
 * may be needed from the player (e.g., reveal a card from hand).
 * 
 * @property shouldEnterTapped - Whether the land should enter tapped based on current board state
 * @property reason - Human-readable explanation of why the land enters tapped or untapped
 * @property requiresRevealPrompt - Whether the player needs to be prompted to reveal a card
 * @property revealTypes - Land types that can be revealed to enter untapped (e.g., ['forest', 'island'])
 * @property canReveal - Whether the player has a matching card in hand they could reveal
 */
export interface ConditionalLandETBResult {
  shouldEnterTapped: boolean;
  reason: string;
  requiresRevealPrompt?: boolean;
  revealTypes?: string[];
  canReveal?: boolean;
}

/**
 * Evaluate conditional ETB tapped lands and determine if they should enter tapped.
 * Returns the result and any required prompts for the player.
 * 
 * Handles:
 * - Slow lands: "unless you control two or more other lands" (Stormcarved Coast)
 * - Fast lands: "unless you control two or fewer other lands"
 * - Check lands: "unless you control a [type]" (Castle Locthwain, Dragonskull Summit)
 * - Reveal lands: "you may reveal a [type] card from your hand" (Furycalm Snarl)
 * - Legendary creature lands: "unless you control a legendary creature" (Minas Tirith)
 * - Opponent-land threshold: "unless your opponents control eight or more lands" (Turbulent Moor)
 * 
 * @param oracleText - The oracle text of the land
 * @param controlledLandCount - Number of OTHER lands the player controls (not counting this one)
 * @param controlledLandTypes - Array of land subtypes the player controls
 * @param cardsInHand - Player's hand (for reveal land checks)
 * @param basicLandCount - Number of BASIC lands the player controls (for battle lands)
 * @param opponentCount - Number of opponents (for multiplayer lands)
 * @param controlledPermanents - Array of all permanents the player controls (for legendary creature checks)
 * @param opponentLandCount - Combined land count among all opponents (for turbulent lands)
 * @returns Object with shouldEnterTapped, reason, and optional prompt for reveal lands
 */
export function evaluateConditionalLandETB(
  oracleText: string,
  controlledLandCount: number,
  controlledLandTypes: string[],
  cardsInHand?: any[],
  basicLandCount?: number,
  opponentCount?: number,
  controlledPermanents?: any[],
  opponentLandCount?: number,
): ConditionalLandETBResult {
  const text = (oracleText || '').toLowerCase().replace(/\u2019/g, "'");

  if (isPayLifeOrEnterTapped(text)) {
    return {
      shouldEnterTapped: true,
      reason: 'May pay 2 life to enter untapped',
    };
  }
  
  // BFZ Tango/Battle lands (Cinder Glade, Canopy Vista, etc.)
  // Old template: "enters the battlefield tapped unless you control two or more basic lands"
  // New template: "This land enters tapped unless you control two or more basic lands"
  const battleLandMatch = text.match(/(?:this land )?enters(?: the battlefield)? tapped unless you control two or more basic lands/i);
  if (battleLandMatch) {
    // Use the provided basicLandCount if available, otherwise use fallback
    // NOTE: Using controlledLandTypes.length as fallback is INCORRECT for dual lands
    // (e.g., Blood Crypt with Swamp+Mountain types would count as 2 instead of 1)
    // Calling code should always provide basicLandCount parameter
    let actualBasicLandCount: number;
    if (basicLandCount !== undefined) {
      actualBasicLandCount = basicLandCount;
    } else {
      // Fallback: This is buggy for dual lands but kept for backward compatibility
      // Count unique basic land types - still wrong but better than counting all types
      const basicTypes = new Set<string>();
      const knownBasicTypes = ['plains', 'island', 'swamp', 'mountain', 'forest'];
      for (const type of controlledLandTypes) {
        if (knownBasicTypes.includes(type.toLowerCase())) {
          basicTypes.add(type.toLowerCase());
        }
      }
      actualBasicLandCount = basicTypes.size;
      debugWarn(2, '[evaluateConditionalLandETB] Battle land check using fallback - may be incorrect for dual lands');
    }
    
    const shouldTap = actualBasicLandCount < 2;
    return {
      shouldEnterTapped: shouldTap,
      reason: shouldTap 
        ? `Enters tapped (you control only ${actualBasicLandCount} basic land${actualBasicLandCount !== 1 ? 's' : ''})` 
        : `Enters untapped (you control ${actualBasicLandCount} basic lands)`,
    };
  }
  
  // Slow lands (Stormcarved Coast, Haunted Ridge, etc.)
  // Old template: "enters the battlefield tapped unless you control two or more other lands"
  // New template: "This land enters tapped unless you control two or more other lands"
  const slowLandMatch = text.match(/(?:this land )?enters(?: the battlefield)? tapped unless you control two or more other lands/i);
  if (slowLandMatch) {
    const shouldTap = controlledLandCount < 2;
    return {
      shouldEnterTapped: shouldTap,
      reason: shouldTap 
        ? `Enters tapped (you control only ${controlledLandCount} other land${controlledLandCount !== 1 ? 's' : ''})` 
        : `Enters untapped (you control ${controlledLandCount} other lands)`,
    };
  }
  
  // AFR Creature Lands / Lair lands (Den of the Bugbear, Hive of the Eye Tyrant, Lair of the Hydra, etc.)
  // Oracle text: "If you control two or more other lands, this land enters tapped."
  // This is the INVERSE of slow lands - enters tapped if you have 2+ other lands
  // Note: The oracle text says "this land enters tapped" NOT "enters the battlefield tapped"
  const lairLandMatch = text.match(/if you control two or more other lands,.*(?:this land )?enters(?: the battlefield)? tapped/i);
  if (lairLandMatch) {
    const shouldTap = controlledLandCount >= 2;
    return {
      shouldEnterTapped: shouldTap,
      reason: shouldTap 
        ? `Enters tapped (you control ${controlledLandCount} other lands)` 
        : `Enters untapped (you control only ${controlledLandCount} other land${controlledLandCount !== 1 ? 's' : ''})`,
    };
  }
  
  // Fast lands (Blooming Marsh, Botanical Sanctum, etc.)
  // Old template: "enters the battlefield tapped unless you control two or fewer other lands"
  // New template: "This land enters tapped unless you control two or fewer other lands"
  const fastLandMatch = text.match(/(?:this land )?enters(?: the battlefield)? tapped unless you control two or fewer other lands/i);
  if (fastLandMatch) {
    const shouldTap = controlledLandCount > 2;
    return {
      shouldEnterTapped: shouldTap,
      reason: shouldTap 
        ? `Enters tapped (you control ${controlledLandCount} other lands)` 
        : `Enters untapped (you control only ${controlledLandCount} other land${controlledLandCount !== 1 ? 's' : ''})`,
    };
  }
  
  // Opponent count lands (Luxury Suite, Spectator Seating, etc.)
  // "This land enters tapped unless you have two or more opponents"
  // Pattern matches both "This land enters" and "enters the battlefield"
  const opponentCountMatch = text.match(/(?:this land )?enters(?: the battlefield)? tapped unless you have two or more opponents/i);
  if (opponentCountMatch) {
    const actualOpponentCount = opponentCount ?? 0;
    const shouldTap = actualOpponentCount < 2;
    return {
      shouldEnterTapped: shouldTap,
      reason: shouldTap 
        ? `Enters tapped (you have only ${actualOpponentCount} opponent${actualOpponentCount !== 1 ? 's' : ''})` 
        : `Enters untapped (you have ${actualOpponentCount} opponents)`,
    };
  }

  // Turbulent lands (Turbulent Moor, etc.)
  // "This land enters tapped unless your opponents control eight or more lands"
  const opponentsLandThreshold = matchOpponentsControlLandsETB(oracleText, opponentLandCount ?? 0);
  if (opponentsLandThreshold) {
    return {
      shouldEnterTapped: opponentsLandThreshold.shouldEnterTapped,
      reason: opponentsLandThreshold.reason,
    };
  }
  
  // Check lands with single type (Castle Locthwain - Swamp, Castle Garenbrig - Forest, etc.)
  // Also handles "basic land" requirement (Fire Nation Palace, etc.)
  // Also handles "legendary creature" requirement (Minas Tirith, etc.)
  // "enters the battlefield tapped unless you control a [Type]" or "this land enters tapped unless you control a [Type]"
  const singleCheckMatch = text.match(/(?:this land )?enters(?: the battlefield)? tapped unless you control (?:a|an) ([\w]+(?:\s+[\w]+)?)/i);
  if (singleCheckMatch && !text.includes(' or ')) {
    const requiredType = singleCheckMatch[1].toLowerCase().trim();
    
    // Special handling for "basic land" requirement
    if (requiredType === 'basic land') {
      const hasBasicLand = basicLandCount > 0;
      return {
        shouldEnterTapped: !hasBasicLand,
        reason: hasBasicLand 
          ? `Enters untapped (you control ${basicLandCount} basic land${basicLandCount !== 1 ? 's' : ''})` 
          : `Enters tapped (no basic land controlled)`,
      };
    }
    
    // Special handling for "legendary creature" requirement (Minas Tirith)
    if (requiredType === 'legendary creature') {
      let hasLegendaryCreature = false;
      if (controlledPermanents && controlledPermanents.length > 0) {
        hasLegendaryCreature = controlledPermanents.some(perm => {
          const typeLine = ((perm as any).card?.type_line || '').toLowerCase();
          return typeLine.includes('legendary') && typeLine.includes('creature');
        });
      }
      return {
        shouldEnterTapped: !hasLegendaryCreature,
        reason: hasLegendaryCreature 
          ? `Enters untapped (you control a legendary creature)` 
          : `Enters tapped (no legendary creature controlled)`,
      };
    }
    
    // Regular land type check (Swamp, Forest, etc.)
    const hasRequiredType = controlledLandTypes.some(t => t.toLowerCase().includes(requiredType));
    return {
      shouldEnterTapped: !hasRequiredType,
      reason: hasRequiredType 
        ? `Enters untapped (you control a ${requiredType})` 
        : `Enters tapped (no ${requiredType} controlled)`,
    };
  }
  
  // Check lands with "or" condition (Dragonskull Summit - Swamp or Mountain, etc.)
  // "enters the battlefield tapped unless you control a [Type] or [Type]"
  // or the refreshed template "a [Type] or a [Type]" / "a [Type] or an [Type]".
  // The second article must not be captured as the type ("a" would match Plains).
  const dualCheckMatch = text.match(/(?:this land )?enters(?: the battlefield)? tapped unless you control (?:a|an) ([\w]+) or (?:an?\s+)?([\w]+)/i);
  if (dualCheckMatch) {
    const type1 = dualCheckMatch[1].toLowerCase();
    const type2 = dualCheckMatch[2].toLowerCase();
    const hasEitherType = controlledLandTypes.some(t => {
      const lower = t.toLowerCase();
      return lower.includes(type1) || lower.includes(type2);
    });
    return {
      shouldEnterTapped: !hasEitherType,
      reason: hasEitherType 
        ? `Enters untapped (you control a ${type1} or ${type2})` 
        : `Enters tapped (no ${type1} or ${type2} controlled)`,
    };
  }
  
  // Reveal lands (Furycalm Snarl, Vineglimmer Snarl, etc.)
  // "you may reveal a [Type] or [Type] card from your hand. If you don't, ~ enters the battlefield tapped"
  const revealMatch = text.match(/you may reveal (?:a|an) ([\w]+) or (?:an?\s+)?([\w]+) card from your hand/i);
  if (revealMatch) {
    const type1 = revealMatch[1].toLowerCase();
    const type2 = revealMatch[2].toLowerCase();
    const revealTypes = [type1, type2];
    
    // Check if player has any matching cards in hand
    let canReveal = false;
    if (cardsInHand && cardsInHand.length > 0) {
      canReveal = cardsInHand.some(card => {
        const cardTypeLine = (card.type_line || '').toLowerCase();
        return revealTypes.some(rtype => cardTypeLine.includes(rtype));
      });
    }
    
    return {
      shouldEnterTapped: true, // Default to tapped, player chooses
      reason: canReveal 
        ? `May reveal a ${type1} or ${type2} to enter untapped`
        : `Enters tapped (no ${type1} or ${type2} in hand to reveal)`,
      requiresRevealPrompt: canReveal,
      revealTypes,
      canReveal,
    };
  }
  
  // Reveal lands with single type (some old lands)
  const singleRevealMatch = text.match(/you may reveal (?:a|an) ([\w]+) card from your hand/i);
  if (singleRevealMatch) {
    const requiredType = singleRevealMatch[1].toLowerCase();
    const revealTypes = [requiredType];
    
    let canReveal = false;
    if (cardsInHand && cardsInHand.length > 0) {
      canReveal = cardsInHand.some(card => {
        const cardTypeLine = (card.type_line || '').toLowerCase();
        return cardTypeLine.includes(requiredType);
      });
    }
    
    return {
      shouldEnterTapped: true,
      reason: canReveal 
        ? `May reveal a ${requiredType} to enter untapped`
        : `Enters tapped (no ${requiredType} in hand to reveal)`,
      requiresRevealPrompt: canReveal,
      revealTypes,
      canReveal,
    };
  }
  
  // Unmatched "enters tapped unless ..." — tap rather than giving a free untapped land.
  if (/(?:this land )?enters(?: the battlefield)? tapped unless/i.test(text) || text.includes('comes into play tapped unless')) {
    return {
      shouldEnterTapped: true,
      reason: 'Enters tapped (unrecognized unless-condition)',
    };
  }

  // Default - shouldn't reach here if detectETBTappedPattern was used first
  return {
    shouldEnterTapped: false,
    reason: 'Normal entry',
  };
}

/**
 * Extract land subtypes from a type line
 * Returns an array of land subtypes (Plains, Island, Swamp, Mountain, Forest, etc.)
 */
export function getLandSubtypes(typeLine: string): string[] {
  const subtypes: string[] = [];
  const lowerTypeLine = (typeLine || '').toLowerCase();
  
  // Basic land types
  const basicTypes = ['plains', 'island', 'swamp', 'mountain', 'forest'];
  for (const basicType of basicTypes) {
    if (lowerTypeLine.includes(basicType)) {
      subtypes.push(basicType.charAt(0).toUpperCase() + basicType.slice(1));
    }
  }
  
  // Additional land subtypes (non-basic)
  const additionalTypes = ['gate', 'desert', 'lair', 'locus', 'mine', 'power-plant', 'tower', 'urza\'s'];
  for (const addType of additionalTypes) {
    if (lowerTypeLine.includes(addType)) {
      subtypes.push(addType.charAt(0).toUpperCase() + addType.slice(1));
    }
  }
  
  return subtypes;
}

