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
  runtime?: { readonly lastMilledCards?: readonly any[]; readonly lastMovedCards?: readonly any[]; readonly lastDiscardedCardCount?: number; readonly lastDiscardedCards?: readonly any[]; readonly lastExiledCardCount?: number; readonly lastExiledCards?: readonly any[]; readonly lastSacrificedPermanents?: readonly any[]; readonly lastReferenceAmount?: number },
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
      runtime?.lastReferenceAmount,
      ctx.referenceAmount,
      typeof runtime?.lastDiscardedCardCount === 'number' && runtime.lastDiscardedCardCount > 0 ? runtime.lastDiscardedCardCount : undefined,
      typeof (ctx as any)?.lastDiscardedCardCount === 'number' && (ctx as any).lastDiscardedCardCount > 0 ? (ctx as any).lastDiscardedCardCount : undefined,
      Array.isArray(runtime?.lastDiscardedCards) && runtime!.lastDiscardedCards.length > 0 ? runtime!.lastDiscardedCards.length : undefined,
      Array.isArray((ctx as any)?.lastDiscardedCards) && (ctx as any).lastDiscardedCards.length > 0 ? (ctx as any).lastDiscardedCards.length : undefined,
      (ctx as any)?.eventData?.discardedCount,
      (ctx as any)?.triggerEventData?.count,
    ];
    for (const val of candidates) {
      const n = Number(val);
      if (Number.isFinite(n) && n >= 0) return Math.floor(n);
    }
  }

  // 6. "[N] [life] for each of the exiled cards" / "for each card exiled this way" (Spoils of the Vault, etc.)
  const exiledEachMatch = expr.match(/^(?:(\d+|a|an|one|two|three|four|five|six|seven|eight|nine|ten)\s+)?(?:life\s+)?for each (?:of the exiled cards?|cards? exiled this way)$/);
  if (exiledEachMatch) {
    const wordMap: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
    const rawUnit = String(exiledEachMatch[1] || '1').trim();
    const unit = wordMap[rawUnit] ?? Number(rawUnit);
    if (Number.isFinite(unit) && unit >= 0) {
      const exiledCount = Math.max(
        Number(runtime?.lastExiledCardCount) || 0,
        Array.isArray(runtime?.lastExiledCards) ? runtime.lastExiledCards.length : 0,
        Number((ctx as any)?.lastExiledCardCount) || 0,
        Array.isArray((ctx as any)?.lastExiledCards) ? (ctx as any).lastExiledCards.length : 0,
      );
      return Math.max(0, Math.floor(unit * Math.max(0, exiledCount)));
    }
  }

  // 7. "N [life] plus M [life] for each <thing> sacrificed/exiled/discarded this way" (Devouring Greed, etc.)
  const plusForEachMatch = expr.match(/^(\d+)\s*(?:life\s+)?plus\s+(\d+)\s*(?:life\s+)?for each (.+?) (sacrificed|exiled|discarded) this way$/);
  if (plusForEachMatch) {
    const base = Number(plusForEachMatch[1]);
    const unit = Number(plusForEachMatch[2]);
    const noun = String(plusForEachMatch[3] || '').trim().toLowerCase();
    const verb = String(plusForEachMatch[4] || '').trim().toLowerCase();
    if (Number.isFinite(base) && Number.isFinite(unit)) {
      const pickPool = (r: readonly any[] | undefined, c: readonly any[] | undefined): any[] =>
        Array.isArray(r) && r.length > 0 ? [...r] : (Array.isArray(c) ? [...c] : []);
      const pool: any[] = verb === 'sacrificed'
        ? pickPool(runtime?.lastSacrificedPermanents, (ctx as any)?.lastSacrificedPermanents)
        : verb === 'exiled'
          ? pickPool(runtime?.lastExiledCards, (ctx as any)?.lastExiledCards)
          : pickPool(runtime?.lastDiscardedCards, (ctx as any)?.lastDiscardedCards);
      const genericNoun = /^(?:card|cards|permanent|permanents|creature|creatures)$/.test(noun);
      const matchedCount = genericNoun
        ? pool.length
        : pool.filter((item: any) => {
            const tl = String(item?.card?.type_line || item?.type_line || '').toLowerCase();
            return tl.includes(noun);
          }).length;
      return Math.max(0, Math.floor(base + unit * matchedCount));
    }
  }

  return null;
}
