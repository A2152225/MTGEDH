import { applyRound33AbilityPasses } from './oracleIRParserRound33Passes';
import { lowerStandaloneNextStepDelayedAbilities, mergeDelayedTriggerAndContinuation } from './oracleIRParserDelayedTriggerAndContinuation';
import { foldTokenEntersWithCountersRiders } from './oracleIRParserTokenEntersWithCounters';
import { foldCopySpellRiders } from './oracleIRParserCopySpellRiders';
import { sentenceIndexOf, sentencesOf, stripWhereXDuration } from './oracleIRParserPostprocessSentenceWhereX';
import { mergeRevealedHandChooseDiscardAbilities } from './oracleIRParserPostprocessRevealedHandChooseDiscard';
import { rewriteHandExileChoiceAbilities } from './oracleIRParserPostprocessHandExileChoice';
import { mergeBecomeAuraAttachAbilities } from './oracleIRParserPostprocessBecomeAuraAttach';
// Extracted from rules-engine/src/oracleIRParserParseOracleTextToIR.ts (chat B 40KB split campaign).
//
// Late passes of the parseOracleTextToIR pipeline (reminder prunes, recoveries, surface repairs).
//
// Public entry points:
//   applyParseOracleTextToIRLatePasses

import type { OracleIRAbility, OracleIRResult } from './oracleIR';
import type { OracleTextParseResult, ParsedAbility } from './oracleTextParser';
import { AbilityType, isSpellInstructionLine, parseOracleText } from './oracleTextParser';
import { parseAbilityToIRAbility as parseAbilityToIRAbilityFromModule } from './oracleIRParserAbilityToIR';
import { repairCurrentBatchSurfaceSteps } from './oracleIRParserPostprocessCurrentBatchSurfaces';
import { repairIntraAbilityInsteadConditionalSteps } from './oracleIRParserPostprocessInsteadReplacementSteps';
import { extractQuotedAbilityRiderSteps } from './oracleIRParserPostprocessQuotedAbilityRiders';
import { pruneMalformedExploreReminderMoveZoneSteps, pruneRedundantExploreReminderAbilities, pruneRedundantInfectKeywordUnknownAbilities, pruneRedundantLandwalkKeywordUnknownAbilities, pruneRedundantScryReminderUnknownAbilities } from './oracleIRParserPostprocessClashScryExploreReminderPrunes';
import { lowerRecruitKeywordAbilities, pruneRedundantAmassSubtypeReminderUnknownAbilities } from './oracleIRParserPostprocessAmassDiscoverConniveRecruitKeywords';
import { lowerEmpowerJaceKeywordAbilities, pruneRedundantEmpowerJaceReminderUnknownAbilities } from './oracleIRParserPostprocessEmpowerJaceKeyword';
import { pruneCascadeReminderAbilities, pruneCipherReminderAbilities, pruneConvokeReminderAbilities, pruneRedundantCascadeReminderUnknownAbilities, pruneReinforceReminderAddCounterSteps } from './oracleIRParserPostprocessKeywordReminderPrunes';
import { pruneLateKeywordReminderOnlyAbilities } from './oracleIRParserPostprocessCrewChampionLateKeywordPrunes';
import { pruneRedundantEldraziTokenManaReminderUnknownAbilities, pruneRedundantEnchantAttachmentReminderUnknownAbilities } from './oracleIRParserPostprocessFutureSpellAndTokenReminderPrunes';
import { applyGlobalImpulseUpgrades, expandRepeatThisProcessOnceAbilities, mergeLookSelectTopFollowupAbilities } from './oracleIRParserPostprocessSearchLibraryLookSelectImpulse';
import { expandCopySpellUnknownAbilities, mergeChangeTargetRestrictionFollowupAbilities } from './oracleIRParserPostprocessCopySpellUnknownSteps';
import { expandMoveZoneCopiedSpellAbilities, mergeDanglingCopySpellAbilities } from './oracleIRParserPostprocessMoveZoneCopyAndLandAnimationExpansions';
import { expandOtherwiseConditionalUnknownAbilities, expandSimpleConditionalUnknownAbilities } from './oracleIRParserPostprocessDeterministicBodyAndConditionalExpansions';
import { mergeConditionalLookChooseFromTopAbilities, mergeLookChooseFromTopAbilities, mergeTopLibraryBottomRandomTailAbilities } from './oracleIRParserPostprocessLookChooseFromTop';
import { expandChaosZoneTemplateAbilities } from './oracleIRParserChaosZoneTemplates';
import { mergeRevealTopShareTypeMayCastAbilities } from './oracleIRParserRevealTopShareTypeMayCast';
import { mergeExileUntilFollowupAbilities } from './oracleIRParserAbilityMerges';
import { bindThisWayAntecedentOnAbilities } from './oracleIRThisWayBinding';
import { wrapTriggeredInterveningIfAbility } from './oracleIRParserAbilityMerges';
import { pruneBatch382MisparseExecutableSteps, upgradeSpryAndMightyCompoundSteps } from './oracleIRParserPostprocessMoveZoneFollowupUpgrades';
import { pruneIgnorableEffectReminderUnknownSteps } from './oracleIRParserPostprocessGapClosureStepRepairs';
import { recoverDroppedActivationCostReductionStaticAbilities } from './oracleIRParserPostprocessActivationCostReductionStatics';
import { expandFreeGraveyardCastPermissionAbilities, expandGraveyardOrExilePermissionAbilities, expandGraveyardPermissionUnknownAbilities } from './oracleIRParserPostprocessGraveyardCastPermission';
import { parseEffectClauseToStep } from './oracleIRParserEffectClauseToStep';
import { parseBareTriggerEffectFragmentSteps } from './oracleIRParserPostprocessBareTriggerFragmentSteps';
import { lowerCurrentResidualUnknownAbilities } from './oracleIRParserPostprocessResidualUnknownLowering';
import { expandKeywordActionUnknownAbilities } from './oracleIRParserPostprocessKeywordActionUnknownSteps';
import { expandChooseLeftOrRightLoyaltyAbilities } from './oracleIRParserLoyaltyDirectionChoice';
import { rewritePhase4ChoiceFamilyAbilities } from './oracleIRParserPhase4ChoiceFamilyLatePass';
import { rewriteEachPlayerChooseThenSacrificeRestSteps } from './oracleIRParserEachPlayerChooseSacrificeRest';
import { rewriteLinkedContinuousGoadSteps } from './oracleIRParserPostprocessLinkedContinuousGoad';
import { rewriteOpponentMayCastFromHandCopyOrDrawSteps } from './oracleIRParserOpponentMayCastFromHand';
import { rewriteTargetedPlayerActionResidualAbilities } from './oracleIRParserTargetedPlayerActionLatePass';
import { rewriteActionLikeResidualAbilities } from './oracleIRParserActionLikeResidualLatePass';
import { rewriteRemainingActionLikeResidualAbilities } from './oracleIRParserRemainingActionLikeResidualLatePass';
import { rewriteLiveGameActionLikeResidualAbilities } from './oracleIRParserLiveGameActionLikeResidualLatePass';
import { rewriteStaticActionLikeResidualAbilities } from './oracleIRParserStaticActionLikeResidualLatePass';
import { rewriteEachPlayerZoneResidualAbilities } from './oracleIRParserEachPlayerZoneResidualLatePass';
import { rewriteLiveFollowupResidualAbilities } from './oracleIRParserLiveFollowupResidualLatePass';
import { rewriteCurseAndDayNightResidualAbilities } from './oracleIRParserCurseAndDayNightResidualLatePass';
import { rewriteRemainingLiveResidualAbilities } from './oracleIRParserRemainingLiveResidualLatePass';
import { rewriteNextLiveResidualAbilities } from './oracleIRParserNextLiveResidualLatePass';
import { rewriteFollowLiveResidualAbilities } from './oracleIRParserFollowLiveResidualLatePass';
import { rewriteAfterFollowResidualAbilities } from './oracleIRParserAfterFollowResidualLatePass';
import { rewriteLaterFollowResidualAbilities } from './oracleIRParserLaterFollowResidualLatePass';
import { rewriteNextFollowResidualAbilities } from './oracleIRParserNextFollowResidualLatePass';
import { rewriteFollowNextResidualAbilities } from './oracleIRParserFollowNextResidualLatePass';
import { rewriteAfterFollowNextResidualAbilities } from './oracleIRParserAfterFollowNextResidualLatePass';
import { rewriteLaterFollowNextResidualAbilities } from './oracleIRParserLaterFollowNextResidualLatePass';
import { rewriteAfterLaterNextResidualAbilities } from './oracleIRParserAfterLaterNextResidualLatePass';
import { rewriteAfterLaterNextStaticResidualAbilities } from './oracleIRParserAfterLaterNextStaticResidualLatePass';
import { rewriteNextAfterLaterResidualAbilities } from './oracleIRParserNextAfterLaterResidualLatePass';
import { rewriteRemainingStaticActionResidualAbilities } from './oracleIRParserRemainingStaticActionResidualLatePass';
import { rewriteRemainingStaticResidualAbilities } from './oracleIRParserRemainingStaticResidualLatePass';
import { rewriteKickedInsteadCounterAbilities } from './oracleIRParserKickedInsteadCounterLatePass';
import { rewriteUnlessSacrificeOrDiscardAbilities } from './oracleIRParserUnlessSacrificeOrDiscardLatePass';
import { rewritePerTargetDamageAbilities } from './oracleIRParserPerTargetDamageLatePass';
import { rewriteRemainingPunisherRepeatAbilities } from './oracleIRParserRemainingPunisherRepeatLatePass';
import { rewriteRemainingCanaryHoleAbilities } from './oracleIRParserRemainingCanaryHoleLatePass';
import { rewriteAm36TriggerCanaryAbilities } from './oracleIRParserAm36TriggerCanaryLatePass';
import { rewriteDiscardHandAndDrawAbilities } from './oracleIRParserDiscardHandAndDrawLatePass';
import { expandWinIfCastSameNameThisGameAbilities } from './oracleIRParserWinIfCastSameNameThisGame';
import { stampEnterTransformedOnOracleAbilities } from './oracleIREnterTransformedPattern';
import { expandWinIfControlDifferentNamesAbilities } from './oracleIRParserWinIfControlDifferentNames';

export function applyParseOracleTextToIRLatePasses(params: {
  abilities: OracleIRAbility[];
  normalizedOracleText: string;
  parsingOracleText: string;
  cardName?: string;
  parsed: OracleTextParseResult;
  parseOracleTextToIR: (oracleText: string, cardName?: string) => OracleIRResult;
}): OracleIRAbility[] {
  let { abilities, normalizedOracleText, parsingOracleText, cardName, parsed } = params;
  const roundDownEachTime = /round down each time/i.test(normalizedOracleText);
  const roundUpEachTime = /round up each time/i.test(normalizedOracleText);
  if (roundDownEachTime !== roundUpEachTime) {
    const direction = roundDownEachTime ? 'down' : 'up';
    abilities = abilities.map((ability) => ({
      ...ability,
      steps: (ability.steps || []).map((step) => {
        if (step.kind !== 'discard' || step.amount?.kind !== 'reference_amount') return step;
        if (!/^half_hand_rounded_(?:up|down)$/i.test(step.amount.raw)) return step;
        return { ...step, amount: { ...step.amount, raw: `half_hand_rounded_${direction}` } };
      }),
    }));
    abilities = abilities.map((ability) => ({
      ...ability,
      steps: (ability.steps || []).map((step) => {
        if (step.kind !== 'lose_life') return step;
        const raw = String((step as { raw?: string }).raw || '').trim().replace(/\.+$/g, '');
        if (!/^each player loses a third of their life$/i.test(raw)) return step;
        return {
          ...step,
          amount: { kind: 'reference_amount' as const, raw: `a third of their life, rounded ${direction}` },
        };
      }),
    }));
    abilities = abilities.map((ability) => ({
      ...ability,
      steps: (ability.steps || []).map((step) => {
        if (step.kind !== 'discard') return step;
        const raw = String((step as { raw?: string }).raw || '');
        if (!/discards a third of the cards in their hand/i.test(raw)) return step;
        const next = {
          ...step,
          amount: { kind: 'reference_amount' as const, raw: `third_hand_rounded_${direction}` },
        };
        delete (next as { target?: unknown }).target;
        return next;
      }),
    }));
  }
  abilities = abilities.map((ability) => {
    const donors = (ability.steps || []).filter((step) => (step as { whereX?: { kind: 'where'; raw: string } }).whereX);
    if (donors.length !== 1) return ability;
    const donor = donors[0] as { whereX: { kind: 'where'; raw: string }; raw?: string };
    const whereX = stripWhereXDuration(donor.whereX);
    // "where X is ..." defines X for its own sentence only ("Target player loses X life. You gain X life, where X is ...").
    const sentences = sentencesOf(String((ability as { effectText?: string; text?: string }).effectText || (ability as { text?: string }).text || ''));
    const donorSentence = sentenceIndexOf(sentences, donor.raw);
    return {
      ...ability,
      steps: (ability.steps || []).map((step) => {
        if ((step as { whereX?: unknown }).whereX) return step;
        const stepSentence = sentenceIndexOf(sentences, (step as { raw?: string }).raw);
        if (donorSentence >= 0 && stepSentence >= 0 && stepSentence !== donorSentence) return step;
        if (step.kind !== 'draw' && step.kind !== 'deal_damage' && step.kind !== 'gain_life' && step.kind !== 'lose_life') {
          return step;
        }
        if ((step as { amount?: { kind?: string } }).amount?.kind !== 'x') return step;
        return { ...step, whereX };
      }),
    };
  });
  abilities = abilities.map((ability) => {
    const steps = ability.steps || [];
    const hasIncubateToken = steps.some((step) =>
      step.kind === 'create_token' && String((step as { raw?: string }).raw || '') === 'create an Incubator token');
    if (!hasIncubateToken) return ability;
    return {
      ...ability,
      steps: steps.filter((step) => {
        if (step.kind !== 'create_token') return true;
        const raw = String((step as { raw?: string }).raw || '');
        return !/\bincubate\s+x\b/i.test(raw);
      }),
    };
  });
  abilities = abilities.map((ability) => {
    const steps = ability.steps || [];
    const roundedUp = steps.some((step) =>
      /rounded up|round up|half_hand_rounded_up/i.test(
        `${String((step as { raw?: string }).raw || '')} ${String((step as { amount?: { raw?: string } }).amount?.raw || '')}`,
      ));
    return {
      ...ability,
      steps: steps.map((step) => {
        const raw = String((step as { raw?: string }).raw || '').trim().replace(/\.+$/g, '');
        if (!/^each player loses half their life$/i.test(raw)) return step;
        const sequence = (step as { sequence?: 'then' }).sequence === 'then' ? 'then' as const : undefined;
        return {
          kind: 'lose_life' as const,
          who: { kind: 'each_player' as const },
          amount: {
            kind: 'reference_amount' as const,
            raw: roundedUp ? 'half their life rounded up' : 'half their life rounded down',
          },
          raw: String((step as { raw?: string }).raw || ''),
          ...(sequence ? { sequence } : {}),
        };
      }),
    };
  });
  abilities = abilities.map((ability) => ({
    ...ability,
    steps: (ability.steps || []).flatMap((step) => {
      const raw = String((step as { raw?: string }).raw || '').trim().replace(/\.+$/g, '');
      const fused = raw.match(/^(target player|target opponent) draws cards equal to half the number of cards in their library and loses half their life$/i);
      if (!fused || step.kind !== 'draw') return [step];
      const whoKind = /opponent/i.test(String(fused[1] || '')) ? 'target_opponent' as const : 'target_player' as const;
      const whoText = whoKind === 'target_opponent' ? 'Target opponent' : 'Target player';
      return [
        {
          kind: 'draw' as const,
          who: { kind: whoKind },
          amount: { kind: 'reference_amount' as const, raw: 'half the number of cards in their library rounded up' },
          raw: `${whoText} draws cards equal to half the number of cards in their library`,
        },
        {
          kind: 'lose_life' as const,
          who: { kind: whoKind },
          amount: { kind: 'reference_amount' as const, raw: 'half their life rounded up' },
          sequence: 'then' as const,
          raw: `${whoText} loses half their life`,
        },
      ];
    }),
  }));
  const parseAbilityToIRAbility = (ability: ParsedAbility, name?: string): OracleIRAbility =>
    parseAbilityToIRAbilityFromModule(ability, name, params.parseOracleTextToIR);

  // Late residual lowering can turn reminder fragments into executable-looking
  // steps after the earlier reminder passes have already run.
  abilities = pruneRedundantScryReminderUnknownAbilities(abilities);
  abilities = pruneRedundantExploreReminderAbilities(abilities);
  abilities = pruneMalformedExploreReminderMoveZoneSteps(abilities);
  abilities = pruneRedundantAmassSubtypeReminderUnknownAbilities(abilities);
  abilities = pruneCipherReminderAbilities(abilities);
  abilities = pruneConvokeReminderAbilities(abilities);
  abilities = pruneReinforceReminderAddCounterSteps(abilities);
  abilities = pruneLateKeywordReminderOnlyAbilities(abilities);
  abilities = pruneRedundantEldraziTokenManaReminderUnknownAbilities(abilities);
  abilities = pruneRedundantEnchantAttachmentReminderUnknownAbilities(abilities);
  abilities = pruneCascadeReminderAbilities(abilities);
  abilities = pruneRedundantCascadeReminderUnknownAbilities(abilities);
  abilities = pruneRedundantInfectKeywordUnknownAbilities(abilities);
  abilities = pruneRedundantLandwalkKeywordUnknownAbilities(abilities);
  abilities = applyGlobalImpulseUpgrades(abilities, normalizedOracleText);
  abilities = expandCopySpellUnknownAbilities(abilities);
  abilities = expandMoveZoneCopiedSpellAbilities(abilities);
  abilities = mergeDanglingCopySpellAbilities(abilities);
  abilities = expandOtherwiseConditionalUnknownAbilities(abilities);
  abilities = mergeConditionalLookChooseFromTopAbilities(abilities);
  abilities = mergeLookChooseFromTopAbilities(abilities);
  abilities = mergeLookSelectTopFollowupAbilities(abilities);
  abilities = mergeTopLibraryBottomRandomTailAbilities(abilities);
  abilities = expandChaosZoneTemplateAbilities(abilities, normalizedOracleText);
  abilities = pruneCascadeReminderAbilities(abilities);
  abilities = pruneRedundantCascadeReminderUnknownAbilities(abilities);
  abilities = pruneRedundantEldraziTokenManaReminderUnknownAbilities(abilities);
  abilities = pruneRedundantEnchantAttachmentReminderUnknownAbilities(abilities);
  abilities = bindThisWayAntecedentOnAbilities(abilities);
  abilities = abilities.map(wrapTriggeredInterveningIfAbility);
  abilities = expandRepeatThisProcessOnceAbilities(abilities);
  abilities = pruneBatch382MisparseExecutableSteps(abilities);
  abilities = upgradeSpryAndMightyCompoundSteps(abilities);
  abilities = pruneIgnorableEffectReminderUnknownSteps(abilities);
  abilities = recoverDroppedActivationCostReductionStaticAbilities(abilities, parsed.abilities);

  const individuallyParsedAbilities = normalizedOracleText
    .split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean)
    .flatMap((line) => parseOracleText(line, cardName).abilities);
  const copyTailCandidates = Array.from(
    normalizedOracleText.matchAll(/copy that card\.\s*you may cast the copy(?: without paying its mana cost| by paying .+? rather than paying its mana cost)?\.?/gi),
    (match) => String(match[0] || '').trim(),
  ).flatMap((text) => parseOracleText(text, cardName).abilities);
  const recoveryCandidates = [...parsed.abilities, ...individuallyParsedAbilities, ...copyTailCandidates];

  const normalizeAbilityCoverageText = (value: string): string =>
    String(value || '')
      .toLowerCase()
      .replace(/[.!?]+$/g, '')
      .replace(/\s+/g, ' ')
      .trim();

  const abilityTextAlreadyCovered = (text: string): boolean => {
    const normalized = normalizeAbilityCoverageText(text);
    if (!normalized) return true;
    if (abilities.some((ability) => normalizeAbilityCoverageText(String(ability.text || '')) === normalized)) {
      return true;
    }
    // Modal bullets already inside choose_mode must not be recovered as top-level steps
    // (Urza's Command PT / Construct "+1/+1" grant text).
    const coveredByChooseMode = abilities.some((ability) =>
      (ability.steps || []).some((step) => {
        if (step.kind !== 'choose_mode') return false;
        const modes = Array.isArray((step as any).modes) ? (step as any).modes : [];
        if (
          modes.some((mode: any) => {
            const raw = normalizeAbilityCoverageText(String(mode?.raw || ''));
            const label = normalizeAbilityCoverageText(String(mode?.label || ''));
            return (
              (raw && (raw === normalized || raw.includes(normalized) || normalized.includes(raw))) ||
              (label && label === normalized)
            );
          })
        ) {
          return true;
        }
        const chooseRaw = normalizeAbilityCoverageText(String((step as any).raw || ability.text || ''));
        return Boolean(chooseRaw && chooseRaw.includes(normalized));
      })
    );
    if (coveredByChooseMode) return true;
    // Paragraph recovery must not re-add text already sentence-split into spell abilities.
    const parts = normalized.split(/(?<=\.)\s+/).map((part) => part.replace(/[.!?]+$/g, '').trim()).filter(Boolean);
    if (parts.length <= 1) return false;
    return parts.every((part) =>
      abilities.some((ability) => {
        const existing = normalizeAbilityCoverageText(String(ability.text || ''));
        return existing === part || existing.includes(part) || part.includes(existing);
      })
    );
  };

  // A sentence that an existing ability already parsed into an executable step
  // (e.g. the "gets +2/+2 until end of turn" half of "... Draw a card.") must not
  // be recovered again as a second ability; otherwise the pump resolves twice.
  const stepAlreadyParsed = (text: string): boolean => {
    const normalized = normalizeAbilityCoverageText(text);
    if (!normalized) return false;
    const visit = (steps: readonly any[] | undefined): boolean =>
      (steps || []).some((step: any) => {
        if (!step) return false;
        if (step.kind !== 'unknown' && normalizeAbilityCoverageText(String(step.raw || '')) === normalized) return true;
        // "It gets +2/+0 and gains haste until end of turn" is already the split
        // "It gets +2/+0 until end of turn" plus "It gains haste until end of turn".
        if (step.kind === 'modify_pt' || step.kind === 'grant_temporary_ability') {
          const stepCore = normalizeAbilityCoverageText(String(step.raw || ''))
            .replace(/\s+until end of (?:turn|combat)$/, '');
          if (stepCore.length >= 12 && (normalized === stepCore || normalized.startsWith(`${stepCore} `))) {
            return true;
          }
        }
        return Array.isArray(step.steps) ? visit(step.steps) : false;
      });
    return abilities.some((ability) => visit(ability.steps));
  };

  for (const parsedAbility of recoveryCandidates) {
    const text = String(parsedAbility.effect || parsedAbility.text || '').trim();
    if (!text || abilityTextAlreadyCovered(String(parsedAbility.text || text))) continue;
    if (
      !/^if\b.+,\s*target\b.+\bgets?\b/i.test(text) &&
      !/^you may cast\b.+\bfrom your graveyard\b/i.test(text) &&
      !/^enchanted creature (?:has ward|gets\b)/i.test(text) &&
      !/^as an additional cost to cast this spell\b[\s\S]*\.\s*draw\b/i.test(text) &&
      !(
        !/[()]/.test(text) &&
        !/\bany player may activate\b/i.test(text) &&
        /\bgets?\s+[+-](?:\d+|x)\s*\/\s*[+-](?:\d+|x)\b/i.test(text)
      ) &&
      !/^(?:spell mastery\s*-\s*)?if\b[\s\S]*\bcopy\b/i.test(text) &&
      !/^copy that card\b/i.test(text)
    ) {
      continue;
    }

    let recovered = [parseAbilityToIRAbility(parsedAbility, cardName)];
    recovered = expandSimpleConditionalUnknownAbilities(recovered);
    recovered = expandGraveyardPermissionUnknownAbilities(recovered);
    recovered = expandFreeGraveyardCastPermissionAbilities(recovered);
    recovered = expandGraveyardOrExilePermissionAbilities(recovered);
    recovered = recovered
      .map((ability) => ({
        ...ability,
        type:
          // A recovered ability that kept its trigger condition ("Landfall - Whenever a land you
          // control enters, ...") is triggered no matter how the surrounding line reads; downgrading
          // it to a spell effect loses the trigger for every consumer downstream.
          !ability.triggerCondition &&
          (/^as an additional cost to cast this spell/i.test(text) ||
            parsedAbility.type === AbilityType.SPELL ||
            isSpellInstructionLine(text))
            ? AbilityType.SPELL
            : ability.type,
        steps: ability.steps.filter(
          (step) => !/^as an additional cost to cast this spell\b/i.test(String(step.raw || '')),
        ),
      }))
      .filter((ability) => ability.steps.some((step) => step.kind !== 'unknown'));
    abilities.push(...recovered);
  }

  abilities = expandCopySpellUnknownAbilities(abilities);
  abilities = mergeDanglingCopySpellAbilities(abilities);

  for (const line of normalizedOracleText.split(/\n+/).map((part) => part.trim()).filter(Boolean)) {
    if (
      /[()]/.test(line) ||
      /^[•\u2022]\s+/i.test(line) ||
      /\bany player may activate\b/i.test(line) ||
      !/\bgets?\s+[+-](?:\d+|x)\s*\/\s*[+-](?:\d+|x)\b/i.test(line)
    ) continue;
    // Recover only the PT-bearing sentence(s). Multi-sentence ETB+static lines such as
    // "Mill two cards. Enchanted creature gets -X/-0, where X is…" must not be reparsed
    // as a single mill quantity with a borrowed where-X clause.
    const ptSentences = line
      .split(/(?<=\.)\s+/)
      .map((part) => part.trim())
      .filter((part) => /\bgets?\s+[+-](?:\d+|x)\s*\/\s*[+-](?:\d+|x)\b/i.test(part));
    const recoveryUnits = ptSentences.length > 0 ? ptSentences : [line];
    for (const unit of recoveryUnits) {
      // Ignore PT text that exists only inside quoted grants on the same unit.
      const withoutQuotes = unit.replace(/"[^"]*"/g, ' ');
      if (!/\bgets?\s+[+-](?:\d+|x)\s*\/\s*[+-](?:\d+|x)\b/i.test(withoutQuotes)) continue;
      if (abilityTextAlreadyCovered(unit)) continue;
      if (stepAlreadyParsed(unit)) continue;
      const step = parseEffectClauseToStep(unit);
      const lineType = isSpellInstructionLine(unit) ? AbilityType.SPELL : AbilityType.STATIC;
      if (step.kind === 'unknown') {
        const fragment = parseBareTriggerEffectFragmentSteps(unit);
        if (fragment && fragment.length > 0 && fragment.every((fragmentStep) => fragmentStep.kind !== 'unknown')) {
          abilities.push({
            type: lineType,
            text: unit,
            effectText: unit,
            steps: [...fragment],
          });
          continue;
        }
        abilities.push({
          type: lineType,
          text: unit,
          effectText: unit,
          steps: [],
        });
        continue;
      }
      abilities.push({
        type: lineType,
        text: unit,
        effectText: unit,
        steps: [step],
      });
    }
  }

  // Recovery above can reintroduce unknowns after the main residual pass
  // (e.g. multi-sentence aura statics with "instead as long as…" riders).
  abilities = lowerCurrentResidualUnknownAbilities(abilities);
  abilities = extractQuotedAbilityRiderSteps(abilities);
  abilities = repairCurrentBatchSurfaceSteps(abilities, parsingOracleText);
  // Residual lowering (and recovery) can materialize If/Otherwise as
  // conditional + trailing otherwise after the earlier otherwise-fold pass.
  abilities = expandOtherwiseConditionalUnknownAbilities(abilities);
  abilities = mergeDelayedTriggerAndContinuation(abilities, normalizedOracleText);
  abilities = lowerStandaloneNextStepDelayedAbilities(abilities, normalizedOracleText);
  abilities = foldTokenEntersWithCountersRiders(abilities);
  abilities = foldCopySpellRiders(abilities);
  abilities = lowerRecruitKeywordAbilities(abilities);
  abilities = lowerEmpowerJaceKeywordAbilities(abilities);
  abilities = pruneRedundantEmpowerJaceReminderUnknownAbilities(abilities);
  abilities = expandKeywordActionUnknownAbilities(abilities);

  abilities = abilities.reduce<OracleIRAbility[]>((merged, ability) => {
    const previous = merged[merged.length - 1];
    if (
      previous?.type === AbilityType.SPELL &&
      ability.type === AbilityType.SPELL &&
      ability.steps.length === 1 &&
      ability.steps[0]?.kind === 'proliferate'
    ) {
      merged[merged.length - 1] = {
        ...previous,
        text: `${previous.text} ${ability.text}`.trim(),
        effectText: `${previous.effectText} ${ability.effectText}`.trim(),
        steps: [...previous.steps, { ...ability.steps[0], sequence: 'then' }],
      };
      return merged;
    }
    merged.push(ability);
    return merged;
  }, []);

  abilities = mergeLookSelectTopFollowupAbilities(abilities);

  abilities = abilities.map((ability) => {
    if (ability.steps.length !== 1 || ability.steps[0]?.kind !== 'grant_static_ability') return ability;
    const malformedTarget = String((ability.steps[0].target as any)?.text || '').trim();
    const tokenLead = malformedTarget.match(/^((?:you may\s+)?create(?:s)?\s+.+?\btokens?)\.\s+(?:it has|they have)$/i);
    if (!tokenLead || !/^sacrifice this (?:token|creature): add \{c\}/i.test(String(ability.steps[0].raw || '').trim())) {
      return ability;
    }
    const createStep = parseEffectClauseToStep(String(tokenLead[1] || '').trim());
    return createStep.kind === 'create_token' ? { ...ability, steps: [createStep] } : ability;
  });

  const bottomRandomTail = normalizedOracleText.match(
    /\bPut the rest on the bottom of your library in a random order\b/i,
  )?.[0];
  if (
    bottomRandomTail &&
    !abilities.some((ability) =>
      ability.steps.some((step) => /put the rest on the bottom of your library in a random order/i.test(String(step.raw || '')))
    )
  ) {
    const lastAbilityIndex = abilities.length - 1;
    const lastAbility = abilities[lastAbilityIndex];
    const lastStepIndex = (lastAbility?.steps.length || 0) - 1;
    if (lastAbility && lastStepIndex >= 0) {
      const lastStep = lastAbility.steps[lastStepIndex];
      abilities[lastAbilityIndex] = {
        ...lastAbility,
        steps: lastAbility.steps.map((step, index) =>
          index === lastStepIndex
            ? { ...lastStep, raw: `${String(lastStep.raw || '').replace(/[.]+$/g, '')}. ${bottomRandomTail}` }
            : step
        ),
      };
    }
  }

  const mayhemMatch = normalizedOracleText.match(
    /^mayhem\s+((?:\{[^}]+\})+)\s+\(you may cast this card from your graveyard for ((?:\{[^}]+\})+) if (.+?)\.\s*timing rules still apply\.\)$/i,
  );
  if (mayhemMatch) {
    const cost = String(mayhemMatch[1] || '').trim();
    const castCost = String(mayhemMatch[2] || cost).trim();
    const conditionRaw = String(mayhemMatch[3] || '').trim();
    abilities = [{
      type: AbilityType.KEYWORD,
      text: `Mayhem ${cost}`,
      cost,
      effectText: '',
      steps: [{
        kind: 'conditional',
        condition: { kind: 'as_long_as', raw: conditionRaw },
        steps: [
          {
            kind: 'grant_graveyard_permission',
            who: { kind: 'you' },
            what: { kind: 'raw', text: 'this card' },
            permission: 'cast',
            duration: 'during_resolution',
            optional: true,
            raw: 'you may cast this card from your graveyard',
          },
        ],
        raw: `if ${conditionRaw}, you may cast this card from your graveyard for ${castCost}`,
      }],
    }];
  }

  abilities = abilities.map((ability) => {
    const steps = ability.steps || [];
    if (steps.length > 0 && steps.some((step) => step.kind !== 'unknown')) return ability;
    const fragment = parseBareTriggerEffectFragmentSteps(
      String(ability.effectText || (ability as { text?: string }).text || '')
    );
    if (!fragment || fragment.length === 0 || fragment.some((step) => step.kind === 'unknown')) return ability;
    return { ...ability, steps: [...fragment] };
  });

  abilities = mergeChangeTargetRestrictionFollowupAbilities(abilities);
  abilities = expandChooseLeftOrRightLoyaltyAbilities(abilities);
  abilities = rewritePhase4ChoiceFamilyAbilities(abilities, normalizedOracleText);
  abilities = abilities.map((ability) => {
    const steps = rewriteEachPlayerChooseThenSacrificeRestSteps(ability.steps || []);
    return steps === ability.steps ? ability : { ...ability, steps: [...steps] };
  });
  abilities = abilities.map((ability) => {
    const steps = rewriteLinkedContinuousGoadSteps(ability.steps || []);
    return steps === ability.steps ? ability : { ...ability, steps: [...steps] };
  });
  abilities = abilities.map((ability) => {
    const steps = rewriteOpponentMayCastFromHandCopyOrDrawSteps(ability.steps || []);
    return steps === ability.steps ? ability : { ...ability, steps: [...steps] };
  });
  abilities = rewriteTargetedPlayerActionResidualAbilities(abilities);
  abilities = rewriteActionLikeResidualAbilities(abilities);
  abilities = rewriteRemainingActionLikeResidualAbilities(abilities);
  abilities = rewriteLiveGameActionLikeResidualAbilities(abilities);
  abilities = rewriteStaticActionLikeResidualAbilities(abilities);
  abilities = rewriteEachPlayerZoneResidualAbilities(abilities);
  abilities = rewriteLiveFollowupResidualAbilities(abilities);
  abilities = rewriteCurseAndDayNightResidualAbilities(abilities);
  abilities = rewriteRemainingLiveResidualAbilities(abilities);
  abilities = rewriteNextLiveResidualAbilities(abilities);
  abilities = rewriteFollowLiveResidualAbilities(abilities);
  abilities = rewriteAfterFollowResidualAbilities(abilities);
  abilities = rewriteLaterFollowResidualAbilities(abilities);
  abilities = rewriteNextFollowResidualAbilities(abilities);
  abilities = rewriteFollowNextResidualAbilities(abilities);
  abilities = rewriteAfterFollowNextResidualAbilities(abilities);
  abilities = rewriteLaterFollowNextResidualAbilities(abilities);
  abilities = rewriteAfterLaterNextResidualAbilities(abilities);
  abilities = rewriteAfterLaterNextStaticResidualAbilities(abilities);
  abilities = rewriteNextAfterLaterResidualAbilities(abilities);
  abilities = rewriteRemainingStaticActionResidualAbilities(abilities);
  abilities = rewriteRemainingStaticResidualAbilities(abilities);
  abilities = rewriteKickedInsteadCounterAbilities(abilities);
  abilities = rewriteDiscardHandAndDrawAbilities(abilities);
  abilities = expandWinIfControlDifferentNamesAbilities(abilities);
  abilities = expandWinIfCastSameNameThisGameAbilities(abilities);
  abilities = mergeRevealTopShareTypeMayCastAbilities(abilities);
  abilities = mergeExileUntilFollowupAbilities(abilities);
  abilities = applyRound33AbilityPasses(abilities);
  abilities = stampEnterTransformedOnOracleAbilities(abilities);
  abilities = mergeRevealedHandChooseDiscardAbilities(abilities);
  abilities = rewriteHandExileChoiceAbilities(abilities);
  abilities = mergeBecomeAuraAttachAbilities(abilities);
  abilities = abilities.map((ability) => {
    const effectText = String((ability as { effectText?: string }).effectText || (ability as { text?: string }).text || '');
    const topWord = effectText.match(/\btop\s+(\d+|one|two|three|four|five|six|seven|eight|nine|ten)\s+cards\b/i);
    const topWords: Record<string, number> = {
      one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
    };
    const topCount = topWord
      ? (/^\d+$/.test(topWord[1]) ? Number(topWord[1]) : topWords[topWord[1].toLowerCase()])
      : null;
    let lookedCount: number | null = null;
    const steps = (ability.steps || []).map((step) => {
      if (step.kind === 'look_top' && step.amount?.kind === 'number') {
        lookedCount = step.amount.value;
        return step;
      }
      if (step.kind === 'look_choose_from_top') {
        const amountRaw = step.amount?.kind === 'reference_amount' ? String(step.amount.raw || '') : '';
        const count = lookedCount ?? topCount;
        if (count !== null && /^among them$/i.test(amountRaw)) {
          return { ...step, amount: { kind: 'number' as const, value: count } };
        }
      }
      return step;
    });
    return { ...ability, steps };
  });
  abilities = rewriteRemainingActionLikeResidualAbilities(abilities);
  abilities = rewriteLiveGameActionLikeResidualAbilities(abilities);
  abilities = rewriteStaticActionLikeResidualAbilities(abilities);
  abilities = rewriteEachPlayerZoneResidualAbilities(abilities);
  abilities = rewriteLiveFollowupResidualAbilities(abilities);
  abilities = rewriteCurseAndDayNightResidualAbilities(abilities);
  abilities = rewriteRemainingLiveResidualAbilities(abilities);
  abilities = rewriteNextLiveResidualAbilities(abilities);
  abilities = rewriteFollowLiveResidualAbilities(abilities);
  abilities = rewriteAfterFollowResidualAbilities(abilities);
  abilities = rewriteLaterFollowResidualAbilities(abilities);
  abilities = rewriteNextFollowResidualAbilities(abilities);
  abilities = rewriteFollowNextResidualAbilities(abilities);
  abilities = rewriteAfterFollowNextResidualAbilities(abilities);
  abilities = rewriteLaterFollowNextResidualAbilities(abilities);
  abilities = rewriteAfterLaterNextResidualAbilities(abilities);
  abilities = rewriteAfterLaterNextStaticResidualAbilities(abilities);
  abilities = rewriteNextAfterLaterResidualAbilities(abilities);
  abilities = rewriteRemainingStaticActionResidualAbilities(abilities);
  abilities = rewriteRemainingStaticResidualAbilities(abilities);
  abilities = rewriteKickedInsteadCounterAbilities(abilities);
  abilities = rewriteUnlessSacrificeOrDiscardAbilities(abilities);
  abilities = rewritePerTargetDamageAbilities(abilities);
  abilities = rewriteRemainingPunisherRepeatAbilities(abilities);
  abilities = rewriteRemainingCanaryHoleAbilities(abilities);
  abilities = rewriteAm36TriggerCanaryAbilities(abilities);
  return abilities;
}
