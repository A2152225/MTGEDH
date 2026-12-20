import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const SERVER_DIR = path.resolve(TEST_DIR, '..');
const SERVER_SRC_DIR = path.join(SERVER_DIR, 'src');
const APPLY_EVENT_PATH = path.join(SERVER_DIR, 'src', 'state', 'modules', 'applyEvent.ts');
const APPLY_EVENT_HANDLER_DIR = path.join(SERVER_DIR, 'src', 'state', 'modules', 'apply-event-handlers');

const INTERACTION_EVENT_SOURCE_PATHS = [
  path.join(SERVER_DIR, 'src', 'socket', 'game-actions.ts'),
  path.join(SERVER_DIR, 'src', 'socket', 'creature-type.ts'),
  path.join(SERVER_DIR, 'src', 'socket', 'interaction.ts'),
  path.join(SERVER_DIR, 'src', 'socket', 'mana-handlers.ts'),
  path.join(SERVER_DIR, 'src', 'socket', 'opponent-may-pay.ts'),
  path.join(SERVER_DIR, 'src', 'socket', 'optional-payment-prompts.ts'),
  path.join(SERVER_DIR, 'src', 'socket', 'player-selection.ts'),
  path.join(SERVER_DIR, 'src', 'socket', 'resolution.ts'),
  path.join(SERVER_DIR, 'src', 'state', 'resolution', 'handlers'),
];

const REPLAY_GUARDED_EVENT_TYPES = new Set([
  'importVariantDecks',
  'planarDieRoll',
  'equipDiscardCostPaid',
  'equipSacrificeCostPaid',
  'activateBattlefieldAbility',
  'assignSector',
  'sameSectorBlocks',
  'activateCycling',
  'activateDoublingCube',
  'activateFetchland',
  'activateGraveyardAbility',
  'activateManaAbility',
  'activatePlaneswalkerAbility',
  'activateSacrificeDrawAbility',
  'activateTutorAbility',
  'activateUpgradeAbility',
  'addManaToPool',
  'attachEquipmentToPermanentChoiceResolve',
  'bounceLandChoice',
  'bottomOrderResolve',
  'cardNameChoice',
  'castFromExilePromptResolve',
  'castFromGraveyardPromptResolve',
  'castRevealedFromLibraryResolve',
  'cascadeResolve',
  'castSpellContinuation',
  'playerInitiatedStepCancel',
  'changePermanentControl',
  'chooseDiscardPlanChoiceResolve',
  'chooseLookedAtCardsDestinationResolve',
  'chooseManaColorsChoiceResolve',
  'choosePlayerForLookedAtCardsChoiceResolve',
  'choosePlayerForTwoPileSplitChoiceResolve',
  'choosePileFromSplitResolve',
  'chooseThenSacrificeRestBatchResolve',
  'chooseThenSacrificeRestChoiceResolve',
  'clashResolve',
  'cleanupDiscard',
  'colorChoice',
  'confirmForbiddenOrchardTarget',
  'concededPlayerCleanup',
  'confirmGraveyardTargets',
  'counterPlacementResolve',
  'counterStackObject',
  'counter_moved',
  'counterTargetChosen',
  'copyRetargetChoiceResolve',
  'copyTriggeredAbilityResolve',
  'copyTriggeredSpellResolve',
  'crewVehicle',
  'creatureTypeSelected',
  'delayedDrawUpToResolve',
  'discardEffect',
  'divineReckoningBatchResolve',
  'divineReckoningChoiceResolve',
  'dieRollNudgeResolve',
  'dredgeDrawReplacementResolve',
  'zursWeirdingDrawReplacementResolve',
  'skipDrawReplacementResolve',
  'opponentLibraryDrawReplacementResolve',
  'dungeonRoomFreeCastChoiceResolve',
  'dungeonRoomPenaltyChoiceResolve',
  'dungeonRoomThroneResolve',
  'dungeonTargetCreatureResolve',
  'dungeonTargetPlayerResolve',
  'equipPermanent',
  'enlist',
  'exertChoice',
  'roomDoorChoice',
  'unlockRoomDoorPaid',
  'executeEffect',
  'effectProgramZoneMove',
  'setDamagePreventionEffects',
  'setStackEntryCounters',
  'exploreResolve',
  'fatesealResolve',
  'fight',
  'forceOfWillExileChoiceResolve',
  'grantPlayableFromExileChoiceResolve',
  'hideawayChoice',
  'joinForcesComplete',
  'joinForcesContribution',
  'keepHand',
  'keywordPromptResolve',
  'kynaiosChoiceComplete',
  'kynaiosChoiceResponse',
  'librarySearchResolve',
  'lifeRedistributionResolve',
  'libraryChaosExchangeResolved',
  'limDulsVaultContinue',
  'limDulsVaultResolve',
  'commanderZoneChoice',
  'miraclePromptResolve',
  'mirrormindCrownTokenReplacementChoiceResolve',
  'danceWithCalamityContinue',
  'danceWithCalamityBeginCasting',
  'danceWithCalamitySetCastOrder',
  'danceWithCalamityAdvanceCast',
  'danceWithCalamityResolve',
  'landWouldEnterSacrificeChoice',
  'moxDiamondChoice',
  'mutateCastModeChoiceResolve',
  'mayAbilityResolve',
  'morphTurnFaceUp',
  'moveChosenHandCardToLibraryChoiceResolve',
  'moveChosenHandCardToExileChoiceResolve',
  'myriadChoice',
  'mulliganPutToBottom',
  'opponentMayPayResolve',
  'optionChoice',
  'optionalPaymentPromptResolve',
  'optionalTriggeredAbilityChoice',
  'payManaToLookAndChooseCardChoiceResolve',
  'permanentBecomeCopyResolve',
  'playerChoice',
  'playerSelection',
  'playOpeningHandCards',
  'ponderEffectResolve',
  'prisonersDilemmaBatchResolve',
  'prisonersDilemmaChoiceResolve',
  'putCardFromHandOntoBattlefield',
  'proliferateResolve',
  'removeManaFromPool',
  'removeManaPoolDoesNotEmpty',
  'randomPileSacrificeResolved',
  'repeatedZoneDraftPick',
  'reflexiveConvertResolve',
  'reflexiveDiscardResolve',
  'reflexiveGraveyardExileResolve',
  'reflexiveFixedPaymentResolve',
  'reflexiveManaPaymentResolve',
  'retargetAbilityCopyResolve',
  'retargetSpellCopyResolve',
  'resolvedSpellCopyChoiceResolve',
  'resolvedSpellCopyResolve',
  'resolveTopOfStackPrompt',
  'rulesChoiceResolved',
  'revealLandChoice',
  'sacrificeAnotherPermanentForBenefitChoiceResolve',
  'sacrificeAnotherPermanentForBenefitResolve',
  'sacrificeUnlessPayChoice',
  'unlessActionCostResolve',
  'oracleIrObjectChoiceResolve',
  'sacrificeSelectionResolve',
  'sacrificeWhenYouDoResolve',
  'scheduleExtraCombat',
  'scryResolve',
  'secretEachPlayerNumberBatchResolve',
  'secretEachPlayerNumberChoiceResolve',
  'setManaPoolDoesNotEmpty',
  'setLife',
  'shockLandChoice',
  'skipOpeningHandActions',
  'skipToPhase',
  'setPermanentSelectedMode',
  'spellBottomRevealUntilNonlandResolve',
  'surveilResolve',
  'tapPermanent',
  'permanent_tapped',
  'temptingOfferComplete',
  'temptingOfferResponse',
  'targetSelectionWardPrompt',
  'targetSelectionTapUntapPrompt',
  'triggerOrderResponse',
  'untapCapChoiceResolve',
  'untapPermanent',
  'upkeepPaidUntapResolve',
  'upkeepSacrificeResolve',
  'wardPaymentResolve',
  'ventureChooseDungeonResolve',
  'ventureChooseRoomResolve',
  'voteSubmit',
  'exchangeTextBoxes',
  'assignTriggeredAbilityTargets',
  'archmageAscensionSearchInsteadResolve',
  'jinnieFayTokenChoiceResolve',
  'libraryOfLengDiscardChoiceResolve',
  'outOfTheTombsDrawResolve',
  'payLifeReplacementOrderResolve',
  'pursuitDrawReplacementResolve',
  'replacementOrderChoiceResolve',
  'specialCombatDamageAssignmentResolve',
  'tomorrowLookPutDrawResolve',
  'transformAttachToPlayerResolve',
  'transformChooseOpponentResolve',
  'grantSkipNextCombat',
  'grantSkipNextTurn',
  'grantSkipNextUntap',
  'grantExtraTurn',
  'oracleIrActionLikeBatchChoiceResolve',
  'setPlayerHasLost',
  'setDayNight',
  'createEmblem',
]);

const REPLAY_GUARD_EXEMPTIONS: Record<string, string> = {
  Conceded: 'false-positive capture from payload strings like lossReason: Conceded, not an event type',
  allPlayersPassed: 'nextStep reason marker captured by the appendEvent meta regex, not a standalone persisted event type',
  adjustLife: 'non-interactive gameplay primitive; covered by direct life bookkeeping tests rather than prompt-resolution replay guard',
  battlefieldPermanentPatch: 'Oracle IR replay mutation primitive; covered by battlefield-permanent-patch.replay.test.ts',
  manaSourcePaymentTap: 'non-interactive payment bookkeeping (lands tapped to pay); covered by mana-source-payment.replay.integration.test.ts',
  goadPermanent: 'Oracle IR replay mutation primitive; covered by goad-trigger-target.replay.test.ts and vengeful-ancestor-goad.replay.integration.test.ts',
  castSpell: 'core gameplay event, not a queued interaction outcome',
  concede: 'lifecycle event, not a replay-specific interaction contract',
  drawCards: 'core gameplay primitive, not a queued interaction outcome',
  foretellCard: 'gameplay action, not a queued interaction outcome',
  suspendCard: 'gameplay action, not a queued interaction outcome',
  mill: 'core gameplay primitive, not a queued interaction outcome',
  mulligan: 'opening-hand progression primitive; the replay guard focuses on completion events instead',
  mayAutoPreferenceSet: 'player UI preference for optional may-ability automation; not a queued interaction outcome',
  nextStep: 'turn progression primitive, not a queued interaction outcome',
  nextTurn: 'turn progression primitive, not a queued interaction outcome',
  permanent_untapped: 'generic state event, not a player-choice resolution contract',
  phaseOutPermanents: 'gameplay state primitive, not a queued interaction outcome',
  playLand: 'core gameplay action, not a queued interaction outcome',
  pushTriggeredAbility: 'stack-construction primitive covered by targeted applyEvent tests, not this replay guard',
  restart: 'game lifecycle event, not a queued interaction outcome',
  sacrificePermanent: 'generic gameplay primitive, not a queued interaction outcome',
  setHouseRules: 'configuration event, not a queued interaction outcome',
  setTriggerShortcut: 'preference/configuration event, not a queued interaction outcome',
  scheduleDelayedGraveyardReturn: 'covered by targeted applyEvent tests in delayed-graveyard-return.applyEvent.test.ts rather than replay-named guard files',
  skipToPhaseCleanup: 'nextStep reason marker captured by the appendEvent meta regex, not a standalone persisted event type',
  unkeepHand: 'opening-hand progression primitive; the replay guard focuses on completion events instead',
  basicLandTypeChoice: 'applyEvent already clears BASIC_LAND_TYPE_CHOICE; covered by color/type choice replay siblings rather than a dedicated replay-named file',
  reflexiveExileToOwnersGraveyardResolve: 'follow-up stack object is persisted as pushTriggeredAbility; this event is the prompt-response companion without a standalone replay contract yet',
  planeswalk: 'Planechase zone mutation; covered by planechase-archenemy.unit.test.ts applyEvent restore (deck UI later)',
  setSchemeInMotion: 'Archenemy zone mutation; covered by planechase-archenemy.unit.test.ts applyEvent restore (deck UI later)',
  abandonScheme: 'Archenemy zone mutation; covered by planechase-archenemy.unit.test.ts applyEvent restore (deck UI later)',
};

const PROMPT_RESPONSE_CLEANUP_EVENT_TYPES = [
  'attachEquipmentToPermanentChoiceResolve',
  'bounceLandChoice',
  'bottomOrderResolve',
  'cardNameChoice',
  'castFromExilePromptResolve',
  'castFromGraveyardPromptResolve',
  'castRevealedFromLibraryResolve',
  'cascadeResolve',
  'chooseDiscardPlanChoiceResolve',
  'chooseLookedAtCardsDestinationResolve',
  'chooseManaColorsChoiceResolve',
  'choosePileFromSplitResolve',
  'choosePlayerForLookedAtCardsChoiceResolve',
  'choosePlayerForTwoPileSplitChoiceResolve',
  'chooseThenSacrificeRestBatchResolve',
  'chooseThenSacrificeRestChoiceResolve',
  'oracleIrActionLikeBatchChoiceResolve',
  'clashResolve',
  'colorChoice',
  'commanderZoneChoice',
  'counterPlacementResolve',
  'copyRetargetChoiceResolve',
  'crewVehicle',
  'delayedDrawUpToResolve',
  'dieRollNudgeResolve',
  'dredgeDrawReplacementResolve',
  'zursWeirdingDrawReplacementResolve',
  'skipDrawReplacementResolve',
  'opponentLibraryDrawReplacementResolve',
  'divineReckoningBatchResolve',
  'divineReckoningChoiceResolve',
  'dungeonRoomFreeCastChoiceResolve',
  'dungeonRoomPenaltyChoiceResolve',
  'dungeonRoomThroneResolve',
  'dungeonTargetCreatureResolve',
  'dungeonTargetPlayerResolve',
  'enlist',
  'exploreResolve',
  'exertChoice',
  'roomDoorChoice',
  'fatesealResolve',
  'forceOfWillExileChoiceResolve',
  'grantPlayableFromExileChoiceResolve',
  'hideawayChoice',
  'keywordPromptResolve',
  'kynaiosChoiceResponse',
  'librarySearchResolve',
  'lifeRedistributionResolve',
  'libraryChaosExchangeResolved',
  'limDulsVaultResolve',
  'mayAbilityResolve',
  'miraclePromptResolve',
  'mirrormindCrownTokenReplacementChoiceResolve',
  'morphTurnFaceUp',
  'moveChosenHandCardToLibraryChoiceResolve',
  'moveChosenHandCardToExileChoiceResolve',
  'landWouldEnterSacrificeChoice',
  'moxDiamondChoice',
  'mutateCastModeChoiceResolve',
  'myriadChoice',
  'opponentMayPayResolve',
  'optionChoice',
  'optionalPaymentPromptResolve',
  'optionalTriggeredAbilityChoice',
  'payManaToLookAndChooseCardChoiceResolve',
  'permanentBecomeCopyResolve',
  'playerChoice',
  'ponderEffectResolve',
  'proliferateResolve',
  'prisonersDilemmaBatchResolve',
  'prisonersDilemmaChoiceResolve',
  'randomPileSacrificeResolved',
  'repeatedZoneDraftPick',
  'reflexiveConvertResolve',
  'reflexiveDiscardResolve',
  'reflexiveFixedPaymentResolve',
  'reflexiveGraveyardExileResolve',
  'reflexiveManaPaymentResolve',
  'revealLandChoice',
  'retargetAbilityCopyResolve',
  'retargetSpellCopyResolve',
  'resolvedSpellCopyChoiceResolve',
  'rulesChoiceResolved',
  'sacrificeAnotherPermanentForBenefitChoiceResolve',
  'sacrificeAnotherPermanentForBenefitResolve',
  'oracleIrObjectChoiceResolve',
  'sacrificeSelectionResolve',
  'sacrificeUnlessPayChoice',
  'unlessActionCostResolve',
  'sacrificeWhenYouDoResolve',
  'shockLandChoice',
  'scryResolve',
  'secretEachPlayerNumberBatchResolve',
  'secretEachPlayerNumberChoiceResolve',
  'spellBottomRevealUntilNonlandResolve',
  'suspendCard',
  'surveilResolve',
  'temptingOfferResponse',
  'triggerOrderResponse',
  'untapCapChoiceResolve',
  'upkeepPaidUntapResolve',
  'upkeepSacrificeResolve',
  'ventureChooseDungeonResolve',
  'ventureChooseRoomResolve',
  'voteSubmit',
  'wardPaymentResolve',
  'archmageAscensionSearchInsteadResolve',
  'jinnieFayTokenChoiceResolve',
  'libraryOfLengDiscardChoiceResolve',
  'outOfTheTombsDrawResolve',
  'payLifeReplacementOrderResolve',
  'pursuitDrawReplacementResolve',
  'replacementOrderChoiceResolve',
  'specialCombatDamageAssignmentResolve',
  'tomorrowLookPutDrawResolve',
  'transformAttachToPlayerResolve',
  'transformChooseOpponentResolve',
];

const PROMPT_LIKE_REPLAY_EVENT_EXEMPTIONS: Record<string, string> = {
  copyTriggeredAbilityResolve: 'copy resolution creates a stack object; prompt cleanup belongs to copyRetargetChoiceResolve/retargetAbilityCopyResolve when a prompt is involved',
  copyTriggeredSpellResolve: 'copy resolution creates a stack object; prompt cleanup belongs to copyRetargetChoiceResolve/retargetSpellCopyResolve when a prompt is involved',
  danceWithCalamityResolve: 'spell resolution event that starts the push-your-luck flow, not a prompt response',
  resolvedSpellCopyResolve: 'copy creation event after resolvedSpellCopyChoiceResolve, not the prompt response itself',
  resolveTopOfStackPrompt: 'prompt-producer event that restores a queued step during replay',
  targetSelectionTapUntapPrompt: 'prompt-producer event that restores a queued target-selection step during replay',
  targetSelectionWardPrompt: 'prompt-producer event that restores a queued ward-payment step during replay',
};

function walkFiles(dirPath: string): string[] {
  const files: string[] = [];
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const fullPath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      files.push(...walkFiles(fullPath));
      continue;
    }
    files.push(fullPath);
  }
  return files;
}

function readFile(filePath: string): string {
  return fs.readFileSync(filePath, 'utf8');
}

function sourceFilesForPath(sourcePath: string): string[] {
  return fs.statSync(sourcePath).isDirectory()
    ? walkFiles(sourcePath).filter(filePath => filePath.endsWith('.ts'))
    : [sourcePath];
}

function collectAppendEventTypes(filePath: string): string[] {
  const sourceText = readFile(filePath);
  const sourceFile = ts.createSourceFile(filePath, sourceText, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const eventTypes = new Set<string>();

  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && node.expression.getText(sourceFile) === 'appendEvent') {
      const eventTypeArgument = node.arguments[2];
      if (eventTypeArgument && ts.isStringLiteralLike(eventTypeArgument)) {
        eventTypes.add(eventTypeArgument.text);
      }
    }

    ts.forEachChild(node, visit);
  };

  visit(sourceFile);
  return [...eventTypes];
}

function isPromptResponseEventType(eventType: string): boolean {
  return /(?:Choice|Resolve|Response|Prompt)$/.test(eventType);
}

function collectPersistedInteractionEventTypes(): string[] {
  const eventTypes = new Set<string>();

  for (const sourcePath of INTERACTION_EVENT_SOURCE_PATHS) {
    for (const filePath of sourceFilesForPath(sourcePath)) {
      for (const eventType of collectAppendEventTypes(filePath)) {
        eventTypes.add(eventType);
      }
    }
  }

  for (const filePath of sourceFilesForPath(SERVER_SRC_DIR)) {
    for (const eventType of collectAppendEventTypes(filePath)) {
      if (isPromptResponseEventType(eventType)) {
        eventTypes.add(eventType);
      }
    }
  }

  return [...eventTypes].sort();
}

function collectReplayTestFiles(): string[] {
  return walkFiles(TEST_DIR)
    .filter(filePath => filePath.endsWith('.ts'))
    .filter(filePath => path.basename(filePath).includes('replay'));
}

function findReplayCoverageFiles(eventType: string, replayTestFiles: string[]): string[] {
  const pattern = new RegExp(`(["'])${eventType}\\1|type:\\s*(["'])${eventType}\\2`);
  return replayTestFiles.filter(filePath => pattern.test(readFile(filePath)));
}

let applyEventCaseBodyCache: Map<string, string> | null = null;

function collectApplyEventSourcePaths(): string[] {
  const paths = [APPLY_EVENT_PATH];
  if (fs.existsSync(APPLY_EVENT_HANDLER_DIR)) {
    for (const name of fs.readdirSync(APPLY_EVENT_HANDLER_DIR)) {
      if (name.endsWith('.ts')) paths.push(path.join(APPLY_EVENT_HANDLER_DIR, name));
    }
  }
  return paths;
}

function collectApplyEventCaseBodies(): Map<string, string> {
  if (applyEventCaseBodyCache) return applyEventCaseBodyCache;

  const caseBodies = new Map<string, string>();
  for (const filePath of collectApplyEventSourcePaths()) {
    const sourceText = readFile(filePath);
    const sourceFile = ts.createSourceFile(filePath, sourceText, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    const clauses: ts.CaseOrDefaultClause[] = [];

    const visit = (node: ts.Node) => {
      if (ts.isSwitchStatement(node) && node.expression.getText(sourceFile) === 'e.type') {
        clauses.push(...node.caseBlock.clauses);
      }
      ts.forEachChild(node, visit);
    };

    visit(sourceFile);

    for (let index = 0; index < clauses.length; index++) {
      const eventType = caseClauseEventType(clauses[index]);
      if (!eventType || caseBodies.has(eventType)) continue;

      for (let bodyIndex = index; bodyIndex < clauses.length; bodyIndex++) {
        const clause = clauses[bodyIndex];
        if (clause.statements.length > 0) {
          caseBodies.set(eventType, clause.statements.map(statement => statement.getText(sourceFile)).join('\n'));
          break;
        }
      }
    }
  }

  applyEventCaseBodyCache = caseBodies;
  return caseBodies;
}

function caseClauseEventType(clause: ts.CaseOrDefaultClause): string | null {
  if (!ts.isCaseClause(clause)) return null;
  const expression = clause.expression;
  if (!ts.isStringLiteral(expression)) return null;
  return expression.text;
}

function findApplyEventCaseBody(eventType: string): string {
  return collectApplyEventCaseBodies().get(eventType) || '';
}

function caseBodyHasPromptCleanup(bodyText: string): boolean {
  return /\b(clearReplayQueuedStepById|clearReplayQueuedSteps)\b|ResolutionQueueManager\.(completeStep|cancelStep|getQueue)\b/.test(bodyText);
}

describe('interactive replay coverage guard', () => {
  it('forces every persisted interaction event to be classified as guarded or exempt', () => {
    const discoveredEventTypes = collectPersistedInteractionEventTypes();
    const classifiedEventTypes = new Set([
      ...REPLAY_GUARDED_EVENT_TYPES,
      ...Object.keys(REPLAY_GUARD_EXEMPTIONS),
    ]);

    const unclassifiedEventTypes = discoveredEventTypes.filter(eventType => !classifiedEventTypes.has(eventType));

    expect(unclassifiedEventTypes, `Unclassified persisted interaction events: ${unclassifiedEventTypes.join(', ')}`).toEqual([]);
  });

  it('requires replay-named test coverage for every guarded interaction event', () => {
    const replayTestFiles = collectReplayTestFiles();
    const missingCoverage = [...REPLAY_GUARDED_EVENT_TYPES]
      .sort()
      .map(eventType => ({ eventType, files: findReplayCoverageFiles(eventType, replayTestFiles) }))
      .filter(entry => entry.files.length === 0)
      .map(entry => entry.eventType);

    expect(missingCoverage, `Guarded interaction events missing replay coverage: ${missingCoverage.join(', ')}`).toEqual([]);
  });

  it('keeps prompt-response replay handlers tied to queue cleanup', () => {
    const missingCleanup = PROMPT_RESPONSE_CLEANUP_EVENT_TYPES
      .map(eventType => ({ eventType, caseBody: findApplyEventCaseBody(eventType) }))
      .filter(entry => entry.caseBody.length === 0 || !caseBodyHasPromptCleanup(entry.caseBody))
      .map(entry => entry.eventType);

    expect(missingCleanup, `Prompt-response replay events missing queue cleanup in applyEvent: ${missingCleanup.join(', ')}`).toEqual([]);
  });

  it('classifies guarded prompt-like replay events by cleanup contract', () => {
    const classifiedPromptLikeEvents = new Set([
      ...PROMPT_RESPONSE_CLEANUP_EVENT_TYPES,
      ...Object.keys(PROMPT_LIKE_REPLAY_EVENT_EXEMPTIONS),
    ]);
    const unclassifiedPromptLikeEvents = [...REPLAY_GUARDED_EVENT_TYPES]
      .filter(isPromptResponseEventType)
      .filter(eventType => !classifiedPromptLikeEvents.has(eventType))
      .sort();

    expect(unclassifiedPromptLikeEvents, `Guarded prompt-like replay events need cleanup metadata or an exemption: ${unclassifiedPromptLikeEvents.join(', ')}`).toEqual([]);
  });
});