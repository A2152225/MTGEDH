// server/src/rules-engine/targeting-handlers/targetingParseTargetRequirements.ts
// Origin parent: server/src/rules-engine/targeting.ts
// Cluster moved: parseTargetRequirements plus exclusive graveyard-target helpers
//   and graveyard-target helpers.
// Public entry symbols: parseTargetRequirements, matchesGraveyardCardTargetType,
//   requiresTargeting, GroupedTargetRequirement.
// Stat/keyword filters live in targetingParseTargetRequirementRestrictions.ts.

import { isCreatureTypeWord } from '../../../../shared/src/creatureTypes.js';
import { inferManaValueConstraintFromText, type DynamicManaValueContext } from '../../state/modules/graveyard-mana-value.js';
import type { StatRequirement, TargetRestriction } from './targetingSpellSpecTypes.js';
import {
  attachParsedTargetRequirementStatKeywordFilters,
  parseTargetRequirementStatKeywordFilters,
  stripTargetTypeRestrictionSuffix,
} from './targetingParseTargetRequirementRestrictions.js';
import { matchAnyGraveyardTargetClause, matchAnyGraveyardUpToTargetClause, matchExiledCardTargetClause, normalizeGraveyardCardScope as normalizeGraveyardScope } from './targetingGraveyardCardClauseMatch.js';
import { matchCountedGraveyardCardTargets } from './targetingGraveyardCountedTargets.js';
import { matchSpellOrPermanentUnionTarget } from './targetingSpellOrPermanentUnion.js';
import { parseTypedCounterSpellTarget } from './targetingTypedCounterSpell.js';
import { parseEachOfCountedTargets } from './targetingEachOfCountedTargets.js';
import { parseTrailingTargetPhrase, type TargetQualifiers } from './targetingQualifiedTargetPhrase.js';

export {
  parseTargetRequirementStatKeywordFilters,
  stripTargetTypeRestrictionSuffix,
  attachParsedTargetRequirementStatKeywordFilters,
  permanentMatchesTargetRequirementStatKeywordFilters,
} from './targetingParseTargetRequirementRestrictions.js';
export type { ParsedTargetRequirementStatKeywordFilters } from './targetingParseTargetRequirementRestrictions.js';

import {
  buildGraveyardCardTargetType,
  buildGraveyardCardTargetTypes,
  buildGraveyardCardTargetDescription,
  buildManaValueConstraintSuffix,
  buildManaValueConstraintFromClause,
  parseTargetTypePhrase,
  requiresTargeting,
} from './targetingGraveyardCardAndPhraseHelpers.js';
export { matchesGraveyardCardTargetType } from './targetingGraveyardCardAndPhraseHelpers.js';
export { requiresTargeting };


export interface GroupedTargetRequirement {
  readonly groupBy: 'controller';
  readonly groupPlayers: 'each_player' | 'each_opponent';
  readonly minTargetsPerGroup: number;
  readonly maxTargetsPerGroup: number;
  readonly maxGroups?: number;
}

/**
 * Parse target requirements from oracle text
 * Returns details about what types of targets are needed and how many
 */
export function parseTargetRequirements(oracleText?: string, options?: DynamicManaValueContext): {
  needsTargets: boolean;
  targetTypes: string[];
  minTargets: number;
  maxTargets: number;
  minTargetsIsX?: boolean;
  maxTargetsIsX?: boolean;
  targetDescription: string;
  groupedTargets?: GroupedTargetRequirement;
  perOpponent?: boolean;  // For "for each opponent, up to one target X that player controls"
  targetControllerConstraint?: 'opponent' | 'that_player' | 'you' | 'any';
  graveyardScope?: 'your' | 'opponent' | 'any';
  targetFilterExactManaValue?: number;
  targetFilterMinManaValue?: number;
  targetFilterMaxManaValue?: number;
  targetTotalPowerLimit?: number;
  targetFilterExcludeTypes?: string[];
  targetRestriction?: TargetRestriction;
  statRequirement?: StatRequirement;
  creatureRestriction?: TargetRestriction;
  stackObjectMustHaveSingleTarget?: boolean;
  stackObjectMustTargetOnlySinglePermanentOrPlayer?: boolean;
  stackTargetsIgnoreCantBeCountered?: boolean;
  targetQualifiers?: TargetQualifiers;
} {
  if (!oracleText) return { needsTargets: false, targetTypes: [], minTargets: 0, maxTargets: 0, targetDescription: '' };
  
  const t = oracleText.toLowerCase();
  const xValue = typeof options?.xValue === 'number' && Number.isFinite(options.xValue)
    ? Number(options.xValue)
    : undefined;
  const manaValueContext: DynamicManaValueContext = {
    ...(options || {}),
    ...(typeof xValue === 'number' ? { xValue } : null),
  };
  const targetTypes: string[] = [];
  let minTargets = 0;
  let maxTargets = 0;
  let targetDescription = '';
  const statKeywordFilters = parseTargetRequirementStatKeywordFilters(oracleText);
  const stackTargetsIgnoreCantBeCountered =
    /\bexile\b[\s\S]*\btarget spells?\b/i.test(oracleText)
    && !/\bcounter\b[\s\S]*\btarget spells?\b/i.test(oracleText);
  const finish = <T extends { needsTargets: boolean }>(result: T) =>
    attachParsedTargetRequirementStatKeywordFilters({
      ...result,
      ...(stackTargetsIgnoreCantBeCountered ? { stackTargetsIgnoreCantBeCountered: true } : {}),
    }, statKeywordFilters);

  const typedCounterSpell = parseTypedCounterSpellTarget(t);
  if (typedCounterSpell) return finish(typedCounterSpell);

  const parseGroupedTargetPhrase = (
    rawTargetPhrase: string,
  ): { targetTypes: string[]; excludeTypes: string[] } => {
    const normalized = String(rawTargetPhrase || '').trim().toLowerCase();
    const excludeTypes = Array.from(
      normalized.matchAll(/\bnon(artifact|creature|enchantment|land|planeswalker)\b/g),
    ).map((match) => String(match[1]));
    const positivePhrase = normalized
      .replace(/\bnon(?:artifact|creature|enchantment|land|planeswalker)\b[\s,]*/g, '')
      .trim();
    const parsedTypes = stripTargetTypeRestrictionSuffix(positivePhrase)
      .split(/\s+or\s+/)
      .map((type) => type.trim())
      .filter(Boolean);
    return {
      targetTypes: parsedTypes.length > 0 ? parsedTypes : ['permanent'],
      excludeTypes,
    };
  };
  
  // Check for "Choose any number of target opponents" pattern (Strive spells like Call the Coppercoats)
  // Pattern: "choose any number of target opponents" - can target 0 or more opponents
  const anyNumberOpponentsMatch = t.match(/choose\s+any\s+number\s+of\s+target\s+opponents?/i);
  if (anyNumberOpponentsMatch) {
    minTargets = 0; // "any number" means minimum is 0
    maxTargets = 999; // Effectively unlimited (bounded by number of opponents)
    targetTypes.push('opponent');
    targetDescription = 'any number of target opponents';
    return { 
      needsTargets: true, 
      targetTypes, 
      minTargets, 
      maxTargets, 
      targetDescription,
      targetControllerConstraint: 'opponent',
    };
  }

  const anyNumberGraveyardTotalPowerMatch = t.match(/any\s+number\s+of\s+target\s+(?:(creature|artifact|enchantment|land|instant|sorcery|planeswalker|nonland|noncreature)\s+)?cards?\s+with\s+total\s+power\s+(\d+)\s+or\s+less\s+from\s+(your|a|any)\s+graveyard/i);
  if (anyNumberGraveyardTotalPowerMatch) {
    const rawTargetType = String(anyNumberGraveyardTotalPowerMatch[1] || '').trim().toLowerCase();
    const totalPowerLimit = Number.parseInt(String(anyNumberGraveyardTotalPowerMatch[2] || ''), 10);
    const scope = normalizeGraveyardScope(anyNumberGraveyardTotalPowerMatch[3]);
    minTargets = 0;
    maxTargets = 99;
    targetTypes.push(buildGraveyardCardTargetType(rawTargetType));
    targetDescription = `any number of target ${rawTargetType ? `${rawTargetType} ` : ''}cards with total power ${totalPowerLimit} or less from ${scope === 'your' ? 'your' : 'a'} graveyard`;
    return { needsTargets: true, targetTypes, minTargets, maxTargets, targetDescription, graveyardScope: scope, ...(Number.isFinite(totalPowerLimit) ? { targetTotalPowerLimit: totalPowerLimit } : {}) };
  }

  const anyNumberTargetsMatch = t.match(/(?:choose\s+)?any\s+number\s+of\s+target\s+([^.]+)/i);
  if (anyNumberTargetsMatch) {
    const targetPhrase = anyNumberTargetsMatch[1].trim();
    const normalizedTargetPhrase = targetPhrase
      .replace(/\beach\b/g, '')
      .replace(/\buntil end of turn\b/g, '')
      .replace(/\s+/g, ' ')
      .trim();

    minTargets = 0;
    maxTargets = 999;

    if (/\bopponents?\b/i.test(normalizedTargetPhrase)) {
      targetTypes.push('opponent');
      targetDescription = `any number of target ${normalizedTargetPhrase}`;
      return {
        needsTargets: true,
        targetTypes,
        minTargets,
        maxTargets,
        targetDescription,
        targetControllerConstraint: 'opponent',
      };
    }

    if (/^players?\b/i.test(normalizedTargetPhrase)) {
      const playerPhrase = normalizedTargetPhrase
        .replace(/\s+(?:lose|loses|gain|gains|draw|draws|discard|discards|sacrifice|sacrifices|mill|mills|create|creates|deals?)\b[\s\S]*$/i, '')
        .trim();
      targetTypes.push('player');
      targetDescription = `any number of target ${playerPhrase || 'players'}`;
      return finish({
        needsTargets: true,
        targetTypes,
        minTargets,
        maxTargets,
        targetDescription,
        targetControllerConstraint: 'any',
      });
    }

    const anyNumberGraveyardCards = normalizedTargetPhrase.match(/^(?:([a-z/\s-]+?)\s+)?cards?\b[^.]*?\b(?:from|in)\s+(?:(your|a\s+single|a|any|an opponent's|target player's)\s+)?graveyards?\b/i);
    if (anyNumberGraveyardCards) {
      const rawType = String(anyNumberGraveyardCards[1] || '').trim().toLowerCase();
      const scope = normalizeGraveyardScope(anyNumberGraveyardCards[2]);
      targetTypes.push(...buildGraveyardCardTargetTypes(rawType));
      targetDescription = buildGraveyardCardTargetDescription(rawType, scope, 'any number of target').replace(/ card in /, ' cards in ');
      return finish({ needsTargets: true, targetTypes, minTargets, maxTargets, targetDescription, graveyardScope: scope });
    }
    if (/\bcreatures?\b/i.test(normalizedTargetPhrase)) {
      targetTypes.push('creature');
    } else if (/\bspells?\b/i.test(normalizedTargetPhrase) && !/\bpermanent\b/i.test(normalizedTargetPhrase)) {
      targetTypes.push('spell');
    } else if (/\bartifacts?\b/i.test(normalizedTargetPhrase)) {
      targetTypes.push('artifact');
    } else if (/\benchantments?\b/i.test(normalizedTargetPhrase)) {
      targetTypes.push('enchantment');
    } else if (/\bpermanents?\b/i.test(normalizedTargetPhrase)) {
      targetTypes.push('permanent');
    } else {
      targetTypes.push(normalizedTargetPhrase.replace(/\s+you control|\s+an opponent controls|\s+with different controllers/g, '').trim());
    }

    targetDescription = `any number of target ${normalizedTargetPhrase}`;
    return finish({
      needsTargets: true,
      targetTypes,
      minTargets,
      maxTargets,
      targetDescription,
      targetControllerConstraint: /\byou control\b/i.test(normalizedTargetPhrase)
        ? 'you'
        : (/\ban opponent controls\b/i.test(normalizedTargetPhrase) ? 'opponent' : 'any'),
    });
  }
  
  // Generic grouped controller targeting:
  // "For each player/opponent, choose target ... that player controls."
  const groupedExactMatch = t.match(
    /for each (player|opponent),?\s+(?:choose\s+)?(?:destroy|exile|return|tap|untap)?\s*target\s+([^.]+?)\s+that\s+player\s+controls/i,
  );
  if (groupedExactMatch) {
    const groupPlayers = groupedExactMatch[1] === 'player' ? 'each_player' : 'each_opponent';
    const targetPhrase = groupedExactMatch[2].trim();
    const parsed = parseGroupedTargetPhrase(targetPhrase);
    return finish({
      needsTargets: true,
      targetTypes: parsed.targetTypes,
      minTargets: 1,
      maxTargets: 1,
      targetDescription: `for each ${groupedExactMatch[1]}, target ${targetPhrase} that player controls`,
      groupedTargets: {
        groupBy: 'controller',
        groupPlayers,
        minTargetsPerGroup: 1,
        maxTargetsPerGroup: 1,
      },
      ...(groupPlayers === 'each_opponent' ? { perOpponent: true } : {}),
      targetControllerConstraint: 'that_player',
      ...(parsed.excludeTypes.length > 0 ? { targetFilterExcludeTypes: parsed.excludeTypes } : {}),
    });
  }

  const groupedUpToMatch = t.match(
    /for each (player|opponent),?\s+(?:choose\s+)?(?:destroy|exile|return|tap|untap)?\s*up\s+to\s+(\w+)\s+target\s+([^.]+?)\s+that\s+player\s+controls/i,
  );
  if (groupedUpToMatch) {
    const groupPlayers = groupedUpToMatch[1] === 'player' ? 'each_player' : 'each_opponent';
    const numWord = groupedUpToMatch[2];
    const targetPhrase = groupedUpToMatch[3].trim();
    const numMap: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5 };
    const maxPerGroup = numMap[numWord] || parseInt(numWord, 10) || 1;
    const parsed = parseGroupedTargetPhrase(targetPhrase);
    return finish({
      needsTargets: true,
      targetTypes: parsed.targetTypes,
      minTargets: 0,
      maxTargets: maxPerGroup,
      targetDescription: `for each ${groupedUpToMatch[1]}, up to ${numWord} target ${targetPhrase} that player controls`,
      groupedTargets: {
        groupBy: 'controller',
        groupPlayers,
        minTargetsPerGroup: 0,
        maxTargetsPerGroup: maxPerGroup,
      },
      ...(groupPlayers === 'each_opponent' ? { perOpponent: true } : {}),
      targetControllerConstraint: 'that_player',
      ...(parsed.excludeTypes.length > 0 ? { targetFilterExcludeTypes: parsed.excludeTypes } : {}),
    });
  }

  // Legacy "for each opponent, X target Y that player controls" patterns.
  // Examples:
  // - "For each opponent, destroy up to one target artifact or enchantment that player controls."
  // - "For each opponent, exile target creature that player controls."
  const perOpponentMatch = t.match(/for each opponent,?\s+(?:destroy|exile|return|tap|untap)?\s*up\s+to\s+(\w+)\s+target\s+([^.]+?)\s+that\s+player\s+controls/i);
  if (perOpponentMatch) {
    const numWord = perOpponentMatch[1];
    const targetType = perOpponentMatch[2].trim();
    const numMap: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5 };
    const targetsPerOpponent = numMap[numWord] || parseInt(numWord, 10) || 1;
    // For "up to", min is 0
    minTargets = 0;
    maxTargets = targetsPerOpponent;
    // Parse the target type (e.g., "artifact or enchantment")
    const types = targetType.split(/\s+or\s+/);
    for (const type of types) {
      targetTypes.push(type.trim());
    }
    targetDescription = `for each opponent, up to ${numWord} target ${targetType} that player controls`;
    return finish({
      needsTargets: true,
      targetTypes,
      minTargets,
      maxTargets,
      targetDescription,
      groupedTargets: {
        groupBy: 'controller',
        groupPlayers: 'each_opponent',
        minTargetsPerGroup: 0,
        maxTargetsPerGroup: targetsPerOpponent,
      },
      perOpponent: true,
      targetControllerConstraint: 'that_player',
    });
  }
  
  // Check for "for each opponent, target X that player controls" (exact one, not "up to")
  const perOpponentExactMatch = t.match(/for each opponent,?\s+(?:destroy|exile|return|tap|untap)?\s*target\s+([^.]+?)\s+that\s+player\s+controls/i);
  if (perOpponentExactMatch) {
    const targetType = perOpponentExactMatch[1].trim();
    minTargets = 1;
    maxTargets = 1;
    const types = targetType.split(/\s+or\s+/);
    for (const type of types) {
      targetTypes.push(type.trim());
    }
    targetDescription = `for each opponent, target ${targetType} that player controls`;
    return finish({
      needsTargets: true, 
      targetTypes, 
      minTargets, 
      maxTargets, 
      targetDescription,
      groupedTargets: {
        groupBy: 'controller',
        groupPlayers: 'each_opponent',
        minTargetsPerGroup: 1,
        maxTargetsPerGroup: 1,
      },
      perOpponent: true,
      targetControllerConstraint: 'that_player',
    });
  }

  // Check for graveyard-to-hand card targeting on activated abilities.
  // Examples:
  // - "Return target creature card from your graveyard to your hand."
  // - "Return up to one target artifact card from your graveyard to your hand."
  const graveyardUpToMatch = t.match(/up\s+to\s+(\w+)\s+target\s+(?:(.+?)\s+)?card((?:\s+with\s+mana\s+value\s+.+?)?)\s+(?:from|in)\s+(?:your\s+)?graveyard\s+to\s+your\s+hand/i);
  if (graveyardUpToMatch) {
    const numWord = String(graveyardUpToMatch[1] || '').toLowerCase();
    const rawTargetType = String(graveyardUpToMatch[2] || '').trim().toLowerCase();
    const manaValueConstraint = buildManaValueConstraintFromClause(graveyardUpToMatch[3], manaValueContext);
    const numMap: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5 };
    maxTargets = numMap[numWord] || parseInt(numWord, 10) || 1;
    minTargets = 0;
    targetTypes.push(...buildGraveyardCardTargetTypes(rawTargetType));
    targetDescription = buildGraveyardCardTargetDescription(rawTargetType, 'your', `up to ${numWord} target`) + buildManaValueConstraintSuffix(manaValueConstraint.targetFilterExactManaValue, manaValueConstraint.targetFilterMaxManaValue, manaValueConstraint.targetFilterMinManaValue);
    return { needsTargets: true, targetTypes, minTargets, maxTargets, targetDescription, graveyardScope: 'your', ...manaValueConstraint };
  }

  const graveyardMatch = t.match(/target\s+(?:(.+?)\s+)?card(?:\s+and\s+all\s+other\s+cards\s+with\s+the\s+same\s+name\s+as\s+that\s+card)?((?:\s+with\s+mana\s+value\s+.+?)?)\s+(?:from|in)\s+(?:your\s+)?graveyard\s+to\s+your\s+hand/i);
  if (graveyardMatch) {
    const rawTargetType = String(graveyardMatch[1] || '').trim().toLowerCase();
    const manaValueConstraint = buildManaValueConstraintFromClause(graveyardMatch[2], manaValueContext);
    const counted = matchCountedGraveyardCardTargets(t);
    minTargets = maxTargets = counted?.count ?? 1;
    targetTypes.push(...buildGraveyardCardTargetTypes(rawTargetType));
    targetDescription = buildGraveyardCardTargetDescription(rawTargetType, 'your', counted ? `${counted.countWord} target` : 'target') + buildManaValueConstraintSuffix(manaValueConstraint.targetFilterExactManaValue, manaValueConstraint.targetFilterMaxManaValue, manaValueConstraint.targetFilterMinManaValue);
    return { needsTargets: true, targetTypes, minTargets, maxTargets, targetDescription, graveyardScope: 'your', ...manaValueConstraint };
  }

  const anyGraveyardUpToMatch = matchAnyGraveyardUpToTargetClause(t);
  if (anyGraveyardUpToMatch) {
    const numWord = String(anyGraveyardUpToMatch[1] || '').toLowerCase();
    const rawTargetType = String(anyGraveyardUpToMatch[2] || '').trim().toLowerCase();
    const manaValueConstraint = buildManaValueConstraintFromClause(anyGraveyardUpToMatch[3], manaValueContext);
    const scope = normalizeGraveyardScope(anyGraveyardUpToMatch[4]);
    const numMap: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5 };
    maxTargets = numMap[numWord] || parseInt(numWord, 10) || 1;
    minTargets = 0;
    targetTypes.push(...buildGraveyardCardTargetTypes(rawTargetType));
    targetDescription = buildGraveyardCardTargetDescription(rawTargetType, scope, `up to ${numWord} target`) + buildManaValueConstraintSuffix(manaValueConstraint.targetFilterExactManaValue, manaValueConstraint.targetFilterMaxManaValue, manaValueConstraint.targetFilterMinManaValue);
    return { needsTargets: true, targetTypes, minTargets, maxTargets, targetDescription, graveyardScope: scope, ...manaValueConstraint };
  }

  const anyGraveyardMatch = matchAnyGraveyardTargetClause(t);
  if (anyGraveyardMatch) {
    const rawTargetType = String(anyGraveyardMatch[1] || '').trim().toLowerCase();
    const manaValueConstraint = buildManaValueConstraintFromClause(anyGraveyardMatch[2], manaValueContext);
    const scope = normalizeGraveyardScope(anyGraveyardMatch[3]);
    const isXCount = typeof anyGraveyardMatch.index === 'number' && /\bx\s+$/i.test(t.slice(0, anyGraveyardMatch.index));
    const counted = isXCount ? null : matchCountedGraveyardCardTargets(t);
    minTargets = maxTargets = isXCount ? 0 : (counted?.count ?? 1);
    targetTypes.push(...buildGraveyardCardTargetTypes(rawTargetType));
    const prefix = isXCount ? 'x target' : (counted ? `${counted.countWord} target` : 'target');
    targetDescription = buildGraveyardCardTargetDescription(rawTargetType, scope, prefix) + buildManaValueConstraintSuffix(manaValueConstraint.targetFilterExactManaValue, manaValueConstraint.targetFilterMaxManaValue, manaValueConstraint.targetFilterMinManaValue);
    return { needsTargets: true, targetTypes, minTargets, maxTargets, targetDescription, graveyardScope: scope, ...(isXCount ? { minTargetsIsX: true, maxTargetsIsX: true } : {}), ...manaValueConstraint };
  }

  const commanderTargetMatch = t.match(/\btarget\s+commander\s+(you own|you control)\b/i);
  if (commanderTargetMatch) {
    return { needsTargets: true, targetTypes: ['commander_you_own'], minTargets: 1, maxTargets: 1, targetDescription: 'target commander ' + commanderTargetMatch[1].toLowerCase() };
  }

  const exiledCardMatch = matchExiledCardTargetClause(t);
  if (exiledCardMatch) {
    return { needsTargets: true, targetTypes: [exiledCardMatch.targetType], minTargets: 1, maxTargets: 1, targetDescription: exiledCardMatch.description };
  }
  
  const eachOfCountedTargets = parseEachOfCountedTargets(t);
  if (eachOfCountedTargets) return finish(eachOfCountedTargets);

  // Check for "up to X [other] target" patterns (Return to Dust bonus clause, etc.)
  const upToMatch = t.match(/up\s+to\s+(\w+)(?:\s+other)?\s+target\s+([^.]+?)(?:\s+that\s+player\s+controls|\.|,|$)/i);
  if (upToMatch) {
    const numWord = String(upToMatch[1] || '').toLowerCase();
    const rawTargetType = String(upToMatch[2] || '').trim().toLowerCase();
    const numMap: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5 };
    const isXCount = numWord === 'x';
    maxTargets = isXCount ? 0 : (numMap[numWord] || parseInt(numWord, 10) || 1);
    minTargets = 0; // "up to" means minimum is 0
    targetTypes.push(...parseTargetTypePhrase(rawTargetType));
    targetDescription = `up to ${numWord} target ${rawTargetType}`;
    return finish({ needsTargets: true, targetTypes, minTargets, maxTargets, targetDescription, ...(isXCount ? { maxTargetsIsX: true } : {}) });
  }
  
  // Check for "X target" patterns (e.g., "two target creatures")
  const multiTargetMatch = t.match(/(\w+)\s+(?:other\s+)?target\s+([^.]+?)(?:\.|,|$)/i);
  if (multiTargetMatch) {
    const numWord = String(multiTargetMatch[1] || '').toLowerCase();
    const rawTargetType = String(multiTargetMatch[2] || '').trim().toLowerCase();
    const numMap: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5 };
    const isXCount = numWord === 'x';
    const num = isXCount ? 0 : (numMap[numWord] || parseInt(numWord, 10));
    if (isXCount || (num && num > 0)) {
      minTargets = isXCount ? 0 : num;
      maxTargets = isXCount ? 0 : num;
      targetTypes.push(...parseTargetTypePhrase(rawTargetType));
      targetDescription = `${numWord} target ${rawTargetType}`;
      return finish({
        needsTargets: true,
        targetTypes,
        minTargets,
        maxTargets,
        targetDescription,
        ...(isXCount ? { minTargetsIsX: true, maxTargetsIsX: true } : {}),
      });
    }
  }
  
  // Check for "any target" (can target creatures, planeswalkers, or players)
  if (/any\s+target/i.test(t)) {
    minTargets = 1;
    maxTargets = 1;
    targetTypes.push('any');
    targetDescription = 'any target';
    return { needsTargets: true, targetTypes, minTargets, maxTargets, targetDescription };
  }

  const nonSubtypeCreatureTargetMatch = t.match(/target\s+non-([a-z0-9'-]+(?:\s+(?!enchantment\b|artifact\b|land\b|permanent\b|planeswalker\b|you\b|an\b|becomes?\b|gets?\b|gains?\b|is\b)[a-z0-9'-]+)?)\s+creature(?:\s+(you\s+control|an\s+opponent\s+controls))?/i);
  if (nonSubtypeCreatureTargetMatch) {
    minTargets = 1;
    maxTargets = 1;
    targetTypes.push('creature');
    const excludedTypes = String(nonSubtypeCreatureTargetMatch[1] || '')
      .trim()
      .toLowerCase()
      .split(/\s+/)
      .map((word) => word.trim())
      .filter(Boolean);
    const scope = String(nonSubtypeCreatureTargetMatch[2] || '').trim().toLowerCase();
    targetDescription = `target non-${String(nonSubtypeCreatureTargetMatch[1] || '').trim()} creature${scope ? ` ${scope}` : ''}`;
    return finish({
      needsTargets: true,
      targetTypes,
      minTargets,
      maxTargets,
      targetDescription,
      targetFilterExcludeTypes: excludedTypes,
      ...(scope === 'you control' ? { targetControllerConstraint: 'you' as const } : {}),
      ...(scope === 'an opponent controls' ? { targetControllerConstraint: 'opponent' as const } : {}),
    });
  }
  
  // Comma/or multi-type lists (Atraxa's Fall, Nature's Claim). Must run before
  // the first-type-only "target artifact" match.
  const multiPermanentTypeMatch = t.match(
    /target\s+((?:(?:non(?:land|creature)\s+)?(?:artifact|battle|enchantment|creature|land|planeswalker|permanent)s?(?:\s*,?\s+or\s+|\s+and\/or\s+|\s*,\s*))+(?:(?:non(?:land|creature)\s+)?(?:artifact|battle|enchantment|creature|land|planeswalker|permanent)s?))(?:\s+(you\s+control|an\s+opponent\s+controls|you\s+don'?t\s+control))?(?:\s+with\b[^.]+)?/i,
  );
  if (multiPermanentTypeMatch && !/\b(?:artifact or creature|creature or artifact) spell\b/i.test(t)) {
    const parsedTypes = parseTargetTypePhrase(multiPermanentTypeMatch[1]);
    if (parsedTypes.length > 1) {
      minTargets = 1;
      maxTargets = 1;
      targetTypes.push(...parsedTypes);
      // Keep the controller scope ("planeswalker or creature you control") like the single-type branch.
      const scope = String(multiPermanentTypeMatch[2] || '').trim().toLowerCase().replace(/\s+/g, ' ');
      targetDescription = `target ${String(multiPermanentTypeMatch[1] || '').trim()}${scope ? ` ${scope}` : ''}`;
      return finish({
        needsTargets: true,
        targetTypes,
        minTargets,
        maxTargets,
        targetDescription,
        ...(scope === 'you control' ? { targetControllerConstraint: 'you' as const } : {}),
        ...(scope === 'an opponent controls' || /^you don'?t control$/.test(scope) ? { targetControllerConstraint: 'opponent' as const } : {}),
      });
    }
  }

  // "target spell or permanent" / "target spell or nonland permanent" must run
  // before the generic "target spell" matcher, which would drop the permanent.
  const spellOrPermanentUnion = matchSpellOrPermanentUnionTarget(t);
  if (spellOrPermanentUnion) {
    return finish(spellOrPermanentUnion);
  }

  // Bolt Bend: "target spell or ability" is both stack kinds, not just "spell".
  const spellOrAbilityMatch = t.match(/target\s+spell or ability(?:\s+with a single target)?/i);
  if (spellOrAbilityMatch) {
    minTargets = 1;
    maxTargets = 1;
    targetTypes.push('spell', 'ability');
    targetDescription = String(spellOrAbilityMatch[0] || 'target spell or ability').trim();
    return finish({ needsTargets: true, targetTypes, minTargets, maxTargets, targetDescription });
  }

  // Disallow / Voidslime: "target spell, activated ability, or triggered ability".
  // Must run before the generic "target spell" matcher, which would otherwise drop abilities.
  const spellActivatedOrTriggeredMatch = t.match(
    /target\s+spell,\s*activated(?:\s+ability)?,\s*or\s*triggered ability/i,
  );
  if (spellActivatedOrTriggeredMatch) {
    minTargets = 1;
    maxTargets = 1;
    targetTypes.push('spell', 'ability');
    targetDescription = String(spellActivatedOrTriggeredMatch[0] || 'target spell, activated ability, or triggered ability').trim();
    return finish({ needsTargets: true, targetTypes, minTargets, maxTargets, targetDescription });
  }

  // Theater of Horrors / similar: "target opponent or planeswalker" (player OR PW).
  // Must run before the single-type matcher, which would only keep "opponent".
  const opponentOrPlaneswalkerMatch = t.match(
    /target\s+(opponent|player)\s+or\s+planeswalker/i,
  );
  if (opponentOrPlaneswalkerMatch) {
    const playerKind = String(opponentOrPlaneswalkerMatch[1] || 'opponent').toLowerCase();
    minTargets = 1;
    maxTargets = 1;
    targetTypes.push(playerKind, 'planeswalker');
    targetDescription = `target ${playerKind} or planeswalker`;
    return finish({ needsTargets: true, targetTypes, minTargets, maxTargets, targetDescription });
  }

  // Check for standard "target X" patterns
  // Include counterspell subjects: "target noncreature spell", "target creature spell", "target spell"
  // Prefixes (tapped / attacking or blocking / …) are stripped into targetRestriction.
  const targetMatch = t.match(/target\s+(?:(?:tapped|untapped|attacking or blocking|attacking|blocking)\s+)?(artifact\s+or\s+creature\s+spell|creature\s+or\s+artifact\s+spell|creature|permanent|artifact|enchantment|land|battle|player|opponent|planeswalker|spell|nonland\s+permanent|noncreature\s+permanent|noncreature\s+spell|creature\s+spell|instant\s+or\s+sorcery\s+spell|instant\s+spell|sorcery\s+spell)(?:\s+(you\s+control|an\s+opponent\s+controls))?/i);
  if (targetMatch) {
    minTargets = 1;
    maxTargets = 1;
    targetTypes.push(targetMatch[1]);
    const scope = String(targetMatch[2] || '').trim().toLowerCase();
    targetDescription = `target ${targetMatch[1]}${scope ? ` ${scope}` : ''}`;
    return finish({
      needsTargets: true,
      targetTypes,
      minTargets,
      maxTargets,
      targetDescription,
      ...(scope === 'you control' ? { targetControllerConstraint: 'you' as const } : {}),
      ...(scope === 'an opponent controls' ? { targetControllerConstraint: 'opponent' as const } : {}),
    });
  }
  
  // "target triggered ability" and "target activated or triggered ability" (Strionic Resonator, Abstruse Archaic).
  const abilityTargetMatch = t.match(/target\s+(?:(?:activated|triggered)\s+or\s+(?:activated|triggered)\s+ability|(?:activated|triggered)\s+ability)(?:\s+(you\s+control|an\s+opponent\s+controls))?/i);
  if (abilityTargetMatch) {
    minTargets = 1;
    maxTargets = 1;
    targetTypes.push('ability');
    const scope = String(abilityTargetMatch[1] || '').trim().toLowerCase();
    targetDescription = `target ability${scope ? ` ${scope}` : ''}`;
    return finish({
      needsTargets: true,
      targetTypes,
      minTargets,
      maxTargets,
      targetDescription,
      ...(scope === 'you control' ? { targetControllerConstraint: 'you' as const } : {}),
      ...(scope === 'an opponent controls' ? { targetControllerConstraint: 'opponent' as const } : {}),
    });
  }

  // Multi-subtype OR: "target Insect, Rat, Spider, or Squirrel" (Swarmyard).
  // Must run before the single-subtype matcher, which would only keep "Insect".
  // Require a trailing ", or X" / " or X" so bare "target Insect" stays single-type.
  const multiSubtypeTargetMatch = t.match(
    /target\s+([a-z][a-z0-9'-]+(?:,\s*[a-z][a-z0-9'-]+)*(?:,?\s+(?:and\/or|or)\s+[a-z][a-z0-9'-]+))(?:\s+(you\s+control|an\s+opponent\s+controls))?/i,
  );
  if (multiSubtypeTargetMatch) {
    const subtypeRaw = String(multiSubtypeTargetMatch[1] || '')
      .replace(/\s*,\s*(?:and\/or|or)\s+/gi, ',')
      .replace(/\s+(?:and\/or|or)\s+/gi, ',')
      .replace(/\s*,\s*/g, ',')
      .trim();
    const subtypes = subtypeRaw
      .split(',')
      .map((part) => part.replace(/^(?:an?\s+)/i, '').trim().toLowerCase())
      .filter(Boolean);
    if (subtypes.length >= 2 && subtypes.every((subtype) => isCreatureTypeWord(subtype))) {
      minTargets = 1;
      maxTargets = 1;
      targetTypes.push(...subtypes);
      const scope = String(multiSubtypeTargetMatch[2] || '').trim().toLowerCase();
      targetDescription = `target ${String(multiSubtypeTargetMatch[1] || '').trim()}${scope ? ` ${scope}` : ''}`;
      return finish({
        needsTargets: true,
        targetTypes,
        minTargets,
        maxTargets,
        targetDescription,
        ...(scope === 'you control' ? { targetControllerConstraint: 'you' as const } : {}),
        ...(scope === 'an opponent controls' ? { targetControllerConstraint: 'opponent' as const } : {}),
      });
    }
  }

  const trailingTarget = parseTrailingTargetPhrase(t);
  return trailingTarget ? finish(trailingTarget) : { needsTargets: false, targetTypes: [], minTargets: 0, maxTargets: 0, targetDescription: '' };
}
