// Declining an optional "look at the top N ... you may take ... put the rest ..." prompt (Adventure
// Awaits) means taking no card. The rest of the cards still move and later steps still resolve.
// The client sends cancelled: true for that decline. Public: declinedLookChoiceAsEmptySelection.
import type { ResolutionStepResponse } from "../state/resolution/index.js";

export function declinedLookChoiceAsEmptySelection(step: any, response: ResolutionStepResponse): ResolutionStepResponse | null {
  if (Number(step?.minSelections ?? 0) > 0) return null;
  if (step?.splitDestination === true || String(step?.destination || '').toLowerCase() === 'split') return null;
  let parsed: any;
  try {
    parsed = JSON.parse(String(step?.oracleIrChoiceStepJson || 'null'));
  } catch {
    return null;
  }
  const first = Array.isArray(parsed) ? parsed[0] : parsed;
  if (first?.kind !== 'look_choose_from_top') return null;
  return { ...response, selections: [], cancelled: false } as ResolutionStepResponse;
}
