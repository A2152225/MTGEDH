/**
 * Wave 3 generic add_counter target fallbacks (AM-60).
 * Origin parent: oracleIRExecutorBattlefieldStepHandlers.ts (applyAddCounterStep).
 * Public entry: tryApplyWaveAddCounterTarget.
 */
import type { GameState, BattlefieldPermanent } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import { getExecutorTypeLineLower } from './oracleIRExecutorPermanentUtils';
import { resolveReferencedObject } from './oracleIRExecutorReferenceUtils';
import { tryApplyGraveyardKeywordCounterAddStep } from './oracleIRExecutorKeywordCounterGraveyard';

type AddCounterStep = Extract<OracleEffectStep, { kind: 'add_counter' }>;

function idOf(v: unknown): string {
  return typeof v === 'string' || typeof v === 'number' ? String(v).trim() : '';
}

function addCountersToIds(
  state: GameState,
  ids: readonly string[],
  counterName: string,
  amount: number,
): GameState {
  const idSet = new Set(ids.filter(Boolean));
  if (idSet.size === 0 || amount <= 0) return state;
  const nextBattlefield = ((state.battlefield || []) as any[]).map((perm) => {
    if (!idSet.has(idOf(perm?.id))) return perm;
    const counters = { ...((perm?.counters || {}) as Record<string, number>) };
    counters[counterName] = (Number(counters[counterName] ?? 0) || 0) + amount;
    return { ...perm, counters };
  });
  return { ...(state as any), battlefield: nextBattlefield } as GameState;
}

export function tryApplyWaveAddCounterTarget(args: {
  readonly state: GameState;
  readonly step: AddCounterStep;
  readonly ctx: OracleIRExecutionContext;
  readonly targetText: string;
  readonly counterName: string;
  readonly amountValue: number;
  readonly runtime?: { readonly lastMovedCards?: readonly any[]; readonly lastTappedPermanentIds?: readonly string[]; readonly lastCreatedTokenIds?: readonly string[] };
}): { readonly applied: true; readonly state: GameState; readonly log: readonly string[]; readonly lastMovedBattlefieldPermanentIds?: readonly string[] } | null {
  const { state, step, ctx, counterName, amountValue, runtime } = args;
  const gyKw = tryApplyGraveyardKeywordCounterAddStep(state, step, ctx);
  if (gyKw) return gyKw;
  const controllerId = idOf(ctx.controllerId);
  const sourceId = idOf(ctx.sourceId);
  const bf = (state.battlefield || []) as BattlefieldPermanent[];
  const text = String(args.targetText || '').replace(/\u2019/g, "'").replace(/\s+/g, ' ').trim().toLowerCase();
  if (!text) return null;

  // 1. this artifact/creature/enchantment/permanent with trailing rider (e.g. Ice Cauldron)
  if (/^this (?:artifact|creature|enchantment|permanent)\b/.test(text) && sourceId) {
    const self = bf.find((p: any) => idOf(p?.id) === sourceId);
    if (self) {
      return {
        applied: true,
        state: addCountersToIds(state, [sourceId], counterName, amountValue),
        log: [`Added ${amountValue} ${counterName} counter(s) to source permanent`],
        lastMovedBattlefieldPermanentIds: [sourceId],
      };
    }
    return { applied: true, state, log: ['Source permanent not on battlefield'] };
  }

  // 2. a <subtype> [creature] you control / that player controls (Cosmium Confluence, Goblin Plate Mail, Azog)
  const subtypeCtrl = text.match(/^(?:(?:a|an)\s+)?([a-z][a-z -]{1,30}?)\s+(?:creature\s+)?(you control|that player controls)$/);
  // "target creature you control" is a target, not a subtype: leave it to the no-target path so a prompt is raised.
  if (subtypeCtrl && !/\btargets?\b/.test(subtypeCtrl[1]!)) {
    const wanted = subtypeCtrl[1]!.trim().replace(/\s+creature$/, '');
    const ownerId = subtypeCtrl[2] === 'you control'
      ? controllerId
      : idOf(ctx.targetPlayerId ?? ctx.selectorContext?.targetPlayerId ?? (ctx as any).thatPlayerId ?? ctx.targetOpponentId);
    const matching = bf.filter((p: any) => {
      if (ownerId && idOf(p?.controller) !== ownerId) return false;
      const tokens = getExecutorTypeLineLower(p).split(/[\s\u2014-]+/);
      return tokens.includes(wanted);
    });
    if (matching.length === 0) {
      return { applied: true, state, log: [`No ${wanted} controlled for: ${step.raw}`] };
    }
    const bound = new Set([
      ctx.targetPermanentId, ctx.targetCreatureId,
      ctx.selectorContext?.targetPermanentId, ctx.selectorContext?.targetCreatureId,
      ...(Array.isArray(ctx.selectorContext?.chosenObjectIds) ? ctx.selectorContext.chosenObjectIds : []),
    ].map(idOf).filter(Boolean));
    const chosen = matching.find((p: any) => bound.has(idOf(p?.id))) ?? matching[0];
    const cid = idOf((chosen as any)?.id);
    return {
      applied: true,
      state: addCountersToIds(state, [cid], counterName, amountValue),
      log: [`Added ${amountValue} ${counterName} counter(s) to ${wanted}`],
      lastMovedBattlefieldPermanentIds: [cid],
    };
  }

  // 3. the exiled card (Jhoira of the Ghitu)
  if (text === 'the exiled card') {
    const moved = Array.isArray(runtime?.lastMovedCards) ? runtime.lastMovedCards : [];
    const targetCardId = idOf(moved[moved.length - 1]?.id);
    const zones = ((state as any)?.zones || {}) as Record<string, any>;
    let updated = false;
    const nextZones: Record<string, any> = { ...zones };
    for (const pid of Object.keys(nextZones)) {
      const ex = nextZones[pid]?.exile;
      if (!Array.isArray(ex)) continue;
      const nextEx = ex.map((c: any) => {
        const cid = idOf(c?.id);
        const match = (targetCardId && cid === targetCardId) || (!targetCardId && sourceId && idOf(c?.exiledWithSourceId) === sourceId);
        if (!match) return c;
        updated = true;
        const counters = { ...((c?.counters || {}) as Record<string, number>) };
        counters[counterName] = (Number(counters[counterName] ?? 0) || 0) + amountValue;
        return { ...c, counters };
      });
      if (updated) nextZones[pid] = { ...nextZones[pid], exile: nextEx };
    }
    return {
      applied: true,
      state: updated ? ({ ...(state as any), zones: nextZones } as GameState) : state,
      log: [updated ? `Added ${amountValue} ${counterName} counter(s) to the exiled card` : 'No exiled card found for counters'],
    };
  }

  // 4. that permanent/creature if <condition> (Okiba Salvage, Soul Exchange)
  const condTarget = text.match(/^that (?:permanent|creature) if (.+)$/);
  if (condTarget) {
    const cond = condTarget[1]!.trim();
    let met = false;
    if (cond === 'you control an artifact and an enchantment') {
      const mine = bf.filter((p: any) => idOf(p?.controller) === controllerId);
      met = mine.some((p: any) => /\bartifact\b/.test(getExecutorTypeLineLower(p)))
        && mine.some((p: any) => /\benchantment\b/.test(getExecutorTypeLineLower(p)));
    } else {
      const exSub = cond.match(/^the exiled creature was (?:a|an) ([a-z]+)$/);
      if (exSub) {
        const moved = Array.isArray(runtime?.lastMovedCards) ? runtime.lastMovedCards : [];
        met = moved.some((c: any) => getExecutorTypeLineLower(c).split(/[\s\u2014-]+/).includes(exSub[1]!));
      }
    }
    if (!met) return { applied: true, state, log: [`Counter condition not met: ${cond}`] };
    const ref = resolveReferencedObject(state, ctx, { lastMovedCards: runtime?.lastMovedCards });
    const rid = idOf(ref?.id);
    if (!rid) return { applied: true, state, log: ['Referenced permanent not on battlefield'] };
    return {
      applied: true,
      state: addCountersToIds(state, [rid], counterName, amountValue),
      log: [`Added ${amountValue} ${counterName} counter(s) to referenced permanent`],
      lastMovedBattlefieldPermanentIds: [rid],
    };
  }

  // 5. the creature tapped to pay this spell's additional cost (Swallow Whole)
  if (/^the creature tapped to pay this spell's additional cost$/.test(text)) {
    const tid = idOf((ctx as any).tappedCostPermanentId ?? runtime?.lastTappedPermanentIds?.[0] ?? ctx.selectorContext?.chosenObjectIds?.[0]);
    if (!tid) return { applied: true, state, log: ['No creature tapped for additional cost recorded'] };
    return {
      applied: true,
      state: addCountersToIds(state, [tid], counterName, amountValue),
      log: [`Added ${amountValue} ${counterName} counter(s) to tapped creature`],
      lastMovedBattlefieldPermanentIds: [tid],
    };
  }

  // 6. each of those <Subtypes> (Urge to Feed)
  if (/^each of those [a-z]+$/.test(text)) {
    const ids = [...(runtime?.lastTappedPermanentIds || []), ...(Array.isArray(ctx.selectorContext?.chosenObjectIds) ? ctx.selectorContext.chosenObjectIds : [])]
      .map(idOf).filter(Boolean);
    if (ids.length === 0) return { applied: true, state, log: ['No matching permanents tapped/chosen'] };
    return {
      applied: true,
      state: addCountersToIds(state, ids, counterName, amountValue),
      log: [`Added ${amountValue} ${counterName} counter(s) to ${ids.length} permanent(s)`],
      lastMovedBattlefieldPermanentIds: ids,
    };
  }

  // 7. those tokens / each creature they control / a creature
  if (text === 'those tokens') {
    const tids = (runtime?.lastCreatedTokenIds || []).map(idOf).filter(Boolean);
    if (tids.length === 0) return { applied: true, state, log: ['No tokens created to receive counters'] };
    return {
      applied: true,
      state: addCountersToIds(state, tids, counterName, amountValue),
      log: [`Added ${amountValue} ${counterName} counter(s) to ${tids.length} token(s)`],
      lastMovedBattlefieldPermanentIds: tids,
    };
  }
  if (text === 'each creature they control') {
    const ids = bf.filter((p: any) => idOf(p?.controller) === controllerId && /\bcreature\b/.test(getExecutorTypeLineLower(p))).map((p: any) => idOf(p.id));
    return {
      applied: true,
      state: addCountersToIds(state, ids, counterName, amountValue),
      log: [`Added ${amountValue} ${counterName} counter(s) to ${ids.length} creature(s)`],
      lastMovedBattlefieldPermanentIds: ids,
    };
  }
  if (text === 'a creature') {
    const creatures = bf.filter((p: any) => /\bcreature\b/.test(getExecutorTypeLineLower(p)));
    if (creatures.length === 0) return { applied: true, state, log: ['No creature on battlefield'] };
    const cid = idOf((creatures[0] as any).id);
    return {
      applied: true,
      state: addCountersToIds(state, [cid], counterName, amountValue),
      log: [`Added ${amountValue} ${counterName} counter(s) to a creature`],
      lastMovedBattlefieldPermanentIds: [cid],
    };
  }

  return null;
}
