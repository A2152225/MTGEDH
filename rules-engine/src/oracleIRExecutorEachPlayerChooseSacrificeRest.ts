/**
 * Origin parent: rules-engine/src/oracleIRExecutorMainLoop.ts
 * Cluster: each_player_choose_then_sacrifice_rest (Planetary Annihilation family).
 *   Halt when any chooser must pick which permanents to keep. When every chooser
 *   controls at most the printed count, nothing is sacrificed and later steps continue.
 * Public: applyEachPlayerChooseThenSacrificeRestStep,
 *   chooseThenSacrificeRestRequiresChoice, chooserPlayerIdsForSacrificeRest,
 *   playersWhoMustChooseForSacrificeRest, permanentMatchesChooseThenSacrificeKeepTypes
 * Leaf must not import oracleIRExecutor.ts or oracleIRExecutorMainLoop.ts.
 */

import type { GameState } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import type { BattlefieldStepHandlerResult } from './oracleIRExecutorBattlefieldStepTypes';

type SacrificeRestStep = Extract<OracleEffectStep, { kind: 'each_player_choose_then_sacrifice_rest' }>;

function typeLineOf(permanent: { readonly card?: { readonly type_line?: string }; readonly type_line?: string }): string {
  return String(permanent?.card?.type_line || permanent?.type_line || '').toLowerCase();
}

export function permanentMatchesChooseThenSacrificeKeepTypes(
  permanent: { readonly card?: { readonly type_line?: string }; readonly type_line?: string },
  keepTypes: readonly string[],
): boolean {
  if (keepTypes.includes('permanent')) return true;
  const typeLine = typeLineOf(permanent);
  return keepTypes.some((typeWord) => new RegExp(`\\b${typeWord}s?\\b`, 'i').test(typeLine));
}

export function permanentMatchesSacrificePool(
  permanent: { readonly card?: { readonly type_line?: string }; readonly type_line?: string },
  pool: 'all' | 'nonland' | 'land' | 'creature',
): boolean {
  if (pool === 'all') return true;
  const typeLine = typeLineOf(permanent);
  const land = /\blands?\b/i.test(typeLine);
  if (pool === 'land') return land;
  if (pool === 'nonland') return !land;
  return /\bcreatures?\b/i.test(typeLine);
}

export function permanentMatchesKeepSlot(
  permanent: { readonly card?: { readonly type_line?: string }; readonly type_line?: string },
  slot: string,
  kind: 'type' | 'basic_land_type' | 'subtype',
): boolean {
  if (kind === 'type') return permanentMatchesChooseThenSacrificeKeepTypes(permanent, [slot]);
  return new RegExp(`\\b${slot}s?\\b`, 'i').test(typeLineOf(permanent));
}

/** One distinct permanent per slot, rarest slot first. Ids the player can be required to keep. */
export function assignOnePermanentPerKeepSlot(
  permanents: readonly { readonly id?: string; readonly card?: { readonly type_line?: string }; readonly type_line?: string }[],
  slots: readonly string[],
  kind: 'type' | 'basic_land_type' | 'subtype',
): string[] {
  const used = new Set<string>();
  const order = [...slots].sort((left, right) => {
    const count = (slot: string) => permanents.filter((permanent) => permanentMatchesKeepSlot(permanent, slot, kind)).length;
    return count(left) - count(right);
  });
  const kept: string[] = [];
  for (const slot of order) {
    const pick = permanents.find((permanent) => {
      const id = String(permanent?.id || '').trim();
      return Boolean(id) && !used.has(id) && permanentMatchesKeepSlot(permanent, slot, kind);
    });
    const id = String(pick?.id || '').trim();
    if (!id) continue;
    used.add(id);
    kept.push(id);
  }
  return kept;
}

function readTargetPlayerId(ctx: OracleIRExecutionContext): string {
  const selector = ctx.selectorContext as { targetPlayerId?: string; thatPlayerId?: string } | undefined;
  return String(
    ctx.targetPlayerId || ctx.thatPlayerId || selector?.targetPlayerId || selector?.thatPlayerId || '',
  ).trim();
}

export function chooserPlayerIdsForSacrificeRest(
  state: GameState,
  step: SacrificeRestStep,
  ctx: OracleIRExecutionContext,
): string[] {
  const players = (Array.isArray(state.players) ? state.players : [])
    .filter((player: any) => player && !player.hasLost)
    .map((player: any) => String(player?.id || '').trim())
    .filter(Boolean);
  const controllerId = String(ctx.controllerId || '').trim();
  switch (step.choosers.kind) {
    case 'each_opponent':
      return players.filter((playerId) => playerId !== controllerId);
    case 'target_player':
    case 'target_opponent': {
      const targetId = readTargetPlayerId(ctx);
      return targetId ? [targetId] : [];
    }
    case 'raw': {
      if (/that player/i.test(String(step.choosers.text || ''))) {
        const targetId = readTargetPlayerId(ctx);
        return targetId ? [targetId] : [];
      }
      return players;
    }
    case 'each_player':
    default:
      return players;
  }
}

function matchingCountForPlayer(state: GameState, playerId: string, keepTypes: readonly string[]): number {
  const battlefield = Array.isArray(state.battlefield) ? state.battlefield : [];
  return battlefield.filter((permanent: any) => {
    if (String(permanent?.controller || '').trim() !== playerId) return false;
    return permanentMatchesChooseThenSacrificeKeepTypes(permanent, keepTypes);
  }).length;
}

/** Printed keep count, or the fewest matching permanents any chooser controls. */
export function effectiveKeepCountForSacrificeRest(
  state: GameState,
  step: SacrificeRestStep,
  ctx: OracleIRExecutionContext,
): number {
  if (!step.keepEqualToFewest) return step.keepCount;
  const counts = chooserPlayerIdsForSacrificeRest(state, step, ctx).map((playerId) => (
    matchingCountForPlayer(state, playerId, step.keepTypes)
  ));
  if (counts.length === 0) return 0;
  return Math.min(...counts);
}

function poolPermanentsForPlayer(
  state: GameState,
  playerId: string,
  step: SacrificeRestStep,
): any[] {
  const battlefield = Array.isArray(state.battlefield) ? state.battlefield : [];
  return battlefield.filter((permanent: any) => {
    if (String(permanent?.controller || '').trim() !== playerId) return false;
    if (!step.sacrificePool) return permanentMatchesChooseThenSacrificeKeepTypes(permanent, step.keepTypes);
    return permanentMatchesSacrificePool(permanent, step.sacrificePool);
  });
}

export function playersWhoMustChooseForSacrificeRest(
  state: GameState,
  step: SacrificeRestStep,
  ctx: OracleIRExecutionContext,
): string[] {
  if (step.keepSlots?.length && step.keepSlotKind && step.sacrificePool) {
    const slots = step.keepSlots;
    const kind = step.keepSlotKind;
    return chooserPlayerIdsForSacrificeRest(state, step, ctx).filter((playerId) => {
      const owned = poolPermanentsForPlayer(state, playerId, step);
      if (owned.length === 0) return false;
      const keep = assignOnePermanentPerKeepSlot(owned, slots, kind).length;
      if (owned.length > keep) return true;
      return slots.some((slot) => owned.filter((permanent) => permanentMatchesKeepSlot(permanent, slot, kind)).length > 1);
    });
  }
  const keepCount = effectiveKeepCountForSacrificeRest(state, step, ctx);
  return chooserPlayerIdsForSacrificeRest(state, step, ctx).filter((playerId) => {
    const count = matchingCountForPlayer(state, playerId, step.keepTypes);
    if (step.upTo) return count > 0;
    return count > keepCount;
  });
}

export function chooseThenSacrificeRestRequiresChoice(
  state: GameState,
  step: SacrificeRestStep,
  ctx: OracleIRExecutionContext,
): boolean {
  const chooserIds = chooserPlayerIdsForSacrificeRest(state, step, ctx);
  if (chooserIds.length === 0 && step.choosers.kind !== 'each_player') return true;
  return playersWhoMustChooseForSacrificeRest(state, step, ctx).length > 0;
}

export function applyEachPlayerChooseThenSacrificeRestStep(
  state: GameState,
  step: SacrificeRestStep,
  ctx: OracleIRExecutionContext,
): BattlefieldStepHandlerResult {
  if (chooseThenSacrificeRestRequiresChoice(state, step, ctx)) {
    const typeLabel = step.keepTypes.join(' or ');
    const keepCount = effectiveKeepCountForSacrificeRest(state, step, ctx);
    const amount = step.upTo ? `up to ${keepCount}` : String(keepCount);
    return {
      applied: false,
      message: `Each chooser must choose ${amount} ${typeLabel} they control before the rest are sacrificed: ${step.raw}`,
      reason: 'player_choice_required',
      options: { classification: 'player_choice' },
    };
  }

  // No choice needed: optionally stamp putCounterOnKept on the sole matching permanent(s).
  const counterName = String(step.putCounterOnKept || '').trim();
  if (!counterName) {
    return {
      applied: true,
      state,
      log: [`No permanents sacrificed; each chooser controls at most ${effectiveKeepCountForSacrificeRest(state, step, ctx)} matching permanents: ${step.raw}`],
    };
  }

  const promisedTo = String(ctx.controllerId || '').trim();
  const battlefield = [...((state.battlefield || []) as any[])];
  let changed = false;
  let stamped = 0;
  for (const playerId of chooserPlayerIdsForSacrificeRest(state, step, ctx)) {
    const owned = poolPermanentsForPlayer(state, playerId, step);
    const keepCount = effectiveKeepCountForSacrificeRest(state, step, ctx);
    const keep = owned.slice(0, Math.max(0, keepCount));
    for (const permanent of keep) {
      const id = String((permanent as any)?.id || '').trim();
      if (!id) continue;
      const index = battlefield.findIndex((entry) => String(entry?.id || '') === id);
      if (index < 0) continue;
      const current = battlefield[index] as any;
      const counters = { ...(current.counters || {}) };
      counters[counterName] = (Number(counters[counterName] ?? 0) || 0) + 1;
      const next: any = { ...current, counters };
      if (counterName === 'vow' && promisedTo) next.vowPromisedTo = promisedTo;
      battlefield[index] = next;
      changed = true;
      stamped += 1;
    }
  }

  return {
    applied: true,
    state: changed ? ({ ...(state as any), battlefield } as GameState) : state,
    log: [
      stamped > 0
        ? `Put ${counterName} counter(s) on ${stamped} kept permanent(s); no sacrifices needed: ${step.raw}`
        : `No permanents sacrificed; each chooser controls at most ${effectiveKeepCountForSacrificeRest(state, step, ctx)} matching permanents: ${step.raw}`,
    ],
  };
}
