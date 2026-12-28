// rules-engine/src/oracleIRExecutorQuantityExtensions.ts
// Generic oracle-pattern quantity extensions extracted to keep oracleIRExecutorResolveQuantity.ts < 40KB.
// Public entries: resolveXQuantityFallback, tryResolveExtendedQuantity

import type { GameState, PlayerID } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import { getCardManaValue, getVoteCountForChoice } from './oracleIRExecutorPlayerUtils';
import { getProcessedBattlefield, readPermanentPower } from './oracleIRExecutorCreatureStepUtils';

export function resolveXQuantityFallback(
  state: GameState,
  ctx: OracleIRExecutionContext,
  runtime?: { readonly lastReferenceAmount?: number },
  options?: { readonly whereX?: { readonly kind: string; readonly raw: string }; readonly step?: OracleEffectStep },
): number | null {
  const directX = Number(ctx.xValue ?? ctx.selectorContext?.xValue);
  if (Number.isFinite(directX)) return Math.max(0, Math.floor(directX));

  const sourceId = String(ctx.sourceId || '').trim();
  if (sourceId) {
    const stackItem = ((state.stack || []) as any[]).find((s) => String(s?.id || '').trim() === sourceId);
    const stackX = Number(stackItem?.xValue ?? stackItem?.chosenX);
    if (Number.isFinite(stackX)) return Math.max(0, Math.floor(stackX));
  }

  const fromReference = Number(runtime?.lastReferenceAmount ?? ctx.referenceAmount);
  if (Number.isFinite(fromReference)) return Math.max(0, Math.floor(fromReference));

  // CR 107.3b: When a spell or ability has {X} without an unresolved "where X is" clause,
  // an unspecified/unpaid X resolves to 0.
  const stepRaw = String(options?.step?.raw || '').toLowerCase();
  if (!options?.whereX && !/\bwhere\s+x\s+is\b/.test(stepRaw)) {
    return 0;
  }
  return null;
}

export function tryResolveExtendedQuantity(
  state: GameState,
  controllerId: PlayerID,
  normalizedExpr: string,
  ctx: OracleIRExecutionContext,
  runtime?: { readonly lastMilledCards?: readonly any[]; readonly lastMovedCards?: readonly any[]; readonly lastDiscardedCardCount?: number; readonly lastDiscardedCards?: readonly any[]; readonly lastReferenceAmount?: number },
): number | null {
  const expr = String(normalizedExpr || '').replace(/[\u2019']/g, "'").replace(/\s+/g, ' ').trim().toLowerCase();
  if (!expr) return null;

  // 1. "the amassed army's power" (Surrounded by Orcs, etc.)
  if (/^(?:the )?amassed army's power$/.test(expr) || /^the army's power$/.test(expr)) {
    const bf = getProcessedBattlefield(state);
    const armies = bf.filter((p: any) =>
      String(p?.controller || '').trim() === String(controllerId || '').trim()
      && /\barmy\b/i.test(String(p?.card?.type_line || p?.type_line || '')),
    );
    if (armies.length === 0) return 0;
    const refIds = new Set(
      [
        ...(Array.isArray(ctx.lastMovedBattlefieldPermanentIds) ? ctx.lastMovedBattlefieldPermanentIds : []),
        String(ctx.lastReferencedPermanentId || '').trim(),
      ].filter(Boolean),
    );
    const targetArmy = armies.find((a: any) => refIds.has(String(a?.id || '').trim())) || armies[armies.length - 1];
    const pwr = readPermanentPower(targetArmy);
    return pwr !== null ? Math.max(0, pwr) : 0;
  }

  // 2. "a card for each opponent who lost life this turn" / "the number of opponents who lost life this turn" (Kaito, Bane of Nightmares, etc.)
  if (/(?:for each opponent who lost life this turn|number of opponents who lost life this turn)/.test(expr)) {
    const players = (state.players || []) as any[];
    let count = 0;
    for (const p of players) {
      const pid = String(p?.id || '').trim();
      if (!pid || pid === String(controllerId || '').trim() || p?.hasLost) continue;
      const lost = Number((state as any).lifeLostThisTurn?.[pid] ?? (state as any).playersLostLifeThisTurn?.[pid] ?? 0);
      if (lost > 0 || Boolean(p?.lostLifeThisTurn)) count += 1;
    }
    return count;
  }

  // 3. "the total mana value of cards milled this way" (Fateful Tempest, etc.)
  if (/^(?:the )?total mana value of (?:the )?cards? milled this way$/.test(expr)) {
    const milled = [
      ...(Array.isArray(runtime?.lastMilledCards) ? runtime!.lastMilledCards : []),
      ...(Array.isArray((ctx as any)?.lastMilledCards) ? (ctx as any).lastMilledCards : []),
    ];
    let total = 0;
    for (const c of milled) {
      const mv = Number(getCardManaValue(c) ?? c?.cmc ?? c?.card?.cmc ?? 0);
      if (Number.isFinite(mv) && mv > 0) total += mv;
    }
    return total;
  }

  // 4. "a card for each <choice> vote" / "each <choice> vote" (Fateful Tempest, Capital Punishment, etc.)
  const voteMatch = expr.match(/(?:^|for )each ([a-z0-9' -]+?) vote$/);
  if (voteMatch) {
    const choice = String(voteMatch[1] || '').trim();
    if (choice) {
      const fromCtx = getVoteCountForChoice(ctx, choice);
      const tallies = (state as any)?.lastVoteResults || (state as any)?.voteResults || null;
      const votes = fromCtx !== null ? fromCtx : (tallies && typeof tallies === 'object' ? Number(tallies[choice] ?? 0) : 0);
      return votes !== null && Number.isFinite(votes) ? Math.max(0, votes) : 0;
    }
  }

  // 5. "that many" / "that much" from discard/exile/mill/reference counts (Scrounging Skyray, Marauding Mako, Magmakin Artillerist)
  if (expr === 'that many' || expr === 'that much') {
    const candidates = [
      runtime?.lastDiscardedCardCount,
      (ctx as any)?.lastDiscardedCardCount,
      Array.isArray(runtime?.lastDiscardedCards) && runtime!.lastDiscardedCards.length > 0 ? runtime!.lastDiscardedCards.length : undefined,
      Array.isArray((ctx as any)?.lastDiscardedCards) && (ctx as any).lastDiscardedCards.length > 0 ? (ctx as any).lastDiscardedCards.length : undefined,
      runtime?.lastReferenceAmount,
      ctx.referenceAmount,
      (ctx as any)?.eventData?.discardedCount,
      (ctx as any)?.triggerEventData?.count,
    ];
    for (const val of candidates) {
      const n = Number(val);
      if (Number.isFinite(n) && n >= 0) return Math.floor(n);
    }
  }

  return null;
}
