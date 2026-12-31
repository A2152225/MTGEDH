/**
 * Spell follow-up instructions that refer to the preceding instruction:
 * - "Creatures you control ... . If <condition>, they get ... / they gain ..."
 * - "Prevent the next N damage ... . If <condition>, prevent the next M damage ... instead."
 * - "Simultaneously untap all tapped <permanents> and tap all untapped <permanents>."
 */
import type { OracleEffectStep } from './oracleIR';

type S = any;
const rawText = (s: any): string => String(s?.raw || '').replace(/\u2019/g, "'").replace(/\s+/g, ' ').trim();
const selectorText = (s: any): string => s?.kind === 'raw' ? String(s.text || '').replace(/\u2019/g, "'").trim() : '';

const MASS_GROUP = /^(?:(?:all|each|other)\s+)?(?:creatures?|artifacts?|permanents?|lands?)(?:\s+(?:you control|your opponents control|you don't control))?$/i;

export function prepareConditionalSpellFollowUps(steps: readonly OracleEffectStep[]): OracleEffectStep[] {
  const input = [...steps] as S[];
  const out: S[] = [];
  let changed = false;
  for (let i = 0; i < input.length; i++) {
    const step = input[i];
    const next = input[i + 1];

    if ((step?.kind === 'grant_temporary_ability' || step?.kind === 'modify_pt') && step.target
        && MASS_GROUP.test(selectorText(step.target))) {
      const bind = (follow: S): S => {
        if ((follow?.kind === 'modify_pt' || follow?.kind === 'grant_temporary_ability')
            && /^(?:they|those creatures|each of them|all of them)$/i.test(selectorText(follow.target))) {
          changed = true;
          return { ...follow, target: step.target };
        }
        return follow;
      };
      out.push(step);
      if (next?.kind === 'conditional' && !next.elseSteps && Array.isArray(next.steps)) {
        out.push({ ...next, steps: next.steps.map(bind) });
        i++;
      } else if (next && /^(?:they|those creatures|each of them|all of them)\s+(?:get|gets|gain|gains)\b/i.test(rawText(next))) {
        const bound = bind(next);
        if (bound !== next) { out.push(bound); i++; }
      }
      continue;
    }

    if (step?.kind === 'prevent_damage' && next) {
      const nested = next.kind === 'conditional' && !next.elseSteps && Array.isArray(next.steps) && next.steps.length === 1
        ? next.steps[0] : next;
      const source = rawText(next) || rawText(nested);
      const match = source.match(/^if\s+(.+?),\s*(?:instead\s+)?prevent the next (\d+) damage(.*?)(?:\s+instead)?\.?$/i);
      if (match && nested?.kind === 'prevent_damage' && /\binstead\b/i.test(source)
          && step.amount?.kind === 'number') {
        const rest = match[3].replace(/\s+instead\.?$/i, '').replace(/\.$/, '').trim().toLowerCase();
        const baseRecipient = selectorText(step.recipientTarget || step.target);
        const compatible = rest === 'this way'
          || /^(?:that would be dealt|dealt)(?: this turn)? to that (?:permanent or player|player or permanent|permanent|creature|player)(?: this turn)?$/.test(rest)
          || /^(?:that would be dealt|dealt) to (?:it|that target)(?: this turn)?$/.test(rest);
        if (compatible && (baseRecipient || step.recipientTarget)) {
          const amount = Number(match[2]);
          const baseRaw = rawText(step);
          const replacementRaw = baseRaw.replace(/\bprevent the next \d+ damage\b/i, 'Prevent the next ' + amount + ' damage');
          const condition = next.kind === 'conditional'
            ? next.condition
            : { kind: 'if', raw: match[1].trim() };
          out.push({
            kind: 'conditional',
            condition,
            steps: [{ ...step, amount: { kind: 'number', value: amount }, raw: replacementRaw }],
            elseSteps: [step],
            raw: source,
          });
          changed = true;
          i++;
          continue;
        }
      }
    }

    if (step?.kind === 'tap_or_untap' && next?.kind === 'tap_or_untap'
        && step.mode === 'untap' && next.mode === 'tap') {
      const a = selectorText(step.target).match(/^(all|each) tapped (.+)$/i);
      const b = selectorText(next.target).match(/^(all|each) untapped (.+)$/i);
      if (a && b && a[2].toLowerCase() === b[2].toLowerCase()
          && step.simultaneousToggle === true) {
        // Only the parser's simultaneous instruction is marked; ordinary sequences stay sequential.
          out.push({ ...step, simultaneousToggleSecond: next });
          changed = true;
          i++;
          continue;
      }
    }
    out.push(step);
  }
  return foldConditionalChosenColor(changed ? out as OracleEffectStep[] : steps as OracleEffectStep[]);
}


/** Normalize "<group> also gain/get ..." and keep a choice-dependent sentence inside its condition. */
function foldConditionalChosenColor(steps: OracleEffectStep[]): OracleEffectStep[] {
  const input = steps as S[];
  const relevant = input.some(s => s?.kind === 'conditional' && Array.isArray(s.steps)
    && s.steps.some((inner: S) => inner?.kind === 'choose_color'));
  if (!relevant) return steps as OracleEffectStep[];
  const normalize = (step: S): S => {
    if ((step?.kind === 'grant_temporary_ability' || step?.kind === 'modify_pt') && /\s+also$/i.test(selectorText(step.target))) {
      const subject = selectorText(step.target).replace(/\s+also$/i, '').trim();
      if (subject) return { ...step, target: { ...step.target, text: subject } };
    }
    return step;
  };
  const depends = (step: S): boolean => (step?.kind === 'grant_temporary_ability' || step?.kind === 'modify_pt')
    && /\bchosen colou?r\b/i.test(rawText(step));
  const out: S[] = [];
  for (let i = 0; i < input.length; i++) {
    const step = input[i];
    if (step?.kind !== 'conditional' || !Array.isArray(step.steps)
        || !step.steps.some((inner: S) => inner?.kind === 'choose_color')) {
      out.push(step);
      continue;
    }
    const inner = step.steps.map(normalize);
    while (!step.elseSteps?.length && i + 1 < input.length && depends(input[i + 1])) {
      inner.push(normalize(input[++i]));
    }
    out.push({ ...step, steps: inner, conditionalColorChoice: true });
  }
  return out as OracleEffectStep[];
}

/** Bind a spell's divided-prevention instructions to the targets announced for that spell. */
export function bindDividedSpellPrevention(
  steps: readonly OracleEffectStep[],
  targets: readonly unknown[] | undefined,
): OracleEffectStep[] {
  const ids = (targets || []).map((t: any) => typeof t === 'string' ? t : String(t?.id || t?.targetId || t?.permanentId || '')).filter(Boolean);
  let changed = false;
  const walk = (list: readonly any[]): any[] => list.map((step: any) => {
    if (step?.kind === 'prevent_damage'
        && /^prevent the next (?:\d+|x) damage that would be dealt this turn to any number of targets,\s*divided as you choose\b/i.test(rawText(step))) {
      changed = true;
      return { ...step, boundPreventionTargetIds: ids };
    }
    if (step?.kind === 'conditional') {
      const next = { ...step };
      if (Array.isArray(step.steps)) next.steps = walk(step.steps);
      if (Array.isArray(step.elseSteps)) next.elseSteps = walk(step.elseSteps);
      return next;
    }
    return step;
  });
  const result = walk(steps);
  return changed ? result as OracleEffectStep[] : steps as OracleEffectStep[];
}
