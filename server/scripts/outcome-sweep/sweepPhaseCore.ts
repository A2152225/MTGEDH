/**
 * Outcome sweep phase core: runs one action on a sweep table (snapshot, act, settle, snapshot) and turns
 * the result into a classified phase outcome. Shared by the battlefield driver and the zone-ability phases.
 */
import { getEvents } from '../../src/db/index.js';
import { captureReplaySeed, replayAuditEnabled, replayDivergence } from './sweepReplayAudit.js';
import { markSweepErrors, settleSweepTable, sweepErrorsSince, type SweepSettle, type SweepTable } from './sweepHarness.js';
import { diffSweepSnapshots, takeSweepSnapshot, type SweepDiff } from './sweepSnapshot.js';
import { manaAdditionCanBeZero, manaAdditionsSince, sweepEventCount } from './sweepManaAdditionSignal.js';
import { captureCountedManaBoard } from './sweepCountedManaBoardSeeds.js';
import { errorFamily, isConditionalText, oracleFamily } from './sweepFamilies.js';

export type SweepClass = 'ok' | 'noop' | 'throw' | 'stuck' | 'skipped';
export type SweepPhaseKind = 'cast' | 'play' | 'etb' | 'activate' | 'death' | 'zone';

export type SweepPhaseOutcome = {
  phase: SweepPhaseKind;
  label: string;
  text: string;
  family: string;
  conditional: boolean;
  class: SweepClass;
  detail?: string;
  changes: string[];
  weak: string[];
  castPrompts: string[];
  prompts: string[];
  notes: string[];
  errors: string[];
};

export type SweepCardOutcome = {
  name: string;
  set?: string;
  typeLine: string;
  class: SweepClass;
  detail?: string;
  phases: SweepPhaseOutcome[];
  telemetry: string[];
  untestedTriggers: string[];
  ms: number;
};


export type ActionRun = {
  diff: SweepDiff;
  totalDiff: SweepDiff;
  settle: SweepSettle;
  errors: string[];
  rejected: string[];
  /** Automation gaps this action recorded, as "stepKind|reasonCode|raw" (triage: which clause was skipped). */
  gaps: string[];
  /** Saved event types appended while this action and its settle ran (reload evidence; see OUTCOME_SWEEP_EVENTS). */
  events: string[];
  /** Reload audit (OUTCOME_SWEEP_REPLAY=1): strong diff keys between live and replayed state; [] when reload matches. */
  replay?: string[];
};

function savedEventCount(gameId: string): number {
  try { return getEvents(gameId).length; } catch { return 0; }
}

function savedEventTypesSince(gameId: string, from: number): string[] {
  try { return getEvents(gameId).slice(from).map((event) => String(event.type)); } catch { return []; }
}

function automationGapRecords(game: any): any[] {
  const list = game?.state?.oracleAutomationGaps;
  return Array.isArray(list) ? list : [];
}

function newAutomationGaps(game: any, before: Set<string>): string[] {
  return automationGapRecords(game)
    .filter((gap: any) => gap && !before.has(String(gap.id || '')))
    .map((gap: any) => [gap.stepKind, gap.reasonCode, String(gap.raw || '').replace(/\s+/g, ' ').slice(0, 160)].join('|'));
}

export function errorText(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}

export async function runAction(
  table: SweepTable,
  action: () => unknown,
  options: {
    ignoreCardIds?: string[];
    /** Cards ignored in the diff taken after the stack item starts resolving. Defaults to ignoreCardIds.
     * A dies trigger passes [] so "return it to its owner's hand" is visible. */
    resolveIgnoreCardIds?: string[];
    ignoreSigOfPermId?: string;
  } = {},
): Promise<ActionRun> {
  const before = takeSweepSnapshot(table.game);
  const gapsBefore = new Set(automationGapRecords(table.game).map((gap: any) => String(gap?.id || '')));
  const mark = markSweepErrors();
  const emittedMark = table.emitted.length;
  const eventsMark = savedEventCount(table.gameId);
  const manaEventsMark = sweepEventCount(table.gameId);
  const countedManaBoard = captureCountedManaBoard(table.game.state);
  const replaySeed = replayAuditEnabled() ? captureReplaySeed(table.game) : undefined;
  const thrown: string[] = [];
  try {
    await action();
  } catch (error) {
    thrown.push(errorText(error));
  }
  let settle: SweepSettle;
  try {
    settle = await settleSweepTable(table);
  } catch (error) {
    thrown.push(errorText(error));
    settle = { castPrompts: [], resolvePrompts: [], notes: [], passErrors: new Set(), passes: 0, stuck: 'settle_threw' };
  }
  const after = takeSweepSnapshot(table.game);
  const rejected = table.emitted.slice(emittedMark)
    .filter((entry) => entry.event === 'error' && !settle.passErrors.has(entry) && !table.responderRejects.has(entry))
    .map((entry) => String(entry.payload?.code || entry.payload?.message || 'error'));
  const totalDiff = diffSweepSnapshots(before, after, options);
  const diff = settle.preResolve
    ? diffSweepSnapshots(settle.preResolve, after, { ignoreCardIds: options.resolveIgnoreCardIds ?? options.ignoreCardIds })
    : totalDiff;
  // Mana added by the effect can be hidden by the cost paid in the same phase (ETB mana, 1:1 filters).
  const manaAdded = manaAdditionsSince(table.gameId, manaEventsMark, manaAdditionCanBeZero(table.game.state, countedManaBoard));
  if (manaAdded.length > 0) {
    for (const entry of new Set([diff, totalDiff])) {
      entry.manaGain = true;
      entry.strong.push('mana_added:' + manaAdded.slice(0, 3).join(','));
    }
  }
  return { diff, totalDiff, settle, errors: [...thrown, ...sweepErrorsSince(mark)], rejected, gaps: newAutomationGaps(table.game, gapsBefore), events: savedEventTypesSince(table.gameId, eventsMark),
    ...(replaySeed ? { replay: replayDivergence(table.gameId, replaySeed, eventsMark, after) } : {}) };
}

export function phase(kind: SweepPhaseKind, label: string, text: string, run?: ActionRun): SweepPhaseOutcome {
  return {
    phase: kind,
    label,
    text: text.slice(0, 300),
    family: oracleFamily(text),
    conditional: isConditionalText(text),
    class: 'skipped',
    changes: run ? run.diff.strong.slice(0, 12) : [],
    weak: run ? meaningfulWeak(run.diff.weak).slice(0, 12) : [],
    castPrompts: run ? run.settle.castPrompts.slice(0, 12) : [],
    prompts: run ? run.settle.resolvePrompts.slice(0, 12) : [],
    notes: run ? [
      ...run.settle.notes,
      ...(run.diff.weak.includes('state:oracleAutomationGaps') ? ['automation_gap_recorded'] : []),
      ...run.gaps.slice(0, 4).map((gap) => `gap:${gap}`),
      // Triage aid: OUTCOME_SWEEP_RAW_WEAK=1 keeps the unfiltered weak keys (calibrated noise included).
      // Reload audit: OUTCOME_SWEEP_REPLAY=1 replays this phase's saved events; OUTCOME_SWEEP_EVENTS=1 lists their types.
      ...(run.replay ? [run.replay.length ? `replay_diverged:${run.replay.slice(0, 6).join(' ; ')}` : 'replay_ok'] : []),
      ...(process.env.OUTCOME_SWEEP_EVENTS === '1' ? [`events:${[...new Set(run.events)].join(',')}`] : []),
      ...(process.env.OUTCOME_SWEEP_RAW_WEAK === '1' ? [`raw_weak:${run.diff.weak.join(',')}`, `ignored:${run.diff.ignored.join(',')}`] : []),
    ] : [],
    errors: run ? run.errors.slice(0, 5) : [],
  };
}

/** throw / stuck verdicts shared by every phase; undefined when the run completed cleanly. */
export function failureVerdict(run: ActionRun): { cls: SweepClass; detail: string } | undefined {
  if (run.errors.length > 0) return { cls: 'throw', detail: errorFamily(run.errors[0]) };
  if (run.rejected.length > 0) return { cls: 'throw', detail: `rejected:${run.rejected[0]}` };
  if (run.settle.stuck) return { cls: 'stuck', detail: run.settle.stuck };
  return undefined;
}

/**
 * Weak keys that change even for a card with no effect (derived trackers recomputed on every cast or
 * activation). Filled by calibrateSweepNoise() from blank calibration cards at harness start.
 */
export const calibratedNoise = new Set<string>();

/** Recording an automation gap is the engine admitting a miss, never evidence the effect happened. */
const NEVER_EVIDENCE = new Set(['state:oracleAutomationGaps']);

export function meaningfulWeak(weak: string[]): string[] {
  return weak.filter((key) => !calibratedNoise.has(key) && !NEVER_EVIDENCE.has(key));
}

/** ok / noop from a diff: strong change or mana gain, then resolution prompts, then weak-only. */
function baseChangeVerdict(diff: SweepDiff, prompts: string[]): { cls: SweepClass; detail?: string } {
  if (diff.strong.length > 0 || diff.manaGain) return { cls: 'ok' };
  if (prompts.length > 0) return { cls: 'ok', detail: 'prompt_only' };
  const weak = meaningfulWeak(diff.weak);
  if (weak.length > 0) return { cls: 'ok', detail: `weak:${weak.slice(0, 3).join(',')}` };
  return { cls: 'noop', detail: 'no_state_change' };
}

/**
 * Like baseChangeVerdict, but an automation gap recorded during the action means the engine skipped part
 * of the text, so the phase is not ok even when something else changed (sweep false-ok):
 * `automation_gap_partial` when other state changed, `automation_gap` when nothing else did.
 */
export function changeVerdict(diff: SweepDiff, prompts: string[]): { cls: SweepClass; detail?: string } {
  const verdict = baseChangeVerdict(diff, prompts);
  if (verdict.cls !== 'ok' || !diff.weak.includes('state:oracleAutomationGaps')) return verdict;
  return { cls: 'noop', detail: diff.strong.length > 0 || diff.manaGain ? 'automation_gap_partial' : 'automation_gap' };
}

export function apply(outcome: SweepPhaseOutcome, verdict: { cls: SweepClass; detail?: string }): SweepPhaseOutcome {
  outcome.class = verdict.cls;
  if (verdict.detail) outcome.detail = verdict.detail;
  return outcome;
}

