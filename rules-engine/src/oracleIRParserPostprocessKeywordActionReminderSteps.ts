/**
 * Keyword-action reminder steps (CR 207.2: reminder text has no game function).
 *
 * A keyword the ability grants or performs is often followed by its reminder text in
 * parentheses, which the clause splitter turns into a step of its own:
 *   "... gains trample until end of turn. (It can deal excess combat damage to the player ...)"
 *     -> deal_damage with no amount
 *   "Amass Zombies X. (Put X +1/+1 counters on an Army you control. ...)" -> a second add_counter
 *   "Populate. (To populate, create a token that's a copy of a creature token you control.)"
 *     -> a second create_token
 *   "incubate 3. (Create an Incubator token with three +1/+1 counters on it ...)"
 *     -> a second create_token
 * Drop such a step when it is all reminder text for a keyword named before it on the same card.
 * Public entry: pruneKeywordActionReminderSteps.
 */
import type { OracleIRAbility } from './oracleIR';

type ReminderRule = { readonly keyword: RegExp; readonly reminder: RegExp };

const REMINDER_RULES: readonly ReminderRule[] = [
  { keyword: /\btrample\b/i, reminder: /\bcan deal excess combat damage to the (?:player|planeswalker)/i },
  { keyword: /\bfights?\b/i, reminder: /^(?:each|they each) deals? damage equal to (?:its|their) power to the other\b/i },
  { keyword: /\bgoad(?:s|ed)?\b/i, reminder: /\battacks? each combat if able and attacks? a player other than\b/i },
  { keyword: /\bamass\b/i, reminder: /^put (?:x|a|an|one|two|three|four|five|\d+) \+1\/\+1 counters? on an army you control\b/i },
  { keyword: /\bpopulate\b/i, reminder: /^(?:to populate, )?create a token that's a copy of a creature token you control\b/i },
  { keyword: /\bincubate\b/i, reminder: /^create an incubator token\b/i },
];

function parentheticalBody(raw: string): string | null {
  const text = String(raw || '').trim();
  if (!text.startsWith('(')) return null;
  return text.slice(1).replace(/\)+\.?$/, '').trim();
}

function textBeforeParenthetical(ability: OracleIRAbility, body: string): string {
  const text = String(ability.effectText || ability.text || '');
  const lower = text.toLowerCase();
  const at = lower.indexOf(`(${body.slice(0, 24).toLowerCase()}`);
  return at >= 0 ? text.slice(0, at) : text.replace(/\([^)]*\)/g, ' ');
}

function isKeywordReminderStep(ability: OracleIRAbility, raw: string, index: number, earlierText: string): boolean {
  if (index === 0 && !earlierText) return false;
  const body = parentheticalBody(raw);
  if (!body) return false;
  const before = `${earlierText} ${textBeforeParenthetical(ability, body)}`;
  return REMINDER_RULES.some((rule) => rule.reminder.test(body) && rule.keyword.test(before));
}

export function pruneKeywordActionReminderSteps(abilities: readonly OracleIRAbility[]): OracleIRAbility[] {
  // The keyword can sit in an earlier ability of the same card ("Populate. Creatures you control
  // gain indestructible ... (To populate, ...)").
  let earlierText = '';
  const out: OracleIRAbility[] = [];
  for (const ability of abilities) {
    const steps = Array.isArray(ability.steps) ? ability.steps : [];
    const kept = steps.filter((step, index) => !isKeywordReminderStep(ability, String((step as any)?.raw || ''), index, earlierText));
    earlierText = `${earlierText} ${String(ability.effectText || ability.text || '').replace(/\([^)]*\)/g, ' ')}`.trim();
    if (kept.length === steps.length) out.push(ability);
    else if (kept.length > 0) out.push({ ...ability, steps: kept } as OracleIRAbility);
    // An ability that was only reminder text is dropped.
  }
  return out;
}
