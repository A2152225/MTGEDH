/**
 * AM-34: "If its controller has more than four cards in hand, they exile cards from their hand equal to the
 * difference." (Isildur's Fateful Strike). "Its" is the creature destroyed by the preceding step; the clause
 * was parsed as a bare exile step whose target is the whole sentence.
 * Public: tryApplyExileHandDifferenceOfDestroyedController (null = fall through).
 * Leaf must not import oracleIRExecutorBattlefieldExileStep.ts.
 */
import type { GameState, PlayerID } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import { exileExactCountFromHand } from './oracleIRExecutorZoneOpsGraveyardSelectMoves';
import { collectFilteredStepSubjects } from './oracleIRThisWayResolver';

type ExileStep = Extract<OracleEffectStep, { kind: 'exile' }>;

export type ExileHandDifferenceResult =
  | { readonly applied: true; readonly state: GameState; readonly log: readonly string[] }
  | { readonly applied: false; readonly message: string; readonly reason: 'player_choice_required'; readonly options: { readonly classification: 'player_choice' } };

const NUMBER_WORDS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7 };

function destroyedControllerId(state: GameState, ctx: OracleIRExecutionContext): string | null {
  const current = Number(ctx.currentStepIndex ?? -1);
  const kinds = ctx.appliedStepKinds;
  if (kinds && current > 0) {
    for (let i = current - 1; i >= 0; i--) {
      if (kinds.get(i) !== 'destroy') continue;
      const subjects = collectFilteredStepSubjects(ctx, i) as readonly any[];
      for (const subject of subjects) {
        const controller = String(subject?.controllerId || subject?.controller || subject?.lastKnownControllerId || '').trim();
        if (controller) return controller;
      }
    }
  }
  // Fallback: the bound target permanent, now in its owner's graveyard.
  const targetId = String(ctx.targetPermanentId || ctx.targetCreatureId || ctx.selectorContext?.targetPermanentId || '').trim();
  if (!targetId) return null;
  const stillThere = ((state.battlefield || []) as any[]).find((p) => String(p?.id || '').trim() === targetId);
  if (stillThere) return String(stillThere.controller || '').trim() || null;
  for (const player of state.players || []) {
    const gy = Array.isArray((player as any)?.graveyard) ? (player as any).graveyard : [];
    const hit = gy.find((card: any) => {
      const ids = [card?.permanentId, card?.sourcePermanentId, card?.id].map((v: unknown) => String(v || '').trim());
      return ids.includes(targetId) || ids.includes(targetId + '-card');
    });
    if (hit) return String(hit.controllerId || hit.lastKnownControllerId || (player as any).id || '').trim() || null;
  }
  return null;
}

export function tryApplyExileHandDifferenceOfDestroyedController(
  state: GameState,
  step: ExileStep,
  ctx: OracleIRExecutionContext,
): ExileHandDifferenceResult | null {
  const raw = String(step.raw || '').replace(/\u2019/g, "'").replace(/\s+/g, ' ').trim();
  const match = raw.match(/^if its controller has more than (\w+) cards in hand, (?:they|that player) exiles? cards from their hand equal to the difference\.?$/i);
  if (!match) return null;
  const word = match[1].toLowerCase();
  const threshold = /^\d+$/.test(word) ? Number(word) : NUMBER_WORDS[word];
  if (!Number.isFinite(threshold)) return null;
  const controller = destroyedControllerId(state, ctx);
  if (!controller) return { applied: true, state, log: ['No destroyed creature to read its controller from: ' + raw] };
  const player = (state.players || []).find((p: any) => String(p?.id || '').trim() === controller) as any;
  const hand: any[] = Array.isArray(player?.hand) ? player.hand : [];
  const difference = hand.length - threshold;
  if (difference <= 0) {
    return { applied: true, state, log: [controller + ' has ' + hand.length + ' card(s) in hand, not more than ' + threshold] };
  }
  const preferred = Array.isArray(ctx.selectorContext?.chosenObjectIds)
    ? ctx.selectorContext.chosenObjectIds.map((id) => String(id || '').trim()).filter((id) => hand.some((c) => String(c?.id || '').trim() === id))
    : [];
  if (preferred.length < difference && hand.length > difference && ctx.interactivePlayerChoices === true) {
    return {
      applied: false,
      message: controller + ' must choose ' + difference + ' card(s) to exile from hand: ' + raw,
      reason: 'player_choice_required',
      options: { classification: 'player_choice', metadata: { exileHandPlayerId: controller, exileHandCount: difference } } as any,
    };
  }
  const result = exileExactCountFromHand(state, controller as PlayerID, difference, 'any', preferred);
  if (result.kind !== 'applied') {
    if (result.kind === 'player_choice_required' && ctx.interactivePlayerChoices === true) {
      return {
        applied: false,
        message: controller + ' must choose ' + difference + ' card(s) to exile from hand: ' + raw,
        reason: 'player_choice_required',
        options: { classification: 'player_choice', metadata: { exileHandPlayerId: controller, exileHandCount: difference } } as any,
      };
    }
    // Non-interactive: exile the first cards deterministically.
    const ids = hand.slice(0, difference).map((c) => String(c?.id || '').trim());
    const retry = exileExactCountFromHand(state, controller as PlayerID, difference, 'any', ids);
    if (retry.kind !== 'applied') return { applied: true, state, log: ['Could not exile from hand: ' + raw] };
    return { applied: true, state: retry.state, log: [...retry.log] };
  }
  return { applied: true, state: result.state, log: [...result.log] };
}
