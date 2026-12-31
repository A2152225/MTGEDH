// Extracted from oracleIRExecutorBattlefieldStepHandlers.ts.
// Cluster: UnlessSacrificesResult, evaluateUnlessSacrificesStep, applySacrificeStep.
// Public entries: evaluateUnlessSacrificesStep, applySacrificeStep.

import { readFilterPower } from './oracleIRFilterPowerToughness';
import type { GameState, BattlefieldPermanent } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import type { BattlefieldStepHandlerResult } from './oracleIRExecutorBattlefieldStepTypes';
import { collectBoundBattlefieldIds } from './oracleIRExecutorBattlefieldBoundIds';
import { buildContextualBattlefieldTargetIds } from './oracleIRExecutorBattlefieldContextualTargets';
import { evaluateBattlefieldObjectCondition } from './oracleIRExecutorBattlefieldDelayedActionHelpers';
import { parseSimplePermanentTypeFromText } from './oracleIRExecutorBattlefieldParser';
import { collectSacrificeChoiceBoundIds } from './oracleIRExecutorBattlefieldSacrificeChoiceBoundIds';
import { sacrificeStepResult } from './oracleIRExecutorBattlefieldSacrificeStepResult';
import { snapshotBattlefieldRemoval } from './oracleIRSnapshotFactory';
import { planSacrificeChoices } from './oracleIRSacrificeChoiceSlots';
import { createResolutionInputs } from './oracleIRResolutionSlots';
import { isNamedSelfSacrificeReference } from './oracleIRExecutorBattlefieldStackExileHelpers';
import {
  basePowerOrToughnessAtMostLimit,
  extractSacrificeWhatText,
  isPermanentAttackingForSacrifice,
  parseSacrificeWhat,
  permanentBasePowerOrToughnessAtMost,
  resolveAttachmentReferencePermanents,
  sacrificeRequiresAttackingCreature,
} from './oracleIRExecutorBattlefieldSacrificeWhat';
import { permanentMatchesType } from './oracleIRExecutorBattlefieldOps';
import { getExecutorTypeLineLower } from './oracleIRExecutorPermanentUtils';
import { resolvePlayers } from './oracleIRExecutorPlayerUtils';
import { trySpecialSacrificeStep } from './oracleIRExecutorSpecialTargetHandlers';
import { tryApplyCombatRoleSacrificeStep } from './oracleIRExecutorCombatRoleSacrifice';
import { withSacrificeCauseProtection } from './sacrificeCauseProtection'; // B39
import { applyDiscardStep } from './oracleIRExecutorPlayerDiscardStep';

export type UnlessSacrificesResult =
  | { readonly applied: true; readonly shouldApplyNestedSteps: boolean; readonly state?: GameState; readonly log: readonly string[] }
  | {
      readonly applied: false;
      readonly message: string;
      readonly reason: string;
      readonly options?: {
        readonly classification?: 'unsupported' | 'ambiguous' | 'player_choice' | 'invalid_input';
        readonly metadata?: Record<string, string | number | boolean | null | readonly string[]>;
        readonly pending?: boolean;
        readonly persist?: boolean;
      };
      readonly innerStep?: OracleEffectStep;
      readonly state?: GameState;
    };

/**
 * "counter it unless you sacrifice a land" — if the player can sacrifice a matching
 * permanent they must choose; declining (or being unable) applies nested steps
 * (typically counter_spell on this spell).
 */
export function evaluateUnlessSacrificesStep(
  state: GameState,
  step: Extract<OracleEffectStep, { kind: 'unless_sacrifices' }>,
  ctx: OracleIRExecutionContext,
): UnlessSacrificesResult {
  const players = resolvePlayers(state, step.who, ctx);
  if (players.length !== 1) {
    return {
      applied: false,
      message: `Skipped unless-sacrifices step (needs player choice): ${step.raw}`,
      reason: 'player_choice_required',
      options: {
        classification: 'player_choice',
        metadata: {
          selectorKind: step.who.kind,
          candidateCount: players.length,
        },
      },
    };
  }

  const sacrificerId = players[0];
  const whatText = String((step.what as any)?.text || step.what || 'a permanent').trim().toLowerCase();
  const battlefield = Array.isArray((state as any).battlefield) ? (state as any).battlefield : [];
  const candidates = battlefield.filter((perm: any) => {
    if (String(perm?.controller || '').trim() !== String(sacrificerId || '').trim()) return false;
    const typeLine = String(perm?.card?.type_line || perm?.type_line || '').toLowerCase();
    if (/\bnonland\b/.test(whatText) && /\bland\b/.test(typeLine)) return false;
    if (/\bnontoken\b/.test(whatText) && (perm?.isToken === true || perm?.card?.isToken === true)) return false;
    if (/\bplaneswalker\b/.test(whatText) && /\bplaneswalker\b/.test(typeLine)) return true;
    if (/\bland\b/.test(whatText) && !/\bnonland\b/.test(whatText)) return /\bland\b/.test(typeLine);
    if (/\bcreature\b/.test(whatText)) return /\bcreature\b/.test(typeLine);
    if (/\bartifact\b/.test(whatText)) return /\bartifact\b/.test(typeLine);
    if (/\benchantment\b/.test(whatText)) return /\benchantment\b/.test(typeLine);
    return true;
  });

  const explicitChoice =
    ctx.unlessSacrificesChoice === 'sacrifice' || ctx.unlessSacrificesChoice === 'discard' || ctx.unlessSacrificesChoice === 'decline'
      ? ctx.unlessSacrificesChoice
      : ((ctx as any).selectorContext?.unlessSacrificesChoice === 'sacrifice'
          || (ctx as any).selectorContext?.unlessSacrificesChoice === 'discard'
          || (ctx as any).selectorContext?.unlessSacrificesChoice === 'decline'
          ? (ctx as any).selectorContext.unlessSacrificesChoice
          : undefined);

  const orDiscardAmount = Math.max(0, Number((step as { orDiscardAmount?: number }).orDiscardAmount || 0) | 0);
  const sacrificer = (state.players || []).find((player: any) => String(player?.id || '').trim() === String(sacrificerId || '').trim()) as any;
  const handSize = Array.isArray(sacrificer?.hand) ? sacrificer.hand.length : 0;
  const canDiscard = orDiscardAmount > 0 && handSize >= orDiscardAmount;

  const requiredSacrifices = /\bthat many\b/i.test(whatText)
    ? Math.max(1, Math.floor(Number(ctx.referenceAmount ?? (ctx as any).lastReferenceAmount ?? 1) || 1))
    : 1;
  if (candidates.length < requiredSacrifices && !canDiscard) {
    return {
      applied: true,
      shouldApplyNestedSteps: true,
      log: [`Resolved unless-sacrifices step (${sacrificerId} cannot sacrifice matching permanent): ${step.raw}`],
    };
  }

  if (explicitChoice === 'sacrifice') {
    const sacrificeWhat = requiredSacrifices > 1
      ? { kind: 'raw' as const, text: `${requiredSacrifices} permanents of their choice` }
      : step.what;
    const sacrificeStep = {
      kind: 'sacrifice',
      who: step.who,
      what: sacrificeWhat,
      amount: { kind: 'number', value: requiredSacrifices },
      raw: step.raw,
    } as Extract<OracleEffectStep, { kind: 'sacrifice' }>;
    const sacrificeResult = applySacrificeStep(state, sacrificeStep, ctx);
    if ((sacrificeResult as any).applied === false) {
      return {
        applied: false,
        message: String((sacrificeResult as any).message || `Skipped unless-sacrifices sacrifice: ${step.raw}`),
        reason: String((sacrificeResult as any).reason || 'player_choice_required'),
        state: (sacrificeResult as any).state,
        options: (sacrificeResult as any).options,
        innerStep: sacrificeStep,
      };
    }
    return {
      applied: true,
      shouldApplyNestedSteps: false,
      state: (sacrificeResult as any).state ?? state,
      log: [
        ...(((sacrificeResult as any).log as string[]) || []),
        `Resolved unless-sacrifices step (${sacrificerId} sacrificed): ${step.raw}`,
      ],
    };
  }

  if (explicitChoice === 'discard' && canDiscard) {
    const discardStep = {
      kind: 'discard',
      who: step.who,
      amount: { kind: 'number', value: orDiscardAmount },
      raw: step.raw,
    } as Extract<OracleEffectStep, { kind: 'discard' }>;
    const discardResult = applyDiscardStep(state, discardStep, ctx);
    if ((discardResult as any).applied === false) {
      return {
        applied: false,
        message: String((discardResult as any).message || `Skipped unless-sacrifices discard: ${step.raw}`),
        reason: String((discardResult as any).reason || 'player_choice_required'),
        state: (discardResult as any).state,
        options: (discardResult as any).options,
        innerStep: discardStep,
      };
    }
    return {
      applied: true,
      shouldApplyNestedSteps: false,
      state: (discardResult as any).state ?? state,
      log: [
        ...(((discardResult as any).log as string[]) || []),
        `Resolved unless-sacrifices step (${sacrificerId} discarded): ${step.raw}`,
      ],
    };
  }

  if (explicitChoice === 'decline') {
    return {
      applied: true,
      shouldApplyNestedSteps: true,
      log: [`Resolved unless-sacrifices step (${sacrificerId} declined to sacrifice): ${step.raw}`],
    };
  }

  return {
    applied: false,
    message: `Skipped unless-sacrifices step (player choice required): ${step.raw}`,
    reason: 'player_choice_required',
    options: {
      classification: 'player_choice',
      pending: true,
      metadata: {
        sacrificerId,
        candidateCount: candidates.length,
        what: whatText,
        haltForPlayerChoice: true,
      },
    },
  };
}

// Special-case handlers return only the new state. Record what actually left the battlefield, frozen
// before the removal, so "for each artifact sacrificed this way" and "that many" read the committed sacrifice.
function withCommittedSacrificeSubjects(
  ctx: OracleIRExecutionContext,
  before: GameState,
  result: BattlefieldStepHandlerResult,
): BattlefieldStepHandlerResult {
  const applied = result as any;
  if (!applied?.applied || !applied.state || Array.isArray(applied.committedSubjects) || applied.skipLedgerFlush) return result;
  const remaining = new Set(((applied.state.battlefield || []) as any[]).map((perm) => String(perm?.id || '').trim()));
  const removed = ((before.battlefield || []) as BattlefieldPermanent[])
    .filter((perm) => !remaining.has(String((perm as any)?.id || '').trim()));
  if (removed.length === 0) return result;
  return {
    ...applied,
    committedSubjects: snapshotBattlefieldRemoval(ctx, before, removed, 'sacrifice'),
    ...(Array.isArray(applied.lastSacrificedPermanents) ? {} : { lastSacrificedPermanents: removed }),
  };
}

// B39: Tajuru Preserver / Sigarda: opponents' effects can't make a protected player sacrifice.
export function applySacrificeStep(
  state: GameState,
  step: Extract<OracleEffectStep, { kind: 'sacrifice' }>,
  ctx: OracleIRExecutionContext
): BattlefieldStepHandlerResult {
  return withSacrificeCauseProtection(state, ctx.controllerId, (s) => applySacrificeStepUnprotected(s, step, ctx));
}

function applySacrificeStepUnprotected(
  state: GameState,
  step: Extract<OracleEffectStep, { kind: 'sacrifice' }>,
  ctx: OracleIRExecutionContext
): BattlefieldStepHandlerResult {
  const special = trySpecialSacrificeStep(state, step, ctx);
  if (special) return withCommittedSacrificeSubjects(ctx, state, special);
  // An answered optional "each opponent may sacrifice ..." with no selection is a decline: nothing is
  // sacrificed and the "who doesn't" follow-up sees an applied sacrifice of 0 (Fandaniel, Telophoroi Ascian).
  if (
    (step as any).optional === true
    && String((step.who as any)?.kind || '') === 'each_opponent'
    && (ctx.selectorContext as any)?.optionalSacrificeDeclined === true
  ) {
    return { applied: true, state, log: ['Declined to sacrifice: ' + step.raw], count: 0, lastSacrificedPermanents: [] } as BattlefieldStepHandlerResult;
  }
  const combatRole = tryApplyCombatRoleSacrificeStep(state, step, ctx);
  if (combatRole) return withCommittedSacrificeSubjects(ctx, state, combatRole);

  const whatTextBound = String((step.what as any)?.text || '').trim().toLowerCase();
  const theTypedMatch = whatTextBound.match(/^the (artifact|creature|enchantment|land|permanent|planeswalker)$/);
  if (theTypedMatch) {
    const wantedKind = String(theTypedMatch[1] || '');
    const boundIds = [
      ctx.targetPermanentId,
      ctx.targetCreatureId,
      ctx.selectorContext?.targetPermanentId,
      ctx.selectorContext?.targetCreatureId,
      ...(Array.isArray(ctx.selectorContext?.chosenObjectIds) ? ctx.selectorContext.chosenObjectIds : []),
    ].map((id) => String(id || '').trim()).filter(Boolean);
    const bfAll = [...((state.battlefield || []) as any[])];
    const targetPerm = boundIds
      .map((id) => bfAll.find((p) => String(p?.id || '').trim() === id))
      .find((p) => {
        if (!p) return false;
        if (wantedKind === 'permanent') return true;
        return new RegExp('\\b' + wantedKind + '\\b', 'i').test(String(p?.card?.type_line || p?.type_line || ''));
      });
    if (targetPerm) {
      const targetId = String(targetPerm.id || '').trim();
      const ownerId = String(targetPerm.owner || targetPerm.controller || ctx.controllerId || '').trim();
      const nextBf = bfAll.filter((p) => String(p?.id || '').trim() !== targetId);
      const gyCard = {
        ...(targetPerm?.card && typeof targetPerm.card === 'object' ? targetPerm.card : {}),
        id: String(targetPerm?.card?.id || targetId),
        name: String(targetPerm?.card?.name || targetPerm?.name || 'Permanent'),
        owner: ownerId,
        zone: 'graveyard',
      };
      const nextPlayers = (state.players || []).map((pl: any) => {
        if (String(pl?.id || '').trim() !== ownerId) return pl;
        return { ...pl, graveyard: [...(Array.isArray(pl?.graveyard) ? pl.graveyard : []), gyCard] };
      });
      const existingZones = (state as any).zones && typeof (state as any).zones === 'object' ? { ...(state as any).zones } : undefined;
      if (existingZones && existingZones[ownerId]) {
        existingZones[ownerId] = {
          ...existingZones[ownerId],
          graveyard: [...(Array.isArray(existingZones[ownerId].graveyard) ? existingZones[ownerId].graveyard : []), gyCard],
        };
      }
      return withCommittedSacrificeSubjects(ctx, state, {
        applied: true,
        state: { ...(state as any), battlefield: nextBf, players: nextPlayers, ...(existingZones ? { zones: existingZones } : {}) } as GameState,
        log: [ownerId + ' sacrifices ' + gyCard.name],
        count: 1,
        lastSacrificedPermanents: [targetPerm],
      });
    }
  }

  const battlefield = [...((state.battlefield || []) as BattlefieldPermanent[])];
  const enchantedSacrificeMatch = String(step.raw || '').match(
    /^enchanted permanent's controller sacrifices it$/i
  );
  if (enchantedSacrificeMatch) {
    const sourceId = String(ctx.sourceId || '').trim();
    const sourcePermanent = sourceId
      ? battlefield.find((perm: any) => String((perm as any)?.id || '').trim() === sourceId)
      : undefined;
    const attachedToId = String(
      (sourcePermanent as any)?.attachedTo || (sourcePermanent as any)?.enchanting || ''
    ).trim();
    const enchantedPermanent = attachedToId
      ? battlefield.find((perm: any) => String((perm as any)?.id || '').trim() === attachedToId)
      : undefined;
    if (!enchantedPermanent) {
      return {
        applied: false,
        message: `Skipped sacrifice (no deterministic target): ${step.raw}`,
        reason: 'no_deterministic_target',
      };
    }
    return sacrificeStepResult(ctx, state, [enchantedPermanent]);
  }

  const controllerSacrificesMatch = String(step.raw || '').match(
    /^that creature's controller sacrifices (?:it|that creature)$/i
  );
  if (controllerSacrificesMatch) {
    const contextualIds = buildContextualBattlefieldTargetIds(battlefield, ctx, false, 'creature');
    const creature = battlefield.find((perm: any) => {
      const permanentId = String((perm as any)?.id || '').trim();
      return contextualIds.includes(permanentId) && permanentMatchesType(perm, 'creature');
    });
    if (!creature) {
      return {
        applied: false,
        message: `Skipped sacrifice (no deterministic target): ${step.raw}`,
        reason: 'no_deterministic_target',
      };
    }

    return sacrificeStepResult(ctx, state, [creature]);
  }

  const sacrificeWhatTextEarly = extractSacrificeWhatText(step);
  const explicitTargetSacrificeMatch = sacrificeWhatTextEarly.match(
    /^target (creature(?: or planeswalker)?|permanent|artifact|enchantment|land|planeswalker)$/i,
  );
  if (explicitTargetSacrificeMatch) {
    const boundIds = collectBoundBattlefieldIds(ctx);
    if (boundIds.length === 0) {
      return {
        applied: false,
        message: `Skipped sacrifice (no deterministic target): ${step.raw}`,
        reason: 'no_deterministic_target',
      };
    }

    const typeWord = String(explicitTargetSacrificeMatch[1] || 'permanent').toLowerCase();
    const selected = battlefield.filter((perm: any) => {
      const permanentId = String((perm as any)?.id || '').trim();
      if (!boundIds.includes(permanentId)) return false;
      if (typeWord.includes('creature') && typeWord.includes('planeswalker')) {
        return permanentMatchesType(perm, 'creature') || permanentMatchesType(perm, 'planeswalker');
      }
      const typeFilter = parseSimplePermanentTypeFromText(typeWord) || 'permanent';
      return permanentMatchesType(perm, typeFilter);
    });
    if (selected.length === 0) {
      return {
        applied: false,
        message: `Skipped sacrifice (no deterministic target): ${step.raw}`,
        reason: 'no_deterministic_target',
      };
    }

    return sacrificeStepResult(ctx, state, selected);
  }

  const players = resolvePlayers(state, step.who, ctx);
  // "each player who <did something>" that matches nobody is a legal no-op, not an unsupported selector (Desolation).
  if (
    players.length === 0
    && (step.who as any)?.kind === 'raw'
    && /^each (?:player|opponent) who(?:se)?\b/i.test(String((step.who as any)?.text || '').trim())
  ) {
    return { applied: true, state, log: ['No player matches: ' + step.raw] };
  }
  if (players.length === 0) {
    const whoKind = String((step.who as { kind?: string } | undefined)?.kind || '');
    if (whoKind === 'any_number_of_target_players' || whoKind === 'any_number_of_target_opponents') {
      return {
        applied: true,
        state,
        log: [`No targets chosen: ${step.raw}`],
      };
    }
    return {
      applied: false,
      message: `Skipped sacrifice (unsupported player selector): ${step.raw}`,
      reason: 'unsupported_player_selector',
    };
  }

  const sacrificeWhatText = (() => {
    const direct = String((step.what as any)?.text || (step.what as any)?.raw || '').trim();
    if (direct) return direct;
    const rawMatch = String(step.raw || '').match(/(?:^then\s+)?sacrifice\s+(.+?)[.!?\s]*$/i);
    return rawMatch ? String(rawMatch[1] || '').trim() : '';
  })();
  const sacrificeWhat = { kind: 'raw', text: sacrificeWhatText } as const;
  if (/^any number of lands$/i.test(sacrificeWhatText)) {
    const chosenIds = collectBoundBattlefieldIds(ctx);
    const landPermanents = battlefield.filter((perm: any) => {
      if (!players.includes(String((perm as any)?.controller || '').trim())) return false;
      if (!permanentMatchesType(perm, 'land')) return false;
      const permanentId = String((perm as any)?.id || '').trim();
      return chosenIds.length === 0 || chosenIds.includes(permanentId);
    });
    const toSacrifice =
      chosenIds.length > 0
        ? landPermanents.filter((perm: any) => chosenIds.includes(String((perm as any)?.id || '').trim()))
        : landPermanents.slice(0, 1);
    if (toSacrifice.length === 0) {
      return {
        applied: false,
        message: `Skipped sacrifice (requires player choice): ${step.raw}`,
        reason: 'player_choice_required',
        options: { classification: 'player_choice' },
      };
    }
    return sacrificeStepResult(ctx, state, toSacrifice);
  }

  const stepIndex = ctx.currentStepIndex ?? 0;
  // Only the queue assigns a durable identity to a new prompt chain. A probe
  // with no submitted slots can complete only if every choice is forced.
  const plan = ctx.interactivePlayerChoices
    ? planSacrificeChoices(state, step, ctx, ctx.resolutionInputs ?? createResolutionInputs('probe'), stepIndex)
    : null;
  if (plan?.status === 'pending') {
    return {
      applied: false,
      message: `Choose permanents to sacrifice: ${step.raw}`,
      reason: 'player_choice_required',
      options: { classification: 'player_choice', metadata: { sacrificeChoiceIndex: stepIndex } },
    };
  }
  if (plan?.status === 'stale') {
    return {
      applied: false,
      message: `Sacrifice choices changed for ${plan.playerId}`,
      reason: 'impossible_action',
      options: { classification: 'invalid_input' },
    };
  }
  const parsed = plan ? null : parseSacrificeWhat(sacrificeWhat);
  const namedSelfReference = isNamedSelfSacrificeReference(sacrificeWhat, ctx);
  if (!plan && !parsed && !namedSelfReference) {
    return {
      applied: false,
      message: `Skipped sacrifice (unsupported object selector): ${step.raw}`,
      reason: 'unsupported_object_selector',
    };
  }

  const toRemove: BattlefieldPermanent[] = [];
  if (plan) {
    const byId = new Map(battlefield.map(permanent => [permanent.id, permanent]));
    for (const id of plan.selectedIds) toRemove.push(byId.get(id)!);
  }
  let needsChoice = false;
  const sourceId = String(ctx.sourceId || '').trim();

  const resolveContextualPermanents = (
    contextual: Extract<NonNullable<typeof parsed>, { readonly mode: 'contextual' }>
  ): BattlefieldPermanent[] => {
    const ids = buildContextualBattlefieldTargetIds(battlefield, ctx, contextual.plural, contextual.type);
    if (ids.length === 0) return [];

    const matches = battlefield.filter((perm: any) => {
      const permanentId = String((perm as any)?.id || '').trim();
      if (!ids.includes(permanentId)) return false;
      if (!players.includes(perm.controller)) return false;
      if (!permanentMatchesType(perm, contextual.type)) return false;
      if (contextual.tokenOnly && !(perm as any)?.isToken) return false;
      return true;
    });

    if (matches.length > 0 || !contextual.tokenOnly) {
      return matches;
    }

    return battlefield.filter((perm: any) => {
      const permanentId = String((perm as any)?.id || '').trim();
      if (!ids.includes(permanentId)) return false;
      if (!players.includes(perm.controller)) return false;
      return permanentMatchesType(perm, contextual.type);
    });
  };

  if (!plan && (namedSelfReference || parsed?.mode === 'self')) {
    const selfPermanent = sourceId
      ? battlefield.find((perm: any) => String((perm as any)?.id || '').trim() === sourceId)
      : undefined;

    if (!selfPermanent || !players.includes(selfPermanent.controller)) {
      if (sourceId && parsed?.mode === 'self') {
        return {
          applied: true,
          state,
          log: ['Source permanent already absent for sacrifice'],
        };
      }
      return {
        applied: false,
        message: `Skipped sacrifice (no deterministic target): ${step.raw}`,
        reason: 'no_deterministic_target',
      };
    }

    toRemove.push(selfPermanent);
  }

  if (parsed?.mode === 'choice_required') {
    const chosenIds = collectSacrificeChoiceBoundIds(battlefield, ctx);
    // "an artifact or creature of their choice": any listed type qualifies; no type word / "permanent" = any.
    const sacrificeTypeWords = Array.from(new Set(
      (sacrificeWhatText.match(/\b(creature|artifact|enchantment|land|planeswalker|battle)s?\b/gi) || [])
        .map((word) => word.toLowerCase().replace(/s$/, '')),
    ));
    const matchesSacrificeTypes = (perm: any) =>
      sacrificeTypeWords.length === 0 || sacrificeTypeWords.some((type) => permanentMatchesType(perm, type));
    const baseLimit = basePowerOrToughnessAtMostLimit(sacrificeWhatText);
    const meetsBaseLimit = (perm: any) =>
      baseLimit === null || permanentBasePowerOrToughnessAtMost(perm, baseLimit);
    const wantsAttacking = sacrificeRequiresAttackingCreature(sacrificeWhatText);
    if (
      /\b(?:two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|\d+)\s+(?:creatures?|permanents?|artifacts?|enchantments?|lands?)\b/i.test(
        sacrificeWhatText,
      )
    ) {
      return {
        applied: false,
        message: `Skipped sacrifice (requires player choice): ${step.raw}`,
        reason: 'player_choice_required',
        options: { classification: 'player_choice' },
      };
    }
    const pickOneForPlayer = (playerId: string): BattlefieldPermanent | undefined => {
      const sourceId = String(ctx.sourceId || '').trim();
      const matchesPlayer = (perm: any) =>
        String((perm as any)?.controller || '').trim() === playerId &&
        matchesSacrificeTypes(perm) &&
        meetsBaseLimit(perm) &&
        (!wantsAttacking || isPermanentAttackingForSacrifice(perm));

      const boundMatches = battlefield.filter((perm: any) => {
        const permanentId = String((perm as any)?.id || '').trim();
        return chosenIds.length > 0
          ? chosenIds.includes(permanentId) && matchesPlayer(perm)
          : matchesPlayer(perm);
      });
      const preferNonSource = (matches: BattlefieldPermanent[]) =>
        matches.find((perm: any) => String((perm as any)?.id || '').trim() !== sourceId) || matches[0];

      if (boundMatches.length > 0) return preferNonSource(boundMatches);

      const fallbackMatches = battlefield.filter((perm: any) => matchesPlayer(perm));
      return preferNonSource(fallbackMatches);
    };

    const whoKind = String((step.who as any)?.kind || '');
    const eachOpponentChoice =
      whoKind === 'each_opponent'
      && (
        step.optional === true
        || /\bof their choice\b/i.test(String(step.raw || ''))
        || /\bchooses?\b/i.test(String(step.raw || ''))
      );
    // "of their choice": each opponent picks. With more than one legal permanent the choice is real,
    // so never auto-pick one even when choices are not interactive (dry runs report the pending choice).
    const opponentHasRealChoice = eachOpponentChoice && chosenIds.length === 0 && players.some((playerId) => {
      const pid = String(playerId || '').trim();
      return battlefield.filter((perm: any) =>
        String((perm as any)?.controller || '').trim() === pid &&
        matchesSacrificeTypes(perm) &&
        meetsBaseLimit(perm) &&
        (!wantsAttacking || isPermanentAttackingForSacrifice(perm)),
      ).length > 1;
    });
    if (eachOpponentChoice && (ctx.interactivePlayerChoices === true || opponentHasRealChoice) && chosenIds.length === 0) {
      return {
        applied: false,
        message: `Skipped sacrifice (requires player choice): ${step.raw}`,
        reason: 'player_choice_required',
        options: { classification: 'player_choice' },
      };
    }
    const perTargetedPlayer =
      whoKind === 'each_player'
      || whoKind === 'each_opponent'
      || whoKind === 'any_number_of_target_players'
      || whoKind === 'any_number_of_target_opponents';
    if (perTargetedPlayer) {
      if (whoKind === 'each_opponent' && chosenIds.length > 0) {
        const selected = battlefield.filter((perm: any) => {
          const permanentId = String((perm as any)?.id || '').trim();
          const controller = String((perm as any)?.controller || '').trim();
          return chosenIds.includes(permanentId) && players.includes(controller);
        });
        if (selected.length === 0 && step.optional !== true) {
          return {
            applied: false,
            message: `Skipped sacrifice (requires player choice): ${step.raw}`,
            reason: 'player_choice_required',
            options: { classification: 'player_choice' },
          };
        }
        toRemove.push(...selected);
      } else {
      const perPlayer = players
        .map((playerId) => pickOneForPlayer(String(playerId || '').trim()))
        .filter((perm): perm is BattlefieldPermanent => Boolean(perm));
      if (perPlayer.length === 0) {
        return {
          applied: true,
          state,
          log: [`No matching permanents to sacrifice: ${step.raw}`],
        };
      }
      toRemove.push(...perPlayer);
      }
    } else {
      if (chosenIds.length === 0) {
        return {
          applied: false,
          message: `Skipped sacrifice (requires player choice): ${step.raw}`,
          reason: 'player_choice_required',
          options: { classification: 'player_choice' },
        };
      }

      const selected = battlefield.filter((perm: any) => {
        const permanentId = String((perm as any)?.id || '').trim();
        return (
          chosenIds.includes(permanentId) &&
          players.includes(String((perm as any)?.controller || '').trim()) &&
          matchesSacrificeTypes(perm) &&
          meetsBaseLimit(perm) &&
          (!wantsAttacking || isPermanentAttackingForSacrifice(perm))
        );
      });
      if (selected.length === 0) {
        return {
          applied: false,
          message: `Skipped sacrifice (requires player choice): ${step.raw}`,
          reason: 'player_choice_required',
          options: { classification: 'player_choice' },
        };
      }

      toRemove.push(...selected);
    }
  }

  if (parsed?.mode === 'contextual') {
    const contextualPermanents = resolveContextualPermanents(parsed);
    if (contextualPermanents.length === 0) {
      return {
        applied: false,
        message: `Skipped sacrifice (no deterministic target): ${step.raw}`,
        reason: 'no_deterministic_target',
      };
    }

    toRemove.push(...contextualPermanents);
  }

  if (parsed?.mode === 'attached_to_source' || parsed?.mode === 'attached_to_named') {
    const attachmentResolution = resolveAttachmentReferencePermanents(battlefield, parsed, players, ctx);
    if (attachmentResolution.requiresChoice) {
      return {
        applied: false,
        message: `Skipped sacrifice (requires player choice): ${step.raw}`,
        reason: 'player_choice_required',
        options: { classification: 'player_choice' },
      };
    }
    if (attachmentResolution.permanents.length === 0) {
      return {
        applied: false,
        message: `Skipped sacrifice (no deterministic target): ${step.raw}`,
        reason: 'no_deterministic_target',
      };
    }

    toRemove.push(...attachmentResolution.permanents);
  }

  if (parsed?.mode === 'created_with_source') {
    if (!sourceId) {
      return {
        applied: false,
        message: `Skipped sacrifice (no deterministic target): ${step.raw}`,
        reason: 'no_deterministic_target',
      };
    }

    const createdTokens = battlefield.filter((perm: any) => {
      if (!(perm as any)?.isToken) return false;
      if (!players.includes(perm.controller)) return false;
      return String((perm as any)?.createdBySourceId || '').trim() === sourceId;
    });

    toRemove.push(...createdTokens);
  }

  if (
    !namedSelfReference &&
    parsed &&
    (parsed.mode === 'count' || parsed.mode === 'all')
  ) {
    const effectiveCount = (() => {
      if (parsed.mode !== 'count') return 0;
      if (!parsed.usesVariableCount) return parsed.count;
      const xValue = Number((ctx as any).xValue);
      return Number.isFinite(xValue) ? Math.max(0, Math.floor(xValue)) : null;
    })();
    if (effectiveCount === null) {
      return {
        applied: false,
        message: `Skipped sacrifice (requires player choice): ${step.raw}`,
        reason: 'player_choice_required',
        options: { classification: 'player_choice' },
      };
    }

    for (const playerId of players) {
      const excludeSource = Boolean((parsed as any).excludeSource);
      const allowedTypes = Array.isArray((parsed as any).types) && (parsed as any).types.length > 0
        ? (parsed as any).types
        : [parsed.type];
      const subtype = String((parsed as any).subtype || '').trim().toLowerCase();
      const subtypesAny = Array.isArray((parsed as any).subtypesAny)
        ? (parsed as any).subtypesAny.map((entry: unknown) => String(entry || '').trim().toLowerCase()).filter(Boolean)
        : [];
      const excludeSubtype = String((parsed as any).excludeSubtype || '').trim().toLowerCase();
      const tokenOnly = Boolean((parsed as any).tokenOnly);
      const candidates = battlefield.filter(p => {
        if (p.controller !== playerId) return false;
        if (!allowedTypes.some(type => permanentMatchesType(p, type))) return false;
        if (tokenOnly && !(p as any)?.isToken) return false;
        if (subtype) {
          const typeLineLower = getExecutorTypeLineLower(p);
          if (!new RegExp(`(^|[^a-z])${subtype.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:s)?($|[^a-z])`, 'i').test(typeLineLower)) {
            return false;
          }
        }
        if (subtypesAny.length > 0) {
          const typeLineLower = getExecutorTypeLineLower(p);
          const matchesAny = subtypesAny.some((entry: string) =>
            new RegExp(`(^|[^a-z])${entry.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:s)?($|[^a-z])`, 'i').test(typeLineLower),
          );
          if (!matchesAny) return false;
        }
        if (excludeSubtype) {
          const typeLineLower = getExecutorTypeLineLower(p);
          if (new RegExp(`(^|[^a-z])${excludeSubtype.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:s)?($|[^a-z])`, 'i').test(typeLineLower)) {
            return false;
          }
        }
        if (excludeSource && sourceId && String((p as any)?.id || '').trim() === sourceId) return false;
        return true;
      });

      if (parsed.mode === 'all') {
        toRemove.push(...candidates);
        continue;
      }

      const resolveCountCandidates = (): BattlefieldPermanent[] => {
        if (!Boolean((parsed as any).greatestPowerAmongControlled)) return candidates;
        if (candidates.length === 0) return [];
        const readPower = (perm: BattlefieldPermanent): number => {
          const rawPower = readFilterPower(perm) ?? (perm as any)?.power ?? (perm as any)?.card?.power;
          const numeric = Number(rawPower);
          return Number.isFinite(numeric) ? numeric : 0;
        };
        const maxPower = Math.max(...candidates.map(readPower));
        return candidates.filter((perm) => readPower(perm) === maxPower);
      };

      const countCandidates = resolveCountCandidates();
      // B39 partial: with several players (each opponent / each player), one who controls fewer than N
      // sacrifices what they can (rule 701.21a) instead of blocking the whole step.
      if (countCandidates.length < effectiveCount && players.length > 1) {
        toRemove.push(...countCandidates);
        continue;
      }
      if (countCandidates.length < effectiveCount) {
        return {
          applied: false,
          message: `Skipped sacrifice (no deterministic target): ${step.raw}`,
          reason: 'no_deterministic_target',
        };
      }

      if (countCandidates.length > effectiveCount) {
        const chosenIds = collectBoundBattlefieldIds(ctx);
        if (chosenIds.length > 0) {
          const selected = countCandidates.filter((perm: any) =>
            chosenIds.includes(String((perm as any)?.id || '').trim())
          );
          if (selected.length >= effectiveCount) {
            toRemove.push(...selected.slice(0, effectiveCount));
            continue;
          }
        }
        needsChoice = true;
        break;
      }
      toRemove.push(...countCandidates.slice(0, effectiveCount));
    }
  }

  if (needsChoice) {
    return {
      applied: false,
      message: `Skipped sacrifice (requires player choice): ${step.raw}`,
      reason: 'player_choice_required',
      options: { classification: 'player_choice' },
    };
  }

  if (step.condition) {
    if (toRemove.length !== 1) {
      return {
        applied: false,
        message: `Skipped sacrifice (unsupported condition target shape): ${step.raw}`,
        reason: 'unsupported_condition',
      };
    }

    const conditionResult = evaluateBattlefieldObjectCondition(toRemove[0], step.condition);
    if (conditionResult === null) {
      return {
        applied: false,
        message: `Skipped sacrifice (unsupported condition evaluation): ${step.raw}`,
        reason: 'unsupported_condition',
      };
    }

    if (!conditionResult) {
      return {
        applied: false,
        message: `Skipped sacrifice (condition false): ${step.raw}`,
        reason: 'condition_false',
        options: { persist: false },
      };
    }
  }

  // "Sacrifice any number of ..." resolved from bound ids (no prompt plan) still counts what was chosen.
  const anyNumberChoice = parsed?.mode === 'choice_required' && /^any number of\b/i.test(sacrificeWhatText);
  return sacrificeStepResult(ctx, state, toRemove, !!plan || anyNumberChoice);
}
