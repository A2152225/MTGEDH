/**
 * AM-34 commander-canary add_counter selectors.
 *  - Ecstatic Beauty: "Put four time counters on each of those cards that has suspend." ("those cards" are the
 *    cards exiled by the preceding impulse exile.)
 *  - Misfortune (audited text loses its modal line breaks): "You put a +1/+1 counter on each creature you control
 *    and gain 4 life." parsed as one add_counter whose target text swallowed "and gain 4 life".
 * Public: tryApplyAm34CanaryAddCounterSelectors (returns null to fall through).
 * Leaf must not import oracleIRExecutorBattlefieldStepHandlers.ts.
 */
import type { GameState, PlayerID } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import type { BattlefieldStepHandlerResult, RecentBattlefieldRuntime } from './oracleIRExecutorBattlefieldStepTypes';
import { adjustLife, readPlayerZoneCards } from './oracleIRExecutorPlayerUtils';
import { resolveMassBattlefieldSelector } from './oracleIRExecutorMassBattlefieldSelectorResolver';

type AddCounterStep = Extract<OracleEffectStep, { kind: 'add_counter' }>;

const norm = (value: unknown): string =>
  String(value || '').replace(/\u2019/g, "'").replace(/\s+/g, ' ').trim().toLowerCase();

function cardHasSuspend(card: any): boolean {
  const text = [card?.oracle_text, card?.card?.oracle_text, ...(Array.isArray(card?.keywords) ? card.keywords : [])]
    .map((part) => String(part || ''))
    .join(' ');
  return /\bsuspend\b/i.test(text);
}

function tryTimeCountersOnExiledSuspendCards(
  state: GameState,
  step: AddCounterStep,
  ctx: OracleIRExecutionContext,
  runtime?: RecentBattlefieldRuntime,
): BattlefieldStepHandlerResult | null {
  const targetText = norm((step.target as { text?: string } | undefined)?.text || '');
  if (!/^each of (?:those|the exiled) cards that (?:has|have) suspend$/.test(targetText)) return null;
  if (norm(step.counter) !== 'time') return null;
  const amount = step.amount?.kind === 'number' ? Math.max(0, Math.floor(step.amount.value)) : null;
  if (amount === null) return null;
  const controllerId = String(ctx.controllerId || 'p1').trim() || 'p1';
  const sourceName = String(ctx.sourceName || '').trim();
  const recent = [
    ...(Array.isArray(runtime?.lastExiledCards) ? runtime.lastExiledCards : []),
    ...(Array.isArray(ctx.lastExiledCards) ? ctx.lastExiledCards : []),
    ...(Array.isArray(runtime?.lastMovedCards) ? runtime.lastMovedCards : []),
    ...(Array.isArray(ctx.lastMovedCards) ? ctx.lastMovedCards : []),
  ];
  const recentIds = new Set(recent.map((card: any) => String(card?.id || card?.card?.id || '').trim()).filter(Boolean));
  const wanted = new Set<string>();
  for (const player of state.players || []) {
    const playerId = String((player as any)?.id || '').trim();
    if (!playerId) continue;
    for (const card of readPlayerZoneCards(state, playerId as PlayerID, player, 'exile')) {
      const id = String(card?.id || '').trim();
      if (!id || !cardHasSuspend(card)) continue;
      const exiledBySource = sourceName && String(card?.exiledBy || '').trim() === sourceName;
      if (recentIds.has(id) || exiledBySource) wanted.add(id);
    }
  }
  if (wanted.size === 0 || amount === 0) {
    return { applied: true, state, log: ['No exiled card with suspend gets time counters: ' + String(step.raw || '')] };
  }
  let count = 0;
  const players = (state.players || []).map((player: any) => {
    const exile = Array.isArray(player?.exile) ? player.exile : null;
    if (!exile) return player;
    let changed = false;
    const nextExile = exile.map((card: any) => {
      if (!wanted.has(String(card?.id || '').trim())) return card;
      changed = true;
      count += 1;
      const counters = { ...((card?.counters || {}) as Record<string, number>) };
      counters.time = (Number(counters.time ?? 0) || 0) + amount;
      return { ...card, counters };
    });
    return changed ? { ...player, exile: nextExile } : player;
  });
  void controllerId;
  return {
    applied: true,
    state: { ...(state as any), players } as GameState,
    log: ['Put ' + amount + ' time counter(s) on ' + count + ' exiled card(s) with suspend'],
  };
}

function tryCompoundCounterAndGainLife(
  state: GameState,
  step: AddCounterStep,
  ctx: OracleIRExecutionContext,
): BattlefieldStepHandlerResult | null {
  const targetText = norm((step.target as { text?: string } | undefined)?.text || '');
  const match = targetText.match(/^((?:each|all) creatures? (?:you control|your opponents control|target player controls|that player controls)) and (?:(you|that player|they) )?gains? (\d+) life$/);
  if (!match) return null;
  const amount = step.amount?.kind === 'number' ? Math.max(0, Math.floor(step.amount.value)) : null;
  if (amount === null) return null;
  const selectorText = match[1];
  const gain = Number(match[3]);
  const controllerId = String(ctx.controllerId || 'p1').trim() || 'p1';
  const targets = resolveMassBattlefieldSelector(state, selectorText, ctx);
  if (targets === null) return null;
  const counterName = String(step.counter || '+1/+1');
  const ids = new Set(targets.map((p: any) => String(p?.id || '').trim()).filter(Boolean));
  const battlefield = ((state.battlefield || []) as any[]).map((perm) => {
    if (!ids.has(String(perm?.id || '').trim())) return perm;
    const counters = { ...((perm?.counters || {}) as Record<string, number>) };
    counters[counterName] = (Number(counters[counterName] ?? 0) || 0) + amount;
    return { ...perm, counters };
  });
  let nextState = { ...(state as any), battlefield } as GameState;
  const log = ['Put ' + amount + ' ' + counterName + ' counter(s) on ' + ids.size + ' creature(s)'];
  let gainer = controllerId;
  if (match[2] && match[2] !== 'you') {
    const other = String(ctx.selectorContext?.targetPlayerId || (ctx as any).targetPlayerId || '').trim();
    if (other) gainer = other;
  }
  if (gain > 0) {
    const lifeResult = adjustLife(nextState, gainer as PlayerID, gain);
    nextState = lifeResult.state;
    log.push(...lifeResult.log);
  }
  return { applied: true, state: nextState, log };
}

export function tryApplyAm34CanaryAddCounterSelectors(
  state: GameState,
  step: AddCounterStep,
  ctx: OracleIRExecutionContext,
  runtime?: RecentBattlefieldRuntime,
): BattlefieldStepHandlerResult | null {
  if (!step || step.kind !== 'add_counter') return null;
  return tryTimeCountersOnExiledSuspendCards(state, step, ctx, runtime)
    ?? tryCompoundCounterAndGainLife(state, step, ctx);
}
