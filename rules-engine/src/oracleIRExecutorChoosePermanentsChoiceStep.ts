import type { GameState } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';

export type ChoosePermanentsStepResult =
  | { kind: 'not_matched' }
  | { kind: 'applied'; ctx: OracleIRExecutionContext; log: string }
  | {
      kind: 'player_choice_required';
      message: string;
      availableIds: string[];
      minCount: number;
      maxCount: number;
    };

const WORD_TO_NUM: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5,
  six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
};

/**
 * Handles generic "Choose up to X <type> you control[, where X is the number of times this spell was kicked]"
 * player_choice steps (e.g. Temporal Firestorm).
 */
export function tryApplyChooseUpToPermanentsStep(
  state: GameState,
  step: Extract<OracleEffectStep, { kind: 'player_choice' }>,
  ctx: OracleIRExecutionContext,
): ChoosePermanentsStepResult {
  if (step.choice !== 'generic') return { kind: 'not_matched' };
  const rawChoice = String(step.raw || '').replace(/\u2019/g, "'").trim();
  const upToMatch = rawChoice.match(
    /^choose up to (x|\d+|one|two|three|four|five|six|seven|eight|nine|ten) (creatures? and\/or planeswalkers?|creatures?|planeswalkers?|artifacts?|enchantments?|lands?|permanents?) you control(?:,\s*where x is the number of times (?:this spell|it) was kicked)?$/i
  );
  if (!upToMatch) return { kind: 'not_matched' };

  const countTok = String(upToMatch[1] || '').toLowerCase();
  const typePhrase = String(upToMatch[2] || '').toLowerCase();
  let maxCount = 0;
  if (countTok === 'x') {
    if (/where x is the number of times (?:this spell|it) was kicked/i.test(rawChoice)) {
      const tk = Number((ctx as any).timesKicked ?? (ctx as any).kickerPaidCount ?? ((ctx as any).wasKicked ? 1 : 0));
      maxCount = Number.isFinite(tk) && tk > 0 ? Math.floor(tk) : 0;
    } else {
      const xv = Number((ctx as any).xValue ?? 0);
      maxCount = Number.isFinite(xv) && xv > 0 ? Math.floor(xv) : 0;
    }
  } else {
    maxCount = WORD_TO_NUM[countTok] ?? (Number.parseInt(countTok, 10) || 0);
  }

  const controllerId = String(ctx.controllerId || '').trim();
  const matchesType = (perm: any): boolean => {
    const tl = String(perm?.card?.type_line || perm?.type_line || '').toLowerCase();
    if (typePhrase.includes('creature') && typePhrase.includes('planeswalker')) {
      return /\b(creature|planeswalker)\b/.test(tl);
    }
    if (typePhrase.startsWith('creature')) return /\bcreature\b/.test(tl);
    if (typePhrase.startsWith('planeswalker')) return /\bplaneswalker\b/.test(tl);
    if (typePhrase.startsWith('artifact')) return /\bartifact\b/.test(tl);
    if (typePhrase.startsWith('enchantment')) return /\benchantment\b/.test(tl);
    if (typePhrase.startsWith('land')) return /\bland\b/.test(tl);
    return true;
  };

  const candidateIds = ((state.battlefield || []) as any[])
    .filter((perm: any) => !perm?.phasedOut && String(perm?.controller || '').trim() === controllerId && matchesType(perm))
    .map((perm: any) => String(perm?.id || '').trim())
    .filter(Boolean);

  const rawChosen = Array.isArray(ctx.selectorContext?.chosenObjectIds)
    ? ctx.selectorContext!.chosenObjectIds
    : undefined;
  const explicitChosen =
    (ctx.selectorContext as any)?.choosePermanentsAnswered === true
      ? (rawChosen ?? [])
      : (rawChosen && rawChosen.length > 0 ? rawChosen : undefined);

  if (maxCount <= 0 || candidateIds.length === 0) {
    return {
      kind: 'applied',
      ctx: { ...ctx, selectorContext: { ...(ctx.selectorContext || {}), chosenObjectIds: [] } },
      log: 'Chose 0 permanent(s)',
    };
  }

  if (explicitChosen !== undefined) {
    const candidateSet = new Set(candidateIds);
    const picked = explicitChosen
      .map((id) => String(id || '').trim())
      .filter((id) => candidateSet.has(id))
      .slice(0, maxCount);
    return {
      kind: 'applied',
      ctx: { ...ctx, selectorContext: { ...(ctx.selectorContext || {}), chosenObjectIds: picked } },
      log: `Chose ${picked.length} permanent(s)`,
    };
  }

  return {
    kind: 'player_choice_required',
    message: `Skipped player choice (choose_permanents): ${step.raw}`,
    availableIds: candidateIds,
    minCount: 0,
    maxCount: Math.min(maxCount, candidateIds.length),
  };
}
