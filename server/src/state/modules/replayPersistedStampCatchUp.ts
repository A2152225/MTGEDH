// server/src/state/modules/replayPersistedStampCatchUp.ts
// Replay/undo drift safety net.
//
// Every persisted event row carries the live turn/phase/step at append time
// (db appendEvent + restampLatestEvent). When an action row that can never
// change the step by itself (priority pass, cast, activation, land play) was
// recorded in a LATER step of the SAME turn than the replay has reached, the
// live game advanced without persisting a nextStep (seen in game_mxwnbqet right
// after an undo: the next pass was stamped DRAW while the kept log ended in
// UPKEEP). Without a correction every later nextStep lands one step behind, so
// draws, combat damage, cleanup discards and RNG all cascade.
//
// catchUpReplayToPersistedStamp advances the replay through the normal replay
// nextStep path (draw-step draws, step-entry handling) until it matches the
// stamp. It never crosses a turn boundary, never runs with a non-empty stack,
// and only fires for rows that carry a persisted stamp (DB-loaded events), so
// in-memory/unit replays are untouched.
import type { GameContext } from "../context";
import type { GameEvent } from "../types";
import { debug } from "../../utils/debug.js";

export const PERSISTED_EVENT_STAMP_KEY = "_persistedStamp";

export type PersistedEventStamp = { turnNumber?: number; phase?: string; step?: string };

const STEP_ORDER = [
  "UNTAP",
  "UPKEEP",
  "DRAW",
  "MAIN1",
  "BEGIN_COMBAT",
  "DECLARE_ATTACKERS",
  "DECLARE_BLOCKERS",
  "FIRST_STRIKE_DAMAGE",
  "DAMAGE",
  "END_COMBAT",
  "MAIN2",
  "END",
  "CLEANUP",
];

const STEP_ALIASES: Record<string, string> = {
  COMBAT_DAMAGE: "DAMAGE",
  END_STEP: "END",
  FIRST_STRIKE: "FIRST_STRIKE_DAMAGE",
  COMBAT_DAMAGE_FIRST_STRIKE: "FIRST_STRIKE_DAMAGE",
  MAIN_1: "MAIN1",
  MAIN_2: "MAIN2",
};

/** Event types whose live handlers never advance the step themselves. */
const STAMP_CATCH_UP_EVENT_TYPES = new Set<string>([
  "passPriority",
  "playLand",
  "castSpell",
  "castSpellContinuation",
  "activateManaAbility",
  "activateBattlefieldAbility",
  "activateCycling",
  "activateFetchland",
]);

export function replayStepOrderIndex(step: unknown): number {
  const raw = String(step ?? "").trim().toUpperCase();
  return STEP_ORDER.indexOf(STEP_ALIASES[raw] || raw);
}

/**
 * Copy a DB row's turn/phase/step onto a replay event as a non-enumerable
 * field so it never leaks into payload JSON, clones or re-persisted events.
 */
export function attachPersistedEventStamp<T extends Record<string, any>>(
  target: T,
  source: { turnNumber?: unknown; phase?: unknown; step?: unknown } | null | undefined,
): T {
  if (!target || typeof target !== "object" || !source) return target;
  const turnNumber = Number(source.turnNumber);
  const step = typeof source.step === "string" && source.step.trim() ? source.step.trim() : undefined;
  if (!Number.isFinite(turnNumber) && !step) return target;
  const stamp: PersistedEventStamp = {
    ...(Number.isFinite(turnNumber) ? { turnNumber } : {}),
    ...(typeof source.phase === "string" && source.phase ? { phase: source.phase } : {}),
    ...(step ? { step } : {}),
  };
  try {
    Object.defineProperty(target, PERSISTED_EVENT_STAMP_KEY, {
      value: stamp,
      enumerable: false,
      configurable: true,
      writable: true,
    });
  } catch {
    /* frozen event: no stamp */
  }
  return target;
}

export function getPersistedEventStamp(e: unknown): PersistedEventStamp | undefined {
  const stamp = (e as any)?.[PERSISTED_EVENT_STAMP_KEY];
  return stamp && typeof stamp === "object" ? (stamp as PersistedEventStamp) : undefined;
}

function currentTurnNumber(state: any): number {
  return Number(state?.turnNumber ?? state?.turn);
}

function stackIsEmpty(state: any): boolean {
  return !Array.isArray(state?.stack) || state.stack.length === 0;
}

/**
 * Returns how many replay nextSteps were applied to reach the persisted stamp.
 * applyNextStep must run a nextStep through the regular replay event path.
 */
export function catchUpReplayToPersistedStamp(
  ctx: GameContext,
  e: GameEvent,
  applyNextStep: (ctx: GameContext, nextStepEvent: GameEvent) => void,
): number {
  if (!e || !STAMP_CATCH_UP_EVENT_TYPES.has(String((e as any).type || ""))) return 0;
  const stamp = getPersistedEventStamp(e);
  if (!stamp) return 0;
  const state = (ctx as any)?.state;
  if (!state) return 0;

  const stampTurn = Number(stamp.turnNumber);
  if (!Number.isFinite(stampTurn) || stampTurn !== currentTurnNumber(state)) return 0;
  const target = replayStepOrderIndex(stamp.step);
  let current = replayStepOrderIndex(state.step);
  if (target < 0 || current < 0 || target <= current) return 0;
  if (!stackIsEmpty(state)) return 0;

  const from = String(state.step || "");
  let advanced = 0;
  for (let guard = 0; guard < STEP_ORDER.length && current < target; guard++) {
    const before = currentTurnNumber(state) + "|" + String(state.step || "");
    applyNextStep(ctx, { type: "nextStep", reason: "replayPersistedStampCatchUp" } as any);
    const after = currentTurnNumber(state) + "|" + String(state.step || "");
    if (after === before) break;
    advanced++;
    if (currentTurnNumber(state) !== stampTurn) break;
    current = replayStepOrderIndex(state.step);
    if (current < 0 || !stackIsEmpty(state)) break;
  }
  if (advanced > 0) {
    debug(
      1,
      "[replay] persisted-stamp catch-up: " + String((e as any).type) + " recorded at T" + stampTurn + " " +
        String(stamp.step) + "; advanced " + advanced + " step(s) from " + from + " to " + String(state.step || ""),
    );
  }
  return advanced;
}
