/**
 * AM-34: "For each permanent destroyed this way, its controller reveals cards from the top of their library
 * until an artifact or creature card is revealed and exiles that card." (Indomitable Creativity).
 * The player selector "each controller of a permanent destroyed this way" had no resolver.
 * Public: tryApplyRevealUntilByControllersOfDestroyedThisWay (null = fall through).
 */
import type { GameState, PlayerID } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import { collectFilteredStepSubjects } from './oracleIRThisWayResolver';
import { readPlayerZoneCards, writePlayerZoneCards } from './oracleIRExecutorPlayerZoneAccess';

type RevealTopStep = Extract<OracleEffectStep, { kind: 'reveal_top' }>;

export type RevealUntilDestroyedResult = {
  readonly applied: true;
  readonly state: GameState;
  readonly log: readonly string[];
  readonly lastRevealedCards?: readonly any[];
  readonly lastExiledCards?: readonly any[];
};

function destroyedSubjects(ctx: OracleIRExecutionContext): any[] {
  const current = Number(ctx.currentStepIndex ?? -1);
  const kinds = ctx.appliedStepKinds;
  if (!kinds || current <= 0) return [];
  for (let i = current - 1; i >= 0; i--) {
    if (kinds.get(i) !== 'destroy') continue;
    return [...(collectFilteredStepSubjects(ctx, i) as readonly any[])];
  }
  return [];
}

export function tryApplyRevealUntilByControllersOfDestroyedThisWay(
  state: GameState,
  step: RevealTopStep,
  ctx: OracleIRExecutionContext,
): RevealUntilDestroyedResult | null {
  const who = String((step.who as { text?: string } | undefined)?.text || '').replace(/\s+/g, ' ').trim().toLowerCase();
  if (!/^each controller of an? (?:permanent|artifact|creature)s? destroyed this way$/.test(who)) return null;
  const amountRaw = String((step.amount as { raw?: string } | undefined)?.raw || '').toLowerCase();
  const until = amountRaw.match(/^until an? (.+?) card is revealed$/);
  if (!until) return null;
  const types = until[1].split(/\s*(?:,|and\/or|or|and)\s*/).map((t) => t.replace(/^an? /, '').trim()).filter(Boolean);
  const exileMatch = /\band exiles? that card\b/i.test(String(step.raw || ''));
  const subjects = destroyedSubjects(ctx);
  // One reveal per destroyed permanent, by that permanent's controller.
  const controllers = subjects
    .map((s) => String(s?.controllerId || s?.controller || s?.lastKnownControllerId || s?.ownerId || '').trim())
    .filter(Boolean);
  if (controllers.length === 0) {
    return { applied: true, state, log: ['No permanent was destroyed this way, so nobody reveals cards'] };
  }
  let nextState = state;
  const log: string[] = [];
  const revealedAll: any[] = [];
  const exiledAll: any[] = [];
  for (const playerId of controllers) {
    const player = (nextState.players || []).find((p: any) => String(p?.id || '').trim() === playerId) as any;
    if (!player) continue;
    const library = [...readPlayerZoneCards(nextState, playerId as PlayerID, player, 'library')];
    const revealed: any[] = [];
    let hitIndex = -1;
    for (let i = 0; i < library.length; i++) {
      revealed.push(library[i]);
      const typeLine = String(library[i]?.type_line || library[i]?.card?.type_line || '').toLowerCase();
      if (types.some((t) => new RegExp('\\b' + t + '\\b').test(typeLine))) { hitIndex = i; break; }
    }
    revealedAll.push(...revealed.map((c) => ({ ...c, ownerId: c?.ownerId || playerId })));
    log.push(playerId + ' reveals ' + (revealed.map((c) => String(c?.name || 'unknown card')).join(', ') || 'no cards'));
    if (hitIndex < 0 || !exileMatch) continue;
    const hit = library[hitIndex];
    const rest = library.filter((_, i) => i !== hitIndex);
    const exile = Array.isArray(player.exile) ? [...player.exile] : [];
    const players = (nextState.players || []).map((p: any) => String(p?.id || '').trim() === playerId ? { ...p } : p);
    nextState = { ...(nextState as any), players } as GameState;
    const nextPlayer = (nextState.players || []).find((p: any) => String(p?.id || '').trim() === playerId) as any;
    writePlayerZoneCards(nextState, playerId as PlayerID, nextPlayer, 'library', rest);
    nextPlayer.exile = [...exile, { ...hit, zone: 'exile' }];
    exiledAll.push({ ...hit, ownerId: hit?.ownerId || playerId });
    log.push(playerId + ' exiles ' + String(hit?.name || 'that card'));
  }
  return {
    applied: true,
    state: nextState,
    log,
    ...(revealedAll.length > 0 ? { lastRevealedCards: revealedAll } : {}),
    ...(exiledAll.length > 0 ? { lastExiledCards: exiledAll } : {}),
  };
}
