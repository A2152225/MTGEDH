// Divided prevention: "Prevent the next N damage that would be dealt this turn to any number of targets,
// divided as you choose." Uses the ordinary announced-target and damage-division flow.
const PREVENT_DIVIDED = /\bprevent the next (\d+|x) damage that would be dealt this turn to any number of targets,\s*divided as you choose\b/i;

export function dividedPreventionTotal(oracleText: unknown, xValue?: unknown): number | null {
  const text = String(oracleText || '');
  const match = text.match(PREVENT_DIVIDED);
  if (!match) return null;
  const n = /^x$/i.test(match[1]) ? Number(xValue) : Number(match[1]);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : null;
}

export function kickedPreventionReplacement(oracleText: unknown): number | null {
  const text = String(oracleText || '');
  if (!PREVENT_DIVIDED.test(text)) return null;
  const match = text.match(/\bif (?:this spell|it) was kicked,\s*prevent the next (\d+) damage this way instead\b/i);
  return match ? Number(match[1]) : null;
}

export function pendingCastWasKicked(pending: any): boolean {
  return String(pending?.forcedAlternateCostId || pending?.alternateCostId || '').toLowerCase() === 'kicker'
    || Number(pending?.timesKicked || 0) > 0
    || pending?.wasKicked === true
    || pending?.card?.wasKicked === true
    || pending?.card?.castWithKicker === true;
}
