// Extracted from oracleIRExecutorBattlefieldStepHandlers.ts.
// Cluster: applyTapOrUntapStep, applySkipNextUntapStep, applyOptionalUntapChoiceStep.
// Public entries: those three apply* functions.

import type { GameState, BattlefieldPermanent } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import type {
  BattlefieldStepHandlerResult,
  RecentBattlefieldRuntime,
} from './oracleIRExecutorBattlefieldStepTypes';
import { buildNameReferenceAliases } from './oracleIRExecutorBattlefieldNameAliases';
import { buildContextualBattlefieldTargetIds } from './oracleIRExecutorBattlefieldContextualTargets';
import { resolveDirectBattlefieldPermanents } from './oracleIRExecutorBattlefieldPermanentSelectors';
import {
  applyTapOrUntapToBattlefield,
  permanentMatchesType,
  resolveTapOrUntapTargetIds,
} from './oracleIRExecutorBattlefieldOps';
import { parseSimplePermanentTypeFromText } from './oracleIRExecutorBattlefieldParser';
import { resolveRecentlyMovedBattlefieldPermanents } from './oracleIRExecutorBattlefieldRecentlyMoved';
import { normalizeSelfReferenceText } from './oracleIRExecutorBattlefieldSelfReference';
import { isMassTapOrUntapSelectorText } from './oracleIRExecutorCreatureStepUtils';
import { trySpecialTapOrUntapStep } from './oracleIRExecutorSpecialTargetHandlers';
import { effectiveStepTarget } from './oracleIRExecutorExtendedTargetResolution';
import { resolvePlayers } from './oracleIRExecutorPlayerResolvePlayers';
import { tryApplyAnyNumberTapOrUntapStep } from './oracleIRExecutorTapAnyNumberSelection';
import { typeLineHasSubtype } from './oracleIRExecutorBattlefieldSubtypeUtils';
import { applySimultaneousTapToggle } from './oracleIR-handlers/oracleIRSimultaneousTapToggle';

export function applyTapOrUntapStep(
  state: GameState,
  step: Extract<OracleEffectStep, { kind: 'tap_or_untap' }>,
  ctx: OracleIRExecutionContext
): BattlefieldStepHandlerResult {
  if ((step as any).simultaneousToggleSecond) return applySimultaneousTapToggle(state, step, (current, instruction) => applyTapOrUntapStep(current, instruction, ctx));
  const special = trySpecialTapOrUntapStep(state, step, ctx);
  if (special) return special;
  const anyNumber = tryApplyAnyNumberTapOrUntapStep(state, step, ctx);
  if (anyNumber) return anyNumber;

  const effectiveTarget = effectiveStepTarget(step) || step.target;
  const targetText = String((effectiveTarget as any)?.text || '').trim().toLowerCase();
  const chosenTypeChoiceMatch = targetText.match(
    /^(?:all |each )?(other )?creatures?( you control)? of the creature type of your choice( you control)?$/i,
  );
  if (chosenTypeChoiceMatch) {
    const chosenType = String(ctx.selectorContext?.chosenCreatureType || (ctx as { chosenCreatureType?: string }).chosenCreatureType || '').trim().toLowerCase();
    if (!chosenType) {
      return {
        applied: false,
        message: `Skipped tap/untap (needs creature type choice): ${step.raw}`,
        reason: 'player_choice_required',
        options: { classification: 'player_choice', metadata: { haltForPlayerChoice: true } },
      };
    }
    const excludeSelf = Boolean(chosenTypeChoiceMatch[1]);
    const youOnly = Boolean(chosenTypeChoiceMatch[2] || chosenTypeChoiceMatch[3]);
    const controllerId = String(ctx.controllerId || '').trim();
    const sourceId = String(ctx.sourceId || '').trim();
    const matchingIds = ((state.battlefield || []) as BattlefieldPermanent[])
      .filter((perm: any) => {
        if (!permanentMatchesType(perm, 'creature')) return false;
        if (youOnly && String(perm?.controller || '').trim() !== controllerId) return false;
        if (excludeSelf && sourceId && String(perm?.id || '').trim() === sourceId) return false;
        return typeLineHasSubtype(perm, chosenType);
      })
      .map((perm: any) => String(perm?.id || '').trim())
      .filter(Boolean);
    const choice: 'tap' | 'untap' = step.mode ?? 'untap';
    return {
      applied: true,
      state: applyTapOrUntapToBattlefield(state, matchingIds, choice),
      log: [`${choice === 'tap' ? 'Tapped' : 'Untapped'} ${matchingIds.length} ${chosenType} creature(s)`],
    };
  }
  const compoundYouAndOpponent = targetText.match(
    /^(all|each) creatures? you control and (all|each) creatures? (?:target |that )?opponent controls$/i,
  );
  if (compoundYouAndOpponent) {
    const battlefield = (state.battlefield || []) as BattlefieldPermanent[];
    const yours = resolveDirectBattlefieldPermanents(
      battlefield,
      { kind: 'raw', text: 'all creatures you control' },
      ctx,
    );
    const theirs = resolveDirectBattlefieldPermanents(
      battlefield,
      { kind: 'raw', text: 'all creatures that opponent controls' },
      ctx,
    );
    const targetIds = [...new Set(
      [...yours, ...theirs]
        .map((perm: any) => String((perm as any)?.id || '').trim())
        .filter(Boolean),
    )];
    const choice: 'tap' | 'untap' = step.mode ?? 'untap';
    return {
      applied: true,
      state: applyTapOrUntapToBattlefield(state, targetIds, choice),
      log: [`${choice === 'tap' ? 'Tapped' : 'Untapped'} ${targetIds.length} permanent(s)`],
      ...(choice === 'tap'
        ? {
            lastTappedMatchingPermanentCount: targetIds.length,
            lastTappedMatchingPermanentIds: targetIds,
          }
        : {}),
    };
  }
  if (/^the chosen permanents you don't control$/i.test(targetText)
    || /^the chosen creatures$/i.test(targetText)) {
    const battlefield = (state.battlefield || []) as BattlefieldPermanent[];
    const chosenIds = Array.isArray(ctx.selectorContext?.chosenObjectIds)
      ? ctx.selectorContext.chosenObjectIds.map((id) => String(id || '').trim()).filter(Boolean)
      : [];
    const controllerId = String(ctx.controllerId || '').trim();
    const opponentsOnly = /you don't control$/i.test(targetText);
    const targetIds = battlefield
      .filter((perm: any) => {
        const permanentId = String((perm as any)?.id || '').trim();
        if (!chosenIds.includes(permanentId)) return false;
        if (!opponentsOnly) return true;
        return String((perm as any)?.controller || '').trim() !== controllerId;
      })
      .map((perm: any) => String((perm as any)?.id || '').trim())
      .filter(Boolean);
    if (targetIds.length === 0) {
      return {
        applied: true,
        state,
        log: ['No chosen permanents to tap/untap'],
        lastTappedMatchingPermanentCount: 0,
        lastTappedMatchingPermanentIds: [],
      };
    }
    const choice: 'tap' | 'untap' = step.mode ?? 'untap';
    return {
      applied: true,
      state: applyTapOrUntapToBattlefield(state, targetIds, choice),
      log: [`${choice === 'tap' ? 'Tapped' : 'Untapped'} ${targetIds.length} permanent(s)`],
      ...(choice === 'tap'
        ? {
            lastTappedMatchingPermanentCount: targetIds.length,
            lastTappedMatchingPermanentIds: targetIds,
          }
        : {}),
    };
  }
  const antecedentFollowUp = /^it$/i.test(targetText)
    && Array.isArray(ctx.lastAntecedentBattlefieldPermanentIds)
    && ctx.lastAntecedentBattlefieldPermanentIds.length > 0;
  if (
    /^(?:(?:each of )?those permanents|those creatures|them|they)$/i.test(targetText)
    || antecedentFollowUp
  ) {
    const battlefield = (state.battlefield || []) as BattlefieldPermanent[];
    const battlefieldIds = new Set(
      battlefield.map((perm: any) => String((perm as any)?.id || '').trim()).filter(Boolean),
    );
    const antecedentIds = [
      ...(Array.isArray(ctx.lastAntecedentBattlefieldPermanentIds)
        ? ctx.lastAntecedentBattlefieldPermanentIds
        : []),
      ...(Array.isArray(ctx.lastMovedBattlefieldPermanentIds)
        ? ctx.lastMovedBattlefieldPermanentIds
        : []),
    ]
      .map((id) => String(id || '').trim())
      .filter((id) => id && battlefieldIds.has(id));
    const targetIds = Array.from(new Set(antecedentIds));
    if (targetIds.length === 0) {
      return {
        applied: true,
        state,
        log: ['No permanents to tap/untap'],
        lastTappedMatchingPermanentCount: 0,
        lastTappedMatchingPermanentIds: [],
      };
    }
    const choice: 'tap' | 'untap' = step.mode ?? 'untap';
    return {
      applied: true,
      state: applyTapOrUntapToBattlefield(state, targetIds, choice),
      log: [`${choice === 'tap' ? 'Tapped' : 'Untapped'} ${targetIds.length} permanent(s)`],
      ...(choice === 'tap'
        ? {
            lastTappedMatchingPermanentCount: targetIds.length,
            lastTappedMatchingPermanentIds: targetIds,
          }
        : {}),
    };
  }

  let targetIds = resolveTapOrUntapTargetIds(state, effectiveTarget as any, ctx);
  if (/^this (?:creature|artifact|land|permanent|enchantment|equipment)$/i.test(targetText)) {
    const sourceId = String(ctx.sourceId || '').trim();
    const sourceOnBattlefield = sourceId
      && ((state.battlefield || []) as BattlefieldPermanent[]).some((perm: any) => String(perm?.id || '').trim() === sourceId);
    if (sourceOnBattlefield) targetIds = [sourceId];
  }
  if (/\bopponent controls\b/i.test(targetText)) {
    const sourceId = String(ctx.sourceId || '').trim();
    const controllerId = String(ctx.controllerId || '').trim();
    const chosenIds = Array.isArray(ctx.selectorContext?.chosenObjectIds)
      ? ctx.selectorContext.chosenObjectIds.map((id) => String(id || '').trim()).filter(Boolean)
      : [];
    const preferred = [
      ...chosenIds,
      String(ctx.targetCreatureId || '').trim(),
      String(ctx.targetPermanentId || '').trim(),
    ].filter(Boolean);
    const opponentIds = ((state.battlefield || []) as BattlefieldPermanent[])
      .filter((perm: any) => {
        const permanentId = String(perm?.id || '').trim();
        if (!preferred.includes(permanentId) || permanentId === sourceId) return false;
        return String(perm?.controller || '').trim() !== controllerId;
      })
      .map((perm: any) => String(perm?.id || '').trim())
      .filter(Boolean);
    if (opponentIds.length > 0) targetIds = opponentIds.slice(0, 1);
  }
  if (targetIds.length === 0) {
    const battlefield = (state.battlefield || []) as BattlefieldPermanent[];
    const directTargets = resolveDirectBattlefieldPermanents(battlefield, effectiveTarget as any, ctx);
    targetIds = directTargets
      .map((perm: any) => String((perm as any)?.id || '').trim())
      .filter(Boolean)
      .slice(0, /\btarget\b/.test(targetText) ? 1 : directTargets.length);
  }
  if (targetIds.length === 0 && /^(?:another|other)\s+target\b/.test(targetText)) {
    const battlefield = (state.battlefield || []) as BattlefieldPermanent[];
    const sourceId = String(ctx.sourceId || '').trim();
    const requiredType = parseSimplePermanentTypeFromText(targetText) || 'creature';
    const controllerId = String(ctx.controllerId || '').trim();
    const chosenIds = Array.isArray(ctx.selectorContext?.chosenObjectIds)
      ? ctx.selectorContext.chosenObjectIds.map(id => String(id || '').trim()).filter(Boolean)
      : [];
    const excludeIds = new Set(
      [sourceId, String(ctx.targetCreatureId || '').trim(), String(ctx.targetPermanentId || '').trim()].filter(Boolean)
    );
    const orderedCandidates = [
      ...chosenIds
        .map(id => battlefield.find((perm: any) => String((perm as any)?.id || '').trim() === id))
        .filter((perm): perm is BattlefieldPermanent => Boolean(perm)),
      ...battlefield.filter(
        (perm: any) =>
          String((perm as any)?.controller || '').trim() === controllerId &&
          permanentMatchesType(perm, requiredType as any)
      ),
    ];
    const seen = new Set<string>();
    for (const perm of orderedCandidates) {
      const permanentId = String((perm as any)?.id || '').trim();
      if (!permanentId || seen.has(permanentId) || excludeIds.has(permanentId)) continue;
      seen.add(permanentId);
      targetIds = [permanentId];
      break;
    }
  }
  if (targetIds.length === 0) {
    const isUpTo = /\bup to\b/i.test(`${targetText} ${String(step.raw || '')}`);
    if (isUpTo) {
      const battlefield = (state.battlefield || []) as BattlefieldPermanent[];
      const typePhrase = targetText.replace(/^up to (?:one|two|three|four|five|six|seven|eight|nine|ten|\d+)\s+/i, '').trim();
      const requiredType = parseSimplePermanentTypeFromText(typePhrase) || 'creature';
      const hasLegalCandidate = battlefield.some((perm: any) => permanentMatchesType(perm, requiredType as any));
      if (!hasLegalCandidate) {
        return {
          applied: true,
          state,
          log: ['Chose no permanents to tap/untap (up to N)'],
          lastTappedMatchingPermanentCount: 0,
          lastTappedMatchingPermanentIds: [],
        };
      }
    }
    const massFromTarget = isMassTapOrUntapSelectorText(targetText);
    const massFromRaw = isMassTapOrUntapSelectorText(
      String(step.raw || '').replace(/^target (?:player|opponent)\s+/i, ''),
    );
    if (massFromTarget || (massFromRaw && !/\btarget\b/i.test(targetText))) {
      return {
        applied: true,
        state,
        log: ['No permanents to tap/untap'],
        lastTappedMatchingPermanentCount: 0,
        lastTappedMatchingPermanentIds: [],
      };
    }
    if (/^(?:equipped creature|enchanted (?:creature|land|permanent))$/i.test(targetText.trim())) {
      return { applied: true, state, log: ['Attachment has no attached permanent to tap/untap'], lastTappedMatchingPermanentCount: 0, lastTappedMatchingPermanentIds: [] };
    }
    const trimmedTarget = targetText.trim();
    const srcNameLower = String(ctx.sourceName || '').trim().toLowerCase();
    const isSelfRef = /^(?:this (?:permanent|creature|artifact|land|enchantment|planeswalker|vehicle)|it|~)$/i.test(trimmedTarget)
      || (Boolean(srcNameLower) && trimmedTarget.toLowerCase() === srcNameLower);
    const srcId = String(ctx.sourceId || '').trim();
    const srcOnBoard = Boolean(srcId) && ((state.battlefield || []) as any[]).some((p: any) => String(p?.id || '').trim() === srcId);
    if (isSelfRef && !srcOnBoard) {
      return { applied: true, state, log: ['Source permanent is no longer on the battlefield to tap/untap'], lastTappedMatchingPermanentCount: 0, lastTappedMatchingPermanentIds: [] };
    }
    return {
      applied: false,
      message: `Skipped tap/untap (no deterministic target): ${step.raw}`,
      reason: 'no_deterministic_target',
    };
  }

  const currentTargets = ((state.battlefield || []) as any[]).filter((perm: any) =>
    targetIds.includes(String(perm?.id || '').trim())
  );
  const choice: 'tap' | 'untap' =
    step.mode ?? ctx.tapOrUntapChoice ?? (currentTargets.some((perm: any) => Boolean(perm?.tapped)) ? 'untap' : 'tap');

  return {
    applied: true,
    state: applyTapOrUntapToBattlefield(state, targetIds, choice),
    log: [`${choice === 'tap' ? 'Tapped' : 'Untapped'} ${targetIds.length} permanent(s)`],
    // "Untap two target creatures. Each of them gets +1/+1" (Hope and Glory): the targets are the antecedent.
    ...(/\btarget\b/i.test(targetText) ? { lastAntecedentBattlefieldPermanentIds: targetIds } : {}),
    ...(choice === 'tap'
      ? {
          lastTappedMatchingPermanentCount: targetIds.length,
          lastTappedMatchingPermanentIds: targetIds,
        }
      : {}),
  };
}

/**
 * Mirrors IR "doesn't untap during its controller's next untap step" markers onto the
 * permanent-level doesntUntapNextTurn flag that the server untap step already honors.
 */
export function applySkipNextUntapStep(
  state: GameState,
  step: Extract<OracleEffectStep, { kind: 'skip_next_untap' }>,
  ctx: OracleIRExecutionContext,
  runtime?: RecentBattlefieldRuntime
): BattlefieldStepHandlerResult {
  const result: any = applySkipNextUntapStepMarkers(state, step, ctx, runtime);
  if (!result?.applied || !Array.isArray(result?.state?.battlefield)) return result;
  const marked = (perm: any) => Array.isArray(perm?.temporaryEffects)
    && perm.temporaryEffects.some((e: any) => /doesnt-untap-next-untap-step$/.test(String(e?.id || '')));
  const before = new Map(((state.battlefield || []) as any[]).map((p: any) => [String(p?.id || ''), p]));
  const battlefield = result.state.battlefield.map((perm: any) => {
    const prev: any = before.get(String(perm?.id || ''));
    const prevCount = Array.isArray(prev?.temporaryEffects) ? prev.temporaryEffects.length : 0;
    const grew = Array.isArray(perm?.temporaryEffects) && perm.temporaryEffects.length > prevCount;
    return grew && marked(perm) && perm.doesntUntapNextTurn !== true ? { ...perm, doesntUntapNextTurn: true } : perm;
  });
  return { ...result, state: { ...result.state, battlefield } };
}

function applySkipNextUntapStepMarkers(
  state: GameState,
  step: Extract<OracleEffectStep, { kind: 'skip_next_untap' }>,
  ctx: OracleIRExecutionContext,
  runtime?: RecentBattlefieldRuntime
): BattlefieldStepHandlerResult {
  const battlefield = (state.battlefield || []) as BattlefieldPermanent[];
  const targetTextRaw = String((step.target as any)?.text || step.raw || '').trim();
  const targetTextLower = targetTextRaw.toLowerCase();

  if (
    /^(?:each opponent|each player|you)$/i.test(targetTextLower)
    || /^(?:each opponent|each player) skips their next untap step$/i.test(String(step.raw || '').trim())
    || /^skip the untap step of that turn$/i.test(String(step.raw || '').trim())
  ) {
    const who = /^you$/i.test(targetTextLower) || /skip the untap step of that turn/i.test(String(step.raw || ''))
      ? { kind: 'you' as const }
      : /each opponent/i.test(`${targetTextLower} ${String(step.raw || '')}`)
        ? { kind: 'each_opponent' as const }
        : { kind: 'each_player' as const };
    const playerIds = resolvePlayers(state, who, ctx);
    if (playerIds.length === 0) {
      return {
        applied: false,
        message: `Skipped next untap step (no matching players): ${step.raw}`,
        reason: 'no_deterministic_target',
      };
    }
    const stateAny = state as any;
    stateAny.skipNextUntapStepByPlayer = { ...(stateAny.skipNextUntapStepByPlayer || {}) };
    for (const playerId of playerIds) {
      stateAny.skipNextUntapStepByPlayer[playerId] = true;
    }
    return {
      applied: true,
      state: stateAny as GameState,
      log: playerIds.map((playerId) => `${playerId} skips their next untap step`),
    };
  }

  if (
    /^(?:that|target)\s+player$/i.test(targetTextLower) ||
    /^(?:target player|that player)\s+skips\s+their\s+next\s+untap\s+step\.?$/i.test(targetTextLower)
  ) {
    const playerId = String(
      ctx.selectorContext?.targetPlayerId ||
      ctx.selectorContext?.thatPlayerId ||
      (step.target as any)?.playerId ||
      ''
    ).trim();
    if (!playerId) {
      return {
        applied: false,
        message: `Skipped next untap step (no target player): ${step.raw}`,
        reason: 'no_deterministic_target',
      };
    }
    const stateAny = state as any;
    stateAny.skipNextUntapStepByPlayer = stateAny.skipNextUntapStepByPlayer || {};
    stateAny.skipNextUntapStepByPlayer[playerId] = true;
    return {
      applied: true,
      state: stateAny as GameState,
      log: [`${playerId} skips their next untap step`],
    };
  }

  if (/^those creatures(?: don't untap|$)/i.test(targetTextLower)) {
    const contextualIds = buildContextualBattlefieldTargetIds(battlefield, ctx, true);
    const antecedentIds = [
      ...(Array.isArray(ctx.lastAntecedentBattlefieldPermanentIds) ? ctx.lastAntecedentBattlefieldPermanentIds : []),
      ...(Array.isArray(ctx.lastMovedBattlefieldPermanentIds) ? ctx.lastMovedBattlefieldPermanentIds : []),
    ]
      .map((id) => String(id || '').trim())
      .filter(Boolean);
    const targetIds = Array.from(new Set([...contextualIds, ...antecedentIds])).filter((id) =>
      battlefield.some((perm: any) => String((perm as any)?.id || '').trim() === id)
    );
    if (targetIds.length > 0) {
      const targetIdSet = new Set(targetIds);
      const nextBattlefield = battlefield.map((perm: any) => {
        const permanentId = String((perm as any)?.id || '').trim();
        if (!targetIdSet.has(permanentId)) return perm;
        const existingEffects = Array.isArray((perm as any)?.temporaryEffects)
          ? [...(perm as any).temporaryEffects]
          : [];
        existingEffects.push({
          id: `${permanentId}:temp:${existingEffects.length + 1}:doesnt-untap-next-untap-step`,
          description: "doesn't untap during their controllers' next untap steps",
          expiresAt: 'leaves_battlefield',
          expiresOnControllerTurn: String((perm as any)?.controller || '').trim() || undefined,
          sourceId: String(ctx.sourceId || '').trim() || undefined,
          sourceName: String(ctx.sourceName || '').trim() || undefined,
        } as any);
        return { ...perm, temporaryEffects: existingEffects } as any;
      });
      return {
        applied: true,
        state: { ...(state as any), battlefield: nextBattlefield } as GameState,
        log: [`Marked ${targetIds.length} creature(s) to skip their next untap step`],
      };
    }
  }

  if (/^creatures and lands target opponent controls(?: don't untap during their next untap step)?$/i.test(targetTextLower)) {
    const opponentId = String(ctx.selectorContext?.targetOpponentId || ctx.selectorContext?.targetPlayerId || 'p2').trim();
    const targetIds = battlefield
      .filter((perm: any) => {
        if (String((perm as any)?.controller || '').trim() !== opponentId) return false;
        return permanentMatchesType(perm, 'creature') || permanentMatchesType(perm, 'land');
      })
      .map((perm: any) => String((perm as any)?.id || '').trim())
      .filter(Boolean);
    if (targetIds.length > 0) {
      const targetIdSet = new Set(targetIds);
      const nextBattlefield = battlefield.map((perm: any) => {
        const permanentId = String((perm as any)?.id || '').trim();
        if (!targetIdSet.has(permanentId)) return perm;
        const existingEffects = Array.isArray((perm as any)?.temporaryEffects)
          ? [...(perm as any).temporaryEffects]
          : [];
        existingEffects.push({
          id: `${permanentId}:temp:${existingEffects.length + 1}:doesnt-untap-next-untap-step`,
          description: "doesn't untap during their next untap step",
          expiresAt: 'leaves_battlefield',
          expiresOnControllerTurn: opponentId || undefined,
          sourceId: String(ctx.sourceId || '').trim() || undefined,
          sourceName: String(ctx.sourceName || '').trim() || undefined,
        } as any);
        return { ...perm, temporaryEffects: existingEffects } as any;
      });
      return {
        applied: true,
        state: { ...(state as any), battlefield: nextBattlefield } as GameState,
        log: [`Marked ${targetIds.length} permanent(s) to skip their next untap step`],
      };
    }
  }

  if (/^lands target player controls(?: don't untap during their next untap step)?$/i.test(targetTextLower)) {
    const playerId = String(
      ctx.selectorContext?.targetPlayerId || ctx.selectorContext?.targetOpponentId || 'p2'
    ).trim();
    const targetIds = battlefield
      .filter(
        (perm: any) =>
          String((perm as any)?.controller || '').trim() === playerId && permanentMatchesType(perm, 'land')
      )
      .map((perm: any) => String((perm as any)?.id || '').trim())
      .filter(Boolean);
    if (targetIds.length === 0) {
      return { applied: true, state, log: ['No lands for target player to skip untap'] };
    }
    const targetIdSet = new Set(targetIds);
    const nextBattlefield = battlefield.map((perm: any) => {
      const permanentId = String((perm as any)?.id || '').trim();
      if (!targetIdSet.has(permanentId)) return perm;
      const existingEffects = Array.isArray((perm as any)?.temporaryEffects)
        ? [...(perm as any).temporaryEffects]
        : [];
      existingEffects.push({
        id: `${permanentId}:temp:${existingEffects.length + 1}:doesnt-untap-next-untap-step`,
        description: "doesn't untap during their controller's next untap step",
        expiresAt: 'leaves_battlefield',
        expiresOnControllerTurn: playerId || undefined,
        sourceId: String(ctx.sourceId || '').trim() || undefined,
        sourceName: String(ctx.sourceName || '').trim() || undefined,
      } as any);
      return { ...perm, temporaryEffects: existingEffects } as any;
    });
    return {
      applied: true,
      state: { ...(state as any), battlefield: nextBattlefield } as GameState,
      log: [`Marked ${targetIds.length} land(s) to skip their next untap step`],
    };
  }

  const recentTargets = resolveRecentlyMovedBattlefieldPermanents(battlefield, step.target as any, runtime);
  const directTargets =
    recentTargets.length > 0
      ? []
      : resolveDirectBattlefieldPermanents(battlefield, step.target as any, ctx);
  const targetIds = Array.from(
    new Set(
      [...recentTargets, ...directTargets]
        .map((perm: any) => String((perm as any)?.id || '').trim())
        .filter(Boolean)
    )
  );

  if (targetIds.length === 0) {
    return {
      applied: false,
      message: `Skipped next untap prevention (no deterministic target): ${step.raw}`,
      reason: 'no_deterministic_target',
    };
  }

  if (targetIds.length > 1 && /^target\b/i.test(String((step.target as any)?.text || '').trim())) {
    return {
      applied: false,
      message: `Skipped next untap prevention (needs player choice): ${step.raw}`,
      reason: 'player_choice_required',
      options: { classification: 'player_choice' },
    };
  }

  const targetIdSet = new Set(targetIds);
  const nextBattlefield = battlefield.map((perm: any) => {
    const permanentId = String((perm as any)?.id || '').trim();
    if (!targetIdSet.has(permanentId)) return perm;

    const existingEffects = Array.isArray((perm as any)?.temporaryEffects)
      ? [...(perm as any).temporaryEffects]
      : [];
    existingEffects.push({
      id: `${permanentId}:temp:${existingEffects.length + 1}:doesnt-untap-next-untap-step`,
      description: "doesn't untap during your next untap step",
      expiresAt: 'leaves_battlefield',
      expiresOnControllerTurn: String((perm as any)?.controller || '').trim() || undefined,
      sourceId: String(ctx.sourceId || '').trim() || undefined,
      sourceName: String(ctx.sourceName || '').trim() || undefined,
    } as any);

    return {
      ...perm,
      temporaryEffects: existingEffects,
    } as any;
  });

  return {
    applied: true,
    state: { ...(state as any), battlefield: nextBattlefield } as GameState,
    log: [`Marked ${targetIds.length} permanent(s) to skip their next untap step`],
  };
}

export function applyOptionalUntapChoiceStep(
  state: GameState,
  step: Extract<OracleEffectStep, { kind: 'optional_untap_choice' }>,
  ctx: OracleIRExecutionContext
): BattlefieldStepHandlerResult {
  const battlefield = (state.battlefield || []) as BattlefieldPermanent[];
  const targetText = String((step.target as any)?.text || (step.target as any)?.raw || '').trim();
  const sourceId = String(ctx.sourceId || '').trim();
  const sourcePermanent = sourceId
    ? battlefield.find((perm: any) => String((perm as any)?.id || '').trim() === sourceId)
    : undefined;
  const normalizedTarget = normalizeSelfReferenceText(targetText);
  const sourceNames = new Set(
    [String(ctx.sourceName || ''), String((ctx as any).cardName || '')]
      .flatMap(value => buildNameReferenceAliases(value))
      .filter(Boolean)
  );
  const nameMatchedTarget =
    normalizedTarget.length > 0 &&
    (sourceNames.has(normalizedTarget) ||
      [...sourceNames].some((alias) => normalizedTarget.includes(alias) || alias.includes(normalizedTarget)));
  const selfReference =
    /^(?:this\s+(?:creature|artifact|land|permanent|vehicle)|it)$/i.test(targetText) ||
    (normalizedTarget.length > 0 && sourceNames.has(normalizedTarget)) ||
    nameMatchedTarget;

  const targets = selfReference && sourcePermanent
    ? [sourcePermanent]
    : resolveDirectBattlefieldPermanents(battlefield, step.target as any, ctx);
  const targetIds = Array.from(new Set(
    targets.map((perm: any) => String((perm as any)?.id || '').trim()).filter(Boolean)
  ));

  if (targetIds.length === 0) {
    return {
      applied: false,
      message: `Skipped optional untap choice registration (no deterministic target): ${step.raw}`,
      reason: 'no_deterministic_target',
    };
  }

  if (targetIds.length > 1) {
    return {
      applied: false,
      message: `Skipped optional untap choice registration (needs player choice): ${step.raw}`,
      reason: 'player_choice_required',
      options: { classification: 'player_choice' },
    };
  }

  const targetIdSet = new Set(targetIds);
  const nextBattlefield = battlefield.map((perm: any) => {
    const permanentId = String((perm as any)?.id || '').trim();
    if (!targetIdSet.has(permanentId)) return perm;
    return {
      ...perm,
      optionalUntapChoice: true,
      optionalUntapChoiceSourceId: String(ctx.sourceId || '').trim() || undefined,
      optionalUntapChoiceSourceName: String(ctx.sourceName || '').trim() || undefined,
    } as any;
  });

  return {
    applied: true,
    state: { ...(state as any), battlefield: nextBattlefield } as GameState,
    log: [`Registered optional untap choice for ${targetIds.length} permanent(s)`],
  };
}

