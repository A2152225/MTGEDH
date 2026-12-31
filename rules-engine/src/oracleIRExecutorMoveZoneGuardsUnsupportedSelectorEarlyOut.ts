// Origin parent: oracleIRExecutorMoveZoneStepHandlers.ts
// Cluster moved: the applyMoveZoneStep all-selector unsupported early-out
// (if (!parsedFromGraveyard && ... && !bottomCardLibraryOwnerId) skip).
// Public entry symbol: tryApplyMoveZoneGuardsUnsupportedSelectorEarlyOut.

import type { MoveZoneGuardArgs } from './oracleIRExecutorMoveZoneGuardArgs';
import type { MoveZoneStepHandlerResult } from './oracleIRExecutorMoveZoneStepTypes';
import { isContextualBoundCardsReference } from './oracleIRExecutorMoveZoneReferenceResolvers';
import { tryReturnThoseBattlefieldObjectsToOwnersHands } from './oracleIRExecutorMoveZoneThoseBattlefieldObjects';
import { tryApplyMoveZoneSpecialSelector } from './oracleIRExecutorMoveZoneSpecialSelectors';
import { tryApplyMoveZoneExileFlashbackAndCommanderTargets } from './oracleIRExecutorMoveZoneExileFlashbackAndCommanderTargets';

export function tryApplyMoveZoneGuardsUnsupportedSelectorEarlyOut(args: MoveZoneGuardArgs): MoveZoneStepHandlerResult | undefined {
  const {
    step,
    parsedOneOfThemSplit,
    parsedOnePileSplit,
    contextualBoundCardIds,
    contextualBoundCardZone,
    sourceCardZone,
    topCardLibraryOwnerId,
    bottomCardLibraryOwnerId,
  } = args;
  const {
    parsedFromGraveyard,
    parsedShuffleGyIntoLibrary,
    parsedYourGraveyardAndHand,
    parsedCountFromGraveyard,
    parsedTargetCountFromGraveyard,
    parsedCountCardsFromTargetPlayerHand,
    parsedAlternateCostColorFromHand,
    parsedSingleTargetFromAnyGraveyard,
    parsedSingleTargetFromTargetPlayerGraveyard,
    parsedSingleTargetFromReferencedPossessiveGraveyard,
    parsedSingleTargetFromReferencedPossessiveHand,
    parsedRandomCardFromReferencedPossessiveHand,
    parsedSingleTargetFromTargetPlayerHand,
    parsedSingleTargetFromTargetPlayerExile,
    parsedSingleTargetFromYourGraveyard,
    parsedRandomSingleFromYourGraveyard,
    parsedSameNamedFromYourGraveyard,
    parsedSingleTargetFromYourHand,
    parsedTypedCardFromYourHand,
    parsedTheCardsFromYourHand,
    parsedTheCardsFromTargetOpponentHand,
    parsedCardFromAGraveyard,
    parsedTargetCreatureGyAndBf,
    parsedThisArtifactAndAllGraveyards,
    parsedCountFromHand,
    parsedUpToTargetCountFromGraveyard,
    parsedUpToTargetCountFromHand,
    parsedUpToTargetCountFromTargetPlayerGraveyard,
    parsedMostVotesCards,
    parsedThatManyFromBottomOfLibrary,
    parsedThatManyFromTopOfLibrary,
    parsedThatManyFromTopOfLibraryFaceDown,
    parsedCardFromOutsideGame,
    parsedUpToFromOutsideGame,
    parsedOneOrMoreCreaturesFromGy,
    parsedOwnedNonlandPermanentYouOwn,
    parsedAllPermanentsYouOwn,
    parsedShuffleAnyNumberTargetFromTargetPlayerGy,
    parsedExileXTargetFromTargetPlayerGy,
    parsedNTargetCardsFromOpponentOrPlayerGy,
    parsedForEachOpponentUpToOneNonlandBounce,
    parsedAnyNumberOpponentOwnedLandsFromExile,
    parsedCreatureFromOwnersGraveyardUnderOwner,
    parsedEnchantedCreatureAndAurasToHand,
    parsedExileXTargetCreatureCardsFromGraveyards,
    parsedOneTwoOrThreeTargetCreatureCardsFromGraveyards,
    parsedSingleCardExiledWithIt,
    parsedDiscardedCardFromYourGy,
    parsedReturnThisVehicleToOwnersHand,
    parsedAnyNumberGyWithCardTypesAmong,
    parsedCloakCardFromHand,
    parsedUpToOneNoncreatureNonlandFromTargetPlayerGy,
    parsedMechtitanReturnExiledExceptSelf,
    parsedOneOfThemFromYourGraveyard,
    parsedExileItFromTheirGyWithStash,
    parsedOneOfThoseCardsWithThatNameToHand,
    parsedRandomFromEachOpponentGraveyard,
    parsedPutThatCardBfShuffleRestRevealed,
    parsedThemToOwnersGraveyard,
    parsedUpToOneOtherTargetCreatureBfOrGy,
    parsedAllOtherCardsRevealedThisWay,
    parsedTheRevealedCards,
    parsedAllOfThemWithThatName,
    parsedThatPile,
    parsedAllCreaturesOfThatColor,
    parsedTargetCreatureMilledThisTurn,
    parsedCountTargetBattlefieldBounce,
    parsedAllOtherTappedCreatures,
    parsedAllTappedCreatures,
    parsedHalfCreaturesTheyControl,
    parsedInstantOrSorceryGyOrFlashbackExile,
    parsedCompoundOpponentRandomExile,
    parsedUpToCountOfThem,
    parsedUpToThatManyInstantOrSorcery,
    parsedAnyNumberArtifactCreatureTotalMv,
    parsedUpToCountTotalMvFromYourGraveyard,
    parsedAnyNumberTargetNonlandTotalMv,
    parsedCreatureYouControl,
    parsedLesserMvThanDiedFromGy,
    parsedRandomCardFromTargetPlayerHand,
    parsedCompoundExileItAndEachPlayerReturnGyCreatures,
    parsedMassBattlefieldCreatureBounce,
    parsedAllColoredPermanentsToHand,
    parsedAllNoncreatureNonlandPermanentsToHand,
    parsedUnlessPaysManaFromStep,
    parsedAnyNumberFromYourHand,
    parsedAnyNumberCardsFromYourHand,
    parsedAnyNumberFromYourHandFaceDown,
    parsedAllCardsDestroyedThisWayFromYourGraveyard,
    parsedCompoundArtifactCreatureLandGyHandsExile,
    parsedAllCardsFromAllHandsAndGraveyards,
    parsedCreatureFromHandSharingTypeWithEachTappedThisWay,
    parsedEachCreatureThatDealtDamageThisTurn,
    parsedCountTypedCards,
    parsedCreatureYouDontControlLowestToughness,
    parsedThatManyCreatureCardsFromYourGraveyard,
    parsedEachCreatureExcludingListedTypes,
    parsedAllCardsFromAllOpponentsHandsAndGraveyards,
    parsedCreatureHandTotalPowerToughnessLte,
    parsedTargetNonlandSameNameMassExile,
    parsedUpToOneNonlandAmongThemRestLibraryBottom,
    parsedAllSpellsAndAbilitiesFromStackIncludingThis,
    parsedAnyNumberDistinctManaValuesFromYourGraveyard,
    parsedTotalMvCreaturesFromGraveyards,
    parsedCraftExiledCard,
    parsedUpToReferenceCountTargetPermanents,
    parsedTopCardsFromTargetPlayerLibrary,
    parsedAllCommandersCommandZoneGy,
    parsedAllCommandersFromCommandZone,
    parsedCommandZonePermanent,
    parsedMyraExileInstantSorcery,
    parsedSharesTypeFromAmongThem,
    parsedSingleCardRevealedThisWay,
    parsedContextualThemSplit,
    parsedAnyNumberThosePermanentCards,
    parsedThoseCreatureCards,
    parsedThemAntecedent,
    parsedReturnContextualThemToBattlefield,
    parsedUpToCreaturesExcludingTypeLineTerm,
    parsedSingleRevealedRestToGy,
    parsedShuffleSourceAndTarget,
    parsedUpToXFromAmongExiled,
    parsedAnyNumberSaddledToHand,
    parsedUpToXOtherBfOrGy,
    parsedEachOpponentCreatureToughnessX,
    parsedEachCreaturePowerOfChosenQuality,
    parsedTopLibraryFaceDownPerOpponent,
    parsedAllNamedThisPermanent,
    parsedCreatureExiledWithVehicle,
    parsedAnyNumberCyclingPermanents,
  } = args.zoneQueries;
  const {
    parsedAnyNumberCreaturesTotalPower,
    parsedUpToThatManyFromTheirGy,
    parsedUpToOneEachCardTypeFromBoundGy,
    parsedCreatureFromCardsMilledThisWay,
    parsedCreatureHandOrCommandLesserMv,
    parsedOneOfThemBfTappedOtherHand,
    parsedOneOfThemToGraveyard,
    parsedOneOfThemToBattlefield,
    parsedAnotherFromGraveyard,
    parsedAnotherCardFromGraveyard,
    parsedOrTypedCardsFromGraveyard,
    parsedCardFromTargetPlayerHand,
    parsedOpponentOwnedFromExile,
    parsedSingleCardFromHand,
    parsedThemFromGraveyard,
    parsedTheCardsExiledWithIt,
    parsedAllCardsTheyExiledThisWay,
    parsedNonlandCardFromIt,
    parsedThisCardFromExile,
    parsedThatSpell,
    parsedThisSpellBuybackToHand,
    parsedUpToBattlefieldBounce,
    parsedCardFromAmongThoseCards,
    parsedAllExiledWithThisPermanent,
    parsedCreatureCardExiledWithSource,
    parsedCreatureCardExiledThisWay,
    parsedAllFromLibrary,
    parsedCountOfThemAtRandom,
    parsedUpToTypedCardsFromAmongThem,
    parsedPutAllTypedAndFromAmongThem,
    parsedOneOnTopRestOnBottomLibrary,
    parsedOneOfThemToHand,
    parsedTypedCardFromYourGraveyard,
    parsedOneOfThemHandBounce,
    parsedUpToFromSingleGraveyard,
    parsedUpToFromGraveyards,
    parsedAllCardsExiledWithIt,
    parsedTheRestToGraveyard,
    parsedTheRestToLibrary,
    parsedTheRestToHand,
    parsedTheRestToBattlefield,
    parsedTheOtherToHand,
    parsedTheOtherToLibrary,
    parsedTheOtherToBattlefield,
    parsedRestOfExiledCards,
    parsedTypedCardFromAmongThem,
    parsedAnyNumberMountainsYouControl,
    parsedAnyNumberBasicLandSubtypeYouControl,
    parsedReturnThisCardAndUpToOneOther,
    parsedRevealedThisWayRest,
    parsedAllCardsMilledThisWay,
    parsedAllCardsDiscardedThisWay,
    parsedOpponentChoicePermanentToHand,
    parsedAllAdventureCardsFromMilledCards,
    parsedAllNonManaActivatedCreaturesFromMilledCards,
    parsedCardFromChosenPile,
    parsedAllCardsFromPileOfYourChoice,
    parsedAllCreaturesBlockingOrBlockedByTargetCreature,
    parsedThoseLands,
    parsedOpponentChoiceFromTargetPlayerGy,
    parsedCompoundBattlefieldAndGraveyardMassReturn,
    parsedShuffleSourceArtifactAndGraveyard,
    parsedAllExiledWithNamedSource,
    parsedAllExiledCardsWithCounter,
    parsedAnyNumberFromYourGraveyard,
    parsedCountExiledWithSource,
    parsedThatCardReference,
    parsedThatCardToBattlefield,
    parsedTypedCardFromHandOrGraveyard,
    parsedAdventureCardThatPlayerOwnsFromExile,
    parsedMvLessThanReferenceFromHand,
    parsedAmongThemRestToLibrary,
    parsedTypedCardsRevealedThisWay,
    parsedRevealedThisWayRestToLibrary,
    parsedTheChosenCards,
    parsedOneOfTheChosenCards,
    parsedLastChosenCard,
    parsedOtherChosenCards,
    parsedChosenCardsRestToLibrary,
    parsedEachPlayerGyNotPutThisWay,
    parsedShuffleTypedCardsOfThatType,
    parsedTopTypedCardFromTargetPlayerGy,
    parsedTopTypedCardFromYourGy,
    parsedEachCreatureMvXFromGy,
    parsedTypedCardFromTargetPlayerGy,
    parsedTypedCardFromAmongMilledCards,
    parsedAnyNumberAurasFromYourGy,
    parsedNamedCardReference,
    parsedSingleTargetFromYourExile,
    parsedSingleTargetFromLinkedExile,
    parsedTheExiledCard,
    parsedThisPermanentAndTheExiledCard,
    parsedTargetFaceUpExiledCard,
    parsedFromHand,
    parsedFromExile,
    parsedAllFromLinkedExile,
    parsedEachPlayersGy,
    parsedSingleCardFromEachPlayersGy,
    parsedThisCreatureAndTargetYouControl,
    parsedThisCreatureAndAnotherTargetCreature,
    parsedThisPermanentAndAnotherTargetCreature,
    parsedPutIntoGraveyardThisWay,
    parsedUpToCreatureCardsPutIntoGraveyardsThisWay,
    parsedThoseCardsNotPlayed,
    parsedTheNonlandCard,
    parsedTheNonlandCardRestToLibrary,
    parsedExiledThisWayNotCast,
    parsedReturnItAndSelf,
    parsedCompoundExileItAndReturnGy,
    parsedBothCards,
    parsedOneOfThoseDragons,
    parsedMorphCreatureFromHand,
    parsedCountTargetFromSingleGraveyard,
    parsedThisPermanentAndUpToFromSingleGy,
    parsedAurasAttachedToTargetPermanentYouOwn,
    parsedThisCreatureAndCombatantsToLibraryTop,
    parsedEachAttackingCreature,
    parsedAllCreatureTokens,
    parsedTargetCreatureOwnerLibraryChoice,
    parsedThisCardAndNamedFromGy,
    parsedThisCardAndTargetFromGy,
    parsedExileGySplitTwoPiles,
    parsedAnyNumberCardsTotalMvXFromGy,
    parsedEachPlayersHand,
    parsedCountCardsFromEachPlayersHand,
    parsedEachPlayersExile,
    parsedEachOpponentsGy,
    parsedEachOpponentsHand,
    parsedEachOpponentsExile,
    parsedTargetPlayerHand,
    parsedAllTypedCardsTargetPlayerOwns,
    parsedTargetPlayerLibrary,
    parsedTargetPlayerExile,
    parsedTargetPlayerGy,
    parsedTargetPlayerHandAndGy,
    parsedTheCardFromYourGraveyard,
    parsedUpToXLandsHandGy,
  } = args.referenceQueries;

  if (
    !parsedFromGraveyard &&
    !parsedShuffleSourceArtifactAndGraveyard &&
    !parsedShuffleGyIntoLibrary &&
    !parsedYourGraveyardAndHand &&
    !parsedCountFromGraveyard &&
    !parsedTargetCountFromGraveyard &&
    !parsedCountCardsFromTargetPlayerHand &&
    !parsedAlternateCostColorFromHand &&
    !parsedSingleTargetFromAnyGraveyard &&
    !parsedSingleTargetFromTargetPlayerGraveyard &&
    !parsedSingleTargetFromReferencedPossessiveGraveyard &&
    !parsedSingleTargetFromReferencedPossessiveHand &&
    !parsedRandomCardFromReferencedPossessiveHand &&
    !parsedSingleTargetFromTargetPlayerHand &&
    !parsedSingleTargetFromTargetPlayerExile &&
    !parsedSingleTargetFromYourGraveyard &&
    !parsedInstantOrSorceryGyOrFlashbackExile &&
    !parsedRandomSingleFromYourGraveyard &&
    !parsedSameNamedFromYourGraveyard &&
    !parsedSingleTargetFromYourHand &&
    !parsedTypedCardFromYourHand &&
    !parsedTheCardsFromYourHand &&
    !parsedTheCardsFromTargetOpponentHand &&
    !parsedCardFromAGraveyard &&
    !parsedTargetCreatureGyAndBf &&
    !parsedThisArtifactAndAllGraveyards &&
    !parsedCountFromHand &&
    !parsedUpToTargetCountFromGraveyard &&
    !parsedUpToTargetCountFromHand &&
    !parsedUpToTargetCountFromTargetPlayerGraveyard &&
    !parsedMostVotesCards &&
    !parsedThatManyFromBottomOfLibrary &&
    !parsedThatManyFromTopOfLibrary &&
    !parsedThatManyFromTopOfLibraryFaceDown &&
    !parsedCardFromOutsideGame &&
    !parsedUpToFromOutsideGame &&
    !parsedOneOrMoreCreaturesFromGy &&
    !parsedOwnedNonlandPermanentYouOwn &&
    !parsedShuffleAnyNumberTargetFromTargetPlayerGy &&
    !parsedExileXTargetFromTargetPlayerGy &&
    !parsedNTargetCardsFromOpponentOrPlayerGy &&
    !parsedForEachOpponentUpToOneNonlandBounce &&
    !parsedAnyNumberOpponentOwnedLandsFromExile &&
    !parsedCreatureFromOwnersGraveyardUnderOwner &&
    !parsedEnchantedCreatureAndAurasToHand &&
    !parsedExileXTargetCreatureCardsFromGraveyards &&
    !parsedOneTwoOrThreeTargetCreatureCardsFromGraveyards &&
    !parsedSingleCardExiledWithIt &&
    !parsedDiscardedCardFromYourGy &&
    !parsedReturnThisVehicleToOwnersHand &&
    !parsedAnyNumberGyWithCardTypesAmong &&
    !parsedCloakCardFromHand &&
    !parsedUpToOneNoncreatureNonlandFromTargetPlayerGy &&
    !parsedMechtitanReturnExiledExceptSelf &&
    !parsedOneOfThemFromYourGraveyard &&
    !parsedExileItFromTheirGyWithStash &&
    !parsedOneOfThoseCardsWithThatNameToHand &&
    !parsedRandomFromEachOpponentGraveyard &&
    !parsedPutThatCardBfShuffleRestRevealed &&
    !parsedThemToOwnersGraveyard &&
    !parsedUpToOneOtherTargetCreatureBfOrGy &&
    !parsedAllOtherCardsRevealedThisWay &&
    !parsedTheRevealedCards &&
    !parsedAllOfThemWithThatName &&
    !parsedThatPile &&
    !parsedAllCreaturesOfThatColor &&
    !parsedTargetCreatureMilledThisTurn &&
    !parsedCountTargetBattlefieldBounce &&
    !parsedAllOtherTappedCreatures &&
    !parsedAllTappedCreatures &&
    !parsedHalfCreaturesTheyControl &&
    !parsedCompoundOpponentRandomExile &&
    !parsedUpToCountOfThem &&
    !parsedUpToThatManyInstantOrSorcery &&
    !parsedAnyNumberArtifactCreatureTotalMv &&
    !parsedAnyNumberTargetNonlandTotalMv &&
    !parsedCreatureYouControl &&
    !parsedLesserMvThanDiedFromGy &&
    !parsedRandomCardFromTargetPlayerHand &&
    !parsedCompoundExileItAndEachPlayerReturnGyCreatures &&
    !parsedMassBattlefieldCreatureBounce &&
    !parsedAllColoredPermanentsToHand &&
    !parsedAllNoncreatureNonlandPermanentsToHand &&
    !parsedAnyNumberFromYourHand &&
    !parsedAnyNumberCardsFromYourHand &&
    !parsedAnyNumberFromYourHandFaceDown &&
    !parsedAllCardsDestroyedThisWayFromYourGraveyard &&
    !parsedCompoundArtifactCreatureLandGyHandsExile &&
    !parsedAllCardsFromAllHandsAndGraveyards &&
    !parsedCreatureFromHandSharingTypeWithEachTappedThisWay &&
    !parsedEachCreatureThatDealtDamageThisTurn &&
    !parsedCountTypedCards &&
    !parsedCreatureYouDontControlLowestToughness &&
    !parsedThatManyCreatureCardsFromYourGraveyard &&
    !parsedEachCreatureExcludingListedTypes &&
    !parsedAllCardsFromAllOpponentsHandsAndGraveyards &&
    !parsedCreatureHandTotalPowerToughnessLte &&
    !parsedTargetNonlandSameNameMassExile &&
    !parsedUpToOneNonlandAmongThemRestLibraryBottom &&
    !parsedAllSpellsAndAbilitiesFromStackIncludingThis &&
    !parsedAnyNumberDistinctManaValuesFromYourGraveyard &&
    !parsedTotalMvCreaturesFromGraveyards &&
    !parsedCraftExiledCard &&
    !parsedUpToReferenceCountTargetPermanents &&
    !parsedTopCardsFromTargetPlayerLibrary &&
    !parsedAllCommandersCommandZoneGy &&
    !parsedAllCommandersFromCommandZone &&
    !parsedCommandZonePermanent &&
    !parsedMyraExileInstantSorcery &&
    !parsedSharesTypeFromAmongThem &&
    !parsedSingleCardRevealedThisWay &&
    !parsedContextualThemSplit &&
    !parsedAnyNumberThosePermanentCards &&
    !parsedThoseCreatureCards &&
    !parsedAnyNumberMountainsYouControl &&
    !parsedAnyNumberBasicLandSubtypeYouControl &&
    !parsedThemAntecedent &&
    !parsedReturnContextualThemToBattlefield &&
    !parsedUpToCreaturesExcludingTypeLineTerm &&
    !parsedSingleRevealedRestToGy &&
    !parsedShuffleSourceAndTarget &&
    !parsedUpToXFromAmongExiled &&
    !parsedAnyNumberSaddledToHand &&
    !parsedUpToXOtherBfOrGy &&
    !parsedEachOpponentCreatureToughnessX &&
    !parsedEachCreaturePowerOfChosenQuality &&
    !parsedTopLibraryFaceDownPerOpponent &&
    !parsedAllNamedThisPermanent &&
    !parsedCreatureExiledWithVehicle &&
    !parsedAnyNumberCyclingPermanents &&
    !parsedAnyNumberCreaturesTotalPower &&
    !parsedUpToThatManyFromTheirGy &&
    !parsedUpToOneEachCardTypeFromBoundGy &&
    !parsedCreatureFromCardsMilledThisWay &&
    !parsedCreatureHandOrCommandLesserMv &&
    !parsedOneOfThemBfTappedOtherHand &&
    !parsedOneOfThemToGraveyard &&
    !parsedOneOfThemToBattlefield &&
    !parsedCountOfThemAtRandom &&
    !parsedAnotherFromGraveyard &&
    !parsedAnotherCardFromGraveyard &&
    !parsedOrTypedCardsFromGraveyard &&
    !parsedCardFromTargetPlayerHand &&
    !parsedOpponentOwnedFromExile &&
    !parsedSingleCardFromHand &&
    !parsedThemFromGraveyard &&
    !parsedTheCardsExiledWithIt &&
    !parsedAllCardsTheyExiledThisWay &&
    !parsedNonlandCardFromIt &&
    !parsedThisCardFromExile &&
    !parsedThatSpell &&
    !parsedThisSpellBuybackToHand &&
    !parsedUpToBattlefieldBounce &&
    !parsedCardFromAmongThoseCards &&
    !parsedAllExiledWithThisPermanent &&
    !parsedCreatureCardExiledWithSource &&
    !parsedCreatureCardExiledThisWay &&
    !parsedAllFromLibrary &&
    !parsedUpToTypedCardsFromAmongThem &&
    !parsedPutAllTypedAndFromAmongThem &&
    !parsedOneOnTopRestOnBottomLibrary &&
    !parsedOneOfThemToHand &&
    !parsedTypedCardFromYourGraveyard &&
    !parsedOneOfThemHandBounce &&
    !parsedUpToFromSingleGraveyard &&
    !parsedUpToFromGraveyards &&
    !parsedAllCardsExiledWithIt &&
    !parsedTheRestToGraveyard &&
    !parsedTheRestToLibrary &&
    !parsedRestOfExiledCards &&
    !parsedTypedCardFromAmongThem &&
    !parsedReturnThisCardAndUpToOneOther &&
    !parsedRevealedThisWayRest &&
    !parsedAllCardsMilledThisWay &&
    !parsedAllCardsDiscardedThisWay &&
    !parsedOpponentChoicePermanentToHand &&
    !parsedAllAdventureCardsFromMilledCards &&
    !parsedAllNonManaActivatedCreaturesFromMilledCards &&
    !parsedCardFromChosenPile &&
    !parsedAllCardsFromPileOfYourChoice &&
    !parsedAllCreaturesBlockingOrBlockedByTargetCreature &&
    !parsedThoseLands &&
    !parsedOpponentChoiceFromTargetPlayerGy &&
    !parsedCompoundBattlefieldAndGraveyardMassReturn &&
    !parsedShuffleSourceArtifactAndGraveyard &&
    !parsedAllExiledWithNamedSource &&
    !parsedAllExiledCardsWithCounter &&
    !parsedAnyNumberFromYourGraveyard &&
    !parsedCountExiledWithSource &&
    !parsedThatCardReference &&
    !parsedTypedCardFromHandOrGraveyard &&
    !parsedAdventureCardThatPlayerOwnsFromExile &&
    !parsedMvLessThanReferenceFromHand &&
    !parsedAmongThemRestToLibrary &&
    !parsedTypedCardsRevealedThisWay &&
    !parsedRevealedThisWayRestToLibrary &&
    !parsedTheChosenCards &&
    !parsedOneOfTheChosenCards &&
    !parsedLastChosenCard &&
    !parsedOtherChosenCards &&
    !parsedChosenCardsRestToLibrary &&
    !parsedEachPlayerGyNotPutThisWay &&
    !parsedShuffleTypedCardsOfThatType &&
    !parsedTopTypedCardFromTargetPlayerGy &&
    !parsedTypedCardFromTargetPlayerGy &&
    !parsedTypedCardFromAmongMilledCards &&
    !parsedAnyNumberAurasFromYourGy &&
    !parsedNamedCardReference &&
    !parsedSingleTargetFromYourExile &&
    !parsedSingleTargetFromLinkedExile &&
    !parsedTheExiledCard &&
    !parsedThisPermanentAndTheExiledCard &&
    !parsedTargetFaceUpExiledCard &&
    !parsedOneOfThemSplit &&
    !parsedOnePileSplit &&
    !parsedFromHand &&
    !parsedFromExile &&
    !parsedAllFromLinkedExile &&
    !parsedEachPlayersGy &&
    !parsedSingleCardFromEachPlayersGy &&
    !parsedThisCreatureAndTargetYouControl &&
    !parsedThisCreatureAndAnotherTargetCreature &&
    !parsedThisPermanentAndAnotherTargetCreature &&
    !parsedPutIntoGraveyardThisWay &&
    !parsedUpToCreatureCardsPutIntoGraveyardsThisWay &&
    !parsedThoseCardsNotPlayed &&
    !parsedTheNonlandCard &&
    !parsedTheNonlandCardRestToLibrary &&
    !parsedExiledThisWayNotCast &&
    !parsedReturnItAndSelf &&
    !parsedCompoundExileItAndReturnGy &&
    !parsedBothCards &&
    !parsedOneOfThoseDragons &&
    !parsedMorphCreatureFromHand &&
    !parsedCountTargetFromSingleGraveyard &&
    !parsedThisPermanentAndUpToFromSingleGy &&
    !parsedEachPlayersHand &&
    !parsedCountCardsFromEachPlayersHand &&
    !parsedEachPlayersExile &&
    !parsedEachOpponentsGy &&
    !parsedEachOpponentsHand &&
    !parsedEachOpponentsExile &&
    !parsedTargetPlayerHand &&
    !parsedAllTypedCardsTargetPlayerOwns &&
    !parsedTargetPlayerLibrary &&
    !parsedTargetPlayerExile &&
    !parsedTargetPlayerGy &&
    !parsedTargetPlayerHandAndGy &&
    !parsedTheCardFromYourGraveyard &&
    !parsedUpToXLandsHandGy &&
    !parsedTheRestToHand &&
    !parsedTheRestToBattlefield &&
    !parsedTheOtherToHand &&
    !parsedTheOtherToLibrary &&
    !parsedTheOtherToBattlefield &&
    !parsedThatCardToBattlefield &&
    !parsedTopTypedCardFromYourGy &&
    !parsedEachCreatureMvXFromGy &&
    !parsedAurasAttachedToTargetPermanentYouOwn &&
    !parsedThisCreatureAndCombatantsToLibraryTop &&
    !parsedEachAttackingCreature &&
    !parsedAllCreatureTokens &&
    !parsedTargetCreatureOwnerLibraryChoice &&
    !parsedThisCardAndNamedFromGy &&
    !parsedThisCardAndTargetFromGy &&
    !parsedExileGySplitTwoPiles &&
    !parsedAnyNumberCardsTotalMvXFromGy &&
    contextualBoundCardIds.length === 0 &&
    !contextualBoundCardZone &&
    !sourceCardZone &&
    !topCardLibraryOwnerId &&
    !bottomCardLibraryOwnerId
  ) {
    const returned = tryReturnThoseBattlefieldObjectsToOwnersHands(args);
    if (returned) return returned;
    if (
      isContextualBoundCardsReference(step.what as any)
      && !(step as { from?: unknown }).from
      && Array.isArray(args.runtime?.lastMovedCards)
      && args.runtime.lastMovedCards.length === 0
    ) {
      return {
        applied: true,
        state: args.nextState,
        log: args.log,
      };
    }
    const eachReturnMatch = String(step.raw || '').replace(/[\u2019']/g, "'").trim().toLowerCase().match(/^each player returns up to (\d+|one|two|three|four|five) cards? from (?:their|his or her) graveyard to (?:their|his or her) hand\.?$/);
  if (eachReturnMatch) {
    const wordMap: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5 };
    const maxCount = wordMap[eachReturnMatch[1]] ?? (Number.parseInt(eachReturnMatch[1], 10) || 1);
    const stateAny: any = args.state;
    const nextPlayers = ((stateAny.players || []) as any[]).map((p: any) => ({ ...p }));
    const nextZones: any = stateAny.zones ? { ...stateAny.zones } : undefined;
    const log: string[] = [];
    for (let i = 0; i < nextPlayers.length; i++) {
      const p = nextPlayers[i];
      const pid = String(p?.id || '').trim();
      const gy = Array.isArray(p?.graveyard) ? [...p.graveyard] : (Array.isArray(nextZones?.[pid]?.graveyard) ? [...nextZones[pid].graveyard] : []);
      const hand = Array.isArray(p?.hand) ? [...p.hand] : (Array.isArray(nextZones?.[pid]?.hand) ? [...nextZones[pid].hand] : []);
      const take = gy.splice(0, Math.min(maxCount, gy.length));
      if (take.length > 0) {
        hand.push(...take);
        p.graveyard = gy;
        p.hand = hand;
        if (nextZones && nextZones[pid]) nextZones[pid] = { ...nextZones[pid], graveyard: gy, hand };
        log.push(pid + ' returned ' + take.length + ' card(s) from graveyard to hand');
      }
    }
    return { applied: true, state: { ...stateAny, players: nextPlayers, ...(nextZones ? { zones: nextZones } : {}) }, log };
  }

  const specialSelectorResult = tryApplyMoveZoneSpecialSelector(args);
  if (specialSelectorResult) return specialSelectorResult;
  const exileFlashbackOrCommanderResult = tryApplyMoveZoneExileFlashbackAndCommanderTargets(args);
  if (exileFlashbackOrCommanderResult) return exileFlashbackOrCommanderResult;

  return {
      applied: false,
      message: `Skipped move zone (unsupported selector): ${step.raw}`,
      reason: 'unsupported_selector',
    };
  }


  return undefined;
}
