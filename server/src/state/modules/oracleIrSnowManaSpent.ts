// "..., where X is the amount of {S} spent to cast this spell" and "... for each {S} spent to cast this
// spell" (Blood on the Snow, Graven Lore, Blessing of Frost, Search for Glory). The cast records the
// snow mana paid on the stack item; this writes that number into the steps before resolution, so it
// also survives prompts that resume later. No recorded snow mana means 0.
// Public: snowManaSpentToCast, bindSnowManaSpentSteps.
import type { OracleEffectStep } from '../../../../rules-engine/src/oracleIR.js';

const SNOW = '(?:\\{s\\}|snow mana) spent to cast (?:this spell|it)';
const WHERE = new RegExp(',?\\s*where x is (?:the )?(?:amount|number) of ' + SNOW, 'i');
const EACH = new RegExp('^(?:you )?(gains?|loses?|draws?) (\\d+|a) (life|cards?) for each ' + SNOW + '\\.?$', 'i');
const ADD = new RegExp('^(?:then )?add ((?:\\{[wubrgc]\\})+) for each ' + SNOW + '\\.?$', 'i');

export function snowManaSpentToCast(item: any, card?: any): number {
  const byColor = item?.snowManaSpentByColor ?? item?.card?.snowManaSpentByColor ?? card?.snowManaSpentByColor;
  if (!byColor || typeof byColor !== 'object') return 0;
  return Object.values(byColor).reduce<number>((sum, n) => sum + Math.max(0, Math.floor(Number(n) || 0)), 0);
}

function bind(value: any, n: number): any {
  if (typeof value === 'string') return value.replace(WHERE, '').replace(/\bX\b/g, String(n));
  if (Array.isArray(value)) return value.map((entry) => bind(entry, n));
  if (!value || typeof value !== 'object') return value;
  if (value.kind === 'x') return { kind: 'number', value: n };
  const out: any = {};
  for (const [key, entry] of Object.entries(value)) if (key !== 'whereX') out[key] = bind(entry, n);
  return out;
}

function bindStep(step: any, n: number): any {
  if (!step || typeof step !== 'object') return step;
  if (Array.isArray(step.steps) || Array.isArray(step.modes)) {
    return {
      ...step,
      ...(step.steps ? { steps: step.steps.map((s: any) => bindStep(s, n)) } : {}),
      ...(step.elseSteps ? { elseSteps: step.elseSteps.map((s: any) => bindStep(s, n)) } : {}),
      ...(step.modes ? { modes: step.modes.map((m: any) => ({ ...m, steps: (m.steps || []).map((s: any) => bindStep(s, n)) })) } : {}),
    };
  }
  const raw = String(step.raw || '');
  if (WHERE.test(raw)) {
    const bound = bind(step, n);
    return n === 0 && step.kind === 'add_counter' && step.distribution ? { ...bound, nothingToApply: true } : bound;
  }
  const add = step.kind === 'add_mana' ? raw.trim().match(ADD) : null;
  if (add) {
    // "Add {C} for each {S} spent to cast this spell" (Tundra Fumarole).
    const { requiresChosenMana, ...fixed } = step;
    if (n === 0) return { ...fixed, nothingToApply: true };
    const mana = add[1].toUpperCase().repeat(n);
    return { ...fixed, mana, raw: 'Add ' + mana };
  }
  const each = raw.trim().match(EACH);
  if (!each || !step.amount) return step;
  const value = (each[2].toLowerCase() === 'a' ? 1 : Number(each[2])) * n;
  const noun = /^card/i.test(each[3]) ? (value === 1 ? 'card' : 'cards') : each[3];
  return { ...step, amount: { kind: 'number', value }, raw: raw.trim().replace(/(\d+|a) (life|cards?) for each .*$/i, value + ' ' + noun) };
}

export function bindSnowManaSpentSteps<T extends readonly OracleEffectStep[]>(steps: T, item: any, card?: any): T {
  const json = JSON.stringify(steps);
  if (!/spent to cast (?:this spell|it)/i.test(json) || !/\{s\} spent|snow mana spent/i.test(json)) return steps;
  const n = snowManaSpentToCast(item, card);
  return steps.map((step) => bindStep(step, n)) as unknown as T;
}
