import type { PlayerID } from '../../shared/src';
import type {
  OracleIRExecutionContext,
  OracleIRExecutionEventHint,
  OracleIRSelectorContext,
} from './oracleIRExecutionTypes';

/**
 * Build/augment an execution context from trigger/target event hints.
 *
 * This keeps selector binding logic in one place so callers can pass whichever
 * event fields they already have, and relational selectors like
 * "each of those opponents" can resolve with minimal glue code.
 */
export function buildOracleIRExecutionContext(
  base: OracleIRExecutionContext,
  hint?: OracleIRExecutionEventHint
): OracleIRExecutionContext {
  const normalizeSourceObjectType = (value: unknown): 'spell' | 'ability' | undefined => {
    const normalized = String(value || '').trim().toLowerCase();
    return normalized === 'spell' || normalized === 'ability' ? normalized : undefined;
  };

  const normalizeId = (value: unknown): PlayerID | undefined => {
    if (typeof value !== 'string' && typeof value !== 'number') return undefined;
    const normalized = String(value).trim();
    return normalized ? (normalized as PlayerID) : undefined;
  };

  const normalizedControllerId = normalizeId(base.controllerId) ?? base.controllerId;
  const baseSel = base.selectorContext;

  const dedupe = (ids: readonly PlayerID[] | undefined): readonly PlayerID[] | undefined => {
    if (!Array.isArray(ids) || ids.length === 0) return undefined;
    const out: PlayerID[] = [];
    const seen = new Set<PlayerID>();
    for (const id of ids) {
      const normalized = normalizeId(id);
      if (!normalized || seen.has(normalized)) continue;
      seen.add(normalized);
      out.push(normalized);
    }
    return out.length > 0 ? out : undefined;
  };

  const normalizeSourceColors = (value: unknown): readonly string[] | undefined => {
    const rawValues = Array.isArray(value)
      ? value
      : value === undefined || value === null
        ? []
        : [value];
    const out: string[] = [];
    const seen = new Set<string>();

    for (const raw of rawValues) {
      const parts = String(raw || '')
        .split(/(?:,|\/|\bor\b|\band\b)+/i)
        .map(part => part.trim())
        .filter(Boolean);

      for (const part of parts) {
        const lower = part.toLowerCase();
        const normalized =
          lower === 'w' || lower === 'white'
            ? 'W'
            : lower === 'u' || lower === 'blue'
              ? 'U'
              : lower === 'b' || lower === 'black'
                ? 'B'
                : lower === 'r' || lower === 'red'
                  ? 'R'
                  : lower === 'g' || lower === 'green'
                    ? 'G'
                    : undefined;
        if (!normalized || seen.has(normalized)) continue;
        seen.add(normalized);
        out.push(normalized);
      }
    }

    return out.length > 0 ? out : undefined;
  };

  const normalizeSpellTypes = (value: unknown): readonly string[] | undefined => {
    if (typeof value !== 'string') return undefined;
    const lower = value.toLowerCase();
    const known = ['artifact', 'battle', 'creature', 'enchantment', 'instant', 'kindred', 'land', 'planeswalker', 'sorcery'];
    const out = known.filter(type => lower.includes(type));
    if (lower.includes('tribal') && !out.includes('kindred')) out.push('kindred');
    return out.length > 0 ? out : undefined;
  };

  const hintTargetOpponentId = normalizeId(hint?.targetOpponentId);
  const hintTargetPlayerId = normalizeId(hint?.targetPlayerId);
  const hintTargetSpellId = normalizeId(hint?.targetSpellId);
  const hintTargetPermanentId = normalizeId(hint?.targetPermanentId);
  const hintTargetCreatureId = normalizeId(hint?.targetCreatureId);
  const hintSourceObjectType = normalizeSourceObjectType(hint?.sourceObjectType);
  const hintSourceColors = normalizeSourceColors(hint?.sourceColors);
  const hintCastFromZone = typeof hint?.castFromZone === 'string' ? hint.castFromZone.trim().toLowerCase() || undefined : undefined;
  const hintEnteredFromZone = typeof hint?.enteredFromZone === 'string' ? hint.enteredFromZone.trim().toLowerCase() || undefined : undefined;
  const hintVoteChoiceCounts =
    hint?.voteChoiceCounts && typeof hint.voteChoiceCounts === 'object'
      ? Object.fromEntries(
          Object.entries(hint.voteChoiceCounts)
            .map(([choice, count]) => [String(choice || '').trim(), Number(count)])
            .filter(([choice, count]) => Boolean(choice) && Number.isFinite(count))
        )
      : undefined;
  const hintChosenObjectIds = Array.isArray(hint?.chosenObjectIds)
    ? hint.chosenObjectIds.map(id => String(id || '').trim()).filter(Boolean)
    : undefined;
  const hintChosenDungeonId = typeof hint?.chosenDungeonId === 'string' ? hint.chosenDungeonId.trim() || undefined : undefined;
  const hintChosenDungeonRoomId =
    typeof hint?.chosenDungeonRoomId === 'string' ? hint.chosenDungeonRoomId.trim() || undefined : undefined;
  const hintChosenMana = typeof hint?.chosenMana === 'string' ? hint.chosenMana.trim() || undefined : undefined;
  const hintChosenCreatureType =
    typeof hint?.chosenCreatureType === 'string' ? hint.chosenCreatureType.trim() || undefined : undefined;
  const hintChosenBasicLandType =
    typeof hint?.chosenBasicLandType === 'string' ? hint.chosenBasicLandType.trim() || undefined : undefined;
  const hintChosenCardName =
    typeof hint?.chosenCardName === 'string' ? hint.chosenCardName.trim() || undefined : undefined;
  const hintUnlessPaysLifeChoice =
    hint?.unlessPaysLifeChoice === 'pay' || hint?.unlessPaysLifeChoice === 'decline'
      ? hint.unlessPaysLifeChoice
      : undefined;
  const hintUnlessPaysManaChoice =
    hint?.unlessPaysManaChoice === 'pay' || hint?.unlessPaysManaChoice === 'decline'
      ? hint.unlessPaysManaChoice
      : undefined;
  const hintUnlessDiscardsChoice =
    hint?.unlessDiscardsChoice === 'discard' || hint?.unlessDiscardsChoice === 'decline'
      ? hint.unlessDiscardsChoice
      : undefined;
  const hintUnlessSacrificesChoice =
    hint?.unlessSacrificesChoice === 'sacrifice' || hint?.unlessSacrificesChoice === 'discard' || hint?.unlessSacrificesChoice === 'decline'
      ? hint.unlessSacrificesChoice
      : undefined;
  const hintSpellCastCountThisTurn = Number(hint?.spellCastCountThisTurn);
  const hintNoncreatureSpellCastCountThisTurn = Number(hint?.noncreatureSpellCastCountThisTurn);
  const baseTargetOpponentId = normalizeId(baseSel?.targetOpponentId);
  const baseTargetPlayerId = normalizeId(baseSel?.targetPlayerId);
  const baseTargetOwnerId = normalizeId(baseSel?.targetOwnerId);
  const baseTargetSpellId = normalizeId(baseSel?.targetSpellId);
  const baseSourceObjectType = normalizeSourceObjectType(base.sourceObjectType);
  const baseSourceColors = normalizeSourceColors(base.sourceColors);
  const baseChosenMana = typeof baseSel?.chosenMana === 'string' ? baseSel.chosenMana.trim() || undefined : undefined;
  const baseChosenCreatureType =
    typeof baseSel?.chosenCreatureType === 'string' ? baseSel.chosenCreatureType.trim() || undefined : undefined;
  const baseChosenBasicLandType =
    typeof baseSel?.chosenBasicLandType === 'string' ? baseSel.chosenBasicLandType.trim() || undefined : undefined;
  const baseChosenCardName =
    typeof baseSel?.chosenCardName === 'string' ? baseSel.chosenCardName.trim() || undefined : undefined;
  const baseChosenDungeonId = typeof baseSel?.chosenDungeonId === 'string' ? baseSel.chosenDungeonId.trim() || undefined : undefined;
  const baseChosenDungeonRoomId =
    typeof baseSel?.chosenDungeonRoomId === 'string' ? baseSel.chosenDungeonRoomId.trim() || undefined : undefined;
  const baseUnlessPaysLifeChoice =
    baseSel?.unlessPaysLifeChoice === 'pay' || baseSel?.unlessPaysLifeChoice === 'decline'
      ? baseSel.unlessPaysLifeChoice
      : undefined;
  const baseUnlessPaysManaChoice =
    baseSel?.unlessPaysManaChoice === 'pay' || baseSel?.unlessPaysManaChoice === 'decline'
      ? baseSel.unlessPaysManaChoice
      : undefined;
  const baseUnlessPaysManaAmount =
    typeof baseSel?.unlessPaysManaAmount === 'string'
      ? baseSel.unlessPaysManaAmount.trim() || undefined
      : (typeof base.unlessPaysManaAmount === 'string' ? base.unlessPaysManaAmount.trim() || undefined : undefined);
  const baseUnlessDiscardsChoice =
    baseSel?.unlessDiscardsChoice === 'discard' || baseSel?.unlessDiscardsChoice === 'decline'
      ? baseSel.unlessDiscardsChoice
      : undefined;
  const baseUnlessSacrificesChoice =
    baseSel?.unlessSacrificesChoice === 'sacrifice' || baseSel?.unlessSacrificesChoice === 'discard' || baseSel?.unlessSacrificesChoice === 'decline'
      ? baseSel.unlessSacrificesChoice
      : undefined;
  const hintMoveZoneDestination =
    typeof hint?.moveZoneDestination === 'string' ? hint.moveZoneDestination.trim() || undefined : undefined;
  const baseMoveZoneDestination =
    typeof baseSel?.moveZoneDestination === 'string' ? baseSel.moveZoneDestination.trim() || undefined : undefined;

  const eachOfThoseOpponents =
    dedupe(hint?.affectedOpponentIds) ??
    dedupe(hint?.opponentsDealtDamageIds) ??
    dedupe(hint?.affectedPlayerIds) ??
    dedupe(hintTargetOpponentId ? [hintTargetOpponentId] : undefined) ??
    dedupe(hintTargetPlayerId ? [hintTargetPlayerId] : undefined) ??
    baseSel?.eachOfThoseOpponents;

  const sanitizedEachOfThoseOpponents = eachOfThoseOpponents
    ? dedupe(eachOfThoseOpponents.filter(id => id !== normalizedControllerId))
    : undefined;

  const singleton = (ids: readonly PlayerID[] | undefined): PlayerID | undefined =>
    Array.isArray(ids) && ids.length === 1 ? ids[0] : undefined;

  const dedupedAffectedPlayers = dedupe(hint?.affectedPlayerIds);
  const dedupedAffectedOpponents = dedupe(
    (hint?.affectedOpponentIds || []).filter(id => normalizeId(id) !== normalizedControllerId) as PlayerID[]
  );
  const dedupedOpponentsDealtDamage = dedupe(
    (hint?.opponentsDealtDamageIds || []).filter(id => normalizeId(id) !== normalizedControllerId) as PlayerID[]
  );
  const explicitTargetOpponentId =
    hintTargetOpponentId && hintTargetOpponentId !== normalizedControllerId
      ? hintTargetOpponentId
      : undefined;
  const inferredTargetOpponentId =
    singleton(sanitizedEachOfThoseOpponents) ??
    singleton(dedupedAffectedOpponents) ??
    singleton(dedupedOpponentsDealtDamage);
  const inferredTargetPlayerId =
    singleton(dedupedAffectedPlayers) ??
    inferredTargetOpponentId;
  const baseTargetFromOpponent = baseTargetOpponentId;
  const baseTargetFromPlayer =
    baseTargetPlayerId && baseTargetPlayerId !== normalizedControllerId
      ? baseTargetPlayerId
      : undefined;

  const baseChosenObjectIds = Array.isArray(baseSel?.chosenObjectIds)
    ? baseSel.chosenObjectIds.map(id => String(id || '').trim()).filter(Boolean)
    : [];

  const selectorContext: OracleIRSelectorContext = {
    targetPlayerId:
      hintTargetPlayerId ??
      explicitTargetOpponentId ??
      inferredTargetPlayerId ??
      baseTargetPlayerId ??
      baseTargetFromOpponent,
    targetOpponentId:
      explicitTargetOpponentId ??
      inferredTargetOpponentId ??
      baseTargetOpponentId ??
      baseTargetFromPlayer,
    ...(baseTargetOwnerId ? { targetOwnerId: baseTargetOwnerId } : {}),
    ...(hintTargetSpellId || baseTargetSpellId ? { targetSpellId: hintTargetSpellId ?? baseTargetSpellId } : {}),
    ...(hintTargetPermanentId || base.targetPermanentId
      ? { targetPermanentId: hintTargetPermanentId ?? normalizeId(base.targetPermanentId) }
      : {}),
    ...(hintTargetCreatureId || base.targetCreatureId
      ? { targetCreatureId: hintTargetCreatureId ?? normalizeId(base.targetCreatureId) }
      : {}),
    ...(sanitizedEachOfThoseOpponents ? { eachOfThoseOpponents: sanitizedEachOfThoseOpponents } : {}),
    ...((baseChosenObjectIds.length > 0 || (hintChosenObjectIds && hintChosenObjectIds.length > 0))
      ? {
          chosenObjectIds: Array.from(new Set([...(baseChosenObjectIds || []), ...((hintChosenObjectIds || []))])),
        }
      : {}),
    ...(hintChosenDungeonId || baseChosenDungeonId ? { chosenDungeonId: hintChosenDungeonId ?? baseChosenDungeonId } : {}),
    ...(hintChosenDungeonRoomId || baseChosenDungeonRoomId
      ? { chosenDungeonRoomId: hintChosenDungeonRoomId ?? baseChosenDungeonRoomId }
      : {}),
    ...(hintChosenMana || baseChosenMana ? { chosenMana: hintChosenMana ?? baseChosenMana } : {}),
    ...(normalizeId(baseSel?.chosenPlayerId) ? { chosenPlayerId: normalizeId(baseSel?.chosenPlayerId) } : {}),
    ...(typeof baseSel?.chosenCardType === 'string' && baseSel.chosenCardType ? { chosenCardType: baseSel.chosenCardType } : {}),
    ...(typeof baseSel?.chosenKeyword === 'string' && baseSel.chosenKeyword ? { chosenKeyword: baseSel.chosenKeyword } : {}),
    ...(baseSel?.counterDistributionByTargetId && typeof baseSel.counterDistributionByTargetId === 'object'
      ? { counterDistributionByTargetId: { ...baseSel.counterDistributionByTargetId } }
      : {}),
    ...(baseSel?.splitAssignments && typeof baseSel.splitAssignments === 'object'
      ? { splitAssignments: baseSel.splitAssignments }
      : {}),
    ...(hintMoveZoneDestination || baseMoveZoneDestination
      ? { moveZoneDestination: hintMoveZoneDestination ?? baseMoveZoneDestination }
      : {}),
    ...(hintChosenCreatureType || baseChosenCreatureType
      ? { chosenCreatureType: hintChosenCreatureType ?? baseChosenCreatureType }
      : {}),
    ...(hintChosenBasicLandType || baseChosenBasicLandType
      ? { chosenBasicLandType: hintChosenBasicLandType ?? baseChosenBasicLandType }
      : {}),
    ...(hintChosenCardName || baseChosenCardName
      ? { chosenCardName: hintChosenCardName ?? baseChosenCardName }
      : {}),
    ...(hintUnlessPaysLifeChoice || baseUnlessPaysLifeChoice
      ? { unlessPaysLifeChoice: hintUnlessPaysLifeChoice ?? baseUnlessPaysLifeChoice }
      : {}),
    ...(hintUnlessPaysManaChoice || baseUnlessPaysManaChoice
      ? { unlessPaysManaChoice: hintUnlessPaysManaChoice ?? baseUnlessPaysManaChoice }
      : {}),
    ...(baseUnlessPaysManaAmount ? { unlessPaysManaAmount: baseUnlessPaysManaAmount } : {}),
    ...(hintUnlessDiscardsChoice || baseUnlessDiscardsChoice
      ? { unlessDiscardsChoice: hintUnlessDiscardsChoice ?? baseUnlessDiscardsChoice }
      : {}),
    ...(baseSel?.libraryBottomOrderByPlayer && typeof baseSel.libraryBottomOrderByPlayer === 'object'
      ? { libraryBottomOrderByPlayer: { ...baseSel.libraryBottomOrderByPlayer } }
      : {}),
    ...(Array.isArray(baseSel?.coinIgnoreOneKeepChoices)
      ? { coinIgnoreOneKeepChoices: [...baseSel.coinIgnoreOneKeepChoices] }
      : {}),
    ...(Array.isArray(baseSel?.coinIgnoreOneRawFlips)
      ? { coinIgnoreOneRawFlips: [...baseSel.coinIgnoreOneRawFlips] }
      : {}),
    ...(baseSel?.commanderLibraryChoices && typeof baseSel.commanderLibraryChoices === 'object'
      ? { commanderLibraryChoices: { ...baseSel.commanderLibraryChoices } }
      : {}),
    ...(baseSel?.auraAttachByCardId && typeof baseSel.auraAttachByCardId === 'object'
      ? { auraAttachByCardId: { ...baseSel.auraAttachByCardId } }
      : {}),
    ...(hintUnlessSacrificesChoice || baseUnlessSacrificesChoice
      ? { unlessSacrificesChoice: hintUnlessSacrificesChoice ?? baseUnlessSacrificesChoice }
      : {}),
    ...(baseSel?.anyPlayerMayChoice === 'pay' || baseSel?.anyPlayerMayChoice === 'decline'
      ? { anyPlayerMayChoice: baseSel.anyPlayerMayChoice }
      : {}),
    ...(baseSel?.anyPlayerMayPayerId ? { anyPlayerMayPayerId: baseSel.anyPlayerMayPayerId } : {}),
    ...(Array.isArray(baseSel?.anyPlayerMayDeclinedPlayerIds)
      ? { anyPlayerMayDeclinedPlayerIds: [...baseSel.anyPlayerMayDeclinedPlayerIds] }
      : {}),
    ...(baseSel?.anyPlayerMaySacrificePermanentId
      ? { anyPlayerMaySacrificePermanentId: baseSel.anyPlayerMaySacrificePermanentId }
      : {}),
    ...(baseSel?.opponentSubsetChoiceAnswered === true ? { opponentSubsetChoiceAnswered: true } : {}),
    ...(Array.isArray(baseSel?.targetedGraveyardCardIds) && baseSel.targetedGraveyardCardIds.length > 0
      ? { targetedGraveyardCardIds: [...baseSel.targetedGraveyardCardIds] }
      : {}),
  };

  const mergedTargetSpellId =
    hintTargetSpellId ?? baseTargetSpellId ?? normalizeId(base.targetSpellId);

  const referenceSpellTypes =
    normalizeSpellTypes(hint?.spellType) ??
    (Array.isArray(base.referenceSpellTypes) && base.referenceSpellTypes.length > 0
      ? base.referenceSpellTypes
      : undefined);
  const referenceSpellManaValue =
    Number.isFinite(Number(hint?.spellManaValue))
      ? Number(hint?.spellManaValue)
      : Number.isFinite(Number(base.referenceSpellManaValue))
        ? Number(base.referenceSpellManaValue)
        : undefined;
  const referenceAmount =
    Number.isFinite(Number(hint?.referenceAmount))
      ? Number(hint?.referenceAmount)
      : Number.isFinite(Number(base.referenceAmount))
        ? Number(base.referenceAmount)
        : undefined;

  if (!selectorContext.targetPlayerId && !selectorContext.targetOpponentId && !selectorContext.eachOfThoseOpponents) {
    if (
      normalizedControllerId === base.controllerId &&
      !selectorContext.chosenObjectIds &&
      !referenceSpellTypes &&
      typeof referenceSpellManaValue === 'undefined' &&
      typeof referenceAmount === 'undefined' &&
      !hintTargetSpellId &&
      !hintTargetPermanentId &&
      !hintTargetCreatureId &&
      !selectorContext.targetCreatureId &&
      !hintSourceObjectType &&
      !hintSourceColors &&
      !hintCastFromZone &&
      !hintEnteredFromZone &&
      !hint?.tapOrUntapChoice &&
      !hintUnlessPaysLifeChoice &&
      !hintUnlessPaysManaChoice &&
      !hintChosenDungeonId &&
      !hintChosenDungeonRoomId &&
      !hintChosenMana &&
      typeof hint?.wonCoinFlip !== 'boolean' &&
      typeof hint?.winningVoteChoice === 'undefined' &&
      !hintVoteChoiceCounts
    ) {
      return base;
    }
      return {
        ...base,
        controllerId: normalizedControllerId,
        ...(hintSourceObjectType || baseSourceObjectType
          ? { sourceObjectType: hintSourceObjectType ?? baseSourceObjectType }
          : {}),
        ...(hintSourceColors || baseSourceColors ? { sourceColors: hintSourceColors ?? baseSourceColors } : {}),
        ...(hintCastFromZone ? { castFromZone: hintCastFromZone } : {}),
        ...(hintEnteredFromZone ? { enteredFromZone: hintEnteredFromZone } : {}),
        ...(selectorContext.chosenObjectIds ? { selectorContext } : {}),
        ...(mergedTargetSpellId ? { targetSpellId: mergedTargetSpellId } : {}),
        ...(hintTargetPermanentId ? { targetPermanentId: hintTargetPermanentId } : {}),
        ...(hintTargetCreatureId ? { targetCreatureId: hintTargetCreatureId } : {}),
      ...(hint?.tapOrUntapChoice ? { tapOrUntapChoice: hint.tapOrUntapChoice } : {}),
        ...(hintUnlessPaysManaChoice ? { unlessPaysManaChoice: hintUnlessPaysManaChoice } : {}),
      ...(referenceSpellTypes ? { referenceSpellTypes } : {}),
      ...(typeof referenceSpellManaValue !== 'undefined' ? { referenceSpellManaValue } : {}),
      ...(typeof referenceAmount !== 'undefined' ? { referenceAmount } : {}),
      ...(Number.isFinite(hintSpellCastCountThisTurn) ? { spellCastCountThisTurn: hintSpellCastCountThisTurn } : {}),
      ...(Number.isFinite(hintNoncreatureSpellCastCountThisTurn)
        ? { noncreatureSpellCastCountThisTurn: hintNoncreatureSpellCastCountThisTurn }
        : {}),
      ...(typeof hint?.wonCoinFlip === 'boolean' ? { wonCoinFlip: hint.wonCoinFlip } : {}),
      ...(typeof hint?.winningVoteChoice !== 'undefined' ? { winningVoteChoice: hint.winningVoteChoice } : {}),
      ...(hintVoteChoiceCounts ? { voteChoiceCounts: hintVoteChoiceCounts } : {}),
    };
  }

  return {
    ...base,
    controllerId: normalizedControllerId,
    ...(hintSourceObjectType || baseSourceObjectType
      ? { sourceObjectType: hintSourceObjectType ?? baseSourceObjectType }
      : {}),
    ...(hintSourceColors || baseSourceColors ? { sourceColors: hintSourceColors ?? baseSourceColors } : {}),
    ...(hintCastFromZone ? { castFromZone: hintCastFromZone } : {}),
    ...(hintEnteredFromZone ? { enteredFromZone: hintEnteredFromZone } : {}),
    selectorContext,
    ...(mergedTargetSpellId ? { targetSpellId: mergedTargetSpellId } : {}),
    ...(hintTargetPermanentId ? { targetPermanentId: hintTargetPermanentId } : {}),
    ...(hintTargetCreatureId ? { targetCreatureId: hintTargetCreatureId } : {}),
    ...(hint?.tapOrUntapChoice ? { tapOrUntapChoice: hint.tapOrUntapChoice } : {}),
    ...(hintUnlessPaysManaChoice ? { unlessPaysManaChoice: hintUnlessPaysManaChoice } : {}),
    ...(referenceSpellTypes ? { referenceSpellTypes } : {}),
    ...(typeof referenceSpellManaValue !== 'undefined' ? { referenceSpellManaValue } : {}),
    ...(typeof referenceAmount !== 'undefined' ? { referenceAmount } : {}),
    ...(Number.isFinite(hintSpellCastCountThisTurn) ? { spellCastCountThisTurn: hintSpellCastCountThisTurn } : {}),
    ...(Number.isFinite(hintNoncreatureSpellCastCountThisTurn)
      ? { noncreatureSpellCastCountThisTurn: hintNoncreatureSpellCastCountThisTurn }
      : {}),
    ...(typeof hint?.wonCoinFlip === 'boolean' ? { wonCoinFlip: hint.wonCoinFlip } : {}),
    ...(typeof hint?.winningVoteChoice !== 'undefined' ? { winningVoteChoice: hint.winningVoteChoice } : {}),
    ...(hintVoteChoiceCounts ? { voteChoiceCounts: hintVoteChoiceCounts } : {}),
  };
}
