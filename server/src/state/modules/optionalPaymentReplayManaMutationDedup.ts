// server/src/state/modules/optionalPaymentReplayManaMutationDedup.ts
//
// Replay de-duplication for optional mana payments resolved by an Effect Program.
//
// Since Effect Program state diffs persist mana-pool changes, a paid optional mana
// cost is saved twice in the event log:
//   1. removeManaFromPool (effectProgramMutation: true) - the actual pool debit
//   2. optionalPaymentPromptResolve (choiceId "pay", manaCost) - the prompt answer
// Replaying both debited the cost twice (e.g. Rings of Brighthearth / Agrus Kos
// pay-to-copy: pool 4 -> replayed 0 instead of 2). The mutation events carry the
// exact colors spent, so when they already cover this payment, replay must not
// debit the recorded manaCost again.

type ReplayManaEvent = Record<string, unknown> & { type?: unknown };

function eventType(event: unknown): string {
  return String((event as ReplayManaEvent | null)?.type || '').trim();
}

function promptStepSourceId(event: ReplayManaEvent): string {
  const step = event.queuedResolutionStep as Record<string, unknown> | undefined;
  return String(step?.sourceId || event.sourceId || '').trim();
}

function manaCostTotal(manaCost: string): number {
  let total = 0;
  const symbols = String(manaCost || '').match(/\{([^}]+)\}/g) || [];
  for (const raw of symbols) {
    const symbol = raw.slice(1, -1).trim().toUpperCase();
    if (/^\d+$/.test(symbol)) {
      total += Number(symbol);
      continue;
    }
    // Variable or non-mana symbols cannot be matched reliably against pool debits.
    if (symbol === 'X' || symbol === 'Y' || symbol === 'Z' || symbol === 'E' || symbol === 'T' || symbol === 'Q') {
      return -1;
    }
    total += 1;
  }
  return total;
}

/**
 * True when the Effect Program mana-pool mutation events persisted for this
 * optional payment already removed at least the payment's mana from playerId.
 */
export function optionalPaymentManaAlreadyReplayedByPoolMutations(
  ctx: unknown,
  event: unknown,
  playerId: string,
  manaCost: string,
): boolean {
  const c = ctx as Record<string, unknown> | null;
  const events = c?._replayEvents;
  const index = Number(c?._replayEventIndex);
  if (!Array.isArray(events) || !Number.isInteger(index) || index < 0 || index >= events.length) return false;
  if (events[index] !== event && eventType(events[index]) !== 'optionalPaymentPromptResolve') return false;

  const e = event as ReplayManaEvent;
  const effectProgram = e.effectProgram as Record<string, unknown> | undefined;
  if (!effectProgram || typeof effectProgram !== 'object') return false;
  const sourceId = String(e.sourceId || effectProgram.effectProgramSourceId || '').trim();
  const resolvedStepId = String(e.resolvedStepId || '').trim();
  const costTotal = manaCostTotal(manaCost);
  if (!playerId || costTotal <= 0) return false;

  // Find the prompt that this answer resolves; the payment's mutations sit between it and the answer.
  let promptIndex = -1;
  for (let i = index - 1; i >= 0; i--) {
    const prev = events[i] as ReplayManaEvent | undefined;
    const type = eventType(prev);
    if (type === 'optionalPaymentPromptResolve') {
      const prevStep = String(prev?.resolvedStepId || '').trim();
      if (!resolvedStepId || !prevStep || prevStep === resolvedStepId) return false;
      continue;
    }
    if (type !== 'resolveTopOfStackPrompt' || !prev) continue;
    const step = prev.queuedResolutionStep as Record<string, unknown> | undefined;
    const stepId = String(step?.id || '').trim();
    if (resolvedStepId && stepId) {
      if (stepId === resolvedStepId) {
        promptIndex = i;
        break;
      }
      continue;
    }
    if (!sourceId || promptStepSourceId(prev) === sourceId) {
      promptIndex = i;
      break;
    }
  }
  if (promptIndex < 0) return false;

  let removed = 0;
  for (let i = promptIndex + 1; i < index; i++) {
    const mid = events[i] as ReplayManaEvent | undefined;
    if (!mid || eventType(mid) !== 'removeManaFromPool') continue;
    if (mid.effectProgramMutation !== true) continue;
    if (String(mid.playerId || '').trim() !== playerId) continue;
    const mutationSourceId = String(mid.effectProgramSourceId || '').trim();
    if (sourceId && mutationSourceId && mutationSourceId !== sourceId) continue;
    const amount = Number(mid.amount || 0);
    if (Number.isFinite(amount) && amount > 0) removed += amount;
  }
  return removed >= costTotal;
}
