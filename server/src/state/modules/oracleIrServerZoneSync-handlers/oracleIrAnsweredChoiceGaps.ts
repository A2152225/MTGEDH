// server/src/state/modules/oracleIrServerZoneSync-handlers/oracleIrAnsweredChoiceGaps.ts
// An optional payment prompt ("you may pay 2 life. If you do, ...") is queued from a deferred
// player_choice gap. Once the player answers (pay or decline) the step is no longer a gap, so
// drop that deferral record from state.oracleAutomationGaps. Unsupported/ambiguous gaps stay.
// The same holds for every deferred choice step (discard, search, scry, surveil, sacrifice ...): when
// the answered step is resumed with the player's choice, its deferral record is dropped first. If the
// resumed step still can't be applied, the executor records a fresh gap for it.

import type { OracleAutomationGap } from '../../../../../shared/src/index.js';
import { reportHookFailure } from '../../../../../shared/src/hookFailureReporter.js';

type GapHolder = { oracleAutomationGaps?: OracleAutomationGap[] };

function answeredStepRaws(choiceStepJson: unknown, sourceName: string): Set<string> {
  const raws = new Set<string>();
  if (typeof choiceStepJson !== 'string' || !choiceStepJson.trim()) return raws;
  try {
    const parsed: unknown = JSON.parse(choiceStepJson);
    if (!Array.isArray(parsed)) return raws;
    for (const entry of parsed) {
      const raw = entry && typeof entry === 'object' ? (entry as { raw?: unknown }).raw : undefined;
      if (typeof raw === 'string' && raw.trim()) raws.add(raw.trim().toLowerCase());
    }
  } catch (error) {
    reportHookFailure('oracleIr.answeredChoiceGaps.parseChoiceSteps', error, {
      source: 'oracleIrAnsweredChoiceGaps',
      cardName: sourceName,
    });
  }
  return raws;
}

/** Prompt types that perform a deferred IR step of these kinds in full when answered. */
const PROMPT_STEP_KINDS: Readonly<Record<string, readonly string[]>> = {
  discard_selection: ['discard'],
  library_search: ['search_library'],
  scry: ['scry'],
  surveil: ['surveil'],
  graveyard_selection: ['move_zone', 'exile'],
  proliferate: ['proliferate'],
  vote: ['vote'],
  two_pile_split: ['choose_pile'],
  ponder_effect: ['look_select_top', 'look_choose_from_top'],
  kynaios_choice: ['move_zone'],
};

/** "then put two cards ..." is named in a prompt as "put two cards ...". */
function promptComparableRaw(raw: unknown): string {
  return String(raw || '').trim().toLowerCase().replace(/^(?:then|and)\s+/, '');
}

/**
 * A server prompt built from a deferred IR step can name the step text it performs in
 * `oracleIrAnsweredGapRaws` (generic option_choice prompts do not say it in the description).
 * Answering the prompt drops the player_choice records with that text for the same source.
 */
function clearDeclaredAnsweredGaps(holder: GapHolder, stepData: Record<string, unknown>): void {
  const declared = stepData.oracleIrAnsweredGapRaws;
  if (!Array.isArray(declared) || declared.length === 0) return;
  const raws = new Set(declared.map((raw) => String(raw || '').trim().toLowerCase()).filter(Boolean));
  const gaps = holder.oracleAutomationGaps;
  if (raws.size === 0 || !Array.isArray(gaps) || gaps.length === 0) return;
  const sourceName = String(stepData.sourceName || stepData.oracleIrSourceName || '').trim().toLowerCase();
  const sourceId = String(stepData.sourceId || stepData.oracleIrSourceId || '').trim();
  const kept = gaps.filter((gap) => !(
    gap.classification === 'player_choice'
    && raws.has(String(gap.raw || '').trim().toLowerCase())
    && (
      (!sourceId || !gap.sourceId || String(gap.sourceId) === sourceId)
      || (Boolean(sourceName) && String(gap.sourceName || '').trim().toLowerCase() === sourceName)
    )
  ));
  if (kept.length !== gaps.length) holder.oracleAutomationGaps = kept;
}

/**
 * A server prompt without IR resume metadata (the legacy discard / search / scry path) performed a
 * step the IR deferred as a player choice: Owl Familiar's "then discard a card" is a discard_selection
 * for the same source. Drop the matching player_choice record: one whose text the prompt names, or the
 * only one of that kind for the source.
 */
export function clearAnsweredPromptKindGaps(state: unknown, stepData: Record<string, unknown>): void {
  if (!state || typeof state !== 'object') return;
  clearDeclaredAnsweredGaps(state as GapHolder, stepData);
  if (String(stepData.oracleIrChoiceStepJson || '').trim()) return;
  const kinds = PROMPT_STEP_KINDS[String(stepData.type || '')];
  const sourceName = String(stepData.sourceName || '').trim().toLowerCase();
  if (!kinds || !sourceName) return;
  const holder = state as GapHolder;
  const gaps = holder.oracleAutomationGaps;
  if (!Array.isArray(gaps) || gaps.length === 0) return;
  const candidates = gaps.filter((gap) => gap.classification === 'player_choice'
    && kinds.includes(String(gap.stepKind || ''))
    && String(gap.sourceName || '').trim().toLowerCase() === sourceName);
  if (candidates.length === 0) return;
  const description = String(stepData.description || '').toLowerCase();
  const named = candidates.filter((gap) => {
    const raw = promptComparableRaw(gap.raw);
    return raw.length > 0 && description.includes(raw);
  });
  const drop = new Set((named.length > 0 ? named : candidates.length === 1 ? candidates : []).map((gap) => gap.id));
  if (drop.size > 0) holder.oracleAutomationGaps = gaps.filter((gap) => !drop.has(gap.id));
}

/** A deferred choice step is being resumed with the player's answer: drop its player_choice records. */
export function clearResumedPlayerChoiceGaps(
  state: unknown,
  steps: readonly unknown[],
  source: { sourceId?: string; sourceName?: string },
): void {
  if (!Array.isArray(steps) || steps.length === 0) return;
  clearAnsweredPlayerChoiceGaps(state, {
    oracleIrChoiceStepJson: JSON.stringify(steps.map((step) => ({ raw: (step as { raw?: unknown })?.raw }))),
    oracleIrSourceId: source.sourceId || '',
    oracleIrSourceName: source.sourceName || '',
  });
}

/**
 * "Each player chooses N permanents, then sacrifices the rest" is answered by the keep prompts.
 * Once every chooser has answered and the rest are sacrificed, that deferral is no longer a gap.
 */
export function clearChooseThenSacrificeRestAnsweredGaps(
  state: unknown,
  source: { sourceId?: string; sourceName?: string },
): void {
  if (!state || typeof state !== 'object') return;
  const holder = state as GapHolder;
  const gaps = holder.oracleAutomationGaps;
  if (!Array.isArray(gaps) || gaps.length === 0) return;
  const sourceName = String(source.sourceName || '').trim().toLowerCase();
  const sourceId = String(source.sourceId || '').trim();
  const kept = gaps.filter((gap) => !(
    gap.classification === 'player_choice'
    && String(gap.stepKind || '') === 'each_player_choose_then_sacrifice_rest'
    && (!sourceName || String(gap.sourceName || '').trim().toLowerCase() === sourceName)
    && (!sourceId || !gap.sourceId || String(gap.sourceId) === sourceId)
  ));
  if (kept.length === gaps.length) return;
  if (kept.length === 0) delete holder.oracleAutomationGaps;
  else holder.oracleAutomationGaps = kept;
}

/** The simultaneous "each player chooses a creature. Destroy the rest." batch has been carried out. */
export function clearChooseThenDestroyRestAnsweredGaps(state: unknown): void {
  if (!state || typeof state !== 'object') return;
  const holder = state as GapHolder;
  const gaps = holder.oracleAutomationGaps;
  if (!Array.isArray(gaps) || gaps.length === 0) return;
  const kept = gaps.filter((gap) => !(gap.classification === 'player_choice' && String(gap.stepKind || '') === 'each_player_choose_then_destroy_rest'));
  if (kept.length === gaps.length) return;
  if (kept.length === 0) delete holder.oracleAutomationGaps;
  else holder.oracleAutomationGaps = kept;
}

export function clearAnsweredPlayerChoiceGaps(state: unknown, stepData: Record<string, unknown>): void {
  if (!state || typeof state !== 'object') return;
  const holder = state as GapHolder;
  const gaps = holder.oracleAutomationGaps;
  if (!Array.isArray(gaps) || gaps.length === 0) return;
  const sourceName = String(stepData.oracleIrSourceName || stepData.sourceName || '').trim();
  const sourceNameLower = sourceName.toLowerCase();
  const raws = answeredStepRaws(stepData.oracleIrChoiceStepJson, sourceName);
  if (raws.size === 0) return;
  const sourceId = String(stepData.oracleIrSourceId || stepData.sourceId || '').trim();
  const kept = gaps.filter((gap) => !(
    gap.classification === 'player_choice'
    && raws.has(String(gap.raw || '').trim().toLowerCase())
    && (
      (!sourceId || !gap.sourceId || String(gap.sourceId) === sourceId)
      || (Boolean(sourceNameLower) && String(gap.sourceName || '').trim().toLowerCase() === sourceNameLower)
    )
  ));
  if (kept.length !== gaps.length) holder.oracleAutomationGaps = kept;
}
