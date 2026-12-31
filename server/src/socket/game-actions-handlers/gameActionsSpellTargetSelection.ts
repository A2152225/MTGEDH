/**
 * Origin parent: server/src/socket/game-actions.ts
 *
 * Cluster moved: turning a spell's parsed target requirements into the target
 * list, grouped metadata and per-clause selection prompts the client renders,
 * plus the target-type matching helpers and oracle clause splitting they rely on.
 *
 * Public entry symbols: buildSpellTargetListFromRequirements,
 * buildGroupedSpellTargetMetadata, buildSpellTargetSelectionClauses,
 * getOwnMainPhaseExtraTargetAugmentation, mapSpellTargetRefToDisplay,
 * shouldPreferParsedTargetReqs (re-export), resolveTargetCount.
 */
import type { PlayerID } from "../../../../shared/src/index.js";
import { isCreatureTypeWord } from "../../../../shared/src/creatureTypes.js";
import { normalizeGameplayEffectText } from "../../../../rules-engine/src/oracleReminderText.js";
import {
  canPermanentBeTargetedByPlayer,
  canPlayerBeTargetedByPlayer,
  evaluateTargeting,
  matchesGraveyardCardTargetType as matchesSharedGraveyardCardTargetType,
} from "../../rules-engine/targeting";
import { permanentMatchesTargetRequirementStatKeywordFilters } from "../../rules-engine/targeting-handlers/targetingParseTargetRequirementRestrictions.js";
import { stackItemMeetsSingleTargetRequirement } from "../../rules-engine/targeting-handlers/targetingStackObjectSingleTarget.js";
import { cardManaValue } from "../../state/utils";
import { resolveCastSpellParsedTargeting } from "./gameActionsCastSpellParsedTargeting.js";
import { stripCastTargetReminderText } from "./castTargetReminderText.js";
import { filterCounterMoveOrigins, parseCounterMoveTargetText } from '../counterMoveTargetClauses.js';
import { permanentMatchesCastTargetPatternExtras, splitMultiTargetClauseWithChoosers } from "./castSpellTargetPatternFallbacks.js";
import { graveyardOwnerIdsForCardScope } from "../../rules-engine/targeting-handlers/targetingGraveyardCardClauseMatch.js";
import { isCreatureNow } from "../../state/creatureTypeNow.js";
import { matchesTypedSpellTarget } from "../../rules-engine/targeting-handlers/targetingTypedCounterSpell.js";

export { shouldPreferParsedTargetReqs } from "./gameActionsCastSpellParsedTargeting.js";

export function resolveTargetCount(baseCount: number | undefined, countIsX: boolean | undefined, xValue?: number): number {
  if (countIsX) {
    return Number.isFinite(xValue) ? Math.max(0, Math.floor(Number(xValue))) : 0;
  }
  return Math.max(0, Number(baseCount ?? 0));
}

/** True when the active player is casting during their own main phase. */
export function isCasterOwnMainPhase(game: any, playerId: string): boolean {
  const state = game?.state || game || {};
  const step = String(state.step || '').toUpperCase();
  const phase = String(state.phase || '').toLowerCase();
  const isMain =
    step === 'MAIN1'
    || step === 'MAIN2'
    || step === 'MAIN'
    || step === 'MAIN_1'
    || step === 'MAIN_2'
    || step.includes('MAIN')
    || phase === 'precombatmain'
    || phase === 'postcombatmain'
    || phase.includes('main');
  const active = String(state.activePlayer || state.turnPlayer || '');
  return Boolean(isMain && active && active === String(playerId));
}

/**
 * Return to Dust / similar: a later sentence grants an optional second target
 * only if the spell was cast during the caster's main phase. That modifies the
 * cast-time target count (min 1 / max 2) — it must not become a second prompt.
 */
export function isMainPhaseConditionalExtraTargetClause(clauseText: string): boolean {
  const text = String(clauseText || '');
  return /if you cast this spell during your main phase/i.test(text)
    && /\bup to one other target\b/i.test(text);
}

export function oracleOffersOwnMainPhaseExtraTarget(oracleText: string): boolean {
  return splitSpellTargetClauses(String(oracleText || ''))
    .some((clause) => isMainPhaseConditionalExtraTargetClause(clause));
}

/**
 * When the caster is in their own main phase and the spell has the Return to Dust
 * style bonus, collapse that conditional into a single selection: choose 1 or 2.
 */
export function getOwnMainPhaseExtraTargetAugmentation(
  game: any,
  playerId: string,
  oracleText: string,
  cardName?: string,
): { minTargets: number; maxTargets: number; targetDescription: string } | null {
  if (!oracleOffersOwnMainPhaseExtraTarget(oracleText)) return null;
  if (!isCasterOwnMainPhase(game, playerId)) return null;

  const baseClause = splitSpellTargetClauses(String(oracleText || '')).find(
    (clause) => !isMainPhaseConditionalExtraTargetClause(clause) && /\btarget\b/i.test(clause),
  ) || '';
  const { spellSpec, targetReqs, preferParsedTargetReqs } = resolveCastSpellParsedTargeting({
    cardName: cardName || '',
    oracleText: baseClause || String(oracleText || ''),
    gameState: game?.state || game,
    controllerId: String(playerId),
  });
  const baseDescription = preferParsedTargetReqs
    ? targetReqs?.targetDescription || spellSpec?.targetDescription || 'target'
    : spellSpec?.targetDescription || targetReqs?.targetDescription || 'target';

  return {
    minTargets: 1,
    maxTargets: 2,
    targetDescription: `${baseDescription}; up to one other`,
  };
}

export function mapSpellTargetRefToDisplay(game: any, playerId: string, targetRef: any): any {
  if (targetRef?.kind === 'permanent') {
    const permanent = (game.state.battlefield || []).find((entry: any) => entry.id === targetRef.id);
    return {
      id: targetRef.id,
      kind: targetRef.kind,
      name: permanent?.card?.name || 'Unknown',
      imageUrl: permanent?.card?.image_uris?.small || permanent?.card?.image_uris?.normal,
      controller: permanent?.controller,
      typeLine: permanent?.card?.type_line,
      isOpponent: permanent?.controller !== playerId,
    };
  }

  if (targetRef?.kind === 'stack') {
    const stackItem = (game.state.stack || []).find((entry: any) => entry.id === targetRef.id);
    return {
      id: targetRef.id,
      kind: targetRef.kind,
      name: stackItem?.card?.name || stackItem?.sourceName || stackItem?.description || 'Unknown Spell or Ability',
      imageUrl: stackItem?.card?.image_uris?.small || stackItem?.card?.image_uris?.normal || stackItem?.sourceImage || stackItem?.imageUrl,
      controller: stackItem?.controller,
      typeLine: stackItem?.card?.type_line || stackItem?.type,
      isOpponent: stackItem?.controller !== playerId,
    };
  }

  const player = (game.state.players || []).find((entry: any) => entry.id === targetRef?.id);
  return {
    id: targetRef?.id,
    kind: targetRef?.kind,
    name: player?.name || targetRef?.id,
    life: player?.life,
    isOpponent: targetRef?.id !== playerId,
  };
}

/** Normalize each oracle line alone: a keyword line ("Kicker - Return a land ...") must not swallow the rest. */
function normalizeClauseLines(text: string): string {
  return text.split(/\n+/).map((line) => normalizeGameplayEffectText(line)).filter(Boolean).join('\n');
}

/** it gains "Whenever this creature deals damage, destroy target Equipment ...": the granted ability targets later. */
function targetsOnlyInsideQuotes(clauseText: string): boolean {
  const re = /["\u201c\u201d]|\btargets?\b/gi;
  let inQuote = false;
  let sawTarget = false;
  for (const m of String(clauseText || '').matchAll(re)) {
    if (/^["\u201c\u201d]$/.test(m[0])) inQuote = !inQuote;
    else if (!inQuote) return false;
    else sawTarget = true;
  }
  return sawTarget;
}

function splitSpellTargetClauses(oracleText: string): string[] {
  const normalized = normalizeClauseLines(
    String(oracleText || '')
      .replace(/[\u2018\u2019]/g, "'")
      .replace(/[\u2013\u2014]/g, '-')
      .replace(/\r\n?/g, '\n')
      .trim(),
  );

  if (!normalized) return [];

  return normalized
    .split(/\n+/)
    .map((line) => line.replace(/^(?:\u2022|\*|-)\s*/, '').trim())
    .filter(Boolean)
    .flatMap((line) => line.split(/(?<=[.;])\s+/))
    .flatMap((chunk) => chunk.split(/\bthen\b/i).map((part, index) => (index === 0 ? part : `then ${part}`).trim()))
    .map((chunk) => chunk.replace(/[.;]\s*$/g, '').trim())
    .filter(Boolean);
}

type ExpandedTargetClause = { text: string; chosenByOpponent?: boolean; restrictToChooserControlled?: boolean; counterMoveRole?: 'origin' | 'destination'; counterMoveLabel?: string };

function expandEmbeddedTargetClauses(clauseText: string): ExpandedTargetClause[] {
  const normalized = String(clauseText || '').trim();
  if (!normalized) {
    return [];
  }

  const donateMatch = normalized.match(/target\s+(opponent|player)\s+gains\s+control\s+of\s+target\s+([^.]+)$/i);
  if (donateMatch) {
    return [
      { text: `target ${String(donateMatch[1] || '').trim()}` },
      { text: `target ${String(donateMatch[2] || '').trim()}` },
    ];
  }

  const exchangeMatch = normalized.match(/exchange\s+control\s+of\s+target\s+(.+?)\s+and\s+target\s+([^.]+)$/i);
  if (exchangeMatch) {
    return [
      { text: `target ${String(exchangeMatch[1] || '').trim()}` },
      { text: `target ${String(exchangeMatch[2] || '').trim()}` },
    ];
  }

  const attachTargetToTargetMatch = normalized.match(/^(?:you may\s+)?attach\s+target\s+(.+?)\s+to\s+target\s+([^.]+)$/i);
  if (attachTargetToTargetMatch) {
    return [
      { text: `target ${String(attachTargetToTargetMatch[1] || '').trim()}` },
      { text: `target ${String(attachTargetToTargetMatch[2] || '').trim()}` },
    ];
  }

  // "Target player creates a token that's a copy of target creature you control."
  // The two targets are not joined by "and target", so the generic splitter misses them.
  const playerCreatesCopyMatch = normalized.match(
    /target\s+(player|opponent)\s+creates\s+a\s+token\s+that's\s+a\s+copy\s+of\s+target\s+([^.]+)$/i,
  );
  if (playerCreatesCopyMatch) {
    return [
      { text: `target ${String(playerCreatesCopyMatch[1] || '').trim()}` },
      { text: `target ${String(playerCreatesCopyMatch[2] || '').trim()}` },
    ];
  }

  // "Move ... counters from target A onto another target B [with the same controller]."
  const counterMove = /^(?:(?:then|,)\s+)?(?:you may\s+)?move\b/i.test(normalized) ? parseCounterMoveTargetText(normalized) : null;
  if (counterMove) {
    return [
      { text: `target ${counterMove.from}`, counterMoveRole: 'origin', counterMoveLabel: counterMove.from.toLowerCase() },
      { text: `target ${counterMove.to}`, counterMoveRole: 'destination', counterMoveLabel: counterMove.toPhrase.toLowerCase() },
    ];
  }

  // Generic "target X fights target Y" / "choose target X and target Y" / "destroy target A and target B".
  const multiTargetSplit = splitMultiTargetClauseWithChoosers(normalized);
  if (multiTargetSplit) return multiTargetSplit;

  return [{ text: normalized }];
}

function normalizeRequirementTargetType(rawTargetType: string | undefined): string {
  return String(rawTargetType || '')
    .toLowerCase()
    .replace(/[.,]/g, ' ')
    .replace(/\bthat share a card type\b/g, ' ')
    .replace(/\bthat player controls\b/g, ' ')
    .replace(/\byou control\b/g, ' ')
    .replace(/\ban opponent controls\b/g, ' ')
    .replace(/\bwith different controllers\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^nonland permanents?$/g, 'nonland permanent')
    .replace(/^noncreature permanents?$/g, 'noncreature permanent')
    .replace(/^creatures?$/g, 'creature')
    .replace(/^spells?$/g, 'spell')
    .replace(/^permanents?$/g, 'permanent')
    .replace(/^artifacts?$/g, 'artifact')
    .replace(/^enchantments?$/g, 'enchantment')
    .replace(/^lands?$/g, 'land')
    .replace(/^battles?$/g, 'battle')
    .replace(/^planeswalkers?$/g, 'planeswalker');
}

function isRequirementStackSpellTargetType(targetTypeLower: string): boolean {
  const normalized = String(targetTypeLower || '').trim().toLowerCase();
  if (!normalized) return false;
  if (normalized === 'spell' || normalized === 'spells') return true;
  return (
    normalized.endsWith(' spell')
    || normalized.includes(' spell')
    || /\b(?:instant|sorcery)\b/.test(normalized) && !normalized.includes('permanent')
  );
}

function stackItemMatchesSpellTargetType(stackItem: any, targetTypeLower: string, targetReqs?: any): boolean {
  if (!stackItem) return false;
  if (
    stackItem.type === 'ability'
    || stackItem.type === 'triggered_ability'
    || stackItem.type === 'activated_ability'
    || stackItem.type === 'mana_ability'
  ) {
    return false;
  }
  if (
    (stackItem.canBeCountered === false || stackItem.cantBeCountered === true)
    && targetReqs?.stackTargetsIgnoreCantBeCountered !== true
  ) {
    return false;
  }

  const typeLine = String(stackItem?.card?.type_line || '').toLowerCase();
  const normalized = String(targetTypeLower || '').trim().toLowerCase();
  const colorOk = spellColorWordsMatch(stackItem, normalized);
  const typedMatch = matchesTypedSpellTarget(stackItem, normalized);
  if (typedMatch !== null) return typedMatch;
  if (normalized === 'spell') return colorOk;
  if (normalized.includes('noncreature')) return !typeLine.includes('creature') && colorOk;
  if (normalized.includes('artifact or creature') || normalized.includes('creature or artifact')) {
    return (typeLine.includes('artifact') || typeLine.includes('creature')) && colorOk;
  }
  if (normalized.includes('creature spell') || normalized === 'creature spell') return typeLine.includes('creature') && colorOk;
  if (normalized.includes('instant or sorcery')) {
    return (typeLine.includes('instant') || typeLine.includes('sorcery')) && colorOk;
  }
  if (normalized.includes('sorcery') && !normalized.includes('instant')) return typeLine.includes('sorcery') && colorOk;
  if (normalized.includes('instant')) return typeLine.includes('instant') && colorOk;
  if (normalized.includes('sorcery')) return typeLine.includes('sorcery') && colorOk;
  return colorOk;
}

const SPELL_COLOR_SYMBOL: Record<string, string> = { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' };

function stackSpellColors(stackItem: any): string[] {
  const card = stackItem?.card;
  const listed = Array.isArray(card?.colors)
    ? card.colors.map((color: any) => String(color || '').toUpperCase()).filter(Boolean)
    : [];
  if (listed.length > 0) return listed;
  const mana = String(card?.mana_cost || card?.manaCost || '');
  return ['W', 'U', 'B', 'R', 'G'].filter((symbol) => new RegExp(`\\{[^}]*${symbol}`).test(mana));
}

/** Color words in "target blue instant spell" have to match the spell, not only its card type. */
function spellColorWordsMatch(stackItem: any, normalized: string): boolean {
  const words = normalized.split(/\s+/).filter(Boolean);
  const cares = words.some((word) =>
    SPELL_COLOR_SYMBOL[word]
    || word === 'colorless'
    || word === 'multicolored'
    || /^non-?(?:white|blue|black|red|green)$/.test(word)
  );
  if (!cares) return true;
  const colors = stackSpellColors(stackItem);
  for (const word of words) {
    if (word === 'colorless') {
      if (colors.length > 0) return false;
      continue;
    }
    if (word === 'multicolored') {
      if (colors.length < 2) return false;
      continue;
    }
    const negated = word.match(/^non-?(white|blue|black|red|green)$/);
    if (negated) {
      if (colors.includes(SPELL_COLOR_SYMBOL[negated[1]])) return false;
      continue;
    }
    if (SPELL_COLOR_SYMBOL[word] && !colors.includes(SPELL_COLOR_SYMBOL[word])) return false;
  }
  return true;
}

function matchesSpellGraveyardCardTargetType(card: any, targetType: string): boolean {
  return matchesSharedGraveyardCardTargetType(card, targetType);
}

/** Exported for counterspell / stack-target unit tests. */
export function buildSpellTargetListFromRequirements(game: any, playerId: string, targetReqs: any): Array<{ id: string; kind: string; name: string; isOpponent?: boolean; controller?: string; imageUrl?: string; typeLine?: string; life?: number }> {
  const validTargetList: Array<{ id: string; kind: string; name: string; isOpponent?: boolean; controller?: string; imageUrl?: string; typeLine?: string; life?: number }> = [];
  const targetControllerConstraint = String(targetReqs?.targetControllerConstraint || 'any').toLowerCase();

  for (const rawTargetType of Array.isArray(targetReqs?.targetTypes) ? targetReqs.targetTypes : []) {
    const targetTypeLower = normalizeRequirementTargetType(rawTargetType);

    // Stack spells must be checked before battlefield "noncreature"/"nonland" substring matches.
    if (isRequirementStackSpellTargetType(targetTypeLower) || targetTypeLower === 'spell') {
      const stackItems = (game.state.stack || []).filter((entry: any) => {
        if (targetControllerConstraint === 'you' && String(entry?.controller || '') !== String(playerId)) return false;
        if (targetControllerConstraint === 'opponent' && String(entry?.controller || '') === String(playerId)) return false;
        return stackItemMatchesSpellTargetType(entry, targetTypeLower, targetReqs)
          && stackItemMeetsSingleTargetRequirement(entry, targetReqs, game.state);
      });
      for (const item of stackItems) {
        validTargetList.push({
          id: item.id,
          kind: 'stack',
          name: item.card?.name || item.sourceName || 'Unknown Spell',
          imageUrl: item.card?.image_uris?.small || item.card?.image_uris?.normal,
          controller: item.controller,
          isOpponent: item.controller !== playerId,
          typeLine: item.card?.type_line || 'Spell on the stack',
        });
      }
      continue;
    }

    // graveyard_nonland_permanent_card contains "nonland" but is a graveyard card,
    // not a battlefield permanent. The graveyard branch below owns those types.
    if (!targetTypeLower.startsWith('graveyard_') && (
        targetTypeLower === 'creature' || targetTypeLower === 'permanent' || targetTypeLower === 'artifact' ||
        targetTypeLower === 'enchantment' || targetTypeLower === 'land' || targetTypeLower === 'planeswalker' ||
        targetTypeLower === 'battle' ||
        targetTypeLower === 'nonland permanent' || targetTypeLower === 'noncreature permanent' ||
        isCreatureTypeWord(targetTypeLower) ||
        ((targetTypeLower.includes('nonland') || targetTypeLower.includes('noncreature')) && !targetTypeLower.includes('spell')))) {
      const permanents = (game.state.battlefield || []).filter((permanent: any) => {
        const typeLine = String(permanent?.card?.type_line || '').toLowerCase();
        if (targetControllerConstraint === 'you' && String(permanent?.controller || '') !== playerId) return false;
        if (targetControllerConstraint === 'opponent' && String(permanent?.controller || '') === playerId) return false;
        const excludedTypes = Array.isArray(targetReqs?.targetFilterExcludeTypes)
          ? targetReqs.targetFilterExcludeTypes.map((type: unknown) => String(type || '').toLowerCase())
          : [];
        if (excludedTypes.some((type: string) => type && typeLine.includes(type))) return false;
        let typeMatches = false;
        if (targetTypeLower === 'permanent') typeMatches = true;
        else if (targetTypeLower.includes('nonland')) typeMatches = !typeLine.includes('land');
        else if (targetTypeLower.includes('noncreature')) typeMatches = !isCreatureNow(permanent);
        else if (targetTypeLower === 'creature') typeMatches = isCreatureNow(permanent);
        else typeMatches = typeLine.includes(targetTypeLower);
        if (!typeMatches) return false;
        return permanentMatchesTargetRequirementStatKeywordFilters(permanent, game.state, targetReqs, playerId)
          && permanentMatchesCastTargetPatternExtras(permanent, targetReqs, game.state.battlefield, game.state);
      });

      for (const permanent of permanents) {
        if (!canPermanentBeTargetedByPlayer(permanent, game.state, playerId as PlayerID)) {
          continue;
        }
        validTargetList.push({
          id: permanent.id,
          kind: 'permanent',
          name: permanent.card?.name || 'Unknown',
          imageUrl: permanent.card?.image_uris?.small || permanent.card?.image_uris?.normal,
          controller: permanent.controller,
          isOpponent: permanent.controller !== playerId,
          typeLine: permanent.card?.type_line,
        });
      }
      continue;
    }

    if (targetTypeLower === 'player' || targetTypeLower === 'opponent' || targetTypeLower === 'any') {
      const players = (game.state.players || []).filter((player: any) => {
        if (targetTypeLower === 'opponent' && player.id === playerId) return false;
        if (targetControllerConstraint === 'opponent' && player.id === playerId) return false;
        if (!canPlayerBeTargetedByPlayer(player.id, game.state, playerId as PlayerID)) return false;
        return true;
      });
      for (const player of players) {
        validTargetList.push({
          id: player.id,
          kind: 'player',
          name: player.name || player.id,
          isOpponent: player.id !== playerId,
          life: player.life,
        });
      }

      if (targetTypeLower === 'any') {
        const permanents = (game.state.battlefield || []).filter((permanent: any) => {
          const typeLine = String(permanent?.card?.type_line || '').toLowerCase();
          return (typeLine.includes('creature') || typeLine.includes('planeswalker') || typeLine.includes('battle'))
            && permanentMatchesCastTargetPatternExtras(permanent, targetReqs, game.state.battlefield, game.state);
        });

        for (const permanent of permanents) {
          if (!canPermanentBeTargetedByPlayer(permanent, game.state, playerId as PlayerID)) {
            continue;
          }
          validTargetList.push({
            id: permanent.id,
            kind: 'permanent',
            name: permanent.card?.name || 'Unknown',
            imageUrl: permanent.card?.image_uris?.small || permanent.card?.image_uris?.normal,
            controller: permanent.controller,
            isOpponent: permanent.controller !== playerId,
            typeLine: permanent.card?.type_line,
          });
        }
      }
      continue;
    }

    if (targetTypeLower.startsWith('graveyard_')) {
      const graveyardOwnerIds = graveyardOwnerIdsForCardScope(
        targetReqs?.graveyardScope,
        (game.state.players || []).filter((player: any) => player?.id).map((player: any) => String(player.id)),
        String(playerId),
      );

      for (const ownerId of graveyardOwnerIds) {
        const graveyard = Array.isArray((game.state?.zones || {})?.[ownerId]?.graveyard)
          ? game.state.zones[ownerId].graveyard
          : [];

        for (const card of graveyard) {
          if (!matchesSpellGraveyardCardTargetType(card, targetTypeLower)) {
            continue;
          }
          if (typeof targetReqs?.targetFilterExactManaValue === 'number' && Number.isFinite(targetReqs.targetFilterExactManaValue)) {
            if (cardManaValue(card) !== Number(targetReqs.targetFilterExactManaValue)) {
              continue;
            }
          }
          if (typeof targetReqs?.targetFilterMinManaValue === 'number' && Number.isFinite(targetReqs.targetFilterMinManaValue)) {
            if (cardManaValue(card) < Number(targetReqs.targetFilterMinManaValue)) {
              continue;
            }
          }
          if (typeof targetReqs?.targetFilterMaxManaValue === 'number' && Number.isFinite(targetReqs.targetFilterMaxManaValue)) {
            if (cardManaValue(card) > Number(targetReqs.targetFilterMaxManaValue)) {
              continue;
            }
          }

          validTargetList.push({
            id: String(card.id),
            kind: 'graveyard_card',
            name: card.name || 'Card',
            imageUrl: card.image_uris?.small || card.image_uris?.normal,
            controller: ownerId,
            isOpponent: ownerId !== playerId,
            typeLine: card.type_line,
          });
        }
      }
      continue;
    }

    if (targetTypeLower.startsWith('exile_')) {
      const requireFaceUp = targetTypeLower.includes('face_up');
      const exileOwnerIds = (game.state.players || []).filter((player: any) => player?.id).map((player: any) => String(player.id));
      for (const ownerId of exileOwnerIds) {
        const exileZone = Array.isArray((game.state?.zones || {})?.[ownerId]?.exile)
          ? game.state.zones[ownerId].exile
          : [];
        for (const card of exileZone) {
          if (requireFaceUp && (card?.faceDown || card?.isFaceDown)) continue;
          if (targetTypeLower === 'exile_card_flashback_owned') {
            const ownerIdOfCard = String(card?.owner || card?.ownerId || ownerId);
            const hasFlashback = /\bflashback\b/i.test(String(card?.oracle_text || '')) || (Array.isArray(card?.keywords) && card.keywords.some((k: any) => /^flashback$/i.test(String(k))));
            if (!hasFlashback || ownerIdOfCard !== String(playerId)) continue;
          }
          validTargetList.push({
            id: String(card.id),
            kind: 'exile_card',
            name: card.name || 'Card',
            imageUrl: card.image_uris?.small || card.image_uris?.normal,
            controller: ownerId,
            isOpponent: ownerId !== playerId,
            typeLine: card.type_line,
          });
        }
      }
      continue;
    }

    if (targetTypeLower === 'ability') {
      const stackItems = (game.state.stack || []).filter((entry: any) => {
        if (targetControllerConstraint === 'you' && String(entry?.controller || '') !== String(playerId)) return false;
        if (targetControllerConstraint === 'opponent' && String(entry?.controller || '') === String(playerId)) return false;
        return (entry?.type === 'ability' || entry?.type === 'triggered_ability' || entry?.type === 'activated_ability')
          && stackItemMeetsSingleTargetRequirement(entry, targetReqs, game.state);
      });
      for (const item of stackItems) {
        validTargetList.push({
          id: item.id,
          kind: 'stack',
          name: item.sourceName || item.description || 'Ability',
          imageUrl: item.sourceImage || item.imageUrl,
          controller: item.controller,
          isOpponent: item.controller !== playerId,
          typeLine: item.type,
        });
      }
    }
  }

  return validTargetList.filter((target, index, all) => all.findIndex((candidate) => String(candidate.id) === String(target.id)) === index);
}

export function buildGroupedSpellTargetMetadata(
  game: any,
  casterId: string,
  targetReqs: any,
  validTargets: readonly any[],
): { metadata?: any; missingRequiredPlayerIds: string[] } {
  const requirement = targetReqs?.groupedTargets;
  if (!requirement || requirement.groupBy !== 'controller') {
    return { missingRequiredPlayerIds: [] };
  }

  const eligiblePlayers = (Array.isArray(game?.state?.players) ? game.state.players : [])
    .filter((player: any) =>
      player?.id &&
      !player.spectator &&
      !player.isSpectator &&
      !player.hasLost &&
      !player.eliminated &&
      !player.conceded &&
      (requirement.groupPlayers !== 'each_opponent' || String(player.id) !== String(casterId)),
    );
  const scopedPlayers = Number.isFinite(requirement.maxGroups)
    ? eligiblePlayers.slice(0, Math.max(0, Number(requirement.maxGroups)))
    : eligiblePlayers;
  const minTargetsPerGroup = Math.max(0, Number(requirement.minTargetsPerGroup ?? 0));
  const maxTargetsPerGroup = Math.max(minTargetsPerGroup, Number(requirement.maxTargetsPerGroup ?? 1));
  const groups = scopedPlayers.map((player: any) => {
    const targets = validTargets
      .filter((target: any) => String(target?.controller || '') === String(player.id))
      .map((target: any) => ({
        id: String(target.id),
        label: target.name || target.label || 'Target',
        description: target.kind || target.description || 'permanent',
        imageUrl: target.imageUrl,
        type: target.kind === 'player' ? 'player' : (target.kind === 'stack' ? 'stack' : 'permanent'),
        controller: String(player.id),
        typeLine: target.typeLine,
        life: target.life,
        isOpponent: String(player.id) !== String(casterId),
      }));
    return {
      playerId: String(player.id),
      label: String(player.name || player.id),
      required: minTargetsPerGroup > 0,
      minTargets: minTargetsPerGroup,
      maxTargets: maxTargetsPerGroup,
      targets,
    };
  });
  const missingRequiredPlayerIds = groups
    .filter((group: any) => group.required && group.targets.length < group.minTargets)
    .map((group: any) => group.playerId);

  return {
    metadata: {
      groupBy: 'controller',
      groupPlayers: requirement.groupPlayers,
      minTargetsPerGroup,
      maxTargetsPerGroup,
      ...(Number.isFinite(requirement.maxGroups) ? { maxGroups: Number(requirement.maxGroups) } : {}),
      groups,
    },
    missingRequiredPlayerIds,
  };
}

export function buildSpellTargetSelectionClauses(
  game: any,
  playerId: string,
  cardName: string,
  oracleText: string,
  xValue?: number,
  alternateCostId?: string,
): Array<{
  clauseText: string;
  validTargetList: Array<{ id: string; kind: string; name: string; isOpponent?: boolean; controller?: string; imageUrl?: string; typeLine?: string; life?: number }>;
  minTargets: number;
  maxTargets: number;
  targetDescription: string;
  chosenByOpponent?: boolean;
  restrictToChooserControlled?: boolean;
}> {
  const clauses = splitSpellTargetClauses(stripCastTargetReminderText(oracleText)).flatMap((clauseText) => expandEmbeddedTargetClauses(clauseText));
  const targetClauses: Array<{
    clauseText: string;
    validTargetList: Array<{ id: string; kind: string; name: string; isOpponent?: boolean; controller?: string; imageUrl?: string; typeLine?: string; life?: number }>;
    minTargets: number;
    maxTargets: number;
    targetDescription: string;
    chosenByOpponent?: boolean;
    restrictToChooserControlled?: boolean;
  }> = [];

  for (const clauseEntry of clauses) {
    const clauseText = clauseEntry.text;
    // Main-phase "up to one other target" is an augmentation of the first
    // selection (min 1 / max 2), not a second TARGET_SELECTION prompt.
    if (isMainPhaseConditionalExtraTargetClause(clauseText)) continue;
    if (targetsOnlyInsideQuotes(clauseText)) continue;

    // A bare "another target" has the same target domain as "any target".
    const targetingClauseText = targetClauses.length > 0
      ? clauseText.replace(/\bdeals? (.+?) damage to another target(?=\s*\.?$)/i, 'deals $1 damage to any target')
      : clauseText;
    const { spellSpec, targetReqs, preferParsedTargetReqs } = resolveCastSpellParsedTargeting({
      cardName,
      oracleText: targetingClauseText,
      xValue,
      gameState: game.state,
      controllerId: String(playerId),
      alternateCostId,
    });
    const minTargets = spellSpec && !preferParsedTargetReqs
      ? resolveTargetCount(spellSpec.minTargets, (spellSpec as any).minTargetsIsX === true, xValue)
      : resolveTargetCount(targetReqs?.minTargets, (targetReqs as any)?.minTargetsIsX === true, xValue);
    const maxTargets = spellSpec && !preferParsedTargetReqs
      ? resolveTargetCount(spellSpec.maxTargets, (spellSpec as any).maxTargetsIsX === true, xValue)
      : resolveTargetCount(targetReqs?.maxTargets, (targetReqs as any)?.maxTargetsIsX === true, xValue);

    if (targetReqs?.perOpponent) {
      return [];
    }

    const needsTargets = spellSpec && !preferParsedTargetReqs ? maxTargets > 0 : Boolean(targetReqs?.needsTargets) && maxTargets > 0;
    if (!needsTargets) continue;

    const validTargetList = spellSpec && !preferParsedTargetReqs
      ? evaluateTargeting(game.state as any, playerId, spellSpec).map((targetRef: any) => mapSpellTargetRefToDisplay(game, playerId, targetRef))
      : buildSpellTargetListFromRequirements(game, playerId, targetReqs);

    if (validTargetList.length === 0 && minTargets === 0) continue;

    targetClauses.push({
      clauseText,
      validTargetList,
      minTargets,
      maxTargets,
      targetDescription: preferParsedTargetReqs
        ? targetReqs?.targetDescription || spellSpec?.targetDescription || 'target'
        : spellSpec?.targetDescription || targetReqs?.targetDescription || 'target',
      ...(clauseEntry.counterMoveLabel ? { targetDescription: clauseEntry.counterMoveLabel } : null),
      ...(clauseEntry.chosenByOpponent ? { chosenByOpponent: true } : null),
      ...(clauseEntry.restrictToChooserControlled ? { restrictToChooserControlled: true } : null),
    });
    if (clauseEntry.counterMoveRole === 'destination' && targetClauses.length >= 2) {
      const move = parseCounterMoveTargetText(oracleText);
      const destination = targetClauses[targetClauses.length - 1];
      const origin = targetClauses[targetClauses.length - 2];
      if (move && destination && origin && origin.clauseText === `target ${move.from}`) {
        origin.validTargetList = filterCounterMoveOrigins(game, origin.validTargetList, destination.validTargetList, move);
        origin.minTargets = 1; origin.maxTargets = 1;
        destination.minTargets = 1; destination.maxTargets = 1;
      }
    }
  }

  // Preserve distinct-target wording that the clause's parsed target description drops.
  for (let index = 1; index < targetClauses.length; index++) {
    const clause = targetClauses[index];
    const match = /\banother target(?: (creature or planeswalker|creature|planeswalker|player|permanent|artifact|enchantment|land))?\b/i.exec(clause.clauseText);
    if (match && clause.minTargets === 1 && clause.maxTargets === 1
        && (clause.clauseText.match(/\btargets?\b/gi) || []).length === 1) {
      clause.targetDescription = 'another target' + (match[1] ? ' ' + match[1].toLowerCase() : '');
    }
  }
  return targetClauses.length > 1 ? targetClauses : [];
}
