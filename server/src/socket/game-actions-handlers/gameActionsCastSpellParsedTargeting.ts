/**
 * Origin parent: server/src/socket/game-actions-handlers/gameActionsSpellTargetSelection.ts
 *
 * Cluster moved: IR-primary cast-time targeting resolution that prefers
 * parseTargetRequirements over the categorizeSpellWithoutPrimaryRetirement
 * opcode table. IR-off (ORACLE_IR_SPELL_PRIMARY=0) still uses categorize.
 *
 * Public entry symbols: resolveCastSpellParsedTargeting,
 * deriveSpellSpecFromParsedTargetReqs, parsedTargetReqsCoverCastTargets,
 * shouldPreferParsedTargetReqs.
 */
import type { SpellSpec, PermanentFilter, SpellTypeFilter } from "../../rules-engine/targeting-handlers/targetingSpellSpecTypes.js";
import {
  categorizeSpellWithoutPrimaryRetirement,
  parseTargetRequirements,
  requiresTargeting,
} from "../../rules-engine/targeting";
import { isOracleIrSpellPrimaryEnabled } from "../../state/modules/oracleIrFeatureFlags.js";
import { isDestroyThenMassDamageSpell, isLegacySpellRoutedToOracleIr } from "../../state/modules/oracleIrLegacySpellIrRoute.js";
import { unfoldPrintedBracketWords } from "../../../../rules-engine/src/oracleIRExecutorBattlefieldTargetReferenceText.js";
import { stripCastTargetReminderText } from "./castTargetReminderText.js";
import { augmentCastTargetRequirements } from "./castSpellTargetPatternFallbacks.js";
import { parseTypedCounterSpellTarget } from "../../rules-engine/targeting-handlers/targetingTypedCounterSpell.js";
import { kickedPreventionReplacement } from "../../state/modules/dividedPreventionCast.js";

export type ParsedTargetRequirements = ReturnType<typeof parseTargetRequirements>;

export type CastSpellParsedTargeting = {
  spellSpec: SpellSpec | null;
  targetReqs: ParsedTargetRequirements;
  preferParsedTargetReqs: boolean;
};

export function shouldPreferParsedTargetReqs(
  targetReqs: ParsedTargetRequirements | null | undefined,
): boolean {
  if (!targetReqs?.needsTargets) return false;
  if (targetReqs.groupedTargets) return true;
  if (targetReqs.perOpponent === true) return true;
  // Adjective qualifiers ("that's black or red", nonbasic, enchanted) that the categorize SpellSpec drops.
  if (targetReqs.targetQualifiers) return true;
  return Array.isArray(targetReqs.targetTypes)
    && targetReqs.targetTypes.some((targetType) => {
      const lower = String(targetType || '').toLowerCase();
      return lower.startsWith('graveyard_') || lower.startsWith('exile_');
    });
}

export function parsedTargetReqsCoverCastTargets(
  targetReqs: ParsedTargetRequirements | null | undefined,
  oracleText?: string,
): boolean {
  if (targetReqs?.needsTargets && Array.isArray(targetReqs.targetTypes) && targetReqs.targetTypes.length > 0) {
    return true;
  }
  return !requiresTargeting(oracleText);
}

function permanentFilterFromTargetType(rawTargetType: string): {
  filter: PermanentFilter;
  nonlandOnly?: boolean;
  spellTypeFilter?: SpellTypeFilter;
} {
  const targetType = String(rawTargetType || '').trim().toLowerCase();
  if (targetType === 'any') return { filter: 'ANY' };
  if (targetType === 'creature') return { filter: 'CREATURE' };
  if (targetType === 'planeswalker') return { filter: 'PLANESWALKER' };
  if (targetType === 'battle') return { filter: 'BATTLE' };
  if (targetType === 'artifact') return { filter: 'ARTIFACT' };
  if (targetType === 'enchantment') return { filter: 'ENCHANTMENT' };
  if (targetType === 'land') return { filter: 'LAND' };
  if (targetType === 'nonland permanent') return { filter: 'PERMANENT', nonlandOnly: true };
  if (targetType.includes('noncreature spell')) return { filter: 'ANY', spellTypeFilter: 'NONCREATURE' };
  if (targetType.includes('creature spell')) return { filter: 'ANY', spellTypeFilter: 'CREATURE_SPELL' };
  if (targetType.includes('instant') || targetType.includes('sorcery')) {
    return { filter: 'ANY', spellTypeFilter: 'INSTANT_SORCERY' };
  }
  if (targetType.includes('spell')) return { filter: 'ANY', spellTypeFilter: 'ANY_SPELL' };
  return { filter: 'PERMANENT' };
}

function attachParsedStatKeywordRestrictions(
  spec: SpellSpec,
  targetReqs: ParsedTargetRequirements,
): SpellSpec {
  return {
    ...spec,
    ...(targetReqs.targetRestriction ? { targetRestriction: targetReqs.targetRestriction } : {}),
    ...(targetReqs.statRequirement ? { statRequirement: targetReqs.statRequirement } : {}),
    ...(targetReqs.creatureRestriction ? { creatureRestriction: targetReqs.creatureRestriction } : {}),
  };
}

/**
 * Minimal SpellSpec for evaluateTargeting when parsed reqs cannot drive the
 * target list themselves. Does not consult the categorize opcode table.
 */
export function deriveSpellSpecFromParsedTargetReqs(
  targetReqs: ParsedTargetRequirements | null | undefined,
): SpellSpec | null {
  if (!targetReqs?.needsTargets) return null;
  const targetTypes = Array.isArray(targetReqs.targetTypes)
    ? targetReqs.targetTypes.map((entry) => String(entry || '').trim().toLowerCase()).filter(Boolean)
    : [];
  if (targetTypes.length === 0) return null;

  const minTargets = Math.max(0, Number(targetReqs.minTargets || 0));
  const maxTargets = Math.max(minTargets, Number(targetReqs.maxTargets || 0));
  const opponentOnly = targetTypes.includes('opponent')
    || targetReqs.targetControllerConstraint === 'opponent';
  const controllerOnly = targetReqs.targetControllerConstraint === 'you';

  if (targetTypes.includes('player') || targetTypes.includes('opponent')) {
    return attachParsedStatKeywordRestrictions({
      op: 'TARGET_PLAYER',
      filter: 'ANY',
      minTargets,
      maxTargets,
      opponentOnly,
      targetDescription: targetReqs.targetDescription,
      ...(targetReqs.minTargetsIsX ? { minTargetsIsX: true } : {}),
      ...(targetReqs.maxTargetsIsX ? { maxTargetsIsX: true } : {}),
    }, targetReqs);
  }

  if (targetTypes.includes('ability')) {
    return attachParsedStatKeywordRestrictions({
      op: 'COUNTER_TARGET_ABILITY',
      filter: 'ANY',
      minTargets,
      maxTargets,
      targetDescription: targetReqs.targetDescription,
      ...(targetReqs.minTargetsIsX ? { minTargetsIsX: true } : {}),
      ...(targetReqs.maxTargetsIsX ? { maxTargetsIsX: true } : {}),
    }, targetReqs);
  }

  if (targetTypes.some((targetType) => targetType.includes('spell'))) {
    const mapped = permanentFilterFromTargetType(targetTypes[0] || 'spell');
    return attachParsedStatKeywordRestrictions({
      op: 'COUNTER_TARGET_SPELL',
      filter: 'ANY',
      minTargets,
      maxTargets,
      spellTypeFilter: mapped.spellTypeFilter || 'ANY_SPELL',
      targetDescription: targetReqs.targetDescription,
      ...(targetReqs.stackTargetsIgnoreCantBeCountered ? { ignoreCantBeCountered: true } : {}),
      ...(targetReqs.minTargetsIsX ? { minTargetsIsX: true } : {}),
      ...(targetReqs.maxTargetsIsX ? { maxTargetsIsX: true } : {}),
    }, targetReqs);
  }

  if (targetTypes.includes('any')) {
    return attachParsedStatKeywordRestrictions({
      op: 'ANY_TARGET_DAMAGE',
      filter: 'ANY',
      minTargets,
      maxTargets,
      targetDescription: targetReqs.targetDescription,
      ...(targetReqs.minTargetsIsX ? { minTargetsIsX: true } : {}),
      ...(targetReqs.maxTargetsIsX ? { maxTargetsIsX: true } : {}),
    }, targetReqs);
  }

  const battlefieldTypes = targetTypes.filter((targetType) =>
    !targetType.startsWith('graveyard_') && targetType !== 'player' && targetType !== 'opponent'
  );
  if (battlefieldTypes.length === 0) return null;

  const mappedFilters = battlefieldTypes.map((targetType) => permanentFilterFromTargetType(targetType));
  const uniqueFilters = Array.from(new Set(mappedFilters.map((mapped) => mapped.filter)));
  const nonlandOnly = mappedFilters.some((mapped) => mapped.nonlandOnly === true);
  const primaryFilter = uniqueFilters[0] || 'PERMANENT';

  return attachParsedStatKeywordRestrictions({
    op: primaryFilter === 'CREATURE' ? 'TARGET_CREATURE' : 'TARGET_PERMANENT',
    filter: primaryFilter,
    minTargets,
    maxTargets,
    ...(uniqueFilters.length > 1 ? { multiFilter: uniqueFilters } : {}),
    ...(nonlandOnly ? { nonlandOnly: true } : {}),
    ...(controllerOnly ? { controllerOnly: true } : {}),
    ...(opponentOnly ? { opponentOnly: true } : {}),
    targetDescription: targetReqs.targetDescription,
    ...(targetReqs.minTargetsIsX ? { minTargetsIsX: true } : {}),
    ...(targetReqs.maxTargetsIsX ? { maxTargetsIsX: true } : {}),
  }, targetReqs);
}

function legacyFilterClauseTargetNeedsParsedReqs(oracleText: string, spec: any, targetReqs: ParsedTargetRequirements): boolean {
  if (!spec || Number(spec.maxTargets || 0) > 0) return false;
  if (!targetReqs?.needsTargets || !(Number(targetReqs.maxTargets || 0) > 0)) return false;
  const text = String(oracleText || '').replace(/[\u2018\u2019]/g, "'");
  return /\btarget (?:[a-z-]+ )*(?:creature|permanent|planeswalker)(?: you control| an opponent controls)?'s (?:power|toughness|mana value)\b/i.test(text);
}

export function resolveCastSpellParsedTargeting(args: {
  cardName: string;
  oracleText: string;
  xValue?: number;
  gameState?: any;
  controllerId?: string;
  alternateCostId?: string;
}): CastSpellParsedTargeting {
  // Reminder text never adds a cast target (awaken / delayed earthbend / flying reminders).
  // Unpaid cleave keeps the words inside square brackets (CR 702.148a).
  const targetingText = String(args.alternateCostId || '').trim().toLowerCase() === 'cleave'
    ? stripCastTargetReminderText(args.oracleText).replace(/\[[^\]]*\]/g, ' ')
    : unfoldPrintedBracketWords(stripCastTargetReminderText(args.oracleText));
  const kickedPrevention = String(args.alternateCostId || '').trim().toLowerCase() === 'kicker'
    ? kickedPreventionReplacement(targetingText) : null;
  args = {
    ...args,
    oracleText: kickedPrevention !== null
      ? targetingText.replace(/\bprevent the next \d+ damage that would be dealt this turn/i, 'Prevent the next ' + kickedPrevention + ' damage that would be dealt this turn')
      : targetingText,
  };
  // Generic oracle-pattern fallbacks: divided damage, adjective/subtype targets, creature-only stats.
  const targetReqs = augmentCastTargetRequirements(args.oracleText, parseTargetRequirements(args.oracleText, {
    xValue: args.xValue,
    gameState: args.gameState,
    controllerId: args.controllerId,
    sourceName: args.cardName,
  }));

  if (isOracleIrSpellPrimaryEnabled()
    || (isDestroyThenMassDamageSpell(args.oracleText) && isLegacySpellRoutedToOracleIr(args.oracleText, args.cardName))) {
    const covers = parsedTargetReqsCoverCastTargets(targetReqs, args.oracleText);
    return {
      spellSpec: covers ? null : deriveSpellSpecFromParsedTargetReqs(targetReqs),
      targetReqs,
      preferParsedTargetReqs: covers,
    };
  }

  if (/^\s*prevent the next (?:\d+|x) damage that would be dealt this turn to any number of targets,\s*divided as you choose/i.test(args.oracleText)
      && targetReqs?.needsTargets) {
    return { spellSpec: null, targetReqs, preferParsedTargetReqs: true };
  }

  if (String(args.alternateCostId || '').trim().toLowerCase() === 'kicker'
      && /(?:^|\n)exile target (?:player|opponent)['’]s graveyard\./i.test(args.oracleText)
      && (args.oracleText.match(/\btarget\b/gi) || []).length === 1) {
    const opponent = /exile target opponent/i.test(args.oracleText);
    const playerReqs: any = {
      ...targetReqs,
      needsTargets: true,
      targetTypes: [opponent ? 'opponent' : 'player'],
      minTargets: 1,
      maxTargets: 1,
      targetDescription: opponent ? 'target opponent' : 'target player',
      groupedTargets: undefined,
    };
    return { spellSpec: null, targetReqs: playerReqs, preferParsedTargetReqs: true };
  }

  const typedCounter = parseTypedCounterSpellTarget(args.oracleText);
  const singleTypedCounter = Boolean(typedCounter)
    && (args.oracleText.match(/\btargets?\b/gi) || []).length === 1
    && targetReqs.needsTargets;
  let spec: any = categorizeSpellWithoutPrimaryRetirement(args.cardName, args.oracleText);
  // A legacy spec for a target verb it does not model ("Suspect up to one target creature") keeps
  // minTargets 1; the parsed count is the right one.
  if (spec && /^TARGET_/.test(String(spec.op || '')) && spec.minTargets === 1 && targetReqs?.needsTargets
    && targetReqs.minTargets === 0 && !targetReqs.minTargetsIsX && Number(targetReqs.maxTargets) === Number(spec.maxTargets)
    && /\bup to \w+ (?:other )?targets?\b/i.test(args.oracleText) && (args.oracleText.match(/\btargets?\b/gi) || []).length === 1) {
    spec = { ...spec, minTargets: 0 };
  }
  return {
    spellSpec: spec,
    targetReqs,
    preferParsedTargetReqs: singleTypedCounter
      || shouldPreferParsedTargetReqs(targetReqs)
      // Legacy categorize reads "Destroy all creatures with power greater than target creature's power"
      // (Fell the Mighty) as an untargeted DESTROY_ALL; the only target sits inside the filter clause.
      || legacyFilterClauseTargetNeedsParsedReqs(args.oracleText, spec, targetReqs),
  };
}
