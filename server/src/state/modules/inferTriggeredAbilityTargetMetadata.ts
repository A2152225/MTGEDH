import { inferManaValueConstraintFromText, type DynamicManaValueContext } from './graveyard-mana-value.js';
import { parseBattlefieldCounterClause } from './triggerDelayedEffectUtils.js';
import { evaluateModifyPtWhereX } from '../../../../rules-engine/src/oracleIRExecutorModifyPtWhereEvaluator.js';
import { normalizeCreatureTypeWord } from '../../../../shared/src/creatureTypes.js';
import { inferStackTriggerTargetType } from './triggeredAbilityStackTargets.js';

export interface TriggerTargetSlot {
  readonly targetType: string;
  readonly targetConstraint?: 'you' | 'opponent';
  readonly description: string;
  readonly excludeSource?: boolean;
  readonly differentPlayers?: boolean;
}

const SLOT_TYPE_RE = '(?:(?:non(?:land|creature)\\s+)?(?:creature|land|artifact|enchantment|planeswalker|permanent)s?)';

function slotTypeFromPhrase(phrase: string): string {
  const lower = String(phrase || '').trim().toLowerCase();
  if (/\bcreatures?\b/.test(lower)) return 'creature';
  if (/\blands?\b/.test(lower)) return 'land';
  if (/\bartifacts?\b/.test(lower)) return 'artifact';
  if (/\benchantments?\b/.test(lower)) return 'enchantment';
  if (/\bplaneswalkers?\b/.test(lower)) return 'planeswalker';
  return 'permanent';
}

function slotConstraintFromPhrase(phrase: string): 'you' | 'opponent' | undefined {
  const lower = String(phrase || '').trim().toLowerCase();
  if (/\byou control\b/.test(lower)) return 'you';
  if (/\ban? opponent controls\b/.test(lower) || /\byou don'?t control\b/.test(lower)) return 'opponent';
  return undefined;
}

/** Two distinct "target A and target B" slots (Vedalken Plotter and similar). */
export function parseTwoDistinctTargetSlots(effectText: string): TriggerTargetSlot[] | undefined {
  const lower = String(effectText || '').toLowerCase();
  const match = lower.match(
    new RegExp(
      `\\btarget\\s+(${SLOT_TYPE_RE}(?:\\s+(?:you control|an? opponent controls))?)\\s+and\\s+target\\s+(${SLOT_TYPE_RE}(?:\\s+(?:you control|an? opponent controls))?)`,
      'i',
    ),
  );
  if (!match) return parseCountedTargetSlots(effectText);
  const first = String(match[1] || '').trim();
  const second = String(match[2] || '').trim();
  if (!first || !second) return parseCountedTargetSlots(effectText);
  return [
    { targetType: slotTypeFromPhrase(first), targetConstraint: slotConstraintFromPhrase(first), description: `target ${first}` },
    { targetType: slotTypeFromPhrase(second), targetConstraint: slotConstraintFromPhrase(second), description: `target ${second}` },
  ];
}

const COUNTED_TARGET_WORDS: Record<string, number> = {
  two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
};

/** "two other target creatures controlled by different players" -> sequential slots. */
export function parseCountedTargetSlots(effectText: string): TriggerTargetSlot[] | undefined {
  const lower = String(effectText || '').toLowerCase();
  const match = lower.match(
    new RegExp(`\\b(two|three|four|five|six|seven|eight|nine|ten)\\s+(?:other\\s+)?target\\s+(${SLOT_TYPE_RE})`, 'i'),
  );
  if (!match) return undefined;
  const count = COUNTED_TARGET_WORDS[String(match[1] || '').toLowerCase()] || 0;
  if (count < 2) return undefined;
  const phrase = String(match[2] || '').trim();
  if (!phrase) return undefined;
  // "up to four target permanents" is one variable-count choice, not four mandatory slots.
  if (/\bup to\s*$/.test(lower.slice(0, match.index ?? 0))) return undefined;
  const excludeSource = /\b(?:other|another)\s+target\b/.test(lower);
  const differentPlayers = /\b(?:controlled by )?different players\b/.test(lower)
    || /\bdifferent controllers\b/.test(lower);
  // Plain "two target permanents" is one multi-target choice (min = max = 2); sequential slots are
  // only needed when the targets constrain each other or exclude the source.
  if (!excludeSource && !differentPlayers) return undefined;
  const targetType = slotTypeFromPhrase(phrase);
  const description = `${excludeSource ? 'another target' : 'target'} ${phrase}`;
  return Array.from({ length: count }, () => ({
    targetType,
    description,
    ...(excludeSource ? { excludeSource: true } : {}),
    ...(differentPlayers ? { differentPlayers: true } : {}),
  }));
}

/** UI42: "up to X target ..., where X is <count>" -> the computed X (null when it can't be evaluated). */
export function evaluateUpToXTargetCount(lowerEffectText: string, context?: DynamicManaValueContext): number | null {
  const where = String(lowerEffectText || '').match(/\bwhere (x is [^.;]+)/i);
  const state = (context as any)?.gameState;
  const controllerId = String((context as any)?.controllerId || '').trim();
  if (!where || !state || !controllerId) return null;
  try {
    const value = evaluateModifyPtWhereX(state as any, controllerId as any, where[1].trim());
    return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.floor(value)) : null;
  } catch {
    return null;
  }
}

/**
 * Modal "choose one/two —" effects choose modes before targets (CR 700.2).
 * Stack-time targeting of the full clause would prompt for a fight/destroy
 * target even when the player later picks a non-targeted mode.
 */
export function isModalChooseModesEffectText(effectText: string): boolean {
  const text = String(effectText || '');
  if (!/[\u2022•]/.test(text)) return false;
  return /\b(?:you may )?choose (?:one|two|three|\d+|one or more|any number)(?:\s+that\s+hasn['\u2019]t\s+been\s+chosen(?:\s+this\s+turn)?)?(?:\s*[.\u2014\u2013-]| at random)/i.test(text);
}


/** True when "in [scope] graveyard" is a target phrase, not a count definition
 *  (e.g. "where X is the number of creature cards in your graveyard"). */
export function effectTextHasInGraveyardTarget(effectText: string): boolean {
  const lower = String(effectText || '').toLowerCase().replace(/[\u2019]/g, "'");
  const inGraveyard = /\bin (?:your|a|any|(?:an |target )?opponent's|target player's|that player's)\s+graveyard\b/g;
  for (const match of lower.matchAll(inGraveyard)) {
    const start = Math.max(0, Number(match.index) - 100);
    const window = lower.slice(start, Number(match.index));
    if (/\b(?:the number of|where x is|for each|equal to(?: the number of)?)\b/.test(window)) continue;
    if (/\btarget\b/.test(window)) return true;
  }
  return false;
}

/**
 * Reflexive follow-ups (CR 603.12) — "When you do, ... target ..." or
 * "When you discard ... this way, ... target ..." — choose their targets only
 * after the preceding action happens. They must not stamp requiresTarget on
 * the original triggered ability, or tryDefer will intercept before the
 * optional discard/action can be offered.
 */
export function effectTextWithoutReflexiveFollowup(effectText: string): string {
  const text = String(effectText || '');
  // "If you do, ... target ..." is not reflexive: its targets are chosen as the trigger goes on the stack
  // (CR 603.3d; Squealing Devil). Only "when you do" and "... discard ... this way" follow-ups wait.
  const cut = text.search(/\bwhen you do(?: so)?\b|\b(?:when|if) you discard\b[\s\S]{0,240}?\bthis way\b/i);
  const kept = cut >= 0 ? text.slice(0, cut).trim() : text;
  // A target inside a granted quoted ability belongs to that ability, not this one (Thief of Existence).
  return kept.replace(/"[^"]*"/g, '""');
}

export function inferTriggeredAbilityTargetMetadata(effectText: string, context?: DynamicManaValueContext): {
  requiresTarget: boolean;
  targetType?: string;
  targetConstraint?: 'opponent' | 'you';
  targetZone?: 'graveyard';
  targetDestination?: 'hand' | 'battlefield' | 'library_top' | 'library_bottom' | 'exile';
  targetGraveyardScope?: 'your' | 'any' | 'opponent';
  destinationUsesSelectedCardOwner?: boolean;
  battlefieldControllerMode?: 'selector' | 'owner';
  battlefieldCounters?: Record<string, number>;
  targetAction?: 'cast';
  targetFilterTypes?: string[];
  targetFilterRequiredTypeWords?: string[];
  targetFilterExcludeTypes?: string[];
  targetFilterPermanentOnly?: boolean;
  targetFilterExactManaValue?: number;
  targetFilterMinManaValue?: number;
  targetFilterMaxManaValue?: number;
  targetTotalPowerLimit?: number;
  targetCastWithoutPayingManaCost?: boolean;
  targetCastIsOptional?: boolean;
  targetFilterRequiresOneOrMoreColors?: boolean;
  /** Combat-role restriction for "target attacking/blocking creature". */
  targetCombatRole?: 'attacking' | 'blocking' | 'attacking_or_blocking';
  minTargets?: number;
  maxTargets?: number;
  targetSlots?: readonly TriggerTargetSlot[];
} {
  if (isModalChooseModesEffectText(effectText)) {
    return { requiresTarget: false };
  }

  const effectTextForTargets = effectTextWithoutReflexiveFollowup(effectText);
  const lower = String(effectTextForTargets || '').toLowerCase();
  const supportMatch = lower.match(/\bsupport\s+(\d+)\b/);
  if (supportMatch && !lower.includes('target')) {
    const supportCount = Number.parseInt(String(supportMatch[1] || '0'), 10);
    if (Number.isFinite(supportCount) && supportCount > 0) {
      return {
        requiresTarget: true,
        targetType: 'creature',
        minTargets: 0,
        maxTargets: supportCount,
      };
    }
  }
  const requiresTarget = lower.includes('target');
  let targetType: string | undefined;
  let targetZone: 'graveyard' | undefined;
  let targetDestination: 'hand' | 'battlefield' | 'library_top' | 'library_bottom' | 'exile' | undefined;
  let targetGraveyardScope: 'your' | 'any' | 'opponent' | undefined;
  let destinationUsesSelectedCardOwner = false;
  let battlefieldControllerMode: 'selector' | 'owner' | undefined;
  let battlefieldCounters: Record<string, number> | undefined;
  let targetAction: 'cast' | undefined;
  let targetFilterTypes: string[] | undefined;
  let targetFilterRequiredTypeWords: string[] | undefined;
  let targetFilterExcludeTypes: string[] | undefined;
  let targetFilterPermanentOnly = false;
  let targetFilterExactManaValue: number | undefined;
  let targetFilterMinManaValue: number | undefined;
  let targetFilterMaxManaValue: number | undefined;
  let targetTotalPowerLimit: number | undefined;
  let targetCastWithoutPayingManaCost = false;
  let targetCastIsOptional = false;
  let targetFilterRequiresOneOrMoreColors = false;
  let targetCombatRole: 'attacking' | 'blocking' | 'attacking_or_blocking' | undefined;
  let minTargets: number | undefined;
  let maxTargets: number | undefined;
  const targetSlots = parseTwoDistinctTargetSlots(effectTextForTargets);

  if (requiresTarget) {
    const manaValueConstraint = inferManaValueConstraintFromText(effectTextForTargets, context);
    targetFilterExactManaValue = manaValueConstraint.targetFilterExactManaValue;
    targetFilterMinManaValue = manaValueConstraint.targetFilterMinManaValue;
    targetFilterMaxManaValue = manaValueConstraint.targetFilterMaxManaValue;

    if (!Array.isArray(targetFilterExcludeTypes) || targetFilterExcludeTypes.length === 0) {
      const nonSubtypeCreatureMatch = lower.match(/target\s+non-([a-z0-9'-]+(?:\s+[a-z0-9'-]+)*?)\s+creature\b/);
      if (nonSubtypeCreatureMatch) {
        targetFilterTypes = ['creature'];
        targetFilterExcludeTypes = String(nonSubtypeCreatureMatch[1] || '')
          .trim()
          .toLowerCase()
          .split(/\s+/)
          .map((word) => word.trim())
          .filter(Boolean);
      }
    }

    const totalPowerMatch = lower.match(/total power (\d+) or less/);
    if (totalPowerMatch) {
      const parsedTotalPowerLimit = Number.parseInt(String(totalPowerMatch[1] || ''), 10);
      if (Number.isFinite(parsedTotalPowerLimit)) {
        targetTotalPowerLimit = parsedTotalPowerLimit;
      }
    }

    if (
      lower.includes('from your graveyard')
      || lower.includes('from a graveyard')
      || lower.includes('from any graveyard')
      || /from (?:an |target )?opponent['’]s graveyard/.test(lower)
      || effectTextHasInGraveyardTarget(lower)
    ) {
      targetZone = 'graveyard';
      targetGraveyardScope = lower.includes('from your graveyard') || lower.includes('in your graveyard')
        ? 'your'
        : /from (?:an |target )?opponent['’]s graveyard/.test(lower)
          ? 'opponent'
          : 'any';
      if (lower.includes('cast target')) {
        targetAction = 'cast';
        targetCastWithoutPayingManaCost = lower.includes('without paying its mana cost');
        targetCastIsOptional = lower.includes('you may cast target');
      } else if (/to its owner['’]s hand/.test(lower)) {
        targetDestination = 'hand';
        destinationUsesSelectedCardOwner = true;
      } else if (lower.includes('to your hand')) {
        targetDestination = 'hand';
      } else if (/under its owner['’]s control/.test(lower)) {
        targetDestination = 'battlefield';
        battlefieldControllerMode = 'owner';
      } else if (lower.includes('to the battlefield')) {
        targetDestination = 'battlefield';
      } else if (/on top of its owner['’]s library/.test(lower)) {
        targetDestination = 'library_top';
        destinationUsesSelectedCardOwner = true;
      } else if (lower.includes('on top of your library')) {
        targetDestination = 'library_top';
      } else if (/on the bottom of its owner['’]s library/.test(lower)) {
        targetDestination = 'library_bottom';
        destinationUsesSelectedCardOwner = true;
      } else if (lower.includes('on the bottom of your library')) {
        targetDestination = 'library_bottom';
      } else if (/\bexiles?\s+(?:up to\s+(?:one|two|three|four|five|six|seven|eight|nine|ten|\d+)\s+)?target\b/.test(lower)) {
        targetDestination = 'exile';
      }

      if (lower.includes('any number of target')) {
        minTargets = 0;
        maxTargets = 99;
      } else {
        const upToMatch = lower.match(/\bup to (one|two|three|four|five|six|seven|eight|nine|ten|\d+) target\b/);
        if (upToMatch) {
          const word = String(upToMatch[1] || '');
          const parsed = ({
            one: 1, two: 2, three: 3, four: 4, five: 5,
            six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
          } as Record<string, number>)[word] ?? Number.parseInt(word, 10);
          if (Number.isFinite(parsed) && parsed > 0) {
            minTargets = 0;
            maxTargets = parsed;
          }
        }
      }

      if (targetDestination === 'battlefield') {
        battlefieldCounters = parseBattlefieldCounterClause(effectTextForTargets);
      }

      if (lower.includes('target nonland permanent card')) {
        targetFilterPermanentOnly = true;
        targetFilterExcludeTypes = ['land'];
      } else if (lower.includes('target permanent card')) {
        targetFilterPermanentOnly = true;
      } else if (lower.includes('target battle card')) {
        targetFilterTypes = ['battle'];
      } else {
        const nonSubtypeCreatureMatch = lower.match(/target\s+non-([a-z0-9'-]+(?:\s+[a-z0-9'-]+)*?)\s+creature\s+card/);
        if (nonSubtypeCreatureMatch) {
          targetFilterTypes = ['creature'];
          targetFilterExcludeTypes = String(nonSubtypeCreatureMatch[1] || '')
            .trim()
            .toLowerCase()
            .split(/\s+/)
            .map((word) => word.trim())
            .filter(Boolean);
        } else {
          const requiredTypeCreatureMatch = lower.match(/target\s+([a-z0-9'-]+(?:\s+[a-z0-9'-]+)*)\s+creature\s+card/);
          if (requiredTypeCreatureMatch) {
            const qualifierWords = String(requiredTypeCreatureMatch[1] || '')
              .trim()
              .toLowerCase()
              .split(/\s+/)
              .map((word) => word.trim())
              .filter(Boolean);
            if (qualifierWords.includes('or') || qualifierWords.includes('and/or')) {
              // "target artifact or creature card" is a disjunction of card types (Restoration
              // Gearsmith, Dukhara Scavenger, Dune Drifter), not a creature that must also be "artifact or".
              targetFilterTypes = [...qualifierWords.filter((word) => word !== 'or' && word !== 'and/or'), 'creature'];
            } else {
              targetFilterTypes = ['creature'];
              targetFilterRequiredTypeWords = qualifierWords;
            }
          }
        }

        if (!Array.isArray(targetFilterRequiredTypeWords) || targetFilterRequiredTypeWords.length === 0) {
          // "target Spirit, instant, or sorcery card": any listed type or subtype, not only the first word.
          const cardListMatch = lower.match(
            /\btarget\s+((?:[a-z][a-z'-]*)(?:\s*,\s*[a-z][a-z'-]*)+(?:\s*,?\s+or\s+[a-z][a-z'-]*)?)\s+cards?\b/,
          );
          const cardListParts = cardListMatch
            ? String(cardListMatch[1] || '')
              .replace(/\s+or\s+/g, ',')
              .split(/\s*,\s*/)
              .map((part) => part.trim().toLowerCase())
              .filter((part) => part && part !== 'or' && part !== 'and')
            : [];
          if (cardListParts.length >= 2 && cardListParts.every((part) => !part.startsWith('non'))) {
            targetFilterTypes = cardListParts;
          } else if (/target\s+noncreature\s*,\s*nonland\s+card/.test(lower) || /target\s+nonland\s*,\s*noncreature\s+card/.test(lower)) {
            targetFilterExcludeTypes = ['creature', 'land'];
          } else if (lower.includes('target creature or battle card')) {
            targetFilterTypes = ['creature', 'battle'];
          } else if (/\btarget aura or equipment card\b/.test(lower) || /\btarget equipment or aura card\b/.test(lower)) {
            targetFilterTypes = ['aura', 'equipment'];
          } else if (lower.includes('target instant card')) {
            targetFilterTypes = ['instant'];
          } else if (lower.includes('target sorcery card')) {
            targetFilterTypes = ['sorcery'];
          } else if (lower.includes('target instant or sorcery card')) {
            targetFilterTypes = ['instant', 'sorcery'];
          } else if (lower.includes('target creature card')) {
            targetFilterTypes = ['creature'];
          } else if (lower.includes('target artifact card')) {
            targetFilterTypes = ['artifact'];
          } else if (lower.includes('target enchantment card')) {
            targetFilterTypes = ['enchantment'];
          } else if (lower.includes('target land card')) {
            targetFilterTypes = ['land'];
          } else if (lower.includes('target planeswalker card')) {
            targetFilterTypes = ['planeswalker'];
          } else if (lower.includes('target noncreature card')) {
            targetFilterExcludeTypes = ['creature'];
          }
        }
      }
    }

    // Non-GY put-on-library destinations (battlefield bounce-to-library, e.g. Lashweed Lurker).
    if (!targetDestination) {
      if (/on top of (?:its|their) owner['\u2019]?s library/.test(lower)) {
        targetDestination = 'library_top';
        destinationUsesSelectedCardOwner = true;
      } else if (lower.includes('on top of your library') || lower.includes('on the top of your library')) {
        targetDestination = 'library_top';
      } else if (/on the bottom of (?:its|their) owner['\u2019]?s library/.test(lower)) {
        targetDestination = 'library_bottom';
        destinationUsesSelectedCardOwner = true;
      } else if (lower.includes('on the bottom of your library')) {
        targetDestination = 'library_bottom';
      }
    }

    const stackTargetType = targetZone !== 'graveyard' ? inferStackTriggerTargetType(lower) : undefined;
    if (stackTargetType) targetType = stackTargetType;
    else if (lower.includes('target creature or planeswalker')) targetType = 'creature or planeswalker';
    else if (/\btarget aura or equipment\b/.test(lower) || /\btarget equipment or aura\b/.test(lower)) targetType = 'aura or equipment';
    else if (lower.includes('target artifact or enchantment')) targetType = 'artifact or enchantment';
    else if (/target artifact, enchantment, or land\b/.test(lower) || /target artifact, land, or enchantment\b/.test(lower) || /target enchantment, artifact, or land\b/.test(lower)) {
      targetType = 'artifact, enchantment, or land';
    }
    else if (lower.includes('target noncreature artifact')) targetType = 'noncreature artifact';
    else if (/target\s+non-[a-z0-9'-]+(?:\s+[a-z0-9'-]+)*\s+creature\b/.test(lower)) targetType = 'creature';
    // "target attacking creature" / "target blocking creature" / "target attacking or blocking creature"
    // (and optional subtype words) do not contain the contiguous substring "target creature".
    else if (/\btarget\s+(?:attacking(?:\s+or\s+blocking)?|blocking)\s+(?:[a-z0-9'-]+\s+)*creature\b/.test(lower)) targetType = 'creature';
    else if (lower.includes('target creature')) targetType = 'creature';
    // Color / status adjectives before the noun: "destroy target nonblack creature" (Chime of Night, Dakmor Lancer),
    // "target tapped creature", "target green or white creature".
    else if (/\btarget\s+(?:(?:non-?[a-z]+|white|blue|black|red|green|colorless|multicolored|monocolored|tapped|untapped|legendary|or|and\/or),?\s+)+creature\b/.test(lower)) targetType = 'creature';
    else if (lower.includes('target player') || lower.includes('target opponent')) targetType = 'player';
    else if (/target permanent or opponent\b/.test(lower) || /target opponent or permanent\b/.test(lower)) targetType = 'permanent or player';
    else if (lower.includes('target permanent')) targetType = 'permanent';
    else if (lower.includes('target land')) targetType = 'land';
    else if (lower.includes('target artifact')) targetType = 'artifact';
    else if (lower.includes('target enchantment')) targetType = 'enchantment';
    else if (lower.includes('target planeswalker')) targetType = 'planeswalker';
    else if (lower.includes('target battle')) targetType = 'battle';
    else if (lower.includes('target nonland')) targetType = 'nonland permanent';
    else if (lower.includes('target noncreature')) targetType = 'noncreature permanent';
    else if (lower.includes('any target')) targetType = 'any';
    // "divided as you choose among one, two, or three targets" (Gang of Devils): untyped counted targets are any targets.
    else if (/\b(?:one or two|one, two, or three|one or more|any number of|up to (?:one|two|three|four|five|\d+)|two|three|four|five|x|\d+) (?:other )?targets\b/.test(lower)) targetType = 'any';
    else {
      // Single or multi-subtype creature target (e.g., "Exile target Skeleton, Spirit, or Zombie.")
      const subtypeTargetMatch = lower.match(/\btarget\s+([a-z][a-z'\-]*(?:(?:,\s*(?:(?:or|and\/or)\s+)?|\s+(?:or|and\/or)\s+)[a-z][a-z'\-]*){0,4})(?=\.|,|\s+(?:you|an|that|with|from|in|on|to|and|until|$))/);
      if (subtypeTargetMatch) {
        const parts = String(subtypeTargetMatch[1] || '')
          .split(/\s*,\s*(?:(?:or|and\/or)\s+)?|\s+(?:or|and\/or)\s+/)
          .map((p) => p.trim())
          .filter(Boolean);
        const normalizedSubtypes = parts.map((p) => normalizeCreatureTypeWord(p)).filter((w): w is string => Boolean(w));
        if (parts.length > 0 && normalizedSubtypes.length === parts.length) {
          targetType = 'creature';
          targetFilterTypes = normalizedSubtypes.map((w) => w.toLowerCase());
          // A lone subtype ("target Symbiote, where X is ...") is also reported as a required type word.
          // A disjunction ("Skeleton, Spirit, or Zombie") stays an any-of list in targetFilterTypes.
          if (normalizedSubtypes.length === 1) {
            targetFilterRequiredTypeWords = Array.from(new Set([...(targetFilterRequiredTypeWords || []), normalizedSubtypes[0]!.toLowerCase()]));
          }
        }
      }
    }
  }

  // Non-GY "up to N target" / "N target" counts (GY branch already sets these when applicable).
  if (requiresTarget && minTargets === undefined && maxTargets === undefined) {
    if (lower.includes('any number of target')) {
      minTargets = 0;
      maxTargets = 99;
    } else if (/\bfor each opponent\b/.test(lower) && /\bup to one target\b/.test(lower)) {
      minTargets = 0;
      const players = Array.isArray(context?.gameState?.players) ? context!.gameState.players : [];
      const controllerId = String(context?.controllerId || '').trim();
      const opponentCount = players.filter((pl: any) => {
        const id = String(pl?.id || '').trim();
        return id && id !== controllerId;
      }).length;
      maxTargets = Math.max(1, opponentCount || 3);
    } else if (/\bup to x target\b/.test(lower)) {
      // UI42: X is a computed count (Martok: opponents you attacked this turn), evaluated when the trigger is put on the stack.
      minTargets = 0;
      const computed = evaluateUpToXTargetCount(lower, context);
      maxTargets = computed ?? 99;
    } else if (/\bup to one target\b/.test(lower)) {
      minTargets = 0;
      maxTargets = 1;
    } else if (/\bup to three target\b/.test(lower)) {
      minTargets = 0;
      maxTargets = 3;
    } else if (/\bup to four target\b/.test(lower)) {
      minTargets = 0;
      maxTargets = 4;
    } else if (/\bone, two, three, or four targets?\b/.test(lower)) {
      minTargets = 1;
      maxTargets = 4;
    } else if (/\bone, two, or three targets?\b/.test(lower)) {
      minTargets = 1;
      maxTargets = 3;
    } else if (/\btwo or three targets?\b/.test(lower)) {
      minTargets = 2;
      maxTargets = 3;
    } else if (/\bone or two targets?\b/.test(lower)) {
      minTargets = 1;
      maxTargets = 2;
    } else if (/\btwo(?:\s+other)?\s+target\b/.test(lower)) {
      minTargets = 2;
      maxTargets = 2;
    } else if (/\btarget\b[\s\S]{0,160}?\band\s+(?:another\s+)?target\b/.test(lower)) {
      // "exchange control of target land you control and target land an opponent controls"
      minTargets = 2;
      maxTargets = 2;
    }
  }

  // Colored-permanent riders (Ugin Eye of the Storms, etc.).
  if (requiresTarget && /\b(?:that(?:'s| is)|which (?:are|is)) one or more colors\b/i.test(lower)) {
    targetFilterRequiresOneOrMoreColors = true;
  }

  // Combat-role noun phrases: "target attacking creature", "target blocking creature",
  // "target attacking or blocking creature" (optional subtype words allowed).
  if (requiresTarget) {
    const combatRoleMatch = lower.match(
      /\btarget\s+(attacking(?:\s+or\s+blocking)?|blocking)(?:\s+[a-z0-9'-]+)*\s+creature\b/,
    );
    if (combatRoleMatch) {
      const role = String(combatRoleMatch[1] || '').replace(/\s+/g, ' ').trim();
      if (role === 'attacking or blocking') targetCombatRole = 'attacking_or_blocking';
      else if (role === 'blocking') targetCombatRole = 'blocking';
      else targetCombatRole = 'attacking';
    }
  }

  // "target Symbiote" / "target Elf": a lone creature subtype names a creature target (Venom, Deadly Devourer).
  if (requiresTarget && !targetType) {
    const subtypeMatch = lower.match(/\btarget\s+([a-z'-]+)/);
    const afterSubtype = subtypeMatch && subtypeMatch.index != null
      ? lower.slice(subtypeMatch.index + subtypeMatch[0].length)
      : '';
    // A comma continues a type list ("Spirit, instant, or sorcery"), not a lone subtype.
    // "target Symbiote, where X is ..." is still that one subtype.
    const listContinues = /^\s*,\s*(?!where\b)[a-z]/.test(afterSubtype);
    if (subtypeMatch && !listContinues) {
      const subtype = normalizeCreatureTypeWord(String(subtypeMatch[1] || ''));
      const next = String(afterSubtype.match(/^\s+([a-z'-]+)/)?.[1] || '');
      if (subtype && !/^(?:or|and|card|cards|spell|spells|permanent|permanents|token|tokens)$/.test(next)) {
        targetType = 'creature';
        targetFilterRequiredTypeWords = Array.from(new Set([...(targetFilterRequiredTypeWords || []), subtype]));
      }
    }
  }

  let targetConstraint: 'opponent' | 'you' | undefined;
  if (requiresTarget) {
    // Only inspect the target *noun phrase* (text after "target" before the effect verb).
    // Sentence-wide / [^.]* scans falsely match Bast's X definition in the same sentence:
    // "target attacking creature gets +X/+X ... creatures you control".
    for (const match of lower.matchAll(/\btarget\b([^.]{0,160})/gi)) {
      const afterTarget = String(match[1] || '');
      const nounPhrase = afterTarget.split(
        /\b(?:gets?|gains?|becomes?|deals?|loses?|fights?|blocks?|attacks?|is|are|can't|can|may|returns?|puts?|exiles?|destroys?|sacrifices?|taps?|untaps?|has|have|with)\b/i,
      )[0] || '';
      if (/\ban? opponent controls\b/.test(nounPhrase) || /\bopponent controls\b/.test(nounPhrase)) {
        targetConstraint = 'opponent';
        break;
      }
      if (/\byou control\b/.test(nounPhrase)) {
        targetConstraint = 'you';
        break;
      }
      // "For each opponent, ... target X that player controls" (Grasp of Fate).
      if (/\bthat player controls\b/.test(nounPhrase) && /\bfor each opponent\b/.test(lower)) {
        targetConstraint = 'opponent';
        break;
      }
    }
    // Two-slot exchanges must keep both controllers legal in one prompt.
    if (
      /\btarget\b[^.]{0,160}\byou control\b/.test(lower)
      && /\btarget\b[^.]{0,160}\ban? opponent controls\b/.test(lower)
    ) {
      targetConstraint = undefined;
    }
  }

  return {
    requiresTarget,
    targetType,
    targetConstraint,
    targetZone,
    targetDestination,
    targetGraveyardScope,
    destinationUsesSelectedCardOwner,
    battlefieldControllerMode,
    battlefieldCounters,
    targetAction,
    targetFilterTypes,
    targetFilterRequiredTypeWords,
    targetFilterExcludeTypes,
    targetFilterPermanentOnly,
    targetFilterExactManaValue,
    targetFilterMinManaValue,
    targetFilterMaxManaValue,
    targetTotalPowerLimit,
    targetCastWithoutPayingManaCost,
    targetCastIsOptional,
    targetFilterRequiresOneOrMoreColors,
    targetCombatRole,
    minTargets,
    maxTargets,
    ...(targetSlots ? { targetSlots } : {}),
  };
}

