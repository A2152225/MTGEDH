// "The token enters with half that many +1/+1 counters on it, rounded down" (Ochre Jelly) and "The token
// enters with two +1/+1 counters on it": the rider is printed as its own sentence after the token creation,
// so it parses as a separate static ability. This folds it onto the token-creating step it modifies: a fixed
// count becomes create_token.withCounters; a count based on "that many" is kept as a rider the executor
// resolves (for a delayed trigger, when the trigger is scheduled, while the source's last-known state exists).
// Origin parent: oracleIRParserParseOracleTextToIRLatePasses.ts. Public entry: foldTokenEntersWithCountersRiders.

import type { OracleEffectStep, OracleIRAbility } from './oracleIR';

export type TokenEntersWithCountersRider = {
  readonly counter: string;
  readonly amount?: number;
  readonly thatManyFactor?: number;
  readonly round?: 'down' | 'up';
};

const WORDS: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
const RIDER = /^(?:then\s+)?the tokens?\s+enters?\s+(?:the battlefield\s+)?with\s+(half that many|twice that many|that many|a|an|one|two|three|four|five|six|seven|eight|nine|ten|\d+)\s+(.+?)\s+counters?\s+on\s+(?:it|them)(?:,\s*rounded\s+(down|up))?\.?$/i;

export function parseTokenEntersWithCountersRider(raw: string): TokenEntersWithCountersRider | null {
  const match = String(raw || '').replace(/\s+/g, ' ').trim().match(RIDER);
  if (!match) return null;
  const counter = String(match[2] || '').trim().replace(/\+\s*1\s*\/\s*\+\s*1/g, '+1/+1').replace(/-\s*1\s*\/\s*-\s*1/g, '-1/-1').toLowerCase();
  if (!counter || /\b(?:of your choice|additional|that|those)\b/.test(counter)) return null;
  const word = String(match[1] || '').toLowerCase();
  const round = match[3] ? (match[3].toLowerCase() as 'down' | 'up') : undefined;
  if (/that many$/.test(word)) {
    const thatManyFactor = word.startsWith('half') ? 0.5 : word.startsWith('twice') ? 2 : 1;
    return { counter, thatManyFactor, ...(round ? { round } : {}) };
  }
  const amount = /^\d+$/.test(word) ? Number(word) : WORDS[word];
  return amount > 0 ? { counter, amount } : null;
}

function createsToken(step: OracleEffectStep): boolean {
  if (step.kind === 'create_token') return true;
  return step.kind === 'schedule_delayed_trigger' && /\bcreates?\b[\s\S]*\btokens?\b/i.test(String((step as any).effect || ''));
}

/** Attaches the rider to the last token-creating step (looking into a trailing conditional). */
function attachRider(steps: readonly OracleEffectStep[], rider: TokenEntersWithCountersRider): OracleEffectStep[] | null {
  const last = steps[steps.length - 1];
  if (!last) return null;
  if (last.kind === 'conditional' && Array.isArray((last as any).steps)) {
    const inner = attachRider((last as any).steps, rider);
    return inner ? [...steps.slice(0, -1), { ...(last as any), steps: inner } as OracleEffectStep] : null;
  }
  if (!createsToken(last)) return null;
  if (last.kind === 'create_token' && rider.amount) {
    const withCounters = { ...((last as any).withCounters || {}) } as Record<string, number>;
    withCounters[rider.counter] = (withCounters[rider.counter] || 0) + rider.amount;
    return [...steps.slice(0, -1), { ...(last as any), withCounters } as OracleEffectStep];
  }
  return [...steps.slice(0, -1), { ...(last as any), tokenEntersWithCountersRider: rider } as OracleEffectStep];
}

function riderOfAbility(ability: OracleIRAbility): TokenEntersWithCountersRider | null {
  if (!Array.isArray(ability.steps) || ability.steps.length !== 1) return null;
  return parseTokenEntersWithCountersRider(String((ability.steps[0] as any).raw || ''));
}

/** Bare trigger-effect fragments (server trigger parse) never reach the ability passes. */
export function foldTokenEntersWithCountersRidersInSteps(steps: readonly OracleEffectStep[]): readonly OracleEffectStep[] {
  return foldRidersInSteps(steps) ?? steps;
}

function foldRidersInSteps(steps: readonly OracleEffectStep[]): OracleEffectStep[] | null {
  let acc: OracleEffectStep[] = [];
  let changed = false;
  for (const original of steps) {
    let step = original;
    if (step.kind === 'conditional') {
      const thenSteps = foldRidersInSteps((step as any).steps || []);
      const elseSteps = Array.isArray((step as any).elseSteps) ? foldRidersInSteps((step as any).elseSteps) : null;
      if (thenSteps || elseSteps) {
        step = { ...(step as any), ...(thenSteps ? { steps: thenSteps } : {}), ...(elseSteps ? { elseSteps } : {}) } as OracleEffectStep;
        changed = true;
      }
    }
    const rider = acc.length > 0 ? parseTokenEntersWithCountersRider(String((step as any).raw || '')) : null;
    const folded = rider ? attachRider(acc, rider) : null;
    if (folded) {
      acc = folded;
      changed = true;
      continue;
    }
    acc.push(step);
  }
  return changed ? acc : null;
}

export function foldTokenEntersWithCountersRiders(abilities: OracleIRAbility[]): OracleIRAbility[] {
  let changed = false;
  const out: OracleIRAbility[] = [];
  for (const ability of abilities) {
    const previous = out[out.length - 1];
    const rider = previous ? riderOfAbility(ability) : null;
    const attached = rider && previous ? attachRider(previous.steps, rider) : null;
    if (attached && previous) {
      out[out.length - 1] = { ...previous, steps: attached } as OracleIRAbility;
      changed = true;
      continue;
    }
    // The rider can also stay inside the same ability (or the same conditional) as the step it modifies.
    const inside = foldRidersInSteps(Array.isArray(ability.steps) ? ability.steps : []);
    if (inside) {
      out.push({ ...ability, steps: inside } as OracleIRAbility);
      changed = true;
      continue;
    }
    out.push(ability);
  }
  return changed ? out : abilities;
}
