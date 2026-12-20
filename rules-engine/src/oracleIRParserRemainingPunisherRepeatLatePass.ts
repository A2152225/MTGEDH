/**
 * Origin parent: rules-engine/src/oracleIRParserParseOracleTextToIRLatePasses.ts
 * Cluster: leftover unless / instead / delayed-pay / repeat dumps after the
 *   unless-sacrifice and per-target-damage passes (Rottenmouth Viper, Forbidden
 *   Ritual, Glass Asp, Mana Clash, Vampire Lacerator, Soul Charmer, Feed the
 *   Clan, Mind Bomb, Archfiend of Spite).
 * Public: rewriteRemainingPunisherRepeatAbilities
 */

import type { OracleEffectStep } from './oracleIR-handlers/oracleIREffectStep';
import { unfoldPrintedBracketWords } from './oracleIRExecutorBattlefieldTargetReferenceText';

function unfoldStepBrackets(step: OracleEffectStep): OracleEffectStep {
  const next: any = { ...(step as object) };
  if (typeof next.raw === 'string') next.raw = unfoldPrintedBracketWords(next.raw);
  if (next.what && typeof next.what === 'object' && typeof next.what.text === 'string') {
    next.what = { ...next.what, text: unfoldPrintedBracketWords(next.what.text) };
  }
  if (next.target && typeof next.target === 'object' && typeof next.target.text === 'string') {
    next.target = { ...next.target, text: unfoldPrintedBracketWords(next.target.text) };
  }
  if (next.amount && typeof next.amount === 'object' && typeof next.amount.raw === 'string') {
    next.amount = { ...next.amount, raw: unfoldPrintedBracketWords(next.amount.raw) };
  }
  if (Array.isArray(next.steps)) next.steps = next.steps.map(unfoldStepBrackets);
  if (Array.isArray(next.elseSteps)) next.elseSteps = next.elseSteps.map(unfoldStepBrackets);
  return next as OracleEffectStep;
}

function normalize(text: string): string {
  return String(text || '').replace(/\u2019/g, "'").replace(/[—–]/g, '-').replace(/\s+/g, ' ').trim();
}

function unlessSacrifices(args: {
  who: unknown;
  what: string;
  lifeAmount: unknown;
  orDiscardAmount?: number;
  raw: string;
  loseRaw: string;
}): OracleEffectStep {
  return {
    kind: 'unless_sacrifices',
    who: args.who,
    what: { kind: 'raw', text: args.what },
    ...(args.orDiscardAmount ? { orDiscardAmount: args.orDiscardAmount } : {}),
    steps: [{
      kind: 'lose_life',
      who: args.who,
      amount: args.lifeAmount,
      raw: args.loseRaw,
    }],
    raw: args.raw,
  } as OracleEffectStep;
}

function rewriteBlightPunisher(step: OracleEffectStep): OracleEffectStep | null {
  if (step.kind !== 'grant_static_ability') return null;
  const raw = normalize(String(step.raw || '')).replace(/^then\s+/i, '');
  const match = raw.match(
    /^for each blight counter on it, each opponent loses (\d+) life unless that player sacrifices (.+?) or discards? (a|an|one) cards?\.?$/i,
  );
  if (!match) return null;
  const life = Number(match[1]);
  const punisher = unlessSacrifices({
    who: { kind: 'each_opponent' },
    what: String(match[2] || '').trim(),
    lifeAmount: { kind: 'number', value: life },
    orDiscardAmount: 1,
    raw,
    loseRaw: `each opponent loses ${life} life`,
  });
  return {
    kind: 'conditional',
    condition: { kind: 'if', raw: 'repeat the following process for each blight counter on it' },
    steps: [punisher],
    raw: `For each blight counter on it, ${raw.replace(/^for each blight counter on it, /i, '')}`,
  } as OracleEffectStep;
}

function rewriteDelayedDrawUnlessPay(step: OracleEffectStep): OracleEffectStep | null {
  if (step.kind !== 'lose_life') return null;
  const raw = normalize(String(step.raw || ''));
  const match = raw.match(
    /^(that player|they) loses? (\d+) life at the beginning of their next draw step unless they pay (\{[^}]+\}) before that (?:draw )?step\.?$/i,
  );
  if (!match) return null;
  const amount = Number(match[2]);
  const mana = String(match[3] || '').trim();
  const who = (step as { who?: unknown }).who || { kind: 'target_player' };
  return {
    kind: 'schedule_delayed_trigger',
    timing: 'their_next_draw_step',
    effect: `that player loses ${amount} life unless they pay ${mana}`,
    steps: [{
      kind: 'unless_pays_mana',
      who,
      mana,
      steps: [{
        kind: 'lose_life',
        who,
        amount: { kind: 'number', value: amount },
        raw: `that player loses ${amount} life`,
      }],
      raw: `that player loses ${amount} life unless they pay ${mana}`,
    }],
    raw: step.raw,
  } as OracleEffectStep;
}

function rewriteUnlessLifeCondition(step: OracleEffectStep): OracleEffectStep | null {
  if (step.kind !== 'lose_life') return null;
  const raw = normalize(String(step.raw || ''));
  const match = raw.match(/^you lose (\d+) life unless an opponent has (\d+) or less life\.?$/i);
  if (!match) return null;
  return {
    kind: 'conditional',
    condition: { kind: 'if', raw: `no opponent has ${match[2]} or less life` },
    steps: [{
      kind: 'lose_life',
      who: { kind: 'you' },
      amount: { kind: 'number', value: Number(match[1]) },
      raw: `you lose ${match[1]} life`,
    }],
    raw: step.raw,
  } as OracleEffectStep;
}

function rewriteGainUnlessPays(step: OracleEffectStep): OracleEffectStep | null {
  if (step.kind !== 'gain_life') return null;
  const raw = normalize(String(step.raw || ''));
  const match = raw.match(/^you gain (\d+) life unless that creature's controller pays (\{[^}]+\})\.?$/i);
  if (!match) return null;
  return {
    kind: 'unless_pays_mana',
    who: { kind: 'controller_of_referenced_object' },
    mana: String(match[2] || '').trim(),
    steps: [{
      kind: 'gain_life',
      who: { kind: 'you' },
      amount: { kind: 'number', value: Number(match[1]) },
      raw: `you gain ${match[1]} life`,
    }],
    raw: step.raw,
  } as OracleEffectStep;
}

function rewriteFerociousInstead(step: OracleEffectStep): OracleEffectStep | null {
  if (step.kind !== 'gain_life') return null;
  const raw = normalize(String(step.raw || ''));
  const match = raw.match(/^(?:ferocious - )?you gain (\d+) life instead if you control a creature with power (\d+) or greater\.?$/i);
  if (!match) return null;
  return {
    kind: 'conditional',
    condition: { kind: 'if', raw: `you control a creature with power ${match[2]} or greater` },
    steps: [{
      kind: 'gain_life',
      who: { kind: 'you' },
      amount: { kind: 'number', value: Number(match[1]) },
      raw: `you gain ${match[1]} life`,
    }],
    raw: step.raw,
  } as OracleEffectStep;
}

function rewriteMindBombDamage(step: OracleEffectStep): OracleEffectStep | null {
  if (step.kind !== 'deal_damage') return null;
  const raw = normalize(String(step.raw || ''));
  if (!/deals damage to each player equal to 3 minus the number of cards they discarded this way/i.test(raw)) return null;
  return {
    ...(step as object),
    amount: { kind: 'reference_amount', raw: '3 minus the number of cards they discarded this way' },
    target: { kind: 'raw', text: 'each player' },
    raw: step.raw,
  } as OracleEffectStep;
}

function rewriteThatMuchUnlessSacrifices(step: OracleEffectStep): OracleEffectStep | null {
  if (step.kind !== 'lose_life') return null;
  const raw = normalize(String(step.raw || ''));
  const match = raw.match(
    /^(.*?)\s+loses that much life unless they sacrifice that many permanents of their choice\.?$/i,
  );
  if (!match) return null;
  const who = (step as { who?: unknown }).who || { kind: 'controller_of_referenced_object' };
  return unlessSacrifices({
    who,
    what: 'that many permanents of their choice',
    lifeAmount: { kind: 'reference_amount', raw: 'that much' },
    raw: step.raw,
    loseRaw: `${String(match[1] || '').trim()} loses that much life`,
  });
}

function rewriteManaClashFlip(step: OracleEffectStep): OracleEffectStep | null {
  if (step.kind !== 'grant_static_ability') return null;
  const raw = normalize(String(step.raw || ''));
  if (!/^you and target opponent each flip a coin$/i.test(raw)) return null;
  return {
    kind: 'flip_coin',
    who: { kind: 'you_and_target_opponent' },
    raw: step.raw,
  } as OracleEffectStep;
}

function rewriteStep(step: OracleEffectStep): OracleEffectStep {
  const rewritten =
    rewriteBlightPunisher(step)
    || rewriteDelayedDrawUnlessPay(step)
    || rewriteUnlessLifeCondition(step)
    || rewriteGainUnlessPays(step)
    || rewriteFerociousInstead(step)
    || rewriteMindBombDamage(step)
    || rewriteThatMuchUnlessSacrifices(step)
    || rewriteManaClashFlip(step);
  if (rewritten) return rewritten;
  if (step.kind === 'conditional') {
    const inner = Array.isArray((step as { steps?: readonly OracleEffectStep[] }).steps)
      ? ((step as { steps: readonly OracleEffectStep[] }).steps).map(rewriteStep)
      : [];
    const elseSteps = Array.isArray((step as { elseSteps?: readonly OracleEffectStep[] }).elseSteps)
      ? ((step as { elseSteps: readonly OracleEffectStep[] }).elseSteps).map(rewriteStep)
      : undefined;
    return { ...(step as object), steps: inner, ...(elseSteps ? { elseSteps } : {}) } as unknown as OracleEffectStep;
  }
  return step;
}

function isMayRepeatProcess(step: OracleEffectStep): boolean {
  return /^you may repeat this process any number of times$/i.test(normalize(String(step.raw || '')));
}

function isManaClashRepeat(step: OracleEffectStep): boolean {
  return /repeat this process until both players' coins come up heads on the same flip/i.test(
    normalize(String(step.raw || step && (step as { condition?: { raw?: string } }).condition?.raw || '')),
  );
}

function rewriteSteps(steps: readonly OracleEffectStep[]): OracleEffectStep[] {
  const rewritten = steps.map(rewriteStep);
  const out: OracleEffectStep[] = [];
  for (let index = 0; index < rewritten.length; index += 1) {
    const step = rewritten[index];
    if (isMayRepeatProcess(step) && out.length > 0) {
      out.push({
        kind: 'conditional',
        optional: true,
        condition: { kind: 'if', raw: 'you may repeat this process' },
        steps: out.map((entry) => ({ ...(entry as object) })) as OracleEffectStep[],
        raw: 'You may repeat this process any number of times',
      } as OracleEffectStep);
      continue;
    }
    if (isManaClashRepeat(step)) {
      const inner = Array.isArray((step as { steps?: readonly OracleEffectStep[] }).steps)
        ? ((step as { steps: readonly OracleEffectStep[] }).steps).map(rewriteStep)
        : [];
      out.push({
        kind: 'conditional',
        condition: { kind: 'if', raw: "repeat this process until both players' coins come up heads on the same flip" },
        steps: inner,
        raw: step.raw,
      } as OracleEffectStep);
      continue;
    }
    out.push(step);
  }
  return out;
}

function foldFeedTheClan(abilities: readonly { readonly steps?: readonly OracleEffectStep[] }[]): boolean {
  return abilities.some((ability) => (ability.steps || []).some((step) => /you gain 5 life/i.test(String(step.raw || ''))))
    && abilities.some((ability) => (ability.steps || []).some((step) => /gain 10 life instead if you control a creature with power 4 or greater/i.test(normalize(String(step.raw || '')))));
}

export function rewriteRemainingPunisherRepeatAbilities<T extends {
  readonly steps?: readonly OracleEffectStep[];
}>(
  abilities: readonly T[],
): T[] {
  const feedTheClan = foldFeedTheClan(abilities);
  let changed = false;
  const rewritten = abilities.map((ability, abilityIndex) => {
    let steps = rewriteSteps(ability.steps || []).map(unfoldStepBrackets);
    if (feedTheClan) {
      const ferocious = steps.find((step) => /gain 10 life instead if you control a creature with power 4 or greater/i.test(normalize(String(step.raw || ''))));
      if (ferocious && ferocious.kind === 'conditional') {
        steps = [{
          ...(ferocious as object),
          elseSteps: [{
            kind: 'gain_life',
            who: { kind: 'you' },
            amount: { kind: 'number', value: 5 },
            raw: 'You gain 5 life',
          }],
        } as unknown as OracleEffectStep];
      } else if (steps.length === 1 && steps[0]?.kind === 'gain_life' && /you gain 5 life/i.test(String(steps[0].raw || '')) && abilityIndex === 0) {
        steps = [];
      }
    }
    if (
      steps.length === (ability.steps || []).length
      && steps.every((step, index) => step === (ability.steps || [])[index])
    ) {
      return ability;
    }
    changed = true;
    return { ...ability, steps };
  }).filter((ability) => (ability.steps || []).length > 0 || !feedTheClan);
  return changed || rewritten.length !== abilities.length ? rewritten as T[] : [...abilities];
}
