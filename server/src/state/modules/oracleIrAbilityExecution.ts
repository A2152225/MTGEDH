import type { PlayerID } from '../../../../shared/src/index.js';
import type { OracleEffectStep } from '../../../../rules-engine/src/oracleIR.js';
import { buildOracleIRExecutionContext } from '../../../../rules-engine/src/oracleIRExecutor.js';
import {
  inferOracleIrTargetBinding,
  oracleIrTargetBindingToBaseContext,
  oracleIrTargetBindingToEventHint,
} from '../../../../rules-engine/src/oracleIrTargetBinding.js';
import { parseOracleTextToIR } from '../../../../rules-engine/src/oracleIRParser.js';
import { collectOracleEffectStepsWithOverlay } from '../../../../rules-engine/src/oracleIRCompilerEnvelope.js';
import { isRecognizedActivatedAbilityCostText } from '../../../../rules-engine/src/stationPermanentUtils.js';
import { parseStationKeywordActivatedAbility } from '../../../../rules-engine/src/oracleTextParserKeywordCosts.js';
import type { GameContext } from '../context.js';
import { ResolutionQueueManager } from '../resolution/index.js';
import { applyOracleIRStepsOnServer } from './oracleIrServerZoneSync.js';
import {
  requiresSpellEffectProgramOrchestration,
  startOracleEffectProgramOnServer,
} from './oracleIrEffectProgramServer.js';
import { normalizeOracleIrSelectedModeIds } from './oracleIrModeSelection.js';
import { recordDilemmaFacedOnce } from './triggers/trekPlayerEventTriggers.js';
import { resolvePermanentChosenColorSymbol } from './mana-abilities.js';
import { debug, debugWarn } from '../../utils/debug.js';
import { readActivationCostDiscardedCards } from './activationCostDiscardedCardEvidence.js';
import { activationSourceLastKnownContext } from './sacrificedCostLastKnown.js';
import {
  resolveCompiledOverlayForCard,
  extractOracleCardLookupKeys,
  type CollectOracleEffectStepsOptions,
} from './oracleIrCompiledOverlayLookup.js';
import {
  describeOracleIrActivatedAbilityIncomplete,
  getUnwiredOracleEffectStepKinds,
  isActivatedAbilityEffectFullyWired,
  isOracleIrActivatedAbilityHandled,
  logOracleIrAllOrNothingFailure,
} from './oracleIrStepWiring.js';

export {
  ORACLE_IR_ACTIVATED_ONLY_STEP_KINDS,
  ORACLE_IR_ACTIVATED_STEP_KINDS,
  areAllOracleEffectStepsRuntimeWired,
  describeOracleIrActivatedAbilityIncomplete,
  describeOracleIrMandatoryExecutionIncomplete,
  describeMissingMandatoryOracleIrSteps,
  getUnwiredOracleEffectStepKinds,
  isActivatedAbilityEffectFullyWired,
  isOracleEffectStepRuntimeWired,
  isOracleIrActivatedAbilityHandled,
  isOracleIrMandatoryExecutionComplete,
  logOracleIrAllOrNothingFailure,
} from './oracleIrStepWiring.js';

function stripInlineWaterbendReminder(text: string): string {
  return String(text || '')
    .replace(
      /\s*\(\s*while paying a waterbend cost, you can tap your artifacts and creatures to help\.\s*each one pays for \{1\}\.\s*\)\s*$/i,
      '',
    )
    .trim();
}

function extractActivatedEffectText(oracleText: string): string {
  const raw = String(oracleText || '').trim();
  if (!raw) return '';
  const powerUpSplit = raw.match(/^Power-up\s*[—-]\s*[^:]+:\s*(.+)$/is);
  if (powerUpSplit) return String(powerUpSplit[1] || '').trim();
  const colonSplit = raw.match(/^[^:]+:\s*(.+)$/s);
  return colonSplit ? String(colonSplit[1] || '').trim() : raw;
}

function dropQuotedGrantedTriggerBleedSteps(
  sourceText: string,
  steps: readonly OracleEffectStep[],
): OracleEffectStep[] {
  const quotedTriggers = [...String(sourceText || '').matchAll(/"((?:when|whenever)[^"]*)"/gi)]
    .map((match) => String(match[1] || '').trim().toLowerCase())
    .filter(Boolean);
  if (quotedTriggers.length === 0) return [...steps];

  const filtered = steps.filter((step) => {
    const kind = String(step.kind || '');
    // Parent steps whose `raw` includes the quoted When/Whenever must be kept.
    // The bleed check below matches `raw.includes(quoted)` and would otherwise
    // drop the loyalty effect itself (create token/emblem with a granted trigger).
    if (
      kind === 'grant_temporary_ability'
      || kind === 'grant_temporary_dies_trigger'
      || kind === 'grant_temporary_etb_trigger'
      || kind === 'grant_static_ability'
      || kind === 'modify_pt'
      || kind === 'create_token'
      || kind === 'create_emblem'
    ) {
      return true;
    }
    const raw = String((step as { raw?: string }).raw || '').trim().toLowerCase();
    return !quotedTriggers.some((quoted) => {
      if (kind === 'draw' && /\bdraws?\b/.test(quoted)) return true;
      if (kind === 'destroy' && /\bdestroy/.test(quoted)) return true;
      if (raw && (quoted.includes(raw) || raw.includes(quoted))) return true;
      return false;
    });
  });
  if (filtered.length > 0) return collapseDuplicateQuotedParentSteps(filtered);
  if (/\bgains?\b/i.test(sourceText) && /\buntil end of turn\b/i.test(sourceText)) {
    return [{
      kind: 'grant_temporary_ability',
      target: { kind: 'raw', text: 'target creature' },
      duration: 'end_of_turn',
      effectText: quotedTriggers,
      raw: sourceText,
    } as OracleEffectStep];
  }
  return filtered;
}

function collapseDuplicateQuotedParentSteps(steps: readonly OracleEffectStep[]): OracleEffectStep[] {
  const seen = new Set<string>();
  const out: OracleEffectStep[] = [];
  for (const step of steps) {
    const kind = String(step.kind || '');
    if (kind === 'create_emblem' || kind === 'create_token') {
      const key = `${kind}\0${String((step as { raw?: string }).raw || '').trim().toLowerCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);
    }
    out.push(step);
  }
  return out;
}

function applyCompiledOverlayToActivatedSteps(
  parsedText: string,
  sourceName: string,
  steps: readonly OracleEffectStep[],
  options?: CollectOracleEffectStepsOptions,
): OracleEffectStep[] {
  const overlay = resolveCompiledOverlayForCard({
    cardName: sourceName,
    ...options,
  });
  const resolved = (() => {
    if (!overlay) return [...steps];
    const hasUnknown = steps.some((step) => step.kind === 'unknown');
    if (!hasUnknown && steps.length > 0) return [...steps];
    return [...collectOracleEffectStepsWithOverlay(parsedText, sourceName, overlay, options?.overlayOptions)];
  })();
  return dropQuotedGrantedTriggerBleedSteps(parsedText, resolved);
}

export function collectActivatedAbilitySteps(
  oracleText: string,
  sourceName: string,
  options?: CollectOracleEffectStepsOptions,
): OracleEffectStep[] {
  const raw = stripInlineWaterbendReminder(String(oracleText || '').trim());
  if (!raw) return [];

  const thresholdLine = raw.match(/^(\d+)\+\s*\|\s*(.+)$/is);
  if (thresholdLine) {
    const innerText = String(thresholdLine[2] || '').trim();
    const innerColon = innerText.match(/^([^:]+):\s*(.+)$/s);
    if (innerColon && isRecognizedActivatedAbilityCostText(innerColon[1])) {
      const ir = parseOracleTextToIR(raw, sourceName);
      const steps = (ir.abilities || []).flatMap((ability) => ability.steps || []);
      return applyCompiledOverlayToActivatedSteps(raw, sourceName, steps, options);
    }

    const ir = parseOracleTextToIR(innerText, sourceName);
    const steps = (ir.abilities || []).flatMap((ability) => ability.steps || []);
    return applyCompiledOverlayToActivatedSteps(innerText, sourceName, steps, options);
  }

  // Full-card oracle often arrives as trigger lines + an activated line. Prefer the
  // last line-scoped Cost: Effect so "Whenever … get {E}\nPay {E}: Exile…" does not
  // treat the trigger as part of the cost (Aethergeode Miner self-play AON).
  const activatedLines = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const match = line.match(/^([^:]+):\s*(.+)$/s);
      if (!match) return null;
      const cost = String(match[1] || '').trim();
      if (!isRecognizedActivatedAbilityCostText(cost)) return null;
      return line;
    })
    .filter((line): line is string => Boolean(line));
  // Only rewrite when full-card text spans lines (single-line Cost: Effect keeps prior path).
  if (activatedLines.length > 0 && raw.includes('\n')) {
    const scoped = activatedLines[activatedLines.length - 1];
    const ir = parseOracleTextToIR(scoped, sourceName);
    const steps = (ir.abilities || []).flatMap((ability) => ability.steps || []);
    return applyCompiledOverlayToActivatedSteps(scoped, sourceName, steps, options);
  }

  const costEffectSplit = raw.match(/^([^:]+):\s*(.+)$/s);
  if (costEffectSplit && isRecognizedActivatedAbilityCostText(String(costEffectSplit[1] || '').trim())) {
    const ir = parseOracleTextToIR(raw, sourceName);
    const steps = (ir.abilities || []).flatMap((ability) => ability.steps || []);
    return applyCompiledOverlayToActivatedSteps(raw, sourceName, steps, options);
  }

  const effectText = extractActivatedEffectText(raw);
  if (!effectText) return [];
  const ir = parseOracleTextToIR(effectText, sourceName);
  const steps = (ir.abilities || []).flatMap((ability) => ability.steps || []);
  return applyCompiledOverlayToActivatedSteps(effectText, sourceName, steps, options);
}

function extractStationKeywordLineFromOracle(oracleText: string): string {
  return String(oracleText || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => /^Station\s*\(/i.test(line)) || '';
}

export {
  isStationPermanentTypeLine,
  readStationChargeCreatureThresholdFromOracleText,
} from '../../../../rules-engine/src/stationPermanentUtils.js';

export function inferStationChargeCounterEffectText(typeLine: string): string {
  const normalized = String(typeLine || '').toLowerCase();
  if (normalized.includes('planet')) {
    return 'Put charge counters equal to its power on this Planet.';
  }
  if (normalized.includes('spacecraft')) {
    return 'Put charge counters equal to its power on this Spacecraft.';
  }
  return 'Put charge counters equal to its power on this permanent.';
}

export function resolveStationChargeCounterEffectText(params: {
  effectText?: string;
  typeLine?: string;
  stationAbilityOracleText?: string;
}): string {
  const explicit = String(params.effectText || '').trim();
  if (explicit) return explicit;

  const stationLine = extractStationKeywordLineFromOracle(params.stationAbilityOracleText || '');
  if (stationLine) {
    const parsed = parseStationKeywordActivatedAbility(stationLine);
    if (parsed?.effect) return parsed.effect;
  }

  return inferStationChargeCounterEffectText(params.typeLine || '');
}

export function tryApplyStationChargeCountersViaOracleIR(
  ctx: GameContext,
  params: {
    controller: PlayerID;
    sourcePermanentId: string;
    sourceName: string;
    stationedCreaturePower: number;
    effectText?: string;
    typeLine?: string;
    stationAbilityOracleText?: string;
  },
): { handled: boolean; countersAdded: number } {
  const power = Math.max(0, Math.floor(Number(params.stationedCreaturePower || 0)));
  if (power <= 0) {
    return { handled: true, countersAdded: 0 };
  }

  const state = (ctx as any).state;
  const stationBefore = (Array.isArray(state?.battlefield) ? state.battlefield : [])
    .find((permanent: any) => String(permanent?.id || '') === params.sourcePermanentId);
  const chargeBefore = Number(stationBefore?.counters?.charge || 0);
  const readCountersAdded = (): number => {
    const stationAfter = (Array.isArray(state?.battlefield) ? state.battlefield : [])
      .find((permanent: any) => String(permanent?.id || '') === params.sourcePermanentId);
    return Math.max(0, Number(stationAfter?.counters?.charge || 0) - chargeBefore);
  };

  try {
    const effectOracle = resolveStationChargeCounterEffectText(params);
    const steps = collectActivatedAbilitySteps(effectOracle, params.sourceName);
    if (
      steps.length === 0
      || steps.some((step) => step.kind === 'unknown')
      || !steps.every((step) => step.kind === 'add_counter')
    ) {
      return { handled: false, countersAdded: 0 };
    }

    if (!isActivatedAbilityEffectFullyWired(steps)) {
      return { handled: false, countersAdded: 0 };
    }

    const irCtx = buildOracleIRExecutionContext(
      {
        controllerId: params.controller,
        sourceId: params.sourcePermanentId,
        sourceName: params.sourceName,
        sourceObjectType: 'ability',
        referenceAmount: power,
        stationedCreaturePower: power,
      } as any,
      { sourceObjectType: 'ability' },
    );

    const gameId = String((ctx as any).gameId || 'unknown');
    const queueBefore = gameId !== 'unknown'
      ? (ResolutionQueueManager.getQueue(gameId).steps?.length ?? 0)
      : 0;

    const result = applyOracleIRStepsOnServer(ctx, state, steps, irCtx, {
      allowOptional: true,
    }, {
      controller: params.controller,
      applyMillReplacements: true,
    });

    const queueAfter = gameId !== 'unknown'
      ? (ResolutionQueueManager.getQueue(gameId).steps?.length ?? 0)
      : queueBefore;

    const handled = isOracleIrActivatedAbilityHandled(steps, result, {
      resolutionQueueStepsBefore: queueBefore,
      resolutionQueueStepsAfter: queueAfter,
      state,
      gameId,
    });
    const countersAdded = readCountersAdded();

    if (!handled) {
      // IR may have mutated charge before all-or-nothing refused. Treat that
      // mutation as handled so the legacy station path does not add again.
      if (countersAdded > 0) {
        return { handled: true, countersAdded };
      }
      logOracleIrAllOrNothingFailure(
        'activated',
        params.sourceName,
        describeOracleIrActivatedAbilityIncomplete(steps, result, {
          resolutionQueueStepsBefore: queueBefore,
          resolutionQueueStepsAfter: queueAfter,
          state,
          gameId,
        }),
        { applied: result.appliedSteps.length, parsed: steps.length },
        { gameId: gameId !== 'unknown' ? gameId : undefined },
      );
      return { handled: false, countersAdded: 0 };
    }

    debug(
      2,
      `[oracleIR] Station charge counters via IR for ${params.sourceName}: +${countersAdded} (power ${power})`,
    );
    return { handled: true, countersAdded };
  } catch (err) {
    debugWarn(1, `[oracleIR] Station charge counter execution failed for ${params.sourceName}:`, err);
    const countersAdded = readCountersAdded();
    if (countersAdded > 0) {
      return { handled: true, countersAdded };
    }
    return { handled: false, countersAdded: 0 };
  }
}

export function readStationChargeThresholdFromActivatedOracleText(
  oracleText: string,
  sourceName: string,
): number | undefined {
  const raw = String(oracleText || '').trim();
  if (!raw || !/^\d+\+\s*\|/.test(raw)) return undefined;
  const ir = parseOracleTextToIR(raw, sourceName);
  const threshold = ir.abilities.find((ability) => ability.stationChargeThreshold != null)?.stationChargeThreshold;
  return threshold != null ? Number(threshold) : undefined;
}

export function tryApplyOracleIRToActivatedAbility(
  ctx: GameContext,
  params: {
    controller: PlayerID;
    sourceName: string;
    oracleText: string;
    sourcePermanentId?: string;
    stackItemId?: string;
    targets?: readonly string[];
    cardId?: string;
    sourceItem?: any;
    card?: any;
    teamworkWasPaid?: boolean;
    giftPromised?: boolean;
    selectedModeIds?: readonly string[];
    allowOptional?: boolean;
  },
): { handled: boolean; applied: number; pendingOptional: boolean } {
  try {
    const steps = collectActivatedAbilitySteps(params.oracleText, params.sourceName, {
      ...extractOracleCardLookupKeys({
        cardId: params.cardId,
        cardName: params.sourceName,
        sourceName: params.sourceName,
        sourceItem: params.sourceItem,
        card: params.card,
        effectiveCard: params.card,
      }),
    });
    if (steps.length === 0) {
      return { handled: false, applied: 0, pendingOptional: false };
    }

    if (steps.some((step) => step.kind === 'unknown')) {
      debug(
        2,
        `[oracleIR] Activated ability not fully wired for ${params.sourceName}: contains unknown step(s)`,
      );
      return { handled: false, applied: 0, pendingOptional: false };
    }

    if (!isActivatedAbilityEffectFullyWired(steps)) {
      const unwired = getUnwiredOracleEffectStepKinds(steps);
      debug(
        2,
        `[oracleIR] Activated ability not fully wired for ${params.sourceName}: ${unwired.join(', ')}`,
      );
      return { handled: false, applied: 0, pendingOptional: false };
    }

    const state = (ctx as any).state;
    const sourceItemTargets = Array.isArray((params.sourceItem as any)?.targets)
      ? (params.sourceItem as any).targets
      : [];
    const sourceItemOpponentId = String(
      (params.sourceItem as any)?.targetOpponentId
      || (params.sourceItem as any)?.targetPlayerId
      || '',
    ).trim();
    const mergedTargetIds = [
      ...(Array.isArray(params.targets) ? params.targets : []),
      ...sourceItemTargets,
      ...(sourceItemOpponentId ? [sourceItemOpponentId] : []),
    ]
      .map((id) => String(id || '').trim())
      .filter(Boolean);
    const targetBinding = inferOracleIrTargetBinding(state, mergedTargetIds, params.controller);
    // Prefer the battlefield permanent that activated (item.source / sourcePermanentId). Stack item
    // ids are not permanents — using them as sourceId makes "Exile this creature" / flicker fail
    // with no_steps_applied_or_queued (Aethergeode Miner and similar).
    const explicitSourcePermanentId = String(
      params.sourcePermanentId
      || (params.sourceItem as any)?.source
      || '',
    ).trim();
    const stackItemId = String(params.stackItemId || '').trim();
    const battlefield = Array.isArray(state?.battlefield) ? state.battlefield : [];
    const stackIdIsBattlefieldPermanent = Boolean(
      stackItemId
      && battlefield.some((perm: any) => perm && String(perm.id || '') === stackItemId),
    );
    let sourcePermanentId = explicitSourcePermanentId
      || (stackIdIsBattlefieldPermanent ? stackItemId : '');
    // Energy flicker / similar "this creature" effects need a battlefield id. When the stack
    // item omitted source, uniquely match controller + sourceName (Aethergeode Miner pattern).
    if (!sourcePermanentId && params.sourceName) {
      const nameMatches = battlefield.filter(
        (perm: any) =>
          perm
          && String(perm.controller || '') === String(params.controller || '')
          && String(perm?.card?.name || '').trim() === String(params.sourceName || '').trim(),
      );
      if (nameMatches.length === 1) {
        sourcePermanentId = String(nameMatches[0]?.id || '').trim();
      }
    }
    const sourcePermanent = sourcePermanentId
      ? battlefield.find((perm: any) => perm && String(perm.id || '') === sourcePermanentId)
      : undefined;
    const chosenCreatureType = String(
      sourcePermanent?.chosenCreatureType
      || params.sourceItem?.chosenCreatureType
      || params.card?.chosenCreatureType
      || '',
    ).trim();
    const chosenColorName = String(
      sourcePermanent?.chosenColor
      || params.sourceItem?.chosenColor
      || params.card?.chosenColor
      || '',
    ).trim().toLowerCase();
    const chosenManaSymbol = resolvePermanentChosenColorSymbol(sourcePermanent || params.card) || undefined;
    // "If the discarded card was a creature card, ..." asks about the card discarded as a cost.
    const discardedCostCards = readActivationCostDiscardedCards(params.sourceItem);
    const irCtx = buildOracleIRExecutionContext(
      {
        controllerId: params.controller,
        sourceId: sourcePermanentId || undefined,
        sourceName: params.sourceName,
        sourceObjectType: 'ability',
        // X chosen on activation (a loyalty cost of −X, an {X} cost): CR 107.3m.
        ...(Number.isFinite(Number((params.sourceItem as any)?.xValue)) && (params.sourceItem as any)?.xValue !== null && (params.sourceItem as any)?.xValue !== ''
          ? { xValue: Math.max(0, Math.floor(Number((params.sourceItem as any).xValue))) }
          : {}),
        ...(typeof params.teamworkWasPaid === 'boolean' ? { teamworkWasPaid: params.teamworkWasPaid } : {}),
        ...(typeof params.giftPromised === 'boolean' ? { giftPromised: params.giftPromised } : {}),
        ...(Array.isArray((params.sourceItem as any)?.lastSacrificedPermanents)
          && (params.sourceItem as any).lastSacrificedPermanents.length > 0
          ? {
              lastSacrificedPermanents: (params.sourceItem as any).lastSacrificedPermanents.map((entry: any) => ({ ...entry })),
            }
          : {}),
        ...(discardedCostCards.length > 0 ? { lastDiscardedCards: discardedCostCards } : {}),
        ...(() => {
          const removed = Array.isArray((params.sourceItem as any)?.removedCountersForCost)
            ? (params.sourceItem as any).removedCountersForCost as Array<{ count?: number }>
            : [];
          const total = removed.reduce((sum, entry) => sum + Math.max(0, Number(entry?.count) || 0), 0);
          return total > 0 ? { countersRemovedThisWay: total } : {};
        })(),
        // CR 608.2h: a source sacrificed as the cost resolves from its last-known state.
        ...activationSourceLastKnownContext(params.sourceItem, sourcePermanentId || undefined, battlefield),
        ...oracleIrTargetBindingToBaseContext(targetBinding),
        selectorContext: {
          ...oracleIrTargetBindingToBaseContext(targetBinding).selectorContext,
          ...(chosenCreatureType ? { chosenCreatureType } : {}),
          ...(chosenColorName ? { chosenColor: chosenColorName } : {}),
          ...(chosenManaSymbol ? { chosenMana: chosenManaSymbol } : {}),
        },
        ...(chosenCreatureType ? { chosenCreatureType } : {}),
        ...(chosenColorName ? { chosenColor: chosenColorName } : {}),
      } as any,
      {
        ...oracleIrTargetBindingToEventHint(targetBinding),
        sourceObjectType: 'ability',
        ...(chosenCreatureType ? { chosenCreatureType } : {}),
      },
    );

    const gameId = String((ctx as any).gameId || 'unknown');
    const queueBefore = gameId !== 'unknown'
      ? (ResolutionQueueManager.getQueue(gameId).steps?.length ?? 0)
      : 0;

    const normalizedSelectedModeIds = normalizeOracleIrSelectedModeIds(steps, params.selectedModeIds);
    // FACE A DILEMMA: modes chosen when the activated ability was put on the stack.
    if (steps.some((step) => step.kind === 'choose_mode')) recordDilemmaFacedOnce(ctx, params.controller, params.sourceItem, normalizedSelectedModeIds?.length ?? 0);
    const executionOptions = {
      allowOptional: params.allowOptional ?? true,
      selectedModeIds: normalizedSelectedModeIds,
    };

    // Pattern B — same core EP gate as spells/triggers (modal / fateseal / clash / optional / prefixed).
    // Do not short-circuit on isReplaying here: activated abilities historically re-apply IR on
    // replay; EP resume/restore covers choice pauses via effectProgramReplayRestore.
    if (
      !(ctx as any).isReplaying
      && requiresSpellEffectProgramOrchestration(steps, normalizedSelectedModeIds)
    ) {
      const effectProgramResult = startOracleEffectProgramOnServer(ctx, {
        controller: params.controller,
        sourceName: params.sourceName,
        sourceId: sourcePermanentId || undefined,
        steps,
        irCtx,
        executionOptions,
        programIdPrefix: `activated:${sourcePermanentId || stackItemId || params.sourceName}`,
        metadata: {
          family: 'activated_ability_resolution',
          ...(params.sourceItem ? { triggerItem: params.sourceItem } : {}),
        },
      });
      if (effectProgramResult.handled) {
        const pendingOptional = Boolean(
          effectProgramResult.waitingForChoice && !effectProgramResult.completed,
        );
        debug(
          2,
          `[oracleIR] Effect Program ${pendingOptional ? 'queued choice for' : 'resolved'} activated ability from ${params.sourceName}`,
        );
        return {
          handled: true,
          applied: effectProgramResult.completed ? 1 : 0,
          pendingOptional,
        };
      }
    }

    const result = applyOracleIRStepsOnServer(ctx, state, steps, irCtx, executionOptions, {
      controller: params.controller,
      targetPlayerId: targetBinding.targetPlayerId,
      applyMillReplacements: true,
      sourceItem: params.sourceItem,
    });

    const queueAfter = gameId !== 'unknown'
      ? (ResolutionQueueManager.getQueue(gameId).steps?.length ?? 0)
      : queueBefore;

    const applied = result.appliedSteps.length;
    const pendingOptional = (result.pendingOptionalSteps || []).length > 0;
    const handled = isOracleIrActivatedAbilityHandled(steps, result, {
      resolutionQueueStepsBefore: queueBefore,
      resolutionQueueStepsAfter: queueAfter,
      state,
      gameId,
    });

    if (!handled) {
      // Legal rules rejection (e.g. Class cannot skip from level 1 to 3) is not an IR gap.
      const legalImpossibleSkip =
        applied === 0 && result.lastStepOutcome?.kind === 'impossible';
      if (!legalImpossibleSkip) {
        logOracleIrAllOrNothingFailure(
          'activated',
          params.sourceName,
          describeOracleIrActivatedAbilityIncomplete(steps, result, {
            resolutionQueueStepsBefore: queueBefore,
            resolutionQueueStepsAfter: queueAfter,
            state,
            gameId,
          }),
          { applied, parsed: steps.length },
          { gameId: gameId !== 'unknown' ? gameId : undefined },
        );
      }
    } else {
      debug(
        2,
        `[oracleIR] Applied ${applied} activated-ability step(s) for ${params.sourceName}` +
          (pendingOptional ? ` (${result.pendingOptionalSteps.length} optional pending)` : ''),
      );
    }

    return { handled, applied, pendingOptional };
  } catch (err) {
    debugWarn(1, `[oracleIR] Activated ability execution failed for ${params.sourceName}:`, err);
    return { handled: false, applied: 0, pendingOptional: false };
  }
}
