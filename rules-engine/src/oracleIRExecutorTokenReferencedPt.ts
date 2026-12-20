/**
 * Origin parent: rules-engine/src/oracleIRExecutorTokenStepHandlers.ts
 * Cluster: stamp created-token power/toughness from a referenced card or
 *   creature ("Its power is equal to that card's power...").
 * Public: applyReferencedTokenPowerToughness
 */

import type { GameState } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';

function readStat(entry: any, stat: 'power' | 'toughness'): number | null {
  const value = Number(
    entry?.[stat]
      ?? entry?.[`base${stat[0].toUpperCase()}${stat.slice(1)}`]
      ?? entry?.card?.[stat]
      ?? entry?.card?.[`base${stat[0].toUpperCase()}${stat.slice(1)}`],
  );
  return Number.isFinite(value) ? value : null;
}

function referencedObject(
  state: GameState,
  raw: string,
  ctx: OracleIRExecutionContext,
  runtime?: { lastMovedCards?: readonly unknown[]; lastDestroyedPermanents?: readonly unknown[] },
): any | null {
  const text = String(raw || '').toLowerCase();
  if (/this creature's power/.test(text)) {
    const sourceId = String(ctx.sourceId || '').trim();
    return ((state.battlefield || []) as any[]).find((perm) => String(perm?.id || '').trim() === sourceId) || null;
  }
  if (/that card's power/.test(text)) {
    const exiled = [
      ...(Array.isArray((ctx as any).lastExiledCards) ? (ctx as any).lastExiledCards : []),
      ...(Array.isArray(runtime?.lastMovedCards) ? runtime.lastMovedCards : []),
      ...(Array.isArray(ctx.lastMovedCards) ? ctx.lastMovedCards : []),
    ];
    return exiled.length > 0 ? exiled[exiled.length - 1] : null;
  }
  if (/that creature's power/.test(text)) {
    const destroyed = [
      ...(Array.isArray(runtime?.lastDestroyedPermanents) ? runtime.lastDestroyedPermanents : []),
      ...(Array.isArray((ctx as any).lastDestroyedPermanents) ? (ctx as any).lastDestroyedPermanents : []),
    ];
    if (destroyed.length > 0) return destroyed[destroyed.length - 1];
    const targetId = String(ctx.targetCreatureId || ctx.selectorContext?.targetCreatureId || '').trim();
    return ((state.battlefield || []) as any[]).find((perm) => String(perm?.id || '').trim() === targetId) || null;
  }
  return null;
}

export function applyReferencedTokenPowerToughness(
  state: GameState,
  createdTokenIds: readonly string[],
  step: Extract<OracleEffectStep, { kind: 'create_token' }>,
  ctx: OracleIRExecutionContext,
  runtime?: { lastMovedCards?: readonly unknown[]; lastDestroyedPermanents?: readonly unknown[] },
): GameState {
  const raw = String(step.raw || '');
  if (!/its power is equal to .+ power and its toughness is equal to .+ toughness/i.test(raw)) {
    return state;
  }
  const source = referencedObject(state, raw, ctx, runtime);
  const power = readStat(source, 'power');
  const toughness = readStat(source, 'toughness');
  if (power === null || toughness === null || createdTokenIds.length === 0) return state;

  const wanted = new Set(createdTokenIds.map((id) => String(id || '').trim()).filter(Boolean));
  const battlefield = ((state.battlefield || []) as any[]).map((perm) => {
    const id = String(perm?.id || '').trim();
    if (!wanted.has(id)) return perm;
    return {
      ...perm,
      power,
      toughness,
      basePower: power,
      baseToughness: toughness,
      card: {
        ...(perm.card || {}),
        power: String(power),
        toughness: String(toughness),
      },
    };
  });
  return { ...(state as any), battlefield } as GameState;
}
