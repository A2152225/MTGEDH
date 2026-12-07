// "..., then draw that many cards": when a prompt answers the counting step (sacrifice any number,
// choose cards, discard up to N) and the resumed steps start with a "that many" / "that much"
// step, the count the player chose is the reference amount the resume runs with
// (step.oracleIrReferenceAmount). A prompt that already stamped its own count keeps it; discard
// selection stamps the cards actually moved itself.
// Public entry: stampAnsweredCountReferenceAmount.

const THAT_MANY = /^that\s+(?:many|much)$/i;
const SELF_STAMPING_STEP_TYPES = new Set<string>(['discard_selection']);

function resumeStartsWithThatMany(resumeJson: unknown): boolean {
  if (typeof resumeJson !== 'string' || !resumeJson.trim()) return false;
  try {
    const parsed: unknown = JSON.parse(resumeJson);
    if (!Array.isArray(parsed) || parsed.length === 0) return false;
    const amount = (parsed[0] as any)?.amount;
    return amount?.kind === 'reference_amount' && THAT_MANY.test(String(amount.raw || '').trim());
  } catch {
    return false;
  }
}

function answeredCount(response: any): number | null {
  if (response?.cancelled === true) return 0;
  const selections = response?.selections;
  if (Array.isArray(selections)) return selections.length;
  if (selections && typeof selections === 'object') {
    for (const key of ['targetIds', 'cardIds', 'selectedIds', 'permanentIds']) {
      if (Array.isArray((selections as any)[key])) return (selections as any)[key].length;
    }
  }
  return null;
}

export function stampAnsweredCountReferenceAmount(step: any, response: any): void {
  if (!step || typeof step !== 'object') return;
  if (SELF_STAMPING_STEP_TYPES.has(String(step.type || ''))) return;
  if (Number.isFinite(Number(step.oracleIrReferenceAmount)) && step.oracleIrReferenceAmount !== null) return;
  if (!resumeStartsWithThatMany(step.oracleIrResumeStepsJson)) return;
  const count = answeredCount(response);
  if (count === null) return;
  step.oracleIrReferenceAmount = count;
}
