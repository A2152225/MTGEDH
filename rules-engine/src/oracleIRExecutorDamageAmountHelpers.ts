// Extracted from oracleIRExecutorDamageStepHandlers.ts for <40KB headroom.
// Cluster: damage amount stat/source/reference/bound-player lookup helpers.

import type { GameState, PlayerID } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import { getSourceLastKnownPermanent } from './oracleIRExecutorSourceLastKnown';
import { collectMostRecentLedgerCards } from './oracleIRLedgerCardAccess';
import { resolveSingleCreatureTargetId } from './oracleIRExecutorCreatureStepUtils';
import { getCardManaValue, getCardTypeLineLower } from './oracleIRExecutorPlayerUtils';
import { resolveSinglePermanentDamageTargetId } from './oracleIRExecutorDamageStepHandlers-handlers/oracleIRExecutorDamagePermanentTarget';
import { resolveControlledPermanentCountDamageAmount } from './oracleIRExecutorDamageStepHandlers-handlers/oracleIRExecutorDamageControlledCountAmount';
import { parseSimpleBattlefieldSelector } from './oracleIRExecutorBattlefieldParser';
import { normalizeRepeatedEachAllInList } from './oracleIRExecutorBattlefieldParser';
import { permanentMatchesSelector } from './oracleIRExecutorBattlefieldOps';
import { findSourceObject } from './oracleIRExecutorDamageStepHandlers-handlers/oracleIRExecutorDamagePreventionLookups';

export type DamageRuntime = {
  readonly lastMovedCards?: readonly any[];
  readonly lastDiscardedCards?: readonly any[];
  readonly lastExiledCards?: readonly any[];
  readonly lastSacrificedPermanents?: readonly any[];
  readonly lastTappedMatchingPermanentCount?: number;
  readonly lastReferenceAmount?: number;
};

export function readGrantedAbilityNames(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const names: string[] = [];
  for (const value of raw) {
    const name = typeof value === 'string'
      ? value.trim()
      : String((value as any)?.name || (value as any)?.type || '').trim();
    if (name) names.push(name);
  }
  return names;
}

export function mergeGrantedAbilityNames(...lists: unknown[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const list of lists) {
    for (const name of readGrantedAbilityNames(list)) {
      const key = name.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(name);
    }
  }
  return out;
}

export function readFiniteCardStat(value: unknown): number | null {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

export function readObjectStat(source: any, stat: 'power' | 'toughness' | 'mana_value'): number | null {
  if (!source || typeof source !== 'object') return null;
  if (stat === 'mana_value') {
    return getCardManaValue((source as any)?.card ?? source);
  }
  return readFiniteCardStat((source as any)?.[stat] ?? (source as any)?.card?.[stat]);
}

export function permanentTypeLineContains(permanent: any, needle: string): boolean {
  const normalizedNeedle = String(needle || '').trim().toLowerCase();
  if (!normalizedNeedle) return false;
  const singular = normalizedNeedle.endsWith('s') ? normalizedNeedle.slice(0, -1) : normalizedNeedle;
  const typeLine = getCardTypeLineLower(permanent);
  return new RegExp(`(^|[^a-z])${singular.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:s)?($|[^a-z])`, 'i').test(typeLine);
}

export function resolveReferenceDamageAmountFromState(
  state: GameState,
  amount: Extract<OracleEffectStep, { kind: 'deal_damage' }>['amount'],
  ctx: OracleIRExecutionContext
): number | null {
  if (amount.kind === 'greatest_power_among_creatures_you_control') {
    const controllerId = String(ctx.controllerId || '').trim();
    const powers = ((state.battlefield || []) as any[])
      .filter(permanent => String(permanent?.controller || '').trim() === controllerId)
      .filter(permanent => permanentTypeLineContains(permanent, 'creature'))
      .map(permanent => readObjectStat(permanent, 'power'))
      .filter((value): value is number => value !== null);
    return powers.length > 0 ? Math.max(0, ...powers) : 0;
  }

  if (amount.kind !== 'reference_amount') return null;
  const raw = String(amount.raw || '').replace(/\u2019/g, "'").trim().toLowerCase();
  const controllerId = String(ctx.controllerId || '').trim();
  if (!raw || !controllerId) return null;

  if (raw === 'the number of cards in your hand') {
    const player = ((state.players || []) as any[]).find(p => String(p?.id || '').trim() === controllerId);
    if (Array.isArray(player?.hand)) return player.hand.length;
    const zoneHand = (state as any)?.zones?.[controllerId]?.hand;
    if (Array.isArray(zoneHand)) return zoneHand.length;
    return 0;
  }

  if (raw === 'the number of attacking creatures') {
    return ((state.battlefield || []) as any[]).filter(permanent =>
      permanentTypeLineContains(permanent, 'creature') && Boolean(permanent?.attacking)
    ).length;
  }

  const controlledCount = resolveControlledPermanentCountDamageAmount(state, raw, ctx);
  if (controlledCount !== null) return controlledCount;

  return null;
}

export function resolveDamageAmountSourceObjects(
  state: GameState,
  source: Extract<OracleEffectStep, { kind: 'deal_damage' }>['source'],
  ctx: OracleIRExecutionContext,
  runtime?: DamageRuntime
): any[] {
  const ledgerMoved = collectMostRecentLedgerCards(ctx);
  const moved = ledgerMoved.length > 0
    ? ledgerMoved
    : (Array.isArray(runtime?.lastMovedCards) ? runtime.lastMovedCards : []);
  if (!source || (source as any).kind !== 'raw') {
    const directSource = findSourceObject(state, String(ctx.sourceId || '').trim());
    if (directSource) return [directSource];
    const lastKnownSource = getSourceLastKnownPermanent(state, ctx);
    return lastKnownSource ? [lastKnownSource] : [];
  }

  const raw = String((source as any).text || '')
    .replace(/\u2019/g, "'")
    .trim()
    .toLowerCase();
  if (!raw) return [];

  if (/^that (?:card|creature card)$/.test(raw)) {
    return moved;
  }

  if (/^(?:it|this (?:permanent|spell|creature|card))$/.test(raw)) {
    const directSource = findSourceObject(state, String(ctx.sourceId || '').trim());
    if (directSource) return [directSource];
    const lastKnownSource = getSourceLastKnownPermanent(state, ctx);
    if (lastKnownSource) return [lastKnownSource];
    return moved.length > 0 ? moved : [];
  }

  if (/^those creatures$/.test(raw)) {
    const ids = [
      ...(Array.isArray(ctx.lastMovedBattlefieldPermanentIds) ? ctx.lastMovedBattlefieldPermanentIds : []),
      ...(Array.isArray(ctx.selectorContext?.chosenObjectIds) ? ctx.selectorContext.chosenObjectIds : []),
    ]
      .map((id) => String(id || '').trim())
      .filter(Boolean);
    const uniqueIds = [...new Set(ids)];
    return uniqueIds
      .map((id) => (state.battlefield || []).find((entry: any) => String(entry?.id || '').trim() === id))
      .filter(Boolean);
  }

  const singleCreatureId = resolveSingleCreatureTargetId(state, source as any, ctx);
  if (singleCreatureId) {
    const permanent = (state.battlefield || []).find((entry: any) => String(entry?.id || '').trim() === singleCreatureId);
    return permanent ? [permanent] : [];
  }

  const selector = parseSimpleBattlefieldSelector({ kind: 'raw', text: normalizeRepeatedEachAllInList(String((source as any).text || '')) } as any);
  if (selector) {
    return ((state.battlefield || []) as any[]).filter((permanent: any) => permanentMatchesSelector(permanent, selector, ctx));
  }

  return [];
}

export function withDamageAmountTargetPlayer(
  ctx: OracleIRExecutionContext,
  playerId: PlayerID,
): OracleIRExecutionContext {
  return {
    ...ctx,
    selectorContext: {
      ...(ctx.selectorContext || {}),
      targetPlayerId: playerId,
    },
  };
}

// The runtime and the execution context both remember the last moved cards, so the same card is
// usually present twice. Summing stats over that list would double a single card's value.
export function dedupeReferencedCards(cards: readonly any[]): any[] {
  const seen = new Set<unknown>();
  const out: any[] = [];
  for (const card of cards) {
    const id = String(card?.id ?? card?.card?.id ?? '').trim();
    const key: unknown = id || card;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(card);
  }
  return out;
}

export function resolveDamageAmountBoundPlayerId(
  state: GameState,
  step: Extract<OracleEffectStep, { kind: 'deal_damage' }>,
  ctx: OracleIRExecutionContext,
  players: readonly PlayerID[],
): PlayerID | undefined {
  if (players[0]) return players[0];
  const creatureId = String(
    ctx.targetCreatureId
    || ctx.selectorContext?.targetCreatureId
    || ctx.selectorContext?.targetPermanentId
    || ctx.targetPermanentId
    || resolveSingleCreatureTargetId(state, step.target as any, ctx)
    || resolveSinglePermanentDamageTargetId(state, step.target, ctx)
    || '',
  ).trim();
  if (!creatureId) return undefined;
  const creature = ((state.battlefield || []) as any[]).find(
    (entry) => String(entry?.id || '').trim() === creatureId,
  );
  const controller = String(creature?.controller || creature?.controllerId || '').trim();
  return controller ? (controller as PlayerID) : undefined;
}
