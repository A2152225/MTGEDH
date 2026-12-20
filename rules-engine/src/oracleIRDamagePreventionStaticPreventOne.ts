/**
 * Origin parent: rules-engine/src/oracleIRDamagePrevention.ts
 * Cluster: static "If a source an opponent controls would deal damage to you, prevent 1 of that damage."
 * Public: reduceDamageFromStaticPreventOne
 * Leaf must not import oracleIRDamagePrevention.ts.
 */

import type { GameState } from '../../shared/src';

const PREVENT_ONE_RE =
  /if a source an opponent controls would deal damage to you,\s*prevent 1 of that damage/;

function normalizeOracle(text: string): string {
  return String(text || '').replace(/\s+/g, ' ').trim().toLowerCase();
}

function permanentOracle(permanent: any): string {
  return String(permanent?.card?.oracle_text || permanent?.oracle_text || '');
}

function sourceControllerId(state: GameState, damageSourceId: string): string {
  const id = String(damageSourceId || '').trim();
  if (!id) return '';
  const permanent = (state.battlefield || []).find(
    (entry: any) => String(entry?.id || '').trim() === id
      || String(entry?.card?.id || '').trim() === id,
  );
  if (permanent) return String(permanent.controller || '').trim();
  const stack = Array.isArray((state as any)?.stack) ? (state as any).stack : [];
  const item = stack.find((entry: any) =>
    String(entry?.id || '').trim() === id
    || String(entry?.card?.id || '').trim() === id
    || String(entry?.source || '').trim() === id,
  );
  return String(item?.controller || item?.controllerId || item?.card?.controller || '').trim();
}

/** Each matching permanent prevents 1 damage from an opponent's source to its controller. */
export function reduceDamageFromStaticPreventOne(
  state: GameState,
  amount: number,
  damageSourceId: string | undefined,
  targetPlayerId: string,
  targetPermanentId: string,
): { remaining: number; log: string[] } {
  if (targetPermanentId || !targetPlayerId || amount <= 0) {
    return { remaining: amount, log: [] };
  }
  const sourceController = sourceControllerId(state, String(damageSourceId || ''));
  if (!sourceController || sourceController === targetPlayerId) {
    return { remaining: amount, log: [] };
  }

  let prevented = 0;
  for (const permanent of state.battlefield || []) {
    if (String((permanent as any)?.controller || '').trim() !== targetPlayerId) continue;
    if ((permanent as any)?.faceDown) continue;
    if (!PREVENT_ONE_RE.test(normalizeOracle(permanentOracle(permanent)))) continue;
    prevented += 1;
  }
  if (prevented <= 0) return { remaining: amount, log: [] };
  const remaining = Math.max(0, amount - prevented);
  return {
    remaining,
    log: [`Prevented ${amount - remaining} damage (prevent 1)`],
  };
}
