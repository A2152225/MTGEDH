/**
 * Origin parent: oracleIRParserPostprocess.ts (the "instead" conditional repair cluster).
 *
 * Cluster: folding a replacement clause into the step it replaces when both live inside the same
 * ability. repairAdjacentSpellInsteadConditionalAbilities already folds the identical shape when
 * the base effect and the "instead" clause parsed into two separate abilities (Cabal Ritual,
 * Stitch Together); this is the sibling-step counterpart for cards whose whole effect is one line:
 *
 *   "Create five 1/1 white Human creature tokens. If this spell was cast from a graveyard,
 *    create ten of those tokens instead."  (Increasing Devotion)
 *
 *   "Put a +1/+1 counter on each creature you control. If you have the city's blessing,
 *    put two +1/+1 counters on each creature you control instead."  (Andúril, Narsil Reforged)
 *
 * Left unfolded, both steps execute and the card makes fifteen tokens / three counters instead of ten / two.
 *
 * Public entry: repairIntraAbilityInsteadConditionalSteps
 */
import type { OracleEffectStep, OracleIRAbility } from './oracleIR';
import { splitGainControlIfItsStatAbilities } from './oracleIRParserPostprocessGainControlIfItsStat';

function isInsteadConditionalStep(step: OracleEffectStep | undefined): boolean {
  if (!step || String(step.kind || '') !== 'conditional') return false;
  const conditional = step as any;
  if (Array.isArray(conditional.elseSteps)) return false;
  if (!Array.isArray(conditional.steps) || conditional.steps.length !== 1) return false;
  return /\binstead\b/i.test(String(conditional.raw || ''));
}

/** Pronoun-style selectors that can only point back at the base step's source/target. */
const BACK_REFERENCE_SELECTOR =
  /^(?:it|itself|them|that (?:creature|permanent|planeswalker|player|opponent|creature or planeswalker)|those (?:creatures|permanents|players|planeswalkers)|each of them)$/;
const BACK_REFERENCE_SOURCE =
  /^(?:it|this permanent|this spell|this creature|that creature|that permanent)$/;

function selectorText(selector: any): string {
  return String(selector?.text ?? selector?.raw ?? '')
    .toLowerCase()
    .trim()
    .replace(/^among\s+/, '');
}

/**
 * "Deals twice X damage to that permanent instead" (Stonesplitter Bolt), "deals twice that much damage to
 * itself instead" (Cut Propulsion): the alternative damage step replaces the preceding damage step from the
 * same source. The alternative may only point back at the base step's target and source, otherwise it is a
 * different damage effect and both steps must keep running.
 */
function resolveDamageInsteadReplacement(alt: any, base: any): OracleEffectStep | null {
  const baseTarget = selectorText(base.target);
  const altTarget = selectorText(alt.target);
  const targetsMatch = altTarget === baseTarget || BACK_REFERENCE_SELECTOR.test(altTarget);
  if (!targetsMatch) return null;

  const altSource = selectorText(alt.source);
  const sourcesMatch = !altSource || altSource === selectorText(base.source) || BACK_REFERENCE_SOURCE.test(altSource);
  if (!sourcesMatch) return null;

  if (JSON.stringify(alt.who ?? null) !== JSON.stringify(base.who ?? null)) return null;
  if ((alt.division ?? null) !== (base.division ?? null)) return null;

  const retargeted = retargetInsteadAlternative(alt, base);
  // "twice that much" after a fixed amount is just the doubled fixed amount.
  const altAmountRaw = String(retargeted.amount?.raw || '').toLowerCase().trim();
  if (retargeted.amount?.kind === 'reference_amount' && altAmountRaw === 'twice that much' && base.amount?.kind === 'number') {
    return { ...retargeted, amount: { kind: 'number', value: Number(base.amount.value) * 2 } } as OracleEffectStep;
  }
  // "twice that much" after "damage equal to its power" doubles the same stat.
  if (retargeted.amount?.kind === 'reference_amount' && altAmountRaw === 'twice that much' && base.amount?.kind === 'object_stat') {
    const multiplier = Number.isFinite(Number(base.amount.multiplier)) ? Number(base.amount.multiplier) : 1;
    return { ...retargeted, amount: { ...base.amount, multiplier: multiplier * 2 } } as OracleEffectStep;
  }
  return retargeted as OracleEffectStep;
}

/** "that creature" in the replacement names the base step's target. Keep that selector so the chosen object is still the one dealt to. */
function retargetInsteadAlternative(alt: any, base: any): any {
  const altTarget = selectorText(alt?.target);
  if (base?.target && BACK_REFERENCE_SELECTOR.test(altTarget)) return { ...alt, target: base.target };
  return alt;
}

function selectorIdentity(step: any): string {
  const normalize = (value: unknown) => {
    if (!value || typeof value !== 'object') return value ?? null;
    const copy = { ...(value as Record<string, unknown>) };
    if (typeof copy.text === 'string') copy.text = copy.text.toLowerCase().trim();
    if (typeof copy.raw === 'string') copy.raw = copy.raw.toLowerCase().trim();
    return copy;
  };
  return JSON.stringify({
    target: normalize(step?.target),
    who: normalize(step?.who),
    what: normalize(step?.what),
  });
}

/**
 * "Create ten of those tokens instead" names its token by pointing back at the base step, which is
 * what makes this pair safe to fold: the alternative cannot describe anything but a replacement of
 * that exact creation. Once the base moves into elseSteps it no longer runs ahead of the
 * alternative, so the descriptor is copied across while both steps are still in hand.
 *
 * Same-target add_counter replacements (Andúril) are the same shape: one preceding counter step
 * is replaced by another counter step on the same permanents, just a different amount.
 *
 * Wider "instead" clauses are deliberately left alone. How far back the replacement reaches varies
 * per card - See the Truth replaces the two preceding steps, Emeria Shepherd only the one - and
 * guessing wrong silently drops an effect.
 */
function resolveInsteadReplacementStep(alt: OracleEffectStep, base: OracleEffectStep): OracleEffectStep | null {
  if (String(alt.kind || '') === 'create_token' && String(base.kind || '') === 'create_token') {
    const altToken = String((alt as any).token || '').trim();
    if (!/^(?:of\s+those|those)$/i.test(altToken)) return null;
    const baseToken = String((base as any).token || '').trim();
    return baseToken ? ({ ...(alt as any), token: baseToken } as OracleEffectStep) : null;
  }

  if (String(alt.kind || '') === 'add_counter' && String(base.kind || '') === 'add_counter') {
    return selectorIdentity(alt) === selectorIdentity(base) ? alt : null;
  }

  if (String(alt.kind || '') === 'deal_damage' && String(base.kind || '') === 'deal_damage') {
    return resolveDamageInsteadReplacement(alt, base);
  }

  // "Return target permanent to its owner's hand. If that permanent is red or green, put it on top
  // of its owner's library instead." The alternative names the same object and a different zone.
  if (String(alt.kind || '') === 'move_zone' && String(base.kind || '') === 'move_zone') {
    const altWhat = selectorText((alt as any).what);
    if (!/^(?:it|that permanent|that creature|that card)$/.test(altWhat)) return null;
    // "you may put it onto the battlefield instead" (Court of Ardenvale): declining the may must still leave the base move.
    if ((alt as any).optional === true) return null;
    if (String((alt as any).to || '') === String((base as any).to || '')) return null;
    const baseWhat = (base as any).what;
    if (!baseWhat) return null;
    return { ...(alt as any), what: baseWhat } as OracleEffectStep;
  }

  // "Gain control of target creature ... If this spell's madness cost was paid, instead gain control of that creature
  // ..." (Welcome to the Fold): the alternative names the same creature for the same new controller.
  if (String(alt.kind || '') === 'gain_control' && String(base.kind || '') === 'gain_control') {
    if (!/^(?:it|that creature|that permanent)\b/.test(selectorText((alt as any).what))) return null;
    if (JSON.stringify((alt as any).newController ?? null) !== JSON.stringify((base as any).newController ?? null)) return null;
    return alt;
  }

  // Both sides carry their own resolution-time check ("gain control of ... if its toughness is 2 or less"):
  // fold the inner effects and keep the alternative's own condition.
  if (String(alt.kind || '') === 'conditional' && String(base.kind || '') === 'conditional') {
    const altInner = (alt as any).steps;
    const baseInner = (base as any).steps;
    if ((alt as any).elseSteps || (base as any).elseSteps) return null;
    if (!Array.isArray(altInner) || !Array.isArray(baseInner) || altInner.length !== 1 || baseInner.length !== 1) return null;
    const inner = resolveInsteadReplacementStep(altInner[0], baseInner[0]);
    return inner ? ({ ...(alt as any), steps: [inner] } as OracleEffectStep) : null;
  }

  // "gets -2/-2. If it's night, that creature gets -13/-13 instead." Only one pump applies.
  if (String(alt.kind || '') === 'modify_pt' && String(base.kind || '') === 'modify_pt') {
    const altTarget = selectorText((alt as any).target);
    const baseTarget = selectorText((base as any).target);
    // "instead only <subset> get ..." (Golden Demise) restricts the preceding mass pump to a subset.
    const onlyRestricted = /^only\s+/.test(altTarget);
    if (altTarget !== baseTarget && !BACK_REFERENCE_SELECTOR.test(altTarget) && !onlyRestricted) return null;
    if ((alt as any).duration && (base as any).duration && (alt as any).duration !== (base as any).duration) return null;
    return retargetInsteadAlternative(alt, base);
  }

  return null;
}

/**
 * "If this spell was kicked, the creature you control deals twice that much damage instead." (Chocobo Kick)
 * reaches the IR as an unparsed grant_static_ability residual right after the "damage equal to its power"
 * step, so the doubling never happened. Only kicked/bargained conditions are lowered here: those are the
 * ones the executor can always answer for a resolving spell, so the base damage is never lost.
 */
const RESIDUAL_TWICE_DAMAGE_INSTEAD =
  /^if\s+(this spell was (?:kicked|bargained)|it was (?:kicked|bargained)),\s*(?:the creature you control|that creature|it)\s+deals\s+twice\s+that\s+much\s+damage\s+instead\.?$/i;

function foldResidualTwiceDamageInstead(steps: readonly OracleEffectStep[]): OracleEffectStep[] {
  const out: OracleEffectStep[] = [];
  for (const step of steps) {
    const match = String((step as any)?.raw || '').trim().match(RESIDUAL_TWICE_DAMAGE_INSTEAD);
    const base: any = out[out.length - 1];
    if (
      match
      && String(step.kind) === 'grant_static_ability'
      && base?.kind === 'deal_damage'
      && base.amount?.kind === 'object_stat'
    ) {
      const multiplier = Number.isFinite(Number(base.amount.multiplier)) ? Number(base.amount.multiplier) : 1;
      const alt = {
        ...base,
        amount: { ...base.amount, multiplier: multiplier * 2 },
        raw: `${base.raw} (twice that much)`,
      };
      out[out.length - 1] = {
        kind: 'conditional',
        condition: { kind: 'if', raw: match[1]!.toLowerCase() },
        steps: [alt],
        elseSteps: [base],
        raw: String((step as any).raw).trim(),
      } as unknown as OracleEffectStep;
      continue;
    }
    out.push(step);
  }
  return out;
}

/**
 * "If the sacrificed creature was a Giant, this creature deals twice that much damage instead."
 * (Surtland Flinger) and "If the revealed land card was a Mountain, this artifact deals double that
 * damage instead." (Goblin Charbelcher). The residual right after the base damage becomes a conditional
 * whose alternative doubles the base amount and whose else branch keeps the base damage, so exactly one of
 * the two runs. Surtland's base damage lives inside the reflexive "when you do" step, so the fold reaches
 * into that step's nested steps.
 */
const RESIDUAL_OBJECT_TYPE_DAMAGE_INSTEAD =
  /^if\s+(the sacrificed creature was an? [a-z]+|the revealed land card was an? [a-z]+),\s*(?:this (?:creature|artifact|permanent)|it|~)\s+deals\s+(?:twice that much|double that)(?:\s+damage)?\s+instead\.?$/i;

function doubleDamageAmount(amount: any): any | null {
  if (!amount) return null;
  if (amount.kind === 'number') return { kind: 'number', value: Number(amount.value) * 2 };
  if (amount.kind === 'object_stat') {
    const multiplier = Number.isFinite(Number(amount.multiplier)) ? Number(amount.multiplier) : 1;
    return { ...amount, multiplier: multiplier * 2 };
  }
  if (amount.kind === 'reference_amount' && /^the number of [a-z ]+ this way$/i.test(String(amount.raw || '').trim())) {
    return { ...amount, raw: `twice ${String(amount.raw).trim()}` };
  }
  return null;
}

function buildDoubledDamageConditional(base: any, conditionRaw: string, raw: string): OracleEffectStep | null {
  const doubled = doubleDamageAmount(base?.amount);
  if (!doubled) return null;
  return {
    kind: 'conditional',
    condition: { kind: 'if', raw: conditionRaw.toLowerCase() },
    steps: [{ ...base, amount: doubled, raw: `${base.raw} (doubled)` }],
    elseSteps: [base],
    raw,
  } as unknown as OracleEffectStep;
}

function foldResidualObjectTypeDamageInstead(steps: readonly OracleEffectStep[]): OracleEffectStep[] {
  const out: OracleEffectStep[] = [];
  for (const step of steps) {
    const match = String((step as any)?.raw || '').trim().match(RESIDUAL_OBJECT_TYPE_DAMAGE_INSTEAD);
    const prev: any = out[out.length - 1];
    if (match && String(step.kind) === 'grant_static_ability' && prev) {
      const raw = String((step as any).raw).trim();
      if (prev.kind === 'deal_damage') {
        const folded = buildDoubledDamageConditional(prev, match[1]!, raw);
        if (folded) {
          out[out.length - 1] = folded;
          continue;
        }
      } else if (
        prev.kind === 'schedule_delayed_trigger'
        && Array.isArray(prev.steps)
        && prev.steps.length === 1
        && prev.steps[0]?.kind === 'deal_damage'
      ) {
        const folded = buildDoubledDamageConditional(prev.steps[0], match[1]!, raw);
        if (folded) {
          out[out.length - 1] = { ...prev, steps: [folded] } as OracleEffectStep;
          continue;
        }
      }
    }
    out.push(step);
  }
  return out;
}

function stepRawKey(step: OracleEffectStep | undefined): string {
  return String((step as any)?.raw || '')
    .replace(/[\u2019]/g, "'")
    .replace(/[.]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/** The base sentence is also emitted as its own spell ability. Once it lives in elseSteps, that copy would apply again. */
export function dropBaseDuplicatedByInsteadElse(abilities: readonly OracleIRAbility[]): OracleIRAbility[] {
  const elseKeys = new Set<string>();
  for (const ability of abilities) {
    for (const step of ability.steps || []) {
      if (String(step.kind) !== 'conditional' || !/\binstead\b/i.test(String((step as any).raw || ''))) continue;
      for (const elseStep of ((step as any).elseSteps || []) as OracleEffectStep[]) {
        const key = stepRawKey(elseStep);
        if (key) elseKeys.add(key);
      }
    }
  }
  if (elseKeys.size === 0) return [...abilities];
  return abilities.filter((ability) => {
    const steps = ability.steps || [];
    if (steps.length !== 1 || String(steps[0]?.kind) === 'conditional') return true;
    return !elseKeys.has(stepRawKey(steps[0]));
  });
}

export function repairIntraAbilityInsteadConditionalSteps(
  abilities: readonly OracleIRAbility[]
): OracleIRAbility[] {
  const folded = splitGainControlIfItsStatAbilities(abilities).map((original) => {
    const residualFolded = original.steps?.length
      ? foldResidualObjectTypeDamageInstead(foldResidualTwiceDamageInstead(original.steps))
      : original.steps;
    const ability = residualFolded === original.steps || residualFolded.length === original.steps.length
      ? original
      : { ...original, steps: residualFolded };
    const steps = ability.steps || [];
    if (steps.length < 2) return ability;

    const index = steps.findIndex((step, position) => position > 0 && isInsteadConditionalStep(step));
    if (index <= 0) return ability;

    const conditional = steps[index] as any;
    const base = steps[index - 1]!;
    const alt = resolveInsteadReplacementStep(conditional.steps[0], base);
    if (!alt) return ability;

    return {
      ...ability,
      steps: [
        ...steps.slice(0, index - 1),
        {
          ...conditional,
          steps: [alt],
          elseSteps: [base],
        } as OracleEffectStep,
        ...steps.slice(index + 1),
      ],
    };
  });
  return dropBaseDuplicatedByInsteadElse(retargetFoldedInsteadAlternatives(folded));
}

/** An instead-clause folded earlier still says "that creature". Point it at the base step's target. */
function retargetFoldedInsteadAlternatives(abilities: readonly OracleIRAbility[]): OracleIRAbility[] {
  return abilities.map((ability) => ({
    ...ability,
    steps: (ability.steps || []).map((step) => {
      if (String(step.kind) !== 'conditional' || !/\binstead\b/i.test(String((step as any).raw || ''))) return step;
      const elseSteps = (step as any).elseSteps as OracleEffectStep[] | undefined;
      const inner = (step as any).steps as OracleEffectStep[] | undefined;
      if (!elseSteps || elseSteps.length !== 1 || !inner || inner.length !== 1) return step;
      const alt = resolveInsteadReplacementStep(inner[0]!, elseSteps[0]!);
      if (!alt) return step;
      return { ...step, steps: [alt] } as OracleEffectStep;
    }),
  }));
}
