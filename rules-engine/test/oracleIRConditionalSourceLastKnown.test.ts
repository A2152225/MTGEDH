import { describe, expect, it } from 'vitest';
import { evaluateConditionalWrapperCondition } from '../src/oracleIRExecutorConditionalStepSupport';
import { tryEvaluateConditionalSourceLastKnown } from '../src/oracleIRExecutorConditionalStepSourceLastKnown';

// Oracle (oracle-cards.jsonl): Nine-Lives Familiar -- "When this creature dies, if it had a revival counter on it, ..."
// Princess Yue -- "if she was a nonland creature"; Fang, Roku's Companion -- "if he wasn't a Spirit".
function evaluate(raw: string, lastKnown: any | undefined, liveBattlefield: any[] = []) {
  return evaluateConditionalWrapperCondition({
    condition: { kind: 'if', raw } as any,
    nextState: { battlefield: liveBattlefield, players: [], zones: {} } as any,
    controllerId: 'p1' as any,
    ctx: { controllerId: 'p1', sourceId: 'src', ...(lastKnown ? { sourceLastKnownPermanent: lastKnown } : {}) } as any,
    lastActionOutcome: undefined,
  } as any);
}

const dead = (counters: Record<string, number>, typeLine = 'Creature — Cat') => ({
  id: 'src', controller: 'p1', counters, card: { name: 'Dead', type_line: typeLine },
});

describe('conditions on the trigger source last-known information', () => {
  it('reads counters the source had when it left the battlefield', () => {
    expect(evaluate('if it had a revival counter on it', dead({ revival: 1 }))).toBe(true);
    expect(evaluate('if it had a revival counter on it', dead({ '+1/+1': 2 }))).toBe(false);
    expect(evaluate('if it had a -1/-1 counter on it', dead({ '-1/-1': 1 }))).toBe(true);
    expect(evaluate('if it had counters on it', dead({}))).toBe(false);
    expect(evaluate('if it had counters on it', dead({ stun: 1 }))).toBe(true);
  });

  it('answers the negative forms and "no counters"', () => {
    expect(evaluate('if it had no counters on it', dead({}))).toBe(true);
    expect(evaluate('if it had no counters on it', dead({ stun: 2 }))).toBe(false);
    expect(evaluate('if it had no time counters on it', dead({ '+1/+1': 1 }))).toBe(true);
    expect(evaluate('if it had no time counters on it', dead({ time: 1 }))).toBe(false);
    expect(evaluate("if it didn't have a revival counter on it", dead({ revival: 1 }))).toBe(false);
    expect(evaluate('if it had seven or more verse counters on it', dead({ verse: 6 }))).toBe(false);
    expect(evaluate('if it had seven or more verse counters on it', dead({ verse: 7 }))).toBe(true);
  });

  it('checks type words, including non- prefixes, from the last-known type line', () => {
    expect(evaluate('if she was a nonland creature', dead({}, 'Legendary Creature — Human'))).toBe(true);
    expect(evaluate('if she was a nonland creature', dead({}, 'Land Creature — Forest'))).toBe(false);
    expect(evaluate("if he wasn't a spirit", dead({}, 'Legendary Creature — Fox'))).toBe(true);
    expect(evaluate("if he wasn't a spirit", dead({}, 'Legendary Creature — Fox Spirit'))).toBe(false);
    expect(evaluate('if it was a creature', dead({}, 'Artifact'))).toBe(false);
  });

  it('defers while the source is live, without a snapshot, or for state it cannot read', () => {
    const params = (lastKnown: any, battlefield: any[]) => ({
      normalizedRaw: 'it had no counters on it',
      nextState: { battlefield } as any,
      ctx: { sourceId: 'src', ...(lastKnown ? { sourceLastKnownPermanent: lastKnown } : {}) } as any,
    }) as any;
    expect(tryEvaluateConditionalSourceLastKnown(params(dead({}), [{ id: 'src' }]))).toBeUndefined();
    expect(tryEvaluateConditionalSourceLastKnown(params(undefined, []))).toBeUndefined();
    expect(tryEvaluateConditionalSourceLastKnown(params(dead({}), []))).toBe(true);
    expect(evaluate('if it had no counters on it', undefined)).toBeNull();
    expect(evaluate('if it was equipped', dead({}))).toBeNull();
    expect(evaluate('if it was an attacking creature', dead({}))).toBeNull();
    for (const normalizedRaw of ['it was equipped', 'it was an attacking creature', 'it was a creature card', 'it was a nontoken creature']) {
      expect(tryEvaluateConditionalSourceLastKnown({ ...params(dead({}), []), normalizedRaw })).toBeUndefined();
    }
  });
});
