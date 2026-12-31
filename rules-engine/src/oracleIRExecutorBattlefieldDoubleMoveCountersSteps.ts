// Extracted from oracleIRExecutorBattlefieldStepHandlers.ts.
// Cluster: applyDoubleCountersStep, applyMoveCountersStep.
// Public entries: applyDoubleCountersStep, applyMoveCountersStep.

import type { GameState, BattlefieldPermanent } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import { getSourceLastKnownPermanent } from './oracleIRExecutorSourceLastKnown';
import type {
  BattlefieldStepHandlerResult,
  RecentBattlefieldRuntime,
} from './oracleIRExecutorBattlefieldStepTypes';
import { buildContextualBattlefieldTargetIds } from './oracleIRExecutorBattlefieldContextualTargets';
import { normalizeBattlefieldTargetReferenceText } from './oracleIRExecutorBattlefieldTargetReferenceText';
import { resolveDirectBattlefieldPermanents } from './oracleIRExecutorBattlefieldPermanentSelectors';
import { collectBoundBattlefieldIds } from './oracleIRExecutorBattlefieldBoundIds';
import { quantityToNumber } from './oracleIRExecutorPlayerUtils';
import {
  trySpecialDoubleCountersStep,
  trySpecialMoveCountersStep,
} from './oracleIRExecutorSpecialTargetHandlers';
import { effectiveStepTarget } from './oracleIRExecutorExtendedTargetResolution';
import { resolveTargetedCounterMoveAmountChoice } from './oracleIRExecutorMoveCountersAmountChoice';

export function applyDoubleCountersStep(
  state: GameState,
  step: Extract<OracleEffectStep, { kind: 'double_counters' }>,
  ctx: OracleIRExecutionContext
): BattlefieldStepHandlerResult {
  const special = trySpecialDoubleCountersStep(state, step, ctx);
  if (special) return special;

  const battlefield = [...((state.battlefield || []) as BattlefieldPermanent[])];
  const effectiveTarget = effectiveStepTarget(step);
  const targetTextLower = String((effectiveTarget as any)?.text || step.raw || '').trim().toLowerCase();
  if (/^each of them$/i.test(targetTextLower) || /^double the number of \+1\/\+1 counters on each of them$/i.test(String(step.raw || ''))) {
    const contextualIds = buildContextualBattlefieldTargetIds(battlefield, ctx, true);
    const antecedentIds = [
      ...(Array.isArray(ctx.lastAntecedentBattlefieldPermanentIds) ? ctx.lastAntecedentBattlefieldPermanentIds : []),
      ...(Array.isArray(ctx.lastMovedBattlefieldPermanentIds) ? ctx.lastMovedBattlefieldPermanentIds : []),
    ]
      .map((id) => String(id || '').trim())
      .filter(Boolean);
    const wantedIds = new Set([...contextualIds, ...antecedentIds]);
    const targets = battlefield.filter((perm: any) => wantedIds.has(String((perm as any)?.id || '').trim()));
    if (targets.length > 0) {
      const specificCounter = String(step.counter || '').trim();
      const targetIds = new Set(targets.map((target: any) => String(target?.id || '').trim()).filter(Boolean));
      let doubledKinds = 0;
      let changedTargets = 0;
      const nextBattlefield = battlefield.map((perm: any) => {
        const permanentId = String((perm as any)?.id || '').trim();
        if (!targetIds.has(permanentId)) return perm;
        const counters = { ...(((perm as any)?.counters || {}) as Record<string, number>) };
        let changedThisTarget = false;
        for (const [counterName, rawCount] of Object.entries(counters)) {
          if (specificCounter && counterName !== specificCounter) continue;
          const count = Number(rawCount);
          if (!Number.isFinite(count) || count <= 0) continue;
          counters[counterName] = count * 2;
          doubledKinds += 1;
          changedThisTarget = true;
        }
        if (!changedThisTarget) return perm;
        changedTargets += 1;
        return { ...perm, counters } as any;
      });
      return {
        applied: true,
        state: { ...(state as any), battlefield: nextBattlefield } as GameState,
        log: [
          doubledKinds > 0
            ? `Doubled counters on ${changedTargets} permanent(s)`
            : 'No counters to double on contextual permanents',
        ],
      };
    }
  }

  const targets = resolveDirectBattlefieldPermanents(battlefield, effectiveTarget as any, ctx);
  if (targets.length === 0) {
    return {
      applied: false,
      message: `Skipped double counters (no deterministic target): ${step.raw}`,
      reason: 'no_deterministic_target',
    };
  }

  const specificCounter = String(step.counter || '').trim();
  const targetIds = new Set(targets.map((target: any) => String(target?.id || '').trim()).filter(Boolean));
  let doubledKinds = 0;
  let changedTargets = 0;

  for (let index = 0; index < battlefield.length; index += 1) {
    const target = battlefield[index] as any;
    const targetId = String(target?.id || '').trim();
    if (!targetIds.has(targetId)) continue;

    const counters = { ...((target?.counters || {}) as Record<string, number>) };
    let changedThisTarget = false;
    for (const [counterName, rawCount] of Object.entries(counters)) {
      if (specificCounter && counterName !== specificCounter) continue;
      const count = Number(rawCount);
      if (!Number.isFinite(count) || count <= 0) continue;
      counters[counterName] = count * 2;
      doubledKinds += 1;
      changedThisTarget = true;
    }

    if (changedThisTarget) {
      battlefield[index] = {
        ...target,
        counters,
      } as any;
      changedTargets += 1;
    }
  }

  return {
    applied: true,
    state: {
      ...(state as any),
      battlefield,
    } as GameState,
    log: [
      doubledKinds > 0
        ? specificCounter
          ? `Doubled ${specificCounter} counter(s) on ${changedTargets} permanent(s)`
          : `Doubled ${doubledKinds} counter kind(s) across ${changedTargets} permanent(s)`
        : specificCounter
          ? `No ${specificCounter} counters to double on the resolved permanents`
          : `No counters to double on the resolved permanents`,
    ],
  };
}

export function applyMoveCountersStep(
  state: GameState,
  step: Extract<OracleEffectStep, { kind: 'move_counters' }>,
  ctx: OracleIRExecutionContext,
  runtime?: RecentBattlefieldRuntime
): BattlefieldStepHandlerResult {
  const amountChoice = resolveTargetedCounterMoveAmountChoice(state, step, ctx);
  if (amountChoice) return amountChoice;
  const special = trySpecialMoveCountersStep(state, step, ctx, runtime);
  if (special) return special;

  const battlefield = [...((state.battlefield || []) as BattlefieldPermanent[])];
  const fromText =
    step.from?.kind === 'raw' ? normalizeBattlefieldTargetReferenceText(String(step.from.text || '')).toLowerCase() : '';
  const toText =
    step.to?.kind === 'raw' ? normalizeBattlefieldTargetReferenceText(String(step.to.text || '')).toLowerCase() : '';

  const transferCountersBetweenSnapshots = (
    fromCounters: Record<string, number>,
    toPermanentIndex: number,
    requestedCounter: string,
    amountIsAll: boolean,
    fixedAmount: number | null
  ): BattlefieldStepHandlerResult | null => {
    const toPermanent: any = battlefield[toPermanentIndex] || {};
    const toCounters: Record<string, number> = { ...((toPermanent.counters || {}) as Record<string, number>) };
    let moved = 0;
    for (const [counterName, rawCount] of Object.entries(fromCounters)) {
      if (requestedCounter && counterName !== requestedCounter) continue;
      const available = Math.max(0, Number(rawCount) || 0);
      if (available <= 0) continue;
      const remaining = amountIsAll ? available : Math.max(0, (Number(fixedAmount) || 0) - moved);
    if (!amountIsAll && remaining <= 0) break;
    const moveCount = amountIsAll ? available : Math.min(available, remaining);
      if (moveCount <= 0) continue;
      fromCounters[counterName] = available - moveCount;
      if (fromCounters[counterName] <= 0) delete fromCounters[counterName];
      toCounters[counterName] = Math.max(0, Number(toCounters[counterName]) || 0) + moveCount;
      moved += moveCount;
    }
    if (moved <= 0) {
      return { applied: true, state, log: ['No counters to move'] };
    }
    battlefield[toPermanentIndex] = { ...toPermanent, counters: toCounters };
    return {
      applied: true,
      state: { ...(state as any), battlefield } as GameState,
      log: [`Moved ${moved} counter(s) onto ${String(toPermanent?.name || toPermanent?.id || 'target')}`],
    };
  };

  if (fromText === 'it' && /^this (?:creature|permanent)$/.test(toText)) {
    const sourceId = String(ctx.sourceId || '').trim();
    const toIndex = battlefield.findIndex((perm: any) => String(perm?.id || '').trim() === sourceId);
    const requestedCounter = String(step.counter || '').trim();
    const amountIsAll = (step.amount as any)?.kind === 'all';
    const fixedAmount = amountIsAll ? null : quantityToNumber(step.amount as any, ctx);

    if (toIndex >= 0) {
      const referencedId = String(
        ctx.targetCreatureId || ctx.targetPermanentId || ctx.selectorContext?.targetCreatureId || ''
      ).trim();
      const onBattlefieldFromIndex = referencedId
        ? battlefield.findIndex((perm: any) => String(perm?.id || '').trim() === referencedId)
        : -1;
      if (onBattlefieldFromIndex >= 0 && onBattlefieldFromIndex !== toIndex) {
        const fromCounters = {
          ...(((battlefield[onBattlefieldFromIndex] as any)?.counters || {}) as Record<string, number>),
        };
        const transferred = transferCountersBetweenSnapshots(
          fromCounters,
          toIndex,
          requestedCounter,
          amountIsAll,
          fixedAmount
        );
        if (transferred) {
          if (transferred.applied && transferred.state) {
            const nextBattlefield = [...(((transferred.state as any).battlefield || []) as any[])];
            nextBattlefield[onBattlefieldFromIndex] = {
              ...(nextBattlefield[onBattlefieldFromIndex] as any),
              counters: fromCounters,
            };
            return {
              ...transferred,
              state: { ...(transferred.state as any), battlefield: nextBattlefield } as GameState,
            };
          }
          return transferred;
        }
      } else {
        const sacrificed = [
          ...(Array.isArray(runtime?.lastSacrificedPermanents) ? runtime.lastSacrificedPermanents : []),
          ...(Array.isArray((ctx as any).lastSacrificedPermanents) ? (ctx as any).lastSacrificedPermanents : []),
        ];
        const snapshot = sacrificed.length === 1 ? sacrificed[0] : null;
        if (snapshot) {
          const fromCounters = { ...(((snapshot as any)?.counters || {}) as Record<string, number>) };
          const transferred = transferCountersBetweenSnapshots(
            fromCounters,
            toIndex,
            requestedCounter,
            amountIsAll,
            fixedAmount
          );
          if (transferred) return transferred;
        }
      }
    }
  }

  // Self-sourced moves: "move a +1/+1 counter from this creature onto target creature" (Simic
  // Fluxmage) uses the live source; "put its counters on target creature" after the source died
  // (Spiteful Squad) moves its last-known counters (CR 608.2h).
  if (/^(?:it|this (?:creature|permanent))$/.test(fromText)) {
    const lastKnownSource = getSourceLastKnownPermanent(state, ctx);
    const selfSourceId = String(ctx.sourceId || '').trim();
    const liveSourceIndex = !lastKnownSource && selfSourceId && /^this /.test(fromText)
      ? battlefield.findIndex((perm: any) => String(perm?.id || '').trim() === selfSourceId)
      : -1;
    const fromObject: any = lastKnownSource ?? (liveSourceIndex >= 0 ? battlefield[liveSourceIndex] : null);
    if (fromObject) {
      const selfTo = resolveDirectBattlefieldPermanents(battlefield, step.to as any, ctx);
      const selfToId = selfTo.length === 1 ? String((selfTo[0] as any)?.id || '').trim() : '';
      const selfToIndex = selfToId
        ? battlefield.findIndex((perm: any) => String(perm?.id || '').trim() === selfToId)
        : -1;
      if (selfToIndex >= 0 && selfToIndex === liveSourceIndex) {
        return { applied: true, state, log: ['Source and destination are the same permanent (CR 122.5)'] };
      }
      if (selfToIndex >= 0 && selfToIndex !== liveSourceIndex) {
        const amountIsAll = (step.amount as any)?.kind === 'all';
        const selfFromCounters = { ...((fromObject.counters || {}) as Record<string, number>) };
        const transferred = transferCountersBetweenSnapshots(
          selfFromCounters,
          selfToIndex,
          String(step.counter || '').trim(),
          amountIsAll,
          amountIsAll ? null : quantityToNumber(step.amount as any, ctx)
        );
        if (transferred) {
          if (liveSourceIndex >= 0 && transferred.applied && (transferred as any).state !== state) {
            battlefield[liveSourceIndex] = { ...(battlefield[liveSourceIndex] as any), counters: selfFromCounters } as any;
          }
          return transferred;
        }
      }
    }
  }

  // Mass-source deterministic move: "move all +1/+1 counters from all creatures onto it" (Spike Cannibal).
  if (/^(?:all|each)\b/i.test(fromText) && (step.amount as any)?.kind === 'all') {
    const massFrom = resolveDirectBattlefieldPermanents(battlefield, step.from as any, ctx);
    const sourceId = String(ctx.sourceId || '').trim();
    const massTo = /^(?:it|this (?:creature|permanent|artifact|enchantment|land|planeswalker))$/i.test(toText) && sourceId
      ? battlefield.filter((perm: any) => String(perm?.id || '').trim() === sourceId)
      : resolveDirectBattlefieldPermanents(battlefield, step.to as any, ctx);
    if (massTo.length === 1) {
      const destId = String((massTo[0] as any)?.id || '').trim();
      const destIdx = battlefield.findIndex((perm: any) => String(perm?.id || '').trim() === destId);
      if (destIdx >= 0) {
        const requestedCounter = String(step.counter || '').trim();
        const destPerm: any = battlefield[destIdx] || {};
        const destCounters: Record<string, number> = { ...((destPerm.counters || {}) as Record<string, number>) };
        let totalMoved = 0;
        for (const srcPerm of massFrom) {
          const srcId = String((srcPerm as any)?.id || '').trim();
          if (!srcId || srcId === destId) continue;
          const srcIdx = battlefield.findIndex((perm: any) => String(perm?.id || '').trim() === srcId);
          if (srcIdx < 0) continue;
          const curPerm: any = battlefield[srcIdx] || {};
          const srcCounters: Record<string, number> = { ...((curPerm.counters || {}) as Record<string, number>) };
          let movedFromThis = 0;
          for (const [counterName, rawCount] of Object.entries(srcCounters)) {
            if (requestedCounter && counterName !== requestedCounter) continue;
            const available = Math.max(0, Number(rawCount) || 0);
            if (available <= 0) continue;
            delete srcCounters[counterName];
            destCounters[counterName] = Math.max(0, Number(destCounters[counterName]) || 0) + available;
            movedFromThis += available;
          }
          if (movedFromThis > 0) {
            battlefield[srcIdx] = { ...curPerm, counters: srcCounters } as any;
            totalMoved += movedFromThis;
          }
        }
        if (totalMoved > 0) {
          battlefield[destIdx] = { ...destPerm, counters: destCounters } as any;
          return {
            applied: true,
            state: { ...(state as any), battlefield } as GameState,
            log: [`Moved ${totalMoved} counter(s) onto ${String(destPerm?.card?.name || destPerm?.name || destId)}`],
          };
        }
        return { applied: true, state, log: ['No matching counters to move'] };
      }
    }
  }

  let fromTargets = resolveDirectBattlefieldPermanents(battlefield, step.from as any, ctx);
  let toTargets = resolveDirectBattlefieldPermanents(battlefield, step.to as any, ctx);
  // Two-target move_counters: "from target A onto target B" uses ordered bound targets (CR 115.1).
  if (
    (/^(?:another )?target\b/i.test(fromText) && /^(?:(?:another|a second|other) )?target\b/i.test(toText))
    || /\bfrom\s+(?:another\s+)?target\b[^.;]*\bonto\s+(?:another\s+|a second\s+|other\s+)?target\b/i.test(String(step.raw || ''))
  ) {
    const boundIds = collectBoundBattlefieldIds(ctx);
    if (boundIds.length >= 2) {
      const firstPerm = battlefield.find((perm: any) => String(perm?.id || '').trim() === boundIds[0]);
      const secondPerm = battlefield.find((perm: any) => String(perm?.id || '').trim() === boundIds[1]);
      if (firstPerm && secondPerm) {
        fromTargets = [firstPerm];
        toTargets = [secondPerm];
      }
    }
  }

  if (fromTargets.length !== 1 || toTargets.length !== 1) {
    return {
      applied: false,
      message: `Skipped move counters (needs deterministic source and destination): ${step.raw}`,
      reason: fromTargets.length > 1 || toTargets.length > 1 ? 'player_choice_required' : 'no_deterministic_target',
      options: fromTargets.length > 1 || toTargets.length > 1 ? { classification: 'player_choice' } : undefined,
    };
  }

  const fromId = String((fromTargets[0] as any)?.id || '').trim();
  const toId = String((toTargets[0] as any)?.id || '').trim();
  if (fromId && toId && fromId === toId) {
    return { applied: true, state, log: ['Source and destination are the same permanent (CR 122.5)'] };
  }
  if (!fromId || !toId) {
    return {
      applied: false,
      message: `Skipped move counters (invalid source or destination): ${step.raw}`,
      reason: 'unsupported_target',
    };
  }

  const fromIndex = battlefield.findIndex((perm: any) => String(perm?.id || '').trim() === fromId);
  const toIndex = battlefield.findIndex((perm: any) => String(perm?.id || '').trim() === toId);
  if (fromIndex < 0 || toIndex < 0) {
    return {
      applied: false,
      message: `Skipped move counters (source or destination left battlefield): ${step.raw}`,
      reason: 'no_deterministic_target',
    };
  }

  const fromPermanent: any = battlefield[fromIndex] || {};
  const toPermanent: any = battlefield[toIndex] || {};
  if (/\bonto\b[^.;]*\bwith the same controller\b/i.test(String(step.raw || ''))
      && String(fromPermanent.controller || '') !== String(toPermanent.controller || '')) {
    return { applied: true, state, log: ['Counter move targets no longer share a controller'] };
  }
  const fromCounters: Record<string, number> = { ...((fromPermanent.counters || {}) as Record<string, number>) };
  const toCounters: Record<string, number> = { ...((toPermanent.counters || {}) as Record<string, number>) };
  const requestedCounter = String(step.counter || '').trim();
  // Bioshift "move any number of counters": with no chosen number, move them all (the
  // controller's maximal choice); a resolved prompt answer arrives as ctx.chosenNumber.
  const anyNumberChoice = (step.amount as any)?.kind === 'any_number'
    ? Number((ctx as any)?.chosenNumber ?? (ctx as any)?.selectorContext?.chosenNumber)
    : NaN;
  const amountIsAll = (step.amount as any)?.kind === 'all' || ((step.amount as any)?.kind === 'any_number' && !Number.isFinite(anyNumberChoice));
  const fixedAmount = amountIsAll ? null : Number.isFinite(anyNumberChoice) ? anyNumberChoice : quantityToNumber(step.amount as any, ctx);

  if (anyNumberChoice === 0) {
    return { applied: true, state, log: ['No counters moved'], count: 0 };
  }
  if (!amountIsAll && (!Number.isFinite(Number(fixedAmount)) || Number(fixedAmount) <= 0)) {
    return {
      applied: false,
      message: `Skipped move counters (unsupported amount): ${step.raw}`,
      reason: 'unsupported_target',
    };
  }

  let moved = 0;
  for (const [counterName, rawCount] of Object.entries(fromCounters)) {
    if (requestedCounter && counterName !== requestedCounter) continue;
    const available = Math.max(0, Number(rawCount) || 0);
    if (available <= 0) continue;
    const moveCount = amountIsAll ? available : Math.min(available, Math.max(0, Number(fixedAmount) || 0));
    if (moveCount <= 0) continue;
    fromCounters[counterName] = available - moveCount;
    if (fromCounters[counterName] <= 0) delete fromCounters[counterName];
    toCounters[counterName] = Math.max(0, Number(toCounters[counterName]) || 0) + moveCount;
    moved += moveCount;
  }

  if (moved <= 0) {
    return {
      applied: true,
      state,
      log: [`No counters moved`],
    };
  }

  battlefield[fromIndex] = { ...fromPermanent, counters: fromCounters } as any;
  battlefield[toIndex] = { ...toPermanent, counters: toCounters } as any;

  (ctx as any).lastReferenceAmount = moved;
  (ctx as any).referenceAmount = moved;
  return {
    applied: true,
    state: { ...(state as any), battlefield } as GameState,
    log: [`Moved ${moved} counter(s)`],
    count: moved,
  } as any;
}

