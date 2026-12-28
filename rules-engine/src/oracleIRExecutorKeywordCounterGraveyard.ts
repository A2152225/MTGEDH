// Generic graveyard-keyword counter helpers (Kathril, Aspect Warper and similar cards).
// Public entries: tryApplyGraveyardKeywordCounterAddStep, tryApplyRepeatKeywordCounterProcess.

import type { GameState } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';

function readGraveyardCards(state: GameState, playerId: string): any[] {
  const player = (state.players || []).find((p: any) => String(p?.id || '').trim() === playerId) as any;
  const pGy = Array.isArray(player?.graveyard) ? player.graveyard : [];
  const zGy = Array.isArray((state as any)?.zones?.[playerId]?.graveyard) ? (state as any).zones[playerId].graveyard : [];
  return pGy.length > 0 ? pGy : zGy;
}

function graveyardHasCreatureWithKeyword(state: GameState, controllerId: string, keyword: string): boolean {
  const kw = String(keyword || '').trim().toLowerCase();
  if (!kw) return false;
  const gy = readGraveyardCards(state, controllerId);
  const kwRx = new RegExp('\\b' + kw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b', 'i');
  return gy.some((card: any) => {
    const tl = String(card?.type_line || card?.card?.type_line || '').toLowerCase();
    if (!/\bcreature\b/.test(tl)) return false;
    const kws = [
      ...(Array.isArray(card?.keywords) ? card.keywords : []),
      ...(Array.isArray(card?.card?.keywords) ? card.card.keywords : []),
    ].map((k: any) => String(k || '').trim().toLowerCase());
    if (kws.includes(kw)) return true;
    const ot = String(card?.oracle_text || card?.card?.oracle_text || '');
    return kwRx.test(ot);
  });
}

function pickControlledCreatureId(state: GameState, controllerId: string, ctx: OracleIRExecutionContext): string | null {
  const bf = (state.battlefield || []) as any[];
  const creatures = bf.filter((p) =>
    String(p?.controller || '').trim() === controllerId
    && /\bcreature\b/i.test(String(p?.card?.type_line || p?.type_line || '')),
  );
  if (creatures.length === 0) return null;
  const sourceId = String(ctx.sourceId || '').trim();
  const chosenIds = new Set((Array.isArray(ctx.selectorContext?.chosenObjectIds) ? ctx.selectorContext.chosenObjectIds : []).map((id) => String(id || '').trim()));
  const picked = creatures.find((c) => chosenIds.has(String(c?.id || '').trim()))
    || creatures.find((c) => String(c?.id || '').trim() === sourceId)
    || creatures[0];
  return String(picked?.id || '').trim() || null;
}

function addKeywordCountersToPermanent(state: GameState, permId: string, keywords: readonly string[]): GameState {
  if (!permId || keywords.length === 0) return state;
  const nextBf = ((state.battlefield || []) as any[]).map((p) => {
    if (String(p?.id || '').trim() !== permId) return p;
    const counters = { ...(p?.counters || {}) } as Record<string, number>;
    for (const kw of keywords) {
      const key = String(kw || '').trim().toLowerCase();
      if (!key) continue;
      counters[key] = (Number(counters[key]) || 0) + 1;
    }
    return { ...p, counters };
  });
  return { ...(state as any), battlefield: nextBf } as GameState;
}

export function tryApplyGraveyardKeywordCounterAddStep(
  state: GameState,
  step: Extract<OracleEffectStep, { kind: 'add_counter' }>,
  ctx: OracleIRExecutionContext,
): { readonly applied: true; readonly state: GameState; readonly log: readonly string[] } | null {
  const targetText = String((step.target as any)?.text || '').trim().toLowerCase();
  const m = targetText.match(/^any creature you control if a creature card in your graveyard has (.+)$/);
  if (!m) return null;
  const controllerId = String(ctx.controllerId || '').trim();
  const keyword = String(step.counter || m[1] || '').trim().toLowerCase();
  if (!controllerId || !keyword) return { applied: true, state, log: ['No matching graveyard keyword'] };
  if (!graveyardHasCreatureWithKeyword(state, controllerId, keyword)) {
    return { applied: true, state, log: ['No creature card with ' + keyword + ' in graveyard'] };
  }
  const targetId = pickControlledCreatureId(state, controllerId, ctx);
  if (!targetId) return { applied: true, state, log: ['No controlled creature for ' + keyword + ' counter'] };
  const nextState = addKeywordCountersToPermanent(state, targetId, [keyword]);
  return { applied: true, state: nextState, log: ['Put a ' + keyword + ' counter on ' + targetId] };
}

export function tryApplyRepeatKeywordCounterProcess(
  state: GameState,
  step: Extract<OracleEffectStep, { kind: 'conditional' }>,
  ctx: OracleIRExecutionContext,
): { readonly applied: true; readonly state: GameState; readonly log: readonly string[] } | null {
  const raw = String(step.condition?.raw || step.raw || '').trim();
  const m = raw.match(/^repeat this process for (.+)$/i);
  if (!m) return null;
  const controllerId = String(ctx.controllerId || '').trim();
  if (!controllerId) return { applied: true, state, log: ['Repeated keyword counter process (0 added)'] };
  const keywords = String(m[1] || '')
    .replace(/\band\b/gi, ',')
    .split(',')
    .map((k) => k.replace(/\.$/, '').trim().toLowerCase())
    .filter(Boolean);
  const matched = keywords.filter((kw) => graveyardHasCreatureWithKeyword(state, controllerId, kw));
  if (matched.length === 0) {
    return { applied: true, state, log: ['Repeated keyword counter process (0 matching keywords in graveyard)'] };
  }
  const targetId = pickControlledCreatureId(state, controllerId, ctx);
  if (!targetId) return { applied: true, state, log: ['No controlled creature for repeated keyword counters'] };
  const nextState = addKeywordCountersToPermanent(state, targetId, matched);
  return { applied: true, state: nextState, log: ['Put ' + matched.join(', ') + ' counter(s) on ' + targetId] };
}
