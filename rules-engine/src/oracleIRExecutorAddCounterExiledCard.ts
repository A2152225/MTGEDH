/**
 * Generic handler for putting counters on an exiled card referenced as "it"
 * (e.g., Alaundo the Seer: "exile a card from your hand and put a number of time counters on it equal to its mana value").
 * Extracted to keep oracleIRExecutorBattlefieldStepHandlers.ts under 40KB.
 */
import type { GameState } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import type { BattlefieldStepHandlerResult } from './oracleIRExecutorBattlefieldStepTypes';
import { getCardManaValue } from './oracleIRExecutorPlayerUtils';

function readCardManaValue(card: any): number | null {
  const mv = getCardManaValue(card);
  if (typeof mv === 'number' && Number.isFinite(mv)) return Math.max(0, Math.floor(mv));
  const fallback = Number(card?.cmc ?? card?.manaValue ?? card?.card?.cmc ?? card?.card?.manaValue);
  return Number.isFinite(fallback) ? Math.max(0, Math.floor(fallback)) : null;
}

export function tryApplyAddCounterToExiledCard(
  state: GameState,
  step: Extract<OracleEffectStep, { kind: 'add_counter' }>,
  ctx: OracleIRExecutionContext,
  resolvedAmount: number | null | undefined,
  runtime?: { readonly lastMovedCards?: readonly any[]; readonly lastCreatedTokenIds?: readonly string[] },
): BattlefieldStepHandlerResult | null {
  const rawTarget = String((step.target as any)?.text || '').trim().toLowerCase();
  if (rawTarget !== 'it' && rawTarget !== 'that card' && rawTarget !== 'the exiled card') return null;

  // "Create a ... token. ... Put X +1/+1 counters on it": after a token was created, "it" is that token.
  if (rawTarget === 'it') {
    const createdIds = (Array.isArray(runtime?.lastCreatedTokenIds) ? runtime!.lastCreatedTokenIds! : [])
      .map((id) => String(id || '').trim()).filter(Boolean);
    const tokenOnBattlefield = createdIds.length > 0 && ((state.battlefield || []) as any[]).some(
      (p: any) => createdIds.includes(String(p?.id || '').trim()),
    );
    if (tokenOnBattlefield) return null;
  }

  const moved = [
    ...(Array.isArray(runtime?.lastMovedCards) ? runtime!.lastMovedCards : []),
    ...(Array.isArray((ctx as any).lastMovedCards) ? (ctx as any).lastMovedCards : []),
    ...(Array.isArray((ctx as any).lastExiledCards) ? (ctx as any).lastExiledCards : []),
  ];
  if (moved.length === 0) {
    const amtRawEarly = step.amount?.kind === 'reference_amount' ? String(step.amount.raw || '').trim().toLowerCase() : '';
    const isTimeOnExiled = String(step.counter || '').trim().toLowerCase() === 'time' && /^(?:its|that card'?s|the exiled card'?s) mana value$/.test(amtRawEarly);
    if (!isTimeOnExiled) return null;
    const ctrlId = String(ctx.controllerId || '').trim();
    const ctrlPlayer = ((state.players || []) as any[]).find((p: any) => String(p?.id || '').trim() === ctrlId);
    const pEx = Array.isArray(ctrlPlayer?.exile) ? ctrlPlayer.exile : [];
    const zEx = Array.isArray((state as any).zones?.[ctrlId]?.exile) ? (state as any).zones[ctrlId].exile : [];
    const exileList = pEx.length > 0 ? pEx : zEx;
    if (exileList.length === 0) return null;
    moved.push(exileList[exileList.length - 1]);
  }

  const targetIds = new Set(
    moved.map((c: any) => String(c?.id || c?.card?.id || '').trim()).filter(Boolean),
  );
  if (targetIds.size === 0) return null;

  // Only handle cards currently in an exile zone (not on the battlefield).
  const onBattlefield = ((state.battlefield || []) as any[]).some(
    (p: any) => targetIds.has(String(p?.id || '').trim()) || targetIds.has(String(p?.card?.id || '').trim()),
  );
  if (onBattlefield) return null;

  const counterName = String(step.counter || 'time').trim();
  let matchedCard: any = null;
  for (const player of (state.players || []) as any[]) {
    const pid = String(player?.id || '').trim();
    const pExile = Array.isArray(player?.exile) ? player.exile : [];
    const zExile = Array.isArray((state as any).zones?.[pid]?.exile) ? (state as any).zones[pid].exile : [];
    const found = [...pExile, ...zExile].find((c: any) => targetIds.has(String(c?.id || c?.card?.id || '').trim()));
    if (found) {
      matchedCard = found;
      break;
    }
  }
  if (!matchedCard) return null;

  let amount = typeof resolvedAmount === 'number' && Number.isFinite(resolvedAmount) ? resolvedAmount : null;
  if (amount === null) {
    const amtRaw = step.amount?.kind === 'reference_amount'
      ? String(step.amount.raw || '').trim().toLowerCase()
      : '';
    if (/^(?:its|that card'?s|the exiled card'?s) mana value$/.test(amtRaw)) {
      amount = readCardManaValue(matchedCard);
    }
  }
  if (amount === null) return null;
  if (amount <= 0) {
    return { applied: true, state, log: [`Put 0 ${counterName} counters on exiled card`] };
  }

  const matchedId = String(matchedCard?.id || matchedCard?.card?.id || '').trim();
  const updateCard = (c: any) => {
    const cid = String(c?.id || c?.card?.id || '').trim();
    if (cid !== matchedId) return c;
    const counters = { ...((c?.counters || {}) as Record<string, number>) };
    counters[counterName] = (Number(counters[counterName] ?? 0) || 0) + amount!;
    return { ...c, counters };
  };

  const nextPlayers = ((state.players || []) as any[]).map((p: any) => {
    if (!Array.isArray(p?.exile)) return p;
    return { ...p, exile: p.exile.map(updateCard) };
  });
  const nextZones = (state as any).zones ? { ...(state as any).zones } : undefined;
  if (nextZones) {
    for (const pid of Object.keys(nextZones)) {
      if (Array.isArray(nextZones[pid]?.exile)) {
        nextZones[pid] = { ...nextZones[pid], exile: nextZones[pid].exile.map(updateCard) };
      }
    }
  }

  return {
    applied: true,
    state: { ...(state as any), players: nextPlayers, ...(nextZones ? { zones: nextZones } : {}) } as GameState,
    log: [`Put ${amount} ${counterName} counter(s) on exiled card ${String(matchedCard?.name || matchedId)}`],
  };
}
