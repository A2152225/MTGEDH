// "This creature endures N/X" (Krumar Initiate) parsed as a static grant: rewrite it to the endure choice
// (CR 701.63a): put N +1/+1 counters on this permanent, or create an N/N white Spirit creature token.
// Public entry: rewriteSelfEndureStep (used by oracleIRParserPostprocessAddCounterGainLifeSplit.ts).

import type { OracleEffectStep } from './oracleIR.js';

const SELF_ENDURE = /^(?:this (?:creature|permanent)|it|~) endures (\d+|x)\.?$/i;

/** The endure reminder text parsed as its own step(s): dropped when the endure itself is rewritten. */
export function isEndureReminderStep(step: OracleEffectStep): boolean {
  return /^\(?put (?:\d+|x|a|an|one|two|three|four|five|six|seven|eight|nine|ten) \+1\/\+1 counters? on it or create an? (?:\d+|x)\/(?:\d+|x) white spirit creature token\.?\)?$/i.test(String((step as any).raw || '').trim());
}

export function rewriteSelfEndureStep(step: OracleEffectStep): OracleEffectStep | null {
  if (step.kind !== 'grant_static_ability') return null;
  const s = step as any;
  const texts: string[] = Array.isArray(s.effectText) ? s.effectText.map((t: unknown) => String(t || '').trim()) : [];
  const text = texts.length === 1 ? texts[0] : String(s.raw || '').trim();
  const match = text.match(SELF_ENDURE);
  if (!match) return null;
  const isX = /^x$/i.test(match[1]);
  const n = isX ? 'X' : String(Number.parseInt(match[1], 10));
  const amount = isX ? { kind: 'x' } : { kind: 'number', value: Number(n) };
  const counterLabel = `Put ${n} +1/+1 counter${n === '1' ? '' : 's'} on this permanent`;
  const tokenLabel = `Create a ${n}/${n} white Spirit creature token`;
  return {
    kind: 'choose_mode',
    minModes: 1,
    maxModes: 1,
    modes: [
      { label: counterLabel, raw: counterLabel, steps: [{ kind: 'add_counter', target: { kind: 'raw', text: 'this permanent' }, counter: '+1/+1', amount, raw: counterLabel }] },
      { label: tokenLabel, raw: tokenLabel, steps: [{ kind: 'create_token', who: { kind: 'you' }, amount: { kind: 'number', value: 1 }, token: `${n}/${n} white Spirit`, raw: tokenLabel }] },
    ],
    raw: String(s.raw || text),
  } as unknown as OracleEffectStep;
}
