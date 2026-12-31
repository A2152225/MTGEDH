/**
 * Origin parent: oracleIRExecutorBattlefieldGrantStaticAbilityStep.ts /
 * oracleIRExecutorBattlefieldGrantTemporaryAbilityStep.ts
 * Cluster: grant keywords onto a spell still on the stack ("that spell" /
 * "this spell"). Binds via targetSpellId, not the trigger source (Judith is the
 * watcher; Reckless Blaze is the spell).
 * Public: tryApplyGrantKeywordsToStackSpell, tryApplyStackSpellProperty
 */

import type { GameState } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import type { BattlefieldStepHandlerResult } from './oracleIRExecutorBattlefieldStepTypes';

const STACK_SPELL_TARGET = /^(?:that spell|this spell)$/i;

type GrantKeywordStep = Extract<
  OracleEffectStep,
  { kind: 'grant_static_ability' | 'grant_temporary_ability' }
>;

function isStackSpellEntry(entry: any): boolean {
  const type = String(entry?.type || '').trim().toLowerCase();
  if (type === 'triggered_ability' || type === 'activated_ability' || type === 'ability') {
    return false;
  }
  if (type === 'spell') return true;
  return Boolean(entry?.card);
}

function stackEntryMatchesId(entry: any, wantedId: string): boolean {
  if (!wantedId) return false;
  const id = String(entry?.id || '').trim();
  const cardId = String(entry?.card?.id || '').trim();
  return id === wantedId || cardId === wantedId;
}

function collectGrantedKeywords(step: GrantKeywordStep): string[] {
  const fromAbilities = Array.isArray(step.abilities) ? step.abilities : [];
  const fromEffectText = Array.isArray(step.effectText) ? step.effectText : [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of [...fromAbilities, ...fromEffectText]) {
    for (const part of String(value || '').split(/\s+and\s+/i)) {
      const keyword = part.trim().toLowerCase().replace(/[.]+$/g, '');
      if (!keyword || seen.has(keyword)) continue;
      seen.add(keyword);
      out.push(keyword);
    }
  }
  return out;
}

function findStackSpell(
  state: GameState,
  ctx: OracleIRExecutionContext,
): { readonly index: number; readonly entry: any } | null {
  const stack = Array.isArray((state as any).stack) ? ((state as any).stack as any[]) : [];
  if (stack.length === 0) return null;

  const targetSpellId = String(ctx.targetSpellId || ctx.selectorContext?.targetSpellId || '').trim();
  if (targetSpellId) {
    const byTarget = stack.findIndex(
      (entry) => isStackSpellEntry(entry) && stackEntryMatchesId(entry, targetSpellId),
    );
    if (byTarget >= 0) return { index: byTarget, entry: stack[byTarget] };
  }

  if (String(ctx.sourceObjectType || '').trim() === 'spell') {
    const sourceId = String(ctx.sourceId || '').trim();
    if (sourceId) {
      const bySource = stack.findIndex(
        (entry) => isStackSpellEntry(entry) && stackEntryMatchesId(entry, sourceId),
      );
      if (bySource >= 0) return { index: bySource, entry: stack[bySource] };
    }
  }

  return null;
}

function grantTargetText(step: GrantKeywordStep): string {
  return String((step.target as any)?.text || step.raw || '')
    .replace(/\u2019/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function isStackSpellGrantTarget(step: GrantKeywordStep): boolean {
  const targetText = grantTargetText(step);
  if (STACK_SPELL_TARGET.test(targetText)) return true;
  return /^(?:that spell|this spell)\s+gains?\b/i.test(targetText);
}

export function tryApplyGrantKeywordsToStackSpell(
  state: GameState,
  step: GrantKeywordStep,
  ctx: OracleIRExecutionContext,
): BattlefieldStepHandlerResult | null {
  if (!isStackSpellGrantTarget(step)) return null;

  const keywords = collectGrantedKeywords(step);
  if (keywords.length === 0) return null;
  if (keywords.some((keyword) => /\bcosts?\b|\bless to cast|\bmore to cast/.test(keyword))) {
    return null;
  }

  const found = findStackSpell(state, ctx);
  if (!found) {
    // "Hellbent - If you have no cards in hand, this spell can't be countered" (Demonfire): a resolving spell's
    // own "can't be countered" only matters while it is on the stack, and it has already resolved, so the
    // clause is satisfied rather than a missing target.
    const selfTarget = /^(?:this spell)\b/i.test(grantTargetText(step));
    const onlyUncounterable = keywords.length > 0 && keywords.every((keyword) => /^can(?:'|no)t be countered$/.test(keyword));
    if (selfTarget && onlyUncounterable) {
      return {
        applied: true,
        state,
        log: [`${String(ctx.sourceName || 'This spell')} can't be countered (already resolving): ${step.raw}`],
      };
    }
    return {
      applied: false,
      message: `Skipped stack-spell keyword grant (no deterministic target): ${step.raw}`,
      reason: 'no_deterministic_target',
    };
  }

  const stack = [...((state as any).stack as any[])];
  const existingGranted = Array.isArray(found.entry?.grantedAbilities)
    ? [...found.entry.grantedAbilities]
    : [];
  for (const keyword of keywords) {
    if (!existingGranted.some((entry) => String(entry || '').trim().toLowerCase() === keyword)) {
      existingGranted.push(keyword);
    }
  }

  stack[found.index] = {
    ...found.entry,
    grantedAbilities: existingGranted,
  };

  const spellName = String(found.entry?.card?.name || found.entry?.name || 'that spell').trim();
  return {
    applied: true,
    state: {
      ...(state as any),
      stack,
    } as GameState,
    log: [`${spellName} gains ${keywords.join(' and ')}`],
  };
}

/** "Target spell can't be countered" / "target spell becomes colorless": the spell is already chosen. */
export function tryApplyStackSpellProperty(
  state: GameState,
  step: GrantKeywordStep,
  ctx: OracleIRExecutionContext,
): BattlefieldStepHandlerResult | null {
  const effect = Array.isArray(step.effectText) ? step.effectText.join(' ') : '';
  const raw = `${grantTargetText(step)} ${effect} ${String(step.raw || '')}`.replace(/\s+/g, ' ').trim().toLowerCase();
  if (!/\btarget\b/.test(raw) || !/\bspell\b/.test(raw)) return null;
  const uncounterable = /can'?t be countered/.test(raw);
  const colorless = /becomes colorless/.test(raw);
  // "Target spell or permanent becomes red" (Chaoslace cycle): a named color on a targeted spell.
  const namedColor = raw.match(/becomes (white|blue|black|red|green)\b/);
  const namedLetter = namedColor ? ({ white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' } as Record<string, string>)[namedColor[1]!] : '';
  const chosenColor = /becomes the chosen colou?r/.test(raw) || Boolean(namedLetter);
  if (!uncounterable && !colorless && !chosenColor) return null;
  const chosenLetters = namedLetter ? [namedLetter] : chosenColor ? chosenColorLetters(ctx) : [];
  if (chosenColor && chosenLetters.length === 0) return null;

  const found = findStackSpell(state, ctx);
  // "spell or permanent" bound to a permanent falls through to the battlefield grant.
  if (!found && namedLetter) return null;
  if (!found) {
    return {
      applied: false,
      message: `Skipped stack-spell change (no deterministic target): ${step.raw}`,
      reason: 'no_deterministic_target',
    };
  }

  const stack = [...((state as any).stack as any[])];
  const spellName = String(found.entry?.card?.name || found.entry?.name || 'that spell').trim();
  const card = found.entry?.card ? { ...found.entry.card } : undefined;
  if (colorless && card) {
    card.colors = [];
    card.color_identity = [];
  }
  if (chosenColor && card) {
    card.colors = chosenLetters;
    card.color_identity = chosenLetters;
  }
  stack[found.index] = {
    ...found.entry,
    ...(uncounterable ? { canBeCountered: false, cantBeCountered: true } : {}),
    ...(colorless ? { colors: [] } : {}),
    ...(chosenColor ? { colors: chosenLetters } : {}),
    ...(card ? { card } : {}),
  };
  const log = uncounterable
    ? `${spellName} can't be countered`
    : colorless
      ? `${spellName} becomes colorless`
      : `${spellName} becomes ${chosenLetters.join('')}`;
  return {
    applied: true,
    state: { ...(state as any), stack } as GameState,
    log: [log],
  };
}

function chosenColorLetters(ctx: OracleIRExecutionContext): string[] {
  const raw = String(ctx.selectorContext?.chosenMana || ctx.chosenColor || '').trim();
  const symbols = raw.toUpperCase().match(/[WUBRG]/g);
  if (symbols && symbols.length > 0) return [...new Set(symbols)];
  const byName: Record<string, string> = { WHITE: 'W', BLUE: 'U', BLACK: 'B', RED: 'R', GREEN: 'G' };
  const named = byName[raw.toUpperCase()];
  return named ? [named] : [];
}
