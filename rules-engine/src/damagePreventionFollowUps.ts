/**
 * One-shot / turn-long damage prevention shields with a "that much" follow-up:
 *   "If damage is prevented this way, <source> deals that much damage to that source's controller"
 *   "When damage is prevented this way, ... and you draw that many cards"
 *   "Whenever damage from a black or red source is prevented this way this turn, you gain that much life"
 * The follow-up clause is armed on the shield this resolution registered (its own shield id, so a second
 * shield from the same source this turn keeps its own follow-ups), and each time that shield prevents
 * damage the follow-up is recorded on `state.pendingPreventionFollowUps` with the amount filled in.
 * Timing (CR 615): "If damage is prevented this way, ..." is part of the prevention effect and applies
 * immediately; its "any target" was chosen as the spell was cast (CR 601.2c) and is bound here.
 * "When/Whenever damage is prevented this way" is a triggered ability and goes on the stack.
 */

import type { GameState } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';

export const PENDING_PREVENTION_FOLLOW_UPS_KEY = 'pendingPreventionFollowUps';

export interface PreventionFollowUp {
  readonly text: string;
  readonly colors?: readonly string[];
  /** "When/Whenever" follow-ups: triggered abilities (stack); they also take a chained "that many" clause. */
  readonly open?: boolean;
  /** "Any target" chosen when the spell or ability was put on the stack. */
  readonly boundTargetId?: string;
}

export interface PendingPreventionFollowUp {
  readonly effectId: string;
  readonly sourceId?: string;
  readonly sourceName?: string;
  readonly controllerId?: string;
  readonly amount: number;
  readonly text: string;
  readonly damageSourceId?: string;
  readonly targetPlayerId?: string;
  /** Pre-chosen "any target" (player or permanent id). */
  readonly targetId?: string;
  /** True for "When/Whenever" (stack); false for "If damage is prevented this way" (applies at once). */
  readonly triggered: boolean;
}

/** Id of the shield the latest prevention step registered (follow-ups attach to that exact shield). */
export const LAST_REGISTERED_PREVENTION_EFFECT_ID_KEY = 'lastRegisteredDamagePreventionEffectId';

const COLOR_WORDS: Record<string, string> = { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' };
const PREVENTED_THIS_WAY_RE =
  /^(?:(if|when|whenever) )?damage (?:from an? ([a-z ]+?) source )?is prevented this way(?: this turn)?(?:,\s*(.+))?$/;

function normalize(text: unknown): string {
  return String(text || '').replace(/\u2019/g, "'").replace(/\s+/g, ' ').trim();
}

function parseColors(words: string | undefined): string[] | undefined {
  if (!words) return undefined;
  const colors = words.split(/\s+(?:or|and)\s+|,\s*/).map((word) => COLOR_WORDS[word.trim()]).filter(Boolean);
  return colors.length > 0 ? colors : undefined;
}

function isThatAmountStep(step: any): boolean {
  if (!['draw', 'gain_life', 'deal_damage', 'lose_life'].includes(String(step?.kind || ''))) return false;
  const amount = step?.amount;
  if (amount?.kind !== 'reference_amount') return false;
  const raw = normalize(amount.raw);
  return /^that (?:much|many)$/i.test(raw);
}

/** Parses a prevention follow-up step; `append` marks a bare "that many" clause continuing an open one. */
export function parsePreventionFollowUpStep(step: OracleEffectStep): (PreventionFollowUp & { append?: boolean }) | null {
  const anyStep = step as any;
  if (anyStep?.kind === 'conditional') {
    const match = normalize(anyStep.condition?.raw).toLowerCase().match(PREVENTED_THIS_WAY_RE);
    if (!match || match[1] || match[3]) return null;
    const inner = (Array.isArray(anyStep.steps) ? anyStep.steps : []).map((s: any) => normalize(s?.raw)).filter(Boolean);
    if (inner.length === 0) return null;
    return { text: inner.join('. '), colors: parseColors(match[2]) };
  }
  const raw = normalize(anyStep?.raw);
  const match = raw.toLowerCase().match(PREVENTED_THIS_WAY_RE);
  if (match && match[1] && match[1] !== 'if' && match[3]) {
    return { text: raw.slice(raw.length - match[3].length), colors: parseColors(match[2]), open: true };
  }
  if (match && match[1] === 'if' && match[3]) {
    return { text: raw.slice(raw.length - match[3].length), colors: parseColors(match[2]) };
  }
  if (
    anyStep?.kind === 'gain_life'
    && anyStep?.amount?.kind === 'reference_amount'
    && /^the damage prevented this way$/i.test(normalize(anyStep.amount?.raw))
  ) {
    return { text: raw };
  }
  if (isThatAmountStep(anyStep)) return { text: raw, append: true };
  return null;
}

function effectsOf(state: GameState): any[] {
  return Array.isArray((state as any)?.damagePreventionEffects) ? (state as any).damagePreventionEffects : [];
}

/**
 * Arms a follow-up on the newest prevention effect registered by this source; returns null when the
 * step is not a prevention follow-up or no such shield exists (so normal handling continues).
 */
export function attachPreventionFollowUpStep(
  state: GameState,
  step: OracleEffectStep,
  ctx: OracleIRExecutionContext,
): GameState | null {
  const parsed = parsePreventionFollowUpStep(step);
  if (!parsed) return null;
  const sourceId = String(ctx.sourceId || '').trim();
  if (!sourceId) return null;
  const effects = effectsOf(state);
  const lastId = String((state as any)?.[LAST_REGISTERED_PREVENTION_EFFECT_ID_KEY] || '').trim();
  let index = lastId
    ? effects.findIndex((entry) => String(entry?.id || '') === lastId && String(entry?.sourceId || '').trim() === sourceId)
    : -1;
  for (let i = effects.length - 1; index < 0 && i >= 0; i -= 1) {
    if (String(effects[i]?.sourceId || '').trim() === sourceId) { index = i; break; }
  }
  if (index < 0) return null;
  // Trigger-primary resolution carries the chosen target on selectorContext only.
  const boundTargetId = /\bany target\b/i.test(parsed.text)
    ? String(
      ctx.targetPlayerId
      || ctx.targetPermanentId
      || ctx.targetCreatureId
      || ctx.selectorContext?.targetPlayerId
      || ctx.selectorContext?.targetPermanentId
      || '',
    ).trim()
    : '';
  const existing: PreventionFollowUp[] = Array.isArray(effects[index].followUps) ? effects[index].followUps : [];
  let followUps: PreventionFollowUp[];
  if (parsed.append) {
    const last = existing[existing.length - 1];
    if (!last?.open) return null;
    // A chained "and you draw that many cards" clause becomes its own follow-up with the same gate.
    followUps = [...existing, { text: parsed.text, ...(last.colors ? { colors: last.colors } : {}), open: true }];
  } else {
    followUps = [...existing, {
      text: parsed.text,
      ...(parsed.colors ? { colors: parsed.colors } : {}),
      ...(parsed.open ? { open: true } : {}),
      ...(boundTargetId ? { boundTargetId } : {}),
    }];
  }
  const nextEffects = effects.map((entry, i) => (i === index ? { ...entry, followUps } : entry));
  return { ...(state as any), damagePreventionEffects: nextEffects } as GameState;
}

/** Fills "that much"/"that many", the source name and "that source's controller" for a firing. */
export function materializePreventionFollowUpText(text: string, amount: number, sourceName: string): string {
  const count = String(Math.max(0, Math.floor(Number(amount) || 0)));
  const name = String(sourceName || 'This source').trim() || 'This source';
  return normalize(text)
    .replace(/\bthat much\b/gi, count)
    .replace(/\bthat many\b/gi, count)
    .replace(/\bthe damage prevented this way\b/gi, count)
    .replace(/\b(?:that|the) source's controller\b/gi, 'target player')
    .replace(/(^|\.\s+)(?:this (?:permanent|spell|creature)|it)\b/gi, (_m, lead) => `${lead}${name}`);
}

/** Records the armed follow-ups of `effect` for one prevention of `prevented` damage. */
export function recordPreventionFollowUpFiring(
  state: GameState,
  effect: any,
  prevented: number,
  details: { damageSourceId?: string; damageSourceColors?: readonly string[]; damageSourceControllerId?: string },
): GameState {
  const followUps: PreventionFollowUp[] = Array.isArray(effect?.followUps) ? effect.followUps : [];
  if (followUps.length === 0 || !(prevented > 0)) return state;
  const colors = (details.damageSourceColors || []).map((c) => String(c || '').toUpperCase());
  const recorded: PendingPreventionFollowUp[] = [];
  for (const followUp of followUps) {
    if (followUp.colors && followUp.colors.length > 0 && !followUp.colors.some((c) => colors.includes(c))) continue;
    const text = materializePreventionFollowUpText(followUp.text, prevented, String(effect?.sourceName || ''));
    const referencesController = /\b(?:that|the) source's controller\b/i.test(followUp.text);
    recorded.push({
      effectId: String(effect?.id || ''),
      ...(effect?.sourceId ? { sourceId: String(effect.sourceId) } : {}),
      ...(effect?.sourceName ? { sourceName: String(effect.sourceName) } : {}),
      ...(effect?.controllerId ? { controllerId: String(effect.controllerId) } : {}),
      amount: prevented,
      text,
      ...(details.damageSourceId ? { damageSourceId: details.damageSourceId } : {}),
      ...(referencesController && details.damageSourceControllerId ? { targetPlayerId: details.damageSourceControllerId } : {}),
      ...(followUp.boundTargetId ? { targetId: followUp.boundTargetId } : {}),
      triggered: followUp.open === true,
    });
  }
  if (recorded.length === 0) return state;
  const prior = Array.isArray((state as any)[PENDING_PREVENTION_FOLLOW_UPS_KEY]) ? (state as any)[PENDING_PREVENTION_FOLLOW_UPS_KEY] : [];
  return { ...(state as any), [PENDING_PREVENTION_FOLLOW_UPS_KEY]: [...prior, ...recorded] } as GameState;
}
