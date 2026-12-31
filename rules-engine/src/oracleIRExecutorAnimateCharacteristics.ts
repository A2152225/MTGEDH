/**
 * Characteristic helpers for applyAnimatePermanentStep (oracleIRExecutorBattlefieldBendAndAnimateSteps.ts).
 * - Type line: CR 205.1a "becomes a [type] creature" replaces card types and their subtypes; CR 205.1b
 *   "that's still a land" / "It's still a land." / "in addition to its other types" keeps every prior
 *   supertype, card type and subtype (Mishra's Factory, Celestial Colonnade, Animate Land, Genju).
 * - Targets: "it" / "this <permanent>" means the source (or the chosen target for a spell), "enchanted <type>"
 *   means the host of the source Aura.
 * - Ability changes: quoted granted abilities, "loses <keyword>" and "loses all abilities" (CR 613.1f, layer 6).
 * Public: computeAnimatedTypeLine, animationRetainsPriorTypes, resolveAnimateSelfOrHostTargets,
 *   collectAnimateAbilityChanges, splitAnimateAddTypes.
 */
import type { BattlefieldPermanent } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';

type AnimateStep = Extract<OracleEffectStep, { kind: 'animate_permanent' }>;

const CARD_TYPE_ORDER = ['tribal', 'kindred', 'enchantment', 'artifact', 'land', 'creature', 'battle', 'planeswalker'];
const SUPERTYPES = ['basic', 'legendary', 'snow', 'world', 'ongoing'];
const COLOR_LETTERS: Readonly<Record<string, string>> = { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' };
const NON_TYPE_WORDS = new Set(['and', 'or', 'a', 'an', 'with', 'all', 'types', 'colorless', 'that', 'is', 'still']);

/**
 * Some producers leave descriptor words in addTypes ("blue", "and", "black" for Creeping Tar Pit); colors are
 * returned separately so they are applied as colors, and glue words never reach the type line.
 */
export function splitAnimateAddTypes(addTypes: readonly unknown[] | undefined): { types: string[]; colors: string[] } {
  const types: string[] = [];
  const colors: string[] = [];
  for (const value of Array.isArray(addTypes) ? addTypes : []) {
    const word = String(value || '').trim();
    const lower = word.toLowerCase();
    if (!word) continue;
    if (COLOR_LETTERS[lower]) {
      if (!colors.includes(COLOR_LETTERS[lower])) colors.push(COLOR_LETTERS[lower]);
      continue;
    }
    if (NON_TYPE_WORDS.has(lower)) continue;
    types.push(word);
  }
  return { types, colors };
}

function capitalizeTypeWord(word: string): string {
  return String(word || '').split('-').map((part) => (part ? part.charAt(0).toUpperCase() + part.slice(1) : part)).join('-');
}

function uniqueCaseInsensitive(values: readonly string[]): string[] {
  return values.filter((value, index) => values.findIndex((other) => other.toLowerCase() === value.toLowerCase()) === index);
}

/** True when the animation keeps the permanent's prior types (CR 205.1b). */
export function animationRetainsPriorTypes(step: AnimateStep): boolean {
  const retain = (step as any).retainTypes;
  if (Array.isArray(retain) && retain.length > 0) return true;
  const raw = String(step.raw || '');
  return /in addition to its other types/i.test(raw)
    || /\b(?:that|it|they)(?:'|\u2019)?(?:s|re| is| are)\s+still\s+(?:an?\s+)?(?:land|artifact|enchantment|creature)s?\b/i.test(raw);
}

/**
 * Type line after the animation, or null when the step adds no card type the helper can place (the caller keeps
 * its previous behaviour). `retain` follows CR 205.1b; otherwise "becomes a ... creature" replaces card types.
 */
export function computeAnimatedTypeLine(originalLine: string, addTypes: readonly unknown[], retain: boolean): string | null {
  const adds = (Array.isArray(addTypes) ? addTypes : []).map((t) => String(t || '').trim()).filter(Boolean);
  if (adds.length === 0) return null;
  const line = String(originalLine || '').trim();
  const [left = '', right = ''] = line.split(/\s+(?:-|\u2014)\s+/);
  const leftWords = left.split(/\s+/).filter(Boolean);
  const oldSubtypes = right.split(/\s+/).filter(Boolean);
  const supers = leftWords.filter((w) => SUPERTYPES.includes(w.toLowerCase()));
  const oldCardTypes = leftWords.filter((w) => !SUPERTYPES.includes(w.toLowerCase()));
  const addCardTypes = adds.filter((t) => CARD_TYPE_ORDER.includes(t.toLowerCase()));
  const addSubtypes = adds.filter((t) => !CARD_TYPE_ORDER.includes(t.toLowerCase())).map(capitalizeTypeWord);
  if (!retain && !addCardTypes.some((t) => t.toLowerCase() === 'creature')) return null;
  const wasCreature = oldCardTypes.some((w) => w.toLowerCase() === 'creature');
  const cardTypes = uniqueCaseInsensitive([...(retain ? oldCardTypes : []), ...addCardTypes].map(capitalizeTypeWord))
    .sort((a, b) => CARD_TYPE_ORDER.indexOf(a.toLowerCase()) - CARD_TYPE_ORDER.indexOf(b.toLowerCase()));
  const subtypes = uniqueCaseInsensitive([...(retain || wasCreature ? oldSubtypes : []), ...addSubtypes]);
  return [...supers, ...cardTypes].join(' ') + (subtypes.length > 0 ? ` \u2014 ${subtypes.join(' ')}` : '');
}

/** By permanent id, else by card id (activation contexts may carry the card id of the source). */
function findPermanent(battlefield: readonly BattlefieldPermanent[], id: string): BattlefieldPermanent | undefined {
  if (!id) return undefined;
  return battlefield.find((perm: any) => String(perm?.id || '').trim() === id)
    || battlefield.find((perm: any) => String(perm?.card?.id || '').trim() === id);
}

/**
 * "it" / "this land|artifact|creature|permanent|enchantment" / "~" -> the source permanent (a spell's "it" is
 * its chosen target); "enchanted <type>" -> the host of the source Aura. Returns null for any other subject.
 * An empty target list means the referenced object is not on the battlefield.
 */
export function resolveAnimateSelfOrHostTargets(
  battlefield: readonly BattlefieldPermanent[],
  targetText: string,
  raw: string,
  ctx: OracleIRExecutionContext
): { targets: BattlefieldPermanent[]; what: string } | null {
  const sourceId = String(ctx.sourceId || '').trim();
  const isEnchanted = /^enchanted [a-z][a-z' -]*$/i.test(targetText)
    || (!targetText && /\benchanted (?:land|forest|island|swamp|mountain|plains) becomes\b/i.test(raw));
  if (isEnchanted) {
    const aura: any = findPermanent(battlefield, sourceId);
    const host = findPermanent(battlefield, String(aura?.attachedTo || aura?.enchanting || '').trim());
    return { targets: host ? [host] : [], what: 'enchanted permanent' };
  }
  const isSelf = /^(?:this (?:land|artifact|creature|permanent|enchantment|vehicle)|~)$/i.test(targetText)
    || /you may have it become a 0\/0 elemental creature until end of turn/i.test(raw);
  if (isSelf || /^it$/i.test(targetText)) {
    const source = findPermanent(battlefield, sourceId);
    const boundTargetId = [
      String(ctx.targetPermanentId || '').trim(),
      String(ctx.targetCreatureId || '').trim(),
      String(ctx.selectorContext?.targetPermanentId || '').trim(),
      String(ctx.selectorContext?.targetCreatureId || '').trim(),
      ...(Array.isArray(ctx.selectorContext?.chosenObjectIds) ? ctx.selectorContext.chosenObjectIds.map((id) => String(id || '').trim()) : []),
      ...(Array.isArray((ctx as any).chosenObjectIds) ? (ctx as any).chosenObjectIds.map((id: unknown) => String(id || '').trim()) : []),
    ].find((id) => id && id !== sourceId && findPermanent(battlefield, id));
    const explicitTarget = findPermanent(battlefield, String(ctx.targetPermanentId || '').trim())
      || (boundTargetId ? findPermanent(battlefield, boundTargetId) : undefined);
    // "Untap target Mountain. It becomes ..." refers to the target; "This land becomes ..." to the source.
    const chosen = isSelf ? (source || explicitTarget) : (explicitTarget || source);
    return { targets: chosen ? [chosen] : [], what: isSelf ? 'source permanent' : 'referenced permanent' };
  }
  return null;
}

export interface AnimateAbilityChanges {
  /** Keywords (lowercase) and quoted ability texts the animation grants. */
  readonly granted: string[];
  /** Lowercase keywords the animation removes ("loses flying"); 'all abilities' for total loss. */
  readonly removed: string[];
}

export function collectAnimateAbilityChanges(step: AnimateStep): AnimateAbilityChanges {
  const keywords = Array.isArray(step.abilities)
    ? step.abilities.map((value) => String(value || '').trim().toLowerCase()).filter(Boolean)
    : [];
  const quoted = Array.isArray((step as any).grantedAbilityTexts)
    ? ((step as any).grantedAbilityTexts as unknown[]).map((value) => String(value || '').trim()).filter(Boolean)
    : [];
  const removed = Array.isArray((step as any).removeAbilities)
    ? ((step as any).removeAbilities as unknown[]).map((value) => String(value || '').trim().toLowerCase()).filter(Boolean)
    : [];
  if ((step as any).losesAllAbilities === true && !removed.includes('all abilities')) removed.push('all abilities');
  return { granted: uniqueCaseInsensitive([...keywords, ...quoted]), removed: uniqueCaseInsensitive(removed) };
}
