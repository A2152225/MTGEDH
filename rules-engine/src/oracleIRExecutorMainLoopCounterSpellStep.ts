// Origin parent: oracleIRExecutorMainLoop.ts
// Cluster moved: counter-spell immunity helpers plus applyCounterSpellStep
// (and isPlayerStillInGame, which the lose_game family also uses).
// Public entry symbols: applyCounterSpellStep, isPlayerStillInGame.

import type { GameState, PlayerID } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import type { OracleIRReplayMutation } from './oracleIRReplayMutations';
import { getStateGrantedCounterImmunityForSpell } from './futureSpellEffects';
import { stampCardsPutIntoGraveyardThisTurn } from './oracleIRExecutorPlayerUtils';
import { getAmountOfManaSpent, getColorsFromObject } from './oracleIRExecutorManaUtils';
import { getStackItems } from './stackOperations';

const COUNTER_IMMUNITY_COLOR_SYMBOLS: Record<string, string> = {
  white: 'W',
  blue: 'U',
  black: 'B',
  red: 'R',
  green: 'G',
};

function normalizeCounterImmunityText(value: unknown): string {
  return String(value || '')
    .replace(/\u2019/g, "'")
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[.;:,]+$/g, '')
    .trim();
}

function normalizeCounterImmunityColors(value: unknown): readonly string[] {
  const rawValues = Array.isArray(value)
    ? value
    : value === undefined || value === null
      ? []
      : [value];
  const out: string[] = [];
  const seen = new Set<string>();

  for (const raw of rawValues) {
    const parts = String(raw || '')
      .split(/(?:,|\/|\bor\b|\band\b)+/i)
      .map(part => part.trim())
      .filter(Boolean);

    for (const part of parts) {
      const lower = part.toLowerCase();
      const normalized = ['W', 'U', 'B', 'R', 'G'].includes(part.toUpperCase())
        ? part.toUpperCase()
        : COUNTER_IMMUNITY_COLOR_SYMBOLS[lower];
      if (!normalized || seen.has(normalized)) continue;
      seen.add(normalized);
      out.push(normalized);
    }
  }

  return out;
}

function getCardLikeOracleText(value: any): string {
  return String(
    value?.card?.oracle_text ||
    value?.card?.oracleText ||
    value?.card?.rulesText ||
    value?.oracle_text ||
    value?.oracleText ||
    value?.rulesText ||
    value?.abilityText ||
    ''
  ).replace(/\u2019/g, "'");
}

function getCardLikeTypeLineLower(value: any): string {
  return String(
    value?.card?.type_line ||
    value?.card?.cardType ||
    value?.type_line ||
    value?.cardType ||
    ''
  )
    .toLowerCase()
    .trim();
}

function matchesCounterImmunityWord(value: string, word: string): boolean {
  const escapedWord = String(word || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`\\b${escapedWord}\\b`, 'i').test(value);
}

function spellMatchesCounterImmunityQualifier(stackItem: any, qualifierRaw: string): boolean {
  const qualifier = normalizeCounterImmunityText(qualifierRaw);
  if (!qualifier) return false;

  const spellCard = stackItem?.card || stackItem;
  const colorSymbol = COUNTER_IMMUNITY_COLOR_SYMBOLS[qualifier];
  if (colorSymbol) {
    return getColorsFromObject(spellCard)
      .map(color => String(color || '').trim().toUpperCase())
      .includes(colorSymbol);
  }

  const typeLineLower = getCardLikeTypeLineLower(spellCard);
  if (!typeLineLower) return false;
  return matchesCounterImmunityWord(typeLineLower, qualifier);
}

function getStackItemCounterImmunityMetadata(stackItem: any): {
  readonly unconditional: boolean;
  readonly counterSourceColors: readonly string[];
} {
  const rawCounterImmunity = stackItem?.counterImmunity ?? stackItem?.card?.counterImmunity;
  const counterSourceColors = (() => {
    const direct = normalizeCounterImmunityColors(
      stackItem?.cantBeCounteredBySourceColors ?? stackItem?.card?.cantBeCounteredBySourceColors
    );
    if (direct.length > 0) return direct;

    if (Array.isArray(rawCounterImmunity)) {
      return normalizeCounterImmunityColors(rawCounterImmunity);
    }

    if (rawCounterImmunity && typeof rawCounterImmunity === 'object') {
      return normalizeCounterImmunityColors(
        (rawCounterImmunity as any)?.counterSourceColors ??
          (rawCounterImmunity as any)?.sourceColors ??
          (rawCounterImmunity as any)?.onlyAgainstSourceColors ??
          (rawCounterImmunity as any)?.cantBeCounteredBySourceColors
      );
    }

    return [];
  })();

  return {
    unconditional:
      Boolean(stackItem?.cantBeCountered || stackItem?.card?.cantBeCountered) ||
      rawCounterImmunity === true ||
      Boolean((rawCounterImmunity as any)?.unconditional) ||
      Boolean((rawCounterImmunity as any)?.cantBeCountered),
    counterSourceColors,
  };
}

function getCounterSourceColors(ctx?: OracleIRExecutionContext): readonly string[] {
  return normalizeCounterImmunityColors(ctx?.sourceColors);
}

function battlefieldGrantsCounterImmunity(state: GameState, stackItem: any): boolean {
  const spellController = String(
    stackItem?.controller || stackItem?.controllerId || stackItem?.owner || stackItem?.ownerId || ''
  ).trim();
  if (!spellController) return false;

  const battlefield = Array.isArray((state as any).battlefield) ? ((state as any).battlefield as any[]) : [];
  return battlefield.some((source: any) => {
    const sourceController = String(source?.controller || source?.controllerId || source?.ownerId || source?.owner || '').trim();
    const oracleText = getCardLikeOracleText(source);
    if (!oracleText) return false;

    const lines = oracleText
      .split(/\r?\n+/)
      .map(line => normalizeCounterImmunityText(line))
      .filter(Boolean);

    return lines.some((line) => {
      if (/^spells can(?:not|'t) be countered$/i.test(line)) return true;

      if (/^spells you control can(?:not|'t) be countered$/i.test(line)) {
        return spellController === sourceController;
      }

      const controllerQualifiedMatch = line.match(/^(.+?) spells you control can(?:not|'t) be countered$/i);
      if (controllerQualifiedMatch) {
        return spellController === sourceController && spellMatchesCounterImmunityQualifier(stackItem, String(controllerQualifiedMatch[1] || ''));
      }

      const globalQualifiedMatch = line.match(/^(.+?) spells can(?:not|'t) be countered$/i);
      if (globalQualifiedMatch) {
        return spellMatchesCounterImmunityQualifier(stackItem, String(globalQualifiedMatch[1] || ''));
      }

      return false;
    });
  });
}

function spellCanBeCountered(state: GameState, stackItem: any, ctx?: OracleIRExecutionContext): boolean {
  const stackCounterImmunity = getStackItemCounterImmunityMetadata(stackItem);
  const stateCounterImmunity = getStateGrantedCounterImmunityForSpell(state, stackItem);
  const counterImmunity = {
    unconditional: Boolean(stackCounterImmunity.unconditional) || Boolean(stateCounterImmunity?.unconditional),
    counterSourceColors: Array.from(
      new Set([
        ...(stackCounterImmunity.counterSourceColors || []),
        ...(stateCounterImmunity?.counterSourceColors || []),
      ])
    ),
  };
  if (counterImmunity.unconditional) {
    return false;
  }

  if (counterImmunity.counterSourceColors.length > 0) {
    const counterSourceColors = getCounterSourceColors(ctx);
    if (counterSourceColors.some(color => counterImmunity.counterSourceColors.includes(color))) {
      return false;
    }
  }

  const oracleText = normalizeCounterImmunityText(getCardLikeOracleText(stackItem));
  if (oracleText.includes("this spell can't be countered") || oracleText.includes('this spell cannot be countered')) {
    return false;
  }

  return !battlefieldGrantsCounterImmunity(state, stackItem);
}

export function isPlayerStillInGame(player: any): boolean {
  return Boolean(player?.id) && !player?.hasLost && !player?.eliminated && !player?.conceded && !player?.spectator && !player?.isSpectator;
}

type CounterStackTargetKind = 'spell' | 'ability' | 'spell_or_ability';

function isStackAbilityStackType(type: string): boolean {
  const normalized = String(type || '').trim();
  return normalized === 'ability' || normalized === 'activated_ability' || normalized === 'triggered_ability';
}

function counterStackObjectReplayMutation(
  item: any,
  destination: 'graveyard' | 'exile' | 'cease',
  card?: unknown,
): OracleIRReplayMutation | null {
  const stackItemId = String(item?.id || '').trim();
  if (!stackItemId) return null;
  const ownerId = String(
    item?.owner || item?.ownerId || item?.controller || item?.controllerId || '',
  ).trim();
  const wasSpell = !isStackAbilityStackType(String(item?.type || ''));
  return {
    kind: 'counterStackObject',
    stackItemId,
    ownerId: (ownerId || '') as PlayerID,
    destination: wasSpell ? destination : 'cease',
    wasSpell,
    ...(card && typeof card === 'object' ? { card } : {}),
  };
}

function isStackManaAbilityItem(stackItem: any): boolean {
  return Boolean((stackItem as any)?.isManaAbility);
}

function counterSpellStepTargetText(step: Extract<OracleEffectStep, { kind: 'counter_spell' }>): string {
  const target = (step as any).target;
  if (target && typeof target === 'object' && typeof (target as any).text === 'string') {
    return String((target as any).text || '');
  }
  return String(step.raw || '');
}

function counterSpellStepCombinedText(step: Extract<OracleEffectStep, { kind: 'counter_spell' }>): string {
  return `${counterSpellStepTargetText(step)} ${String(step.raw || '')}`.toLowerCase();
}

function isSelfReferentialCounterSpellStep(step: Extract<OracleEffectStep, { kind: 'counter_spell' }>): boolean {
  const combined = counterSpellStepCombinedText(step);
  if (!/\b(?:this permanent|this spell|~)\b/.test(combined)) return false;
  return !/\btarget spell\b/.test(combined);
}

function resolveSelfReferentialCounterStackItem(
  stackItems: readonly any[],
  state: GameState,
  ctx: OracleIRExecutionContext,
  targetKind: CounterStackTargetKind,
): any | undefined {
  const sourceId = String(ctx.sourceId || '').trim();
  if (sourceId) {
    const direct = stackItems.find((item) => String((item as any)?.id || '').trim() === sourceId);
    if (direct && stackItemMatchesCounterTargetKind(state, direct, ctx, targetKind)) return direct;
  }
  const sourceName = String(ctx.sourceName || '').trim().toLowerCase();
  if (!sourceName) return undefined;
  return stackItems.find((item) => {
    const itemName = String((item as any)?.card?.name || (item as any)?.name || '').trim().toLowerCase();
    return itemName === sourceName && stackItemMatchesCounterTargetKind(state, item, ctx, targetKind);
  });
}

function inferCounterStackTargetKind(step: Extract<OracleEffectStep, { kind: 'counter_spell' }>): CounterStackTargetKind {
  const combined = counterSpellStepCombinedText(step);
  const mentionsSpell = /\b(?:target spell|that spell|spells?\b)/.test(combined);
  const mentionsAbility = /\b(?:target ability|that ability|(?:activated|triggered)\s+abilit(?:y|ies)|abilities?\b)/.test(combined);

  if (mentionsSpell && mentionsAbility) {
    return 'spell_or_ability';
  }
  if (mentionsAbility && !mentionsSpell) {
    return 'ability';
  }
  return 'spell';
}

const COUNTER_SPELL_COLOR_MANA: Record<string, string> = {
  white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G',
};

function stackSpellManaColors(stackItem: any): string[] {
  const card = (stackItem as any)?.card || stackItem;
  const listed = Array.isArray(card?.colors) ? card.colors.map((color: any) => String(color || '').toUpperCase()) : [];
  if (listed.length > 0) return listed;
  const mana = String(card?.mana_cost || card?.manaCost || '');
  return ['W', 'U', 'B', 'R', 'G'].filter((symbol) => new RegExp(`\\{[^}]*${symbol}`).test(mana));
}

function counterAdjectiveExcludes(typeLine: string, colors: readonly string[], word: string): boolean {
  if (word === 'colorless') return colors.length > 0;
  if (word === 'multicolored') return colors.length < 2;
  if (word === 'noncreature') return typeLine.includes('creature');
  if (word === 'creature') return !typeLine.includes('creature');
  if (word === 'artifact') return !typeLine.includes('artifact');
  if (word === 'enchantment') return !typeLine.includes('enchantment');
  if (word === 'instant') return !typeLine.includes('instant');
  if (word === 'sorcery') return !typeLine.includes('sorcery');
  if (word === 'planeswalker') return !typeLine.includes('planeswalker');
  const color = COUNTER_SPELL_COLOR_MANA[word];
  if (color) return !colors.includes(color);
  const negated = word.startsWith('non-')
    ? word.slice(4)
    : word.startsWith('non')
      ? word.slice(3)
      : '';
  if (negated) {
    const negatedColor = COUNTER_SPELL_COLOR_MANA[negated];
    if (negatedColor) return colors.includes(negatedColor);
    return typeLine.includes(negated);
  }
  return !typeLine.includes(word);
}

function stackSpellMatchesAdjectiveWords(stackItem: any, words: readonly string[]): boolean {
  const card = (stackItem as any)?.card || stackItem;
  const typeLine = String(card?.type_line || card?.typeLine || '').toLowerCase();
  const colors = stackSpellManaColors(stackItem);
  return words.every((word) => !counterAdjectiveExcludes(typeLine, colors, word));
}

function stackSpellMatchesCounterAdjectives(
  stackItem: any,
  step: Extract<OracleEffectStep, { kind: 'counter_spell' }>,
): boolean {
  // Adjectives sit between "target" and "spell" ("green", "red or green").
  // The word "spell" itself is not an adjective, and a later sentence must not
  // be pulled in by concatenating the raw clause.
  const match = counterSpellStepTargetText(step).toLowerCase().match(
    /\btarget\s+((?:non-)?[a-z]+(?:\s+or\s+(?:non-)?[a-z]+)*)\s+spells?\b/,
  );
  if (!match) return true;
  const alternatives = match[1].split(/\s+or\s+/).map((part) =>
    part.split(/\s+/).filter((word) => word && word !== 'target'),
  ).filter((words) => words.length > 0);
  if (alternatives.length === 0) return true;
  return alternatives.some((words) => stackSpellMatchesAdjectiveWords(stackItem, words));
}

function stackItemMatchesCounterTargetKind(
  state: GameState,
  stackItem: any,
  ctx: OracleIRExecutionContext,
  targetKind: CounterStackTargetKind,
  step?: Extract<OracleEffectStep, { kind: 'counter_spell' }>,
): boolean {
  const type = String((stackItem as any)?.type || '').trim();
  if (isStackAbilityStackType(type)) {
    if (targetKind === 'spell') return false;
    return !isStackManaAbilityItem(stackItem);
  }
  if (type !== 'spell') return false;
  if (targetKind === 'ability') return false;
  if (step && !stackSpellMatchesCounterAdjectives(stackItem, step)) return false;
  if (step && !stackSpellMatchesManaValueLimit(stackItem, step)) return false;
  // "Exile all other spells" does not counter them, so "can't be countered" does not apply.
  if (step && /^(?:then )?exile\b/i.test(String(step.raw || '').trim())) return true;
  return spellCanBeCountered(state, stackItem, ctx);
}

function stackSpellManaValue(stackItem: any): number | null {
  const card = (stackItem as any)?.card || stackItem;
  const raw =
    card?.manaValue ??
    card?.mana_value ??
    card?.cmc ??
    stackItem?.manaValue ??
    stackItem?.mana_value ??
    stackItem?.cmc;
  const value = Number(raw);
  return Number.isFinite(value) ? value : null;
}

function stackSpellMatchesManaValueLimit(
  stackItem: any,
  step: Extract<OracleEffectStep, { kind: 'counter_spell' }>,
): boolean {
  const text = `${counterSpellStepTargetText(step)} ${String(step.raw || '')}`.toLowerCase();
  const atMost = text.match(/\bmana value (\d+) or less\b/);
  const atLeast = text.match(/\bmana value (\d+) or greater\b/);
  if (!atMost && !atLeast) return true;
  const manaValue = stackSpellManaValue(stackItem);
  if (manaValue == null) return false;
  if (atMost && manaValue > Number(atMost[1])) return false;
  if (atLeast && manaValue < Number(atLeast[1])) return false;
  return true;
}

function readCounterSpellStackItems(state: GameState): any[] {
  return [...getStackItems((state as any)?.stack)];
}

function withUpdatedCounterSpellStack(state: GameState, stackItems: readonly any[]): GameState {
  const stack = (state as any)?.stack;
  if (stack && !Array.isArray(stack) && Array.isArray(stack.objects)) {
    return { ...state, stack: { ...stack, objects: [...stackItems] } } as GameState;
  }
  return { ...state, stack: [...stackItems] } as GameState;
}

function filterCounterStackCandidates(
  state: GameState,
  stackItems: readonly any[],
  ctx: OracleIRExecutionContext,
  targetKind: CounterStackTargetKind,
  step: Extract<OracleEffectStep, { kind: 'counter_spell' }>,
): any[] {
  const sourceId = String(ctx.sourceId || '').trim();
  return stackItems.filter((item) => {
    const itemId = String((item as any)?.id || '').trim();
    if (!itemId) return false;
    if (sourceId && (itemId === sourceId || String((item as any)?.card?.id || '').trim() === sourceId)) {
      return false;
    }
    return stackItemMatchesCounterTargetKind(state, item, ctx, targetKind, step);
  });
}

export function applyCounterSpellStep(
  state: GameState,
  step: Extract<OracleEffectStep, { kind: 'counter_spell' }>,
  ctx: OracleIRExecutionContext & { readonly skipBulkStackWipe?: boolean },
):
  | {
      readonly applied: true;
      readonly state: GameState;
      readonly log: readonly string[];
      readonly lastMovedCards: readonly any[];
      readonly replayMutations?: readonly OracleIRReplayMutation[];
    }
  | {
      readonly applied: false;
      readonly message: string;
      readonly reason: 'player_choice_required' | 'failed_to_apply';
      readonly options?: {
        readonly classification?: 'player_choice' | 'invalid_input';
        readonly metadata?: Record<string, string | number | boolean | readonly string[]>;
        readonly persist?: boolean;
      };
    } {
  const stackItems = readCounterSpellStackItems(state);
  // One iteration of "for each spell and ability ...": only that object, never a substitute.
  const onlyStackId = String((step as any).onlyStackId || '');
  if (onlyStackId) {
    const { onlyStackId: _only, ...single } = step as any;
    single.raw = 'counter target spell, activated ability, or triggered ability';
    single.target = { kind: 'raw', text: 'target spell, activated ability, or triggered ability' };
    const only = filterCounterStackCandidates(state, stackItems, ctx, inferCounterStackTargetKind(single), single).find((item) => String(item?.id) === onlyStackId);
    if (!only) return { applied: true, state, log: ['Nothing countered: ' + step.raw], lastMovedCards: [] };
    return applyCounterSpellStep(state, single, { ...ctx, skipBulkStackWipe: true, targetSpellId: onlyStackId, selectorContext: { ...(ctx.selectorContext || {}), targetSpellId: onlyStackId } });
  }
  const stackIdSet = new Set(stackItems.map(item => String((item as any)?.id || '').trim()).filter(Boolean));
  const chosenStackId = [
    ...(Array.isArray(ctx.selectorContext?.chosenObjectIds) ? ctx.selectorContext.chosenObjectIds : []),
    ...(Array.isArray((ctx as any).chosenObjectIds) ? (ctx as any).chosenObjectIds : []),
  ].map(id => String(id || '').trim()).find(id => id && stackIdSet.has(id)) || '';
  const directTargetId = String(ctx.targetSpellId || ctx.selectorContext?.targetSpellId || chosenStackId || '').trim();
  const targetKind = inferCounterStackTargetKind(step);
  const combined = counterSpellStepCombinedText(step);
  const eachOpponentStack = /\beach\s+spell and ability your opponents control\b/i.test(combined)
    || /\bfor each spell and ability your opponents control\b/i.test(combined)
    || (/\ball spells your opponents control\b/i.test(combined) && /\ball abilities your opponents control\b/i.test(combined));
  const eachSpellYouDontControl = /\beach\s+spell\s+you\s+(?:don't|do\s+not)\s+control\b/i.test(combined);
  const bulkAllOtherSpells = /\ball other spells\b/i.test(combined);
  const bulkAllAbilities = /\bcounter all abilities\b/i.test(combined)
    || (/\ball abilities\b/i.test(combined) && bulkAllOtherSpells);

  // Untargeted wipes must not collapse to a leftover targetSpellId (cast-time
  // stamp, Hive Mind retarget metadata, or a bound triggering spell). Nested
  // per-item applies set skipBulkStackWipe so they take the single-object path.
  if ((eachOpponentStack || eachSpellYouDontControl || bulkAllOtherSpells || bulkAllAbilities) && !ctx.skipBulkStackWipe) {
    const controllerId = String(ctx.controllerId || '').trim();
    let bulkKind: CounterStackTargetKind = targetKind;
    if (bulkAllOtherSpells && bulkAllAbilities) bulkKind = 'spell_or_ability';
    else if (bulkAllAbilities && !bulkAllOtherSpells) bulkKind = 'ability';
    else if (bulkAllOtherSpells) bulkKind = 'spell';
    const bulkItems = filterCounterStackCandidates(state, stackItems, ctx, bulkKind, step)
      .filter((item) => {
        if (!eachOpponentStack && !eachSpellYouDontControl) return true;
        const itemController = String(item?.controller || item?.controllerId || '').trim();
        return Boolean(itemController) && itemController !== controllerId;
      });
    let current = state;
    const logs: string[] = [];
    const moved: any[] = [];
    const replayMutations: OracleIRReplayMutation[] = [];
    for (const item of bulkItems) {
      const itemId = String(item?.id || '').trim();
      if (!itemId) continue;
      const nested = applyCounterSpellStep(current, step, {
        ...ctx,
        skipBulkStackWipe: true,
        targetSpellId: itemId,
        selectorContext: {
          ...(ctx.selectorContext || {}),
          targetSpellId: itemId,
        },
      });
      if (!nested.applied) continue;
      current = nested.state;
      logs.push(...nested.log);
      moved.push(...nested.lastMovedCards);
      if (Array.isArray(nested.replayMutations) && nested.replayMutations.length > 0) {
        replayMutations.push(...nested.replayMutations);
      }
    }
    const emptyLog = eachOpponentStack
      ? `Countered no opponent spells or abilities: ${step.raw}`
      : `Countered no matching stack objects: ${step.raw}`;
    return {
      applied: true,
      state: current,
      log: logs.length > 0 ? logs : [emptyLog],
      lastMovedCards: moved,
      replayMutations,
    };
  }
  const targetLabel = targetKind === 'ability' ? 'ability' : targetKind === 'spell_or_ability' ? 'spell or ability' : 'spell';
  const candidates = filterCounterStackCandidates(state, stackItems, ctx, targetKind, step);

  let targetStackItem = isSelfReferentialCounterSpellStep(step)
    ? resolveSelfReferentialCounterStackItem(stackItems, state, ctx, targetKind)
    : undefined;

  if (!targetStackItem && directTargetId) {
    targetStackItem = candidates.find(item => String((item as any)?.id || '').trim() === directTargetId);
  }

  // A chosen target that is still on the stack but can't be countered is not countered, and no other
  // stack object is substituted for it. Only a target that has left the stack is the logged no-op below.
  if (!targetStackItem && directTargetId) {
    const presentTarget = stackItems.find(item => String((item as any)?.id || '').trim() === directTargetId);
    const presentType = String((presentTarget as any)?.type || '').trim();
    if (presentTarget && presentType === 'spell' && !spellCanBeCountered(state, presentTarget, ctx)) {
      const presentName = String((presentTarget as any)?.card?.name || (presentTarget as any)?.name || directTargetId).trim();
      return {
        applied: false,
        message: `Skipped counter ${targetLabel} (${presentName} can't be countered): ${step.raw}`,
        reason: 'failed_to_apply',
        options: {
          classification: 'invalid_input',
          metadata: { targetSpellId: directTargetId, cantBeCountered: true },
          persist: false,
        },
      };
    }
  }

  if (!targetStackItem && directTargetId) {
    if (candidates.length === 1) {
      targetStackItem = candidates[0];
    } else if (candidates.length > 0) {
      targetStackItem = candidates.find(item => String((item as any)?.id || '').trim() === directTargetId) || candidates[0];
    }
  }

  if (!targetStackItem && directTargetId && candidates.length === 0) {
    const directStackItem = stackItems.find(item => String((item as any)?.id || '').trim() === directTargetId);
    if (directStackItem && stackItemMatchesCounterTargetKind(state, directStackItem, ctx, targetKind, step)) {
      targetStackItem = directStackItem;
    }
  }

  if (!targetStackItem) {
    if (candidates.length === 1) {
      targetStackItem = candidates[0];
    } else if (candidates.length === 0) {
      const thatSpell =
        /^(?:counter\s+)?(?:that spell|it)$/i.test(
          String((step as any)?.target?.text || '').trim(),
        ) || /^(?:instead\s+)?counter that spell(?:\s+instead)?$/i.test(String(step.raw || '').trim());
      if (thatSpell || directTargetId) {
        return {
          applied: true,
          state,
          log: [`No legal ${targetLabel} left on the stack to counter`],
          lastMovedCards: [],
        };
      }
      return {
        applied: false,
        message: `Skipped counter ${targetLabel} (no legal ${targetLabel} target on stack): ${step.raw}`,
        reason: 'failed_to_apply',
        options: {
          classification: 'invalid_input',
          metadata: { stackSpellCount: 0, stackTargetCount: 0 },
          persist: false,
        },
      };
    } else {
      const candidateIds = candidates.map(item => String((item as any)?.id || '').trim()).filter(Boolean);
      return {
        applied: false,
        message: `Skipped counter ${targetLabel} (requires stack target choice): ${step.raw}`,
        reason: 'player_choice_required',
        options: {
          classification: 'player_choice',
          metadata: {
            stackSpellCount: candidates.filter(item => String((item as any)?.type || '').trim() === 'spell').length,
            stackTargetCount: candidates.length,
            candidateSpellIds: candidateIds,
            candidateStackTargetIds: candidateIds,
          },
        },
      };
    }
  }

  const targetStackItemId = String((targetStackItem as any)?.id || '').trim();
  const targetType = String((targetStackItem as any)?.type || '').trim();
  const isAbilityTarget = isStackAbilityStackType(targetType);
  const updatedStack = stackItems.filter(item => String((item as any)?.id || '').trim() !== targetStackItemId);

  if (isAbilityTarget) {
    const abilityDesc = String(
      (targetStackItem as any)?.description ||
        (targetStackItem as any)?.ability?.text ||
        (targetStackItem as any)?.name ||
        targetStackItemId,
    ).trim() || targetStackItemId;

    const abilityMutation = counterStackObjectReplayMutation(targetStackItem, 'cease');
    const abilityController = String(
      (targetStackItem as any)?.controller || (targetStackItem as any)?.controllerId || '',
    ).trim();
    return {
      applied: true,
      state: withUpdatedCounterSpellStack(state, updatedStack),
      log: [`Countered ability ${abilityDesc}`],
      lastMovedCards: [{
        id: targetStackItemId,
        counteredStackItemId: targetStackItemId,
        controller: abilityController,
        controllerId: abilityController,
        owner: String((targetStackItem as any)?.owner || (targetStackItem as any)?.ownerId || abilityController).trim(),
        name: abilityDesc,
      }],
      ...(abilityMutation ? { replayMutations: [abilityMutation] } : {}),
    };
  }

  const ownerId = String(
    (targetStackItem as any)?.owner ||
      (targetStackItem as any)?.ownerId ||
      (targetStackItem as any)?.controller ||
      (targetStackItem as any)?.controllerId ||
      ''
  ).trim();
  if (!targetStackItemId || !ownerId) {
    return {
      applied: false,
      message: `Skipped counter spell (missing stack spell owner metadata): ${step.raw}`,
      reason: 'failed_to_apply',
      options: {
        classification: 'invalid_input',
        metadata: { targetSpellId: targetStackItemId },
      },
    };
  }

  const movedCard = (targetStackItem as any)?.card || targetStackItem;
  const targetName = String((targetStackItem as any)?.card?.name || (targetStackItem as any)?.name || targetStackItemId).trim() || targetStackItemId;
  const stackController = String(
    (targetStackItem as any)?.controller || (targetStackItem as any)?.controllerId || ownerId,
  ).trim();
  const stackTargets = (targetStackItem as any)?.targets;
  const stampedMoved = {
    ...(movedCard as any),
    controller: stackController || ownerId,
    controllerId: stackController || ownerId,
    owner: ownerId,
    ownerId,
    counteredStackItemId: targetStackItemId,
    ...(Array.isArray(stackTargets) ? { targets: stackTargets } : {}),
    ...(() => {
      // Last known information: remember how much mana was spent to cast the countered spell so later
      // references ("the amount of mana spent to cast that spell", Mana Sculpt) can still read it.
      if (Number.isFinite(Number((movedCard as any)?.manaSpentTotal))) return {};
      const spent = [
        (targetStackItem as any)?.manaSpentTotal,
        (targetStackItem as any)?.card?.manaSpentTotal,
        (targetStackItem as any)?.totalManaSpent,
      ].map((value) => Number(value)).find((value) => Number.isFinite(value));
      if (spent !== undefined) return { manaSpentTotal: Math.max(0, spent) };
      const derived = getAmountOfManaSpent(targetStackItem);
      return derived !== null && Number.isFinite(derived) ? { manaSpentTotal: Math.max(0, derived) } : {};
    })(),
  };

  // Copied spells can cease instead of changing zones (ceaseOnCounter).
  if ((movedCard as any)?.ceaseOnCounter === true || (targetStackItem as any)?.ceaseOnCounter === true) {
    const ceaseMutation = counterStackObjectReplayMutation(targetStackItem, 'cease', movedCard);
    return {
      applied: true,
      state: withUpdatedCounterSpellStack(state, updatedStack),
      log: [`Countered copied spell ${targetName} (ceased to exist)`],
      lastMovedCards: [stampedMoved],
      ...(ceaseMutation ? { replayMutations: [ceaseMutation] } : {}),
    };
  }

  // Mirror stack→GY replacements (flashback / jump-start / escape / disturb / harmonize,
  // castFromGraveyard, exileAfterResolution). Full overlay replacement stays server-side;
  // this covers the builtin exile-after-resolution family so IR primary matches counterStackItem.
  const castWithAbility = String(
    (targetStackItem as any)?.card?.castWithAbility
      || (targetStackItem as any)?.castWithAbility
      || (movedCard as any)?.castWithAbility
      || '',
  ).trim().toLowerCase();
  const STACK_GY_EXILE_ABILITIES = new Set(['flashback', 'jump-start', 'escape', 'disturb', 'harmonize']);
  const exileAfterResolution = Boolean(
    (targetStackItem as any)?.exileAfterResolution
      || (targetStackItem as any)?.card?.exileAfterResolution
      || (movedCard as any)?.exileAfterResolution,
  );
  const castFromGraveyard = Boolean(
    (targetStackItem as any)?.castFromGraveyard
      || (targetStackItem as any)?.card?.castFromGraveyard
      || (movedCard as any)?.castFromGraveyard,
  );
  const forceExileSpells = /\bexile\b/i.test(String(step.raw || '')) && /\bspells?\b/i.test(combined);
  const shouldExile = forceExileSpells
    || exileAfterResolution
    || castFromGraveyard
    || STACK_GY_EXILE_ABILITIES.has(castWithAbility);

  const updatedPlayers = (state.players || []).map((player: any) => {
    if (String(player?.id || '').trim() !== ownerId) return player;
    if (shouldExile) {
      const exile = Array.isArray(player?.exile) ? [...player.exile] : [];
      const stamped = { ...stampedMoved, zone: 'exile' };
      return {
        ...player,
        exile: [...exile, stamped],
      };
    }
    const graveyard = Array.isArray(player?.graveyard) ? [...player.graveyard] : [];
    const commanderSpell = (movedCard as any)?.isCommander === true
      || (movedCard as any)?.commander === true
      || (targetStackItem as any)?.isCommander === true
      || (targetStackItem as any)?.commander === true;
    const graveyardCard = commanderSpell
      ? { ...stampedMoved, isCommander: true }
      : stampedMoved;
    return {
      ...player,
      graveyard: [...graveyard, ...stampCardsPutIntoGraveyardThisTurn(state, [graveyardCard])],
    };
  });

  const zoneCard = shouldExile
    ? { ...stampedMoved, zone: 'exile' }
    : stampedMoved;
  const spellMutation = counterStackObjectReplayMutation(
    targetStackItem,
    shouldExile ? 'exile' : 'graveyard',
    zoneCard,
  );
  return {
    applied: true,
    state: {
      ...withUpdatedCounterSpellStack(state, updatedStack),
      players: updatedPlayers as any,
    },
    log: [
      shouldExile
        ? `Countered spell ${targetName} (exiled)`
        : `Countered spell ${targetName}`,
    ],
    lastMovedCards: [stampedMoved],
    ...(spellMutation ? { replayMutations: [spellMutation] } : {}),
  };
}

