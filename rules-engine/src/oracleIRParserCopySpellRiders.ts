// Copy-spell riders that land in their own step: "You may choose new targets for the copy" after a copy
// inside a conditional (Lutri: "When Lutri enters, if you cast it, copy target instant or sorcery spell you
// control. You may choose new targets for the copy.") and a trailing count on "copy target ... spell"
// ("... an opponent controls twice", Venser, Fervent Forger; "... three times", Myojin of Cryptic Dreams).
// Origin parents: oracleIRParserParseOracleTextToIRLatePasses.ts and the server bare trigger parse.
// Public entries: foldCopySpellRiders, foldCopySpellRidersInSteps.

import type { OracleEffectStep, OracleIRAbility } from './oracleIR';

const RETARGET = /^(?:and\s+)?(?:you|that player|they) may choose (?:a )?new targets? for (?:the|that|those) cop(?:y|ies)\.?$/i;
// "If Sea Gate Stormcaller was kicked, copy that spell twice instead." -> kickedCopies on the preceding copy step.
const KICKED = /^if (?:.+?) was kicked, copy (?:that spell|it) (twice|three times) instead\.?$/i;
const TIMES: Record<string, number> = { twice: 2, 'three times': 3, 'four times': 4, 'five times': 5 };

function withTrailingCount(step: OracleEffectStep): OracleEffectStep {
  if (step.kind !== 'copy_spell' || (step as any).subject !== 'target_spell' || (step as any).copies) return step;
  const target = (step as any).target;
  const text = target && target.kind === 'raw' ? String(target.text || '') : String((step as any).raw || '').replace(/^copy\s+/i, '');
  const match = text.trim().replace(/\.$/, '').match(/^(target\s+.+?\bspells?\b.*?)\s+(twice|three times|four times|five times|(\d+) times)$/i);
  if (!match) return step;
  const word = String(match[2] || '').toLowerCase();
  const value = match[3] ? Number(match[3]) : TIMES[word];
  if (!(value > 1)) return step;
  const nextTarget = target && target.kind === 'raw' ? { ...target, text: String(match[1]).trim() } : target;
  return { ...(step as any), target: nextTarget, copies: { kind: 'number', value } } as OracleEffectStep;
}

function lastCopyStepPath(steps: readonly OracleEffectStep[], patch: Record<string, unknown>): OracleEffectStep[] | null {
  const last = steps[steps.length - 1];
  if (!last) return null;
  if (last.kind === 'copy_spell') return [...steps.slice(0, -1), { ...(last as any), ...patch } as OracleEffectStep];
  if (last.kind === 'conditional' && Array.isArray((last as any).steps)) {
    const inner = lastCopyStepPath((last as any).steps, patch);
    return inner ? [...steps.slice(0, -1), { ...(last as any), steps: inner } as OracleEffectStep] : null;
  }
  return null;
}

function foldRidersInSteps(steps: readonly OracleEffectStep[]): OracleEffectStep[] | null {
  let acc: OracleEffectStep[] = [];
  let changed = false;
  for (const original of steps) {
    let step = withTrailingCount(original);
    if (step !== original) changed = true;
    if (step.kind === 'conditional') {
      const thenSteps = foldRidersInSteps((step as any).steps || []);
      const elseSteps = Array.isArray((step as any).elseSteps) ? foldRidersInSteps((step as any).elseSteps) : null;
      if (thenSteps || elseSteps) {
        step = { ...(step as any), ...(thenSteps ? { steps: thenSteps } : {}), ...(elseSteps ? { elseSteps } : {}) } as OracleEffectStep;
        changed = true;
      }
    }
    const riderText = String((step as any).raw || '').replace(/\s+/g, ' ').trim();
    const isRetarget = step.kind !== 'copy_spell' && RETARGET.test(riderText);
    const kicked = step.kind !== 'copy_spell' ? KICKED.exec(riderText) : null;
    const patch = isRetarget ? { allowNewTargets: true } : kicked ? { kickedCopies: TIMES[kicked[1].toLowerCase()] } : null;
    const folded = patch && acc.length > 0 ? lastCopyStepPath(acc, patch) : null;
    if (folded) {
      acc = folded;
      changed = true;
      continue;
    }
    acc.push(step);
  }
  return changed ? acc : null;
}

export function foldCopySpellRidersInSteps(steps: readonly OracleEffectStep[]): readonly OracleEffectStep[] {
  return foldRidersInSteps(steps) ?? steps;
}

export function foldCopySpellRiders(abilities: OracleIRAbility[]): OracleIRAbility[] {
  let changed = false;
  const out = abilities.map((ability) => {
    const steps = Array.isArray(ability.steps) ? foldRidersInSteps(ability.steps) : null;
    if (!steps) return ability;
    changed = true;
    return { ...ability, steps } as OracleIRAbility;
  });
  return changed ? out : abilities;
}
