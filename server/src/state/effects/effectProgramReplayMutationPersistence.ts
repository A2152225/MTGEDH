import type { OracleIRCommandExecutionEvent } from '../../../../rules-engine/src/effectProgramOracleRunner.js';
import type { OracleIRReplayMutation } from '../../../../rules-engine/src/oracleIRReplayMutations.js';
import type { OracleIRExecutionResult } from '../../../../rules-engine/src/oracleIRExecutionTypes.js';
import type { GameContext } from '../context.js';
import { KNOWN_PLAYER_COUNTER_NAMES, readPlayerCounterValue } from '../../../../rules-engine/src/oracleIRExecutorPlayerUtils.js';
import { appendEvent } from '../../db/index.js';
import { applyDayNightTransforms } from '../modules/day-night.js';
import { debugWarn } from '../../utils/debug.js';
import type { EffectProgramOracleIrBridgeConfig } from '../modules/oracleIrEffectProgramBridge.js';

export interface OracleIrReplayMutationBridge {
  readonly sourceId?: string;
  readonly sourceName?: string;
  readonly effectProgramMutation?: boolean;
  /** Scry/surveil/library-search compound resume — tag drawCards for replay without re-running IR. */
  readonly compoundResume?: boolean;
}

function buildReplayMutationPayload(
  bridge?: OracleIrReplayMutationBridge,
): Record<string, unknown> {
  if (!bridge) return {};
  if (bridge.effectProgramMutation) {
    return {
      ...(bridge.sourceId ? { effectProgramSourceId: bridge.sourceId } : {}),
      ...(bridge.sourceName ? { effectProgramSourceName: bridge.sourceName } : {}),
      effectProgramMutation: true,
    };
  }
  return {
    ...(bridge.sourceId ? { oracleIrSourceId: bridge.sourceId } : {}),
    ...(bridge.sourceName ? { oracleIrSourceName: bridge.sourceName } : {}),
    oracleIrReplayMutation: true,
  };
}

function appendMutationEvent(
  ctx: GameContext,
  type: string,
  payload: Record<string, unknown>,
): void {
  if ((ctx as any).isReplaying) return;
  const gameId = String((ctx as any).gameId || '').trim();
  if (!gameId || gameId === 'unknown') return;

  try {
    appendEvent(
      gameId,
      Number((ctx as any).seq?.value ?? (ctx as any).seq ?? (ctx.state as any)?.seq ?? 0),
      type,
      payload,
    );
    if (typeof (ctx as any).bumpSeq === 'function') {
      (ctx as any).bumpSeq();
    }
  } catch (err) {
    debugWarn(1, `[OracleIR] appendEvent(${type}) failed:`, err);
  }
}

function persistReplayMutation(
  ctx: GameContext,
  mutation: OracleIRReplayMutation,
  bridge?: OracleIrReplayMutationBridge,
): void {
  const mutationPayload = buildReplayMutationPayload(bridge);

  switch (mutation.kind) {
    case 'setStackEntryCounters':
      appendMutationEvent(ctx, 'setStackEntryCounters', {
        stackItemId: mutation.stackItemId, counters: mutation.counters, ...mutationPayload,
      });
      return;
    case 'mill':
      appendMutationEvent(ctx, 'mill', {
        playerId: mutation.playerId,
        count: mutation.count,
        ...(mutation.cardIds ? { cardIds: mutation.cardIds } : {}),
        ...mutationPayload,
      });
      return;
    case 'drawCards':
      appendMutationEvent(ctx, 'drawCards', {
        playerId: mutation.playerId,
        count: mutation.count,
        ...(Array.isArray(mutation.drawnCardIds) && mutation.drawnCardIds.length > 0
          ? { drawnCardIds: [...mutation.drawnCardIds] }
          : {}),
        ...(bridge?.compoundResume ? { oracleIrCompoundResume: true } : {}),
        ...mutationPayload,
      });
      return;
    case 'shuffleLibrary':
      appendMutationEvent(ctx, 'shuffleLibrary', {
        playerId: mutation.playerId,
        shuffledLibraryIds: [...mutation.shuffledLibraryIds],
        ...mutationPayload,
      });
      return;
    case 'adjustLife':
      appendMutationEvent(ctx, 'adjustLife', {
        playerId: mutation.playerId,
        delta: mutation.delta,
        ...mutationPayload,
      });
      return;
    case 'createToken':
      appendMutationEvent(ctx, 'executeEffect', {
        effectType: 'createToken',
        controllerId: mutation.controllerId,
        tokenData: mutation.tokenData,
        ...mutationPayload,
      });
      return;
    case 'discardEffect':
      appendMutationEvent(ctx, 'discardEffect', {
        playerId: mutation.playerId,
        cardIds: [...mutation.cardIds],
        destination: mutation.destination,
        ...mutationPayload,
      });
      return;
    case 'putCardFromHandOntoBattlefield':
      appendMutationEvent(ctx, 'putCardFromHandOntoBattlefield', {
        playerId: mutation.playerId,
        cardId: mutation.cardId,
        permanentId: mutation.permanentId,
        card: mutation.card,
        tappedAndAttacking: mutation.tappedAndAttacking === true,
        ...(mutation.tapped === true ? { tapped: true } : {}),
        ...mutationPayload,
      });
      return;
    case 'effectProgramZoneMove':
      appendMutationEvent(ctx, 'effectProgramZoneMove', {
        playerId: mutation.playerId,
        fromPlayerId: mutation.fromPlayerId,
        cardId: mutation.cardId,
        fromZone: mutation.fromZone,
        toZone: mutation.toZone,
        card: mutation.card,
        ...(mutation.permanentId ? { permanentId: mutation.permanentId } : {}),
        ...(mutation.fromPermanentId ? { fromPermanentId: mutation.fromPermanentId } : {}),
        ...(mutation.libraryPlacement ? { libraryPlacement: mutation.libraryPlacement } : {}),
        ...(mutation.stackItemId ? { stackItemId: mutation.stackItemId } : {}),
        ...(mutation.skipGraveyardEntryTriggers ? { skipGraveyardEntryTriggers: true } : {}),
        ...(mutation.committedRemoval ? { committedRemoval: mutation.committedRemoval } : {}),
        ...(mutation.arrivalPermanent ? { arrivalPermanent: mutation.arrivalPermanent } : {}),
        ...mutationPayload,
      });
      return;
    case 'exilePermanent':
      appendMutationEvent(ctx, 'exilePermanent', {
        permanentId: mutation.permanentId,
        ...(mutation.sourcePermanentId ? { sourcePermanentId: mutation.sourcePermanentId } : {}),
        ...(mutation.sourceName ? { sourceName: mutation.sourceName } : {}),
        ...mutationPayload,
      });
      return;
    case 'goad':
      appendMutationEvent(ctx, 'goadPermanent', {
        permanentId: mutation.permanentId,
        goaderId: mutation.goaderId,
        ...(typeof mutation.expiryTurn === 'number' && Number.isFinite(mutation.expiryTurn)
          ? { expiryTurn: mutation.expiryTurn }
          : {}),
        ...mutationPayload,
      });
      return;
    case 'counterStackObject':
      appendMutationEvent(ctx, 'counterStackObject', {
        stackItemId: mutation.stackItemId,
        ownerId: mutation.ownerId,
        destination: mutation.destination,
        wasSpell: mutation.wasSpell,
        ...(mutation.card ? { card: mutation.card } : {}),
        ...mutationPayload,
      });
      return;
    case 'grantSkipNextTurn':
      appendMutationEvent(ctx, 'grantSkipNextTurn', { effect: mutation.effect, ...mutationPayload });
      return;
    case 'grantExtraTurn':
      appendMutationEvent(ctx, 'grantExtraTurn', { effect: mutation.effect, ...mutationPayload });
      return;
    case 'grantSkipNextCombat':
      appendMutationEvent(ctx, 'grantSkipNextCombat', { effect: mutation.effect, ...mutationPayload });
      return;
    case 'grantSkipNextUntap':
      appendMutationEvent(ctx, 'grantSkipNextUntap', { playerIds: [...mutation.playerIds], ...mutationPayload });
      return;
    case 'setPlayerHasLost':
      appendMutationEvent(ctx, 'setPlayerHasLost', {
        playerId: mutation.playerId,
        ...(mutation.winner ? { winner: mutation.winner } : {}),
        ...mutationPayload,
      });
      return;
    case 'setDayNight':
      applyDayNightTransforms(ctx.state, ctx);
      appendMutationEvent(ctx, 'setDayNight', {
        to: mutation.to,
        ...(mutation.from ? { from: mutation.from } : {}),
        ...mutationPayload,
      });
      return;
    case 'createEmblem':
      appendMutationEvent(ctx, 'createEmblem', {
        playerId: mutation.playerId,
        emblem: mutation.emblem,
        ...mutationPayload,
      });
      return;
    default:
      return;
  }
}

/** Ids of tokens this execution created; replay rebuilds them from their own createToken event. */
function createdTokenIdsFromExecution(result?: OracleIRExecutionResult): Set<string> {
  const ids = new Set<string>();
  for (const mutation of result?.replayMutations || []) {
    if (mutation.kind !== 'createToken') continue;
    const id = String((mutation.tokenData as any)?.id || '').trim();
    if (id) ids.add(id);
  }
  return ids;
}

/**
 * Persist net counter changes from an oracle IR execution for undo/replay.
 *
 * `createdTokens` splits the diff around the createToken events of the same execution:
 * 'exclude' leaves out tokens created by it, 'only' writes just those. A counter event written
 * before its token's createToken event finds no permanent on replay (amass: the Army token came
 * back with no +1/+1 counter).
 */
export function persistCounterDiffsFromOracleIR(
  ctx: GameContext,
  countersBefore: ReadonlyMap<string, Record<string, number>>,
  state: any,
  bridge?: OracleIrReplayMutationBridge,
  createdTokens?: { result: OracleIRExecutionResult; mode: 'exclude' | 'only' },
): void {
  if ((ctx as any).isReplaying) return;

  const createdTokenIds = createdTokens ? createdTokenIdsFromExecution(createdTokens.result) : undefined;
  if (createdTokens?.mode === 'only' && createdTokenIds!.size === 0) return;

  const mutationPayload = buildReplayMutationPayload(bridge);
  const updates: Array<{ permanentId: string; deltas: Record<string, number> }> = [];
  for (const perm of state?.battlefield || []) {
    const permanentId = String(perm?.id || '').trim();
    if (!permanentId) continue;
    if (createdTokenIds && createdTokenIds.has(permanentId) !== (createdTokens!.mode === 'only')) continue;

    const oldCounters = countersBefore.get(permanentId) || {};
    const newCounters = (perm?.counters || {}) as Record<string, number>;
    const counterKeys = new Set([...Object.keys(oldCounters), ...Object.keys(newCounters)]);
    const deltas: Record<string, number> = {};

    for (const counterType of counterKeys) {
      const delta = Number(newCounters[counterType] || 0) - Number(oldCounters[counterType] || 0);
      if (delta !== 0) {
        deltas[counterType] = delta;
      }
    }

    if (Object.keys(deltas).length === 0) continue;
    updates.push({ permanentId, deltas });
  }

  if (updates.length === 0) return;
  if (updates.length === 1) {
    appendMutationEvent(ctx, 'updateCounters', {
      ...updates[0],
      skipCounterModifications: true,
      ...mutationPayload,
    });
    return;
  }
  // One resolution touching many permanents (Cathars' Crusade on 460 creatures) persists
  // ONE event; replay applies it in one go with a single SBA pass at the end.
  appendMutationEvent(ctx, 'updateCountersBulk', {
    updates,
    skipCounterModifications: true,
    ...mutationPayload,
  });
}

/** Shields include source restrictions, expiry and optional follow-ups. Save
 * their final ordered list, including [] when the last shield is consumed. */
export function snapshotDamageShields(state: GameContext['state']): string {
  return JSON.stringify(state.damagePreventionEffects ?? []);
}

export function persistDamageShieldDiff(
  ctx: GameContext, before: string, state: GameContext['state'], bridge: OracleIrReplayMutationBridge,
): void {
  if (ctx.isReplaying || before === snapshotDamageShields(state)) return;
  appendMutationEvent(ctx, 'setDamagePreventionEffects', {
    effects: state.damagePreventionEffects ?? [], ...buildReplayMutationPayload(bridge),
  });
}

/** Life totals by player id (state.life first, players[].life as fallback). */
export function snapshotPlayerLifeTotals(state: any): Map<string, number> {
  const totals = new Map<string, number>();
  for (const player of Array.isArray(state?.players) ? state.players : []) {
    const id = String(player?.id || '').trim();
    const life = Number(player?.life);
    if (id && Number.isFinite(life)) totals.set(id, life);
  }
  for (const [id, value] of Object.entries((state?.life || {}) as Record<string, unknown>)) {
    const life = Number(value);
    if (id && Number.isFinite(life)) totals.set(id, life);
  }
  return totals;
}

/**
 * Persist life changes an IR execution made without its own adjustLife mutation
 * (damage to players, lifelink). Replay does not re-run IR, so these are lost otherwise.
 */
export function persistLifeDiffsFromOracleIR(
  ctx: GameContext,
  lifeBefore: ReadonlyMap<string, number>,
  state: any,
  result: OracleIRExecutionResult,
  bridge?: OracleIrReplayMutationBridge,
): void {
  if ((ctx as any).isReplaying) return;

  const alreadyPersisted = new Map<string, number>();
  for (const mutation of result.replayMutations || []) {
    if (mutation.kind !== 'adjustLife') continue;
    const id = String(mutation.playerId);
    alreadyPersisted.set(id, (alreadyPersisted.get(id) || 0) + Number(mutation.delta || 0));
  }

  const mutationPayload = buildReplayMutationPayload(bridge);
  for (const [playerId, after] of snapshotPlayerLifeTotals(state)) {
    if (!lifeBefore.has(playerId)) continue;
    const delta = after - (lifeBefore.get(playerId) as number) - (alreadyPersisted.get(playerId) || 0);
    if (delta === 0) continue;
    appendMutationEvent(ctx, 'adjustLife', { playerId, delta, ...mutationPayload });
  }
}

/** Player counters (poison, energy, experience, rad, ticket, token, any custom) by player id. */
export function snapshotPlayerCounterTotals(state: any): Map<string, Record<string, number>> {
  const totals = new Map<string, Record<string, number>>();
  for (const player of Array.isArray(state?.players) ? state.players : []) {
    const id = String(player?.id || '').trim();
    if (!id) continue;
    const names = new Set<string>([
      ...KNOWN_PLAYER_COUNTER_NAMES,
      ...Object.keys((player?.counters || {}) as Record<string, number>),
    ]);
    const counters: Record<string, number> = {};
    for (const name of names) {
      const value = readPlayerCounterValue(state, id as any, name);
      if (value > 0) counters[name] = value;
    }
    totals.set(id, counters);
  }
  return totals;
}

/**
 * Persist player counter changes from an IR execution (infect damage, "you get {E}",
 * "each opponent gets a poison counter", paying energy). Replay does not re-run IR.
 */
export function persistPlayerCounterDiffsFromOracleIR(
  ctx: GameContext,
  countersBefore: ReadonlyMap<string, Record<string, number>>,
  state: any,
  bridge?: OracleIrReplayMutationBridge,
): void {
  if ((ctx as any).isReplaying) return;

  const mutationPayload = buildReplayMutationPayload(bridge);
  for (const [playerId, after] of snapshotPlayerCounterTotals(state)) {
    if (!countersBefore.has(playerId)) continue;
    const before = countersBefore.get(playerId) || {};
    const deltas: Record<string, number> = {};
    for (const name of new Set([...Object.keys(before), ...Object.keys(after)])) {
      const delta = Number(after[name] || 0) - Number(before[name] || 0);
      if (delta !== 0) deltas[name] = delta;
    }
    if (Object.keys(deltas).length === 0) continue;
    appendMutationEvent(ctx, 'adjustPlayerCounters', { playerId, deltas, ...mutationPayload });
  }
}

type RestrictedManaPoolEntry = {
  readonly type: string;
  readonly amount: number;
  readonly restriction: string;
  readonly restrictedTo: string;
  readonly sourceId: string;
  readonly sourceName: string;
};

export type PlayerManaPoolSnapshot = {
  readonly unrestricted: Record<string, number>;
  readonly restricted: readonly RestrictedManaPoolEntry[];
};

function restrictedManaKey(entry: RestrictedManaPoolEntry): string {
  return [
    entry.type,
    entry.restriction,
    entry.restrictedTo,
    entry.sourceId,
    entry.sourceName,
  ].join('\u0001');
}

function readRestrictedManaEntries(pool: any): RestrictedManaPoolEntry[] {
  if (!Array.isArray(pool?.restricted)) return [];
  const entries: RestrictedManaPoolEntry[] = [];
  for (const raw of pool.restricted) {
    const amount = Number(raw?.amount || 0);
    const type = String(raw?.type || '').trim();
    if (!type || !Number.isFinite(amount) || amount <= 0) continue;
    entries.push({
      type,
      amount,
      restriction: String(raw?.restriction || '').trim(),
      restrictedTo: String(raw?.restrictedTo || '').trim(),
      sourceId: String(raw?.sourceId || '').trim(),
      sourceName: String(raw?.sourceName || '').trim(),
    });
  }
  return entries;
}

/** Unrestricted color counts plus restricted entries, keyed by player id. */
export function snapshotPlayerManaPools(state: any): Map<string, PlayerManaPoolSnapshot> {
  const totals = new Map<string, PlayerManaPoolSnapshot>();
  const ids = new Set<string>();
  for (const player of Array.isArray(state?.players) ? state.players : []) {
    const id = String(player?.id || '').trim();
    if (id) ids.add(id);
  }
  for (const id of Object.keys((state?.manaPool || {}) as Record<string, unknown>)) {
    if (id) ids.add(id);
  }
  for (const id of ids) {
    const pool = (state?.manaPool || {})[id] || {};
    const unrestricted: Record<string, number> = {};
    for (const [color, value] of Object.entries(pool as Record<string, unknown>)) {
      if (color === 'restricted' || typeof value !== 'number' || !Number.isFinite(value)) continue;
      unrestricted[color] = value;
    }
    totals.set(id, { unrestricted, restricted: readRestrictedManaEntries(pool) });
  }
  return totals;
}

/**
 * Persist mana-pool changes an IR execution made without its own add/remove mana
 * event (Dawn's Reflection extra mana, unless-pay spends). Replay does not re-run IR.
 */
export function persistManaPoolDiffsFromOracleIR(
  ctx: GameContext,
  manaBefore: ReadonlyMap<string, PlayerManaPoolSnapshot>,
  state: any,
  bridge?: OracleIrReplayMutationBridge,
): void {
  if ((ctx as any).isReplaying) return;

  const mutationPayload = buildReplayMutationPayload(bridge);
  const after = snapshotPlayerManaPools(state);
  const playerIds = new Set<string>([...manaBefore.keys(), ...after.keys()]);
  for (const playerId of playerIds) {
    const before = manaBefore.get(playerId) || { unrestricted: {}, restricted: [] };
    const next = after.get(playerId) || { unrestricted: {}, restricted: [] };

    const beforeRestricted = new Map<string, RestrictedManaPoolEntry>();
    for (const entry of before.restricted) beforeRestricted.set(restrictedManaKey(entry), entry);
    const afterRestricted = new Map<string, RestrictedManaPoolEntry>();
    for (const entry of next.restricted) afterRestricted.set(restrictedManaKey(entry), entry);
    for (const key of new Set([...beforeRestricted.keys(), ...afterRestricted.keys()])) {
      const prev = beforeRestricted.get(key);
      const curr = afterRestricted.get(key);
      const delta = Number(curr?.amount || 0) - Number(prev?.amount || 0);
      if (delta === 0) continue;
      const sample = curr || prev;
      if (!sample) continue;
      if (delta > 0) {
        appendMutationEvent(ctx, 'addManaToPool', {
          playerId,
          color: sample.type,
          amount: delta,
          restriction: sample.restriction || undefined,
          restrictedTo: sample.restrictedTo || undefined,
          sourceId: sample.sourceId || undefined,
          sourceName: sample.sourceName || undefined,
          ...mutationPayload,
        });
      } else {
        appendMutationEvent(ctx, 'removeManaFromPool', {
          playerId,
          color: sample.type,
          amount: -delta,
          removedRestrictedMana: {
            type: sample.type,
            restriction: sample.restriction,
            restrictedTo: sample.restrictedTo || undefined,
            sourceId: sample.sourceId || undefined,
            sourceName: sample.sourceName || undefined,
          },
          ...mutationPayload,
        });
      }
    }

    for (const color of new Set([...Object.keys(before.unrestricted), ...Object.keys(next.unrestricted)])) {
      const delta = Number(next.unrestricted[color] || 0) - Number(before.unrestricted[color] || 0);
      if (delta === 0) continue;
      if (delta > 0) {
        appendMutationEvent(ctx, 'addManaToPool', {
          playerId,
          color,
          amount: delta,
          ...mutationPayload,
        });
      } else {
        appendMutationEvent(ctx, 'removeManaFromPool', {
          playerId,
          color,
          amount: -delta,
          ...mutationPayload,
        });
      }
    }
  }
}

function bridgeToReplayMutationBridge(
  bridge?: EffectProgramOracleIrBridgeConfig,
): OracleIrReplayMutationBridge | undefined {
  if (!bridge) return undefined;
  return {
    sourceId: bridge.sourceId,
    sourceName: bridge.sourceName,
    effectProgramMutation: true,
  };
}

/** Persist replay mutations from a direct oracle IR execution result. */
export function persistOracleIrReplayMutationsFromExecution(
  ctx: GameContext,
  result: OracleIRExecutionResult,
  bridge?: OracleIrReplayMutationBridge,
): void {
  if ((ctx as any).isReplaying) return;
  for (const mutation of result.replayMutations || []) {
    persistReplayMutation(ctx, mutation, bridge);
  }
}

/** Persist this-turn ETB windows granted by IR so coarse resolveTopOfStack replay restores them. */
export function persistTemporaryEtbWindowsFromOracleIR(
  ctx: GameContext,
  result: OracleIRExecutionResult,
  state: any,
  bridge?: OracleIrReplayMutationBridge,
): void {
  if ((ctx as any).isReplaying) return;
  const granted = (result.appliedSteps || []).some((step) => step.kind === 'grant_temporary_etb_trigger');
  if (!granted) return;

  const sourceName = String(bridge?.sourceName || '').trim();
  const windows = Array.isArray(state?.temporaryEtbTriggers) ? state.temporaryEtbTriggers : [];
  for (const entry of windows) {
    if (sourceName && String(entry?.sourceName || '').trim() !== sourceName) continue;
    appendMutationEvent(ctx, 'executeEffect', {
      effectType: 'grantTemporaryEtbTrigger',
      entry,
      ...buildReplayMutationPayload(bridge),
    });
  }
}

/** Persist replay mutations emitted by oracle_ir_execution effect-program events. */
export function persistEffectProgramReplayMutationsFromRun(
  ctx: GameContext,
  events: readonly unknown[],
  bridge?: EffectProgramOracleIrBridgeConfig,
): void {
  if ((ctx as any).isReplaying) return;

  const mutationBridge = bridgeToReplayMutationBridge(bridge);
  for (const event of events) {
    if (!event || typeof event !== 'object') continue;
    const typed = event as Partial<OracleIRCommandExecutionEvent>;
    if (typed.type !== 'oracle_ir_execution' || !typed.execution) continue;

    for (const mutation of typed.execution.replayMutations || []) {
      persistReplayMutation(ctx, mutation, mutationBridge);
    }
  }
}
