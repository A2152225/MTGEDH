/**
 * Triggered abilities that target a spell and/or ability on the stack (CR 115.1, 405):
 * "counter target spell" (Fear of Impostors, Frilled Mystic, Ulamog's Nullifier),
 * "exile target spell" (Aven Interrupter),
 * "counter up to one target activated or triggered ability" (Tishana's Tidebinder),
 * "counter target instant spell, sorcery spell, activated ability, or triggered ability" (Sister of Silence).
 */
import type { OracleIrTargetBinding } from '../../../../rules-engine/src/oracleIrTargetBinding.js';
import { normalizeOracleIrTargetIds } from '../../../../rules-engine/src/oracleIrTargetBinding.js';

export type StackTriggerTarget = {
  id: string;
  label: string;
  name: string;
  description: string;
  imageUrl?: string;
  type: 'stack';
  controller?: string;
  isOpponent?: boolean;
};

export interface StackTriggerTargetSpec {
  readonly validTargets: StackTriggerTarget[];
  readonly targetDescription: string;
  readonly minTargets: number;
  readonly maxTargets: number;
}

const SPELL_COLOR_SYMBOL: Record<string, string> = {
  white: 'W',
  blue: 'U',
  black: 'B',
  red: 'R',
  green: 'G',
};

const COUNT_WORDS: Record<string, number> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
};

const STACK_PHRASE_WORDS = new Set([
  'noncreature', 'non-creature', 'noninstant', 'non-instant', 'nonsorcery', 'non-sorcery',
  'nonartifact', 'non-artifact', 'nonenchantment', 'non-enchantment', 'nonplaneswalker', 'non-planeswalker',
  'nonwhite', 'non-white', 'nonblue', 'non-blue', 'nonblack', 'non-black', 'nonred', 'non-red', 'nongreen', 'non-green',
  'white', 'blue', 'black', 'red', 'green', 'colorless', 'multicolored', 'monocolored',
  'instant', 'sorcery', 'creature', 'artifact', 'enchantment', 'planeswalker', 'legendary', 'historic',
  'activated', 'triggered', 'loyalty', 'mana',
  'spell', 'spells', 'ability', 'abilities',
  'or',
]);

function stripQuotedText(text: string): string {
  return String(text || '').replace(/"[^"]*"/g, ' ').replace(/\u201c[^\u201d]*\u201d/g, ' ');
}

function isStackAbilityItem(item: any): boolean {
  const t = String(item?.type || '').toLowerCase();
  return t === 'ability' || t === 'triggered_ability' || t === 'activated_ability';
}

function isStackSpellItem(item: any): boolean {
  if (!item) return false;
  const t = String(item?.type || '').toLowerCase();
  if (t === 'ability' || t === 'triggered_ability' || t === 'activated_ability' || t === 'mana_ability') {
    return false;
  }
  return true;
}

function readStackSpellColors(item: any): string[] {
  const card = item?.card || item;
  const raw = Array.isArray(card?.colors) && card.colors.length > 0
    ? card.colors
    : Array.isArray(card?.color_identity)
      ? card.color_identity
      : [];
  return raw.map((c: any) => String(c || '').trim().toUpperCase()).filter(Boolean);
}

interface ParsedStackTargetPhrase {
  readonly rawPhrase: string;
  readonly matchesSpells: boolean;
  readonly matchesActivatedAbilities: boolean;
  readonly matchesTriggeredAbilities: boolean;
  readonly spellTypesRequired: string[];
  readonly spellTypesExcluded: string[];
  readonly requiredColors: string[];
  readonly excludedColors: string[];
  readonly controllerScope: 'any' | 'opponent' | 'you';
  readonly ignoreCantBeCountered: boolean;
  readonly minTargets: number;
  readonly maxTargets: number;
}

function parseStackTargetPhrase(effectText: string): ParsedStackTargetPhrase | null {
  const cleaned = stripQuotedText(String(effectText || ''))
    .replace(/\u2019/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
  const lower = cleaned.toLowerCase();

  // Do not misclassify graveyard/exile card targets as stack targets.
  if (/\btarget\b[^.;]*\b(?:in|from)\s+(?:a|any|your|an opponent's|target player's|their)\s+(?:graveyard|exile)\b/.test(lower)) {
    return null;
  }

  // Linear-time scan for "target <stack phrase>" (no nested regex quantifiers).
  const targetMatch = lower.match(/\b(up to (?:one|two|three|four|five|\d+)\s+)?target\s+/);
  if (!targetMatch || targetMatch.index === undefined) return null;

  const upToPrefix = String(targetMatch[1] || '').trim();
  const afterTarget = lower.slice(targetMatch.index + targetMatch[0].length);
  const clauseText = afterTarget.split(/[.;]/)[0] || '';
  const tokens = clauseText.split(/\s+/).filter(Boolean);

  const accepted: string[] = [];
  let lastStackWordIdx = -1;
  for (let i = 0; i < tokens.length; i++) {
    const rawTok = tokens[i];
    const cleanTok = rawTok.replace(/,+$/g, '');
    if (!STACK_PHRASE_WORDS.has(cleanTok)) break;
    accepted.push(rawTok);
    if (cleanTok === 'spell' || cleanTok === 'spells' || cleanTok === 'ability' || cleanTok === 'abilities') {
      lastStackWordIdx = accepted.length - 1;
    }
  }
  if (lastStackWordIdx < 0) return null;

  const bodyTokens = accepted.slice(0, lastStackWordIdx + 1);
  const body = bodyTokens.join(' ').replace(/,+$/g, '').trim();
  const remainder = tokens.slice(lastStackWordIdx + 1).join(' ');

  let scopeText = '';
  if (remainder.startsWith("you don't control")) scopeText = "you don't control";
  else if (remainder.startsWith('an opponent controls')) scopeText = 'an opponent controls';
  else if (remainder.startsWith('you control')) scopeText = 'you control';

  const hasSpellWord = /\bspells?\b/.test(body);
  const hasAbilityWord = /\b(?:abilities|ability)\b/.test(body);
  const matchesActivatedAbilities = hasAbilityWord && (
    /\bactivated\b/.test(body) || (!/\btriggered\b/.test(body))
  );
  const matchesTriggeredAbilities = hasAbilityWord && (
    /\btriggered\b/.test(body) || (!/\bactivated\b/.test(body))
  );

  // Extract spell type constraints from the spell portion of the phrase.
  const spellPortion = body
    .replace(/\b(?:activated|triggered)\s+(?:or\s+(?:activated|triggered)\s+)?(?:abilities|ability)\b/g, ' ')
    .replace(/\b(?:abilities|ability)\b/g, ' ');

  const spellTypesRequired: string[] = [];
  const spellTypesExcluded: string[] = [];
  const knownTypes = ['instant', 'sorcery', 'creature', 'artifact', 'enchantment', 'planeswalker'];
  for (const t of knownTypes) {
    if (new RegExp('\\bnon-?' + t + '\\b').test(spellPortion)) {
      spellTypesExcluded.push(t);
    } else if (new RegExp('\\b' + t + '\\b').test(spellPortion)) {
      spellTypesRequired.push(t);
    }
  }

  const requiredColors: string[] = [];
  const excludedColors: string[] = [];
  for (const [colorWord, sym] of Object.entries(SPELL_COLOR_SYMBOL)) {
    if (new RegExp('\\bnon-?' + colorWord + '\\b').test(spellPortion)) {
      excludedColors.push(sym);
    } else if (new RegExp('\\b' + colorWord + '\\b').test(spellPortion)) {
      requiredColors.push(sym);
    }
  }

  const controllerScope: 'any' | 'opponent' | 'you' =
    scopeText === "you don't control" || scopeText === 'an opponent controls'
      ? 'opponent'
      : scopeText === 'you control'
        ? 'you'
        : 'any';

  // "exile target spell" / "return target spell" / "copy target spell" ignore can't-be-countered.
  const beforePhrase = lower.slice(0, targetMatch.index);
  const isCounterAction = /\bcounter\s+$/.test(beforePhrase);
  const ignoreCantBeCountered = !isCounterAction;

  let minTargets = 1;
  let maxTargets = 1;
  if (upToPrefix) {
    const countToken = upToPrefix.replace(/^up to\s+/, '').trim();
    const n = COUNT_WORDS[countToken] ?? Number.parseInt(countToken, 10);
    minTargets = 0;
    maxTargets = Number.isFinite(n) && n > 0 ? n : 1;
  }

  const rawPhrase = [upToPrefix, 'target', body, scopeText].filter(Boolean).join(' ');

  return {
    rawPhrase,
    matchesSpells: hasSpellWord,
    matchesActivatedAbilities,
    matchesTriggeredAbilities,
    spellTypesRequired,
    spellTypesExcluded,
    requiredColors,
    excludedColors,
    controllerScope,
    ignoreCantBeCountered,
    minTargets,
    maxTargets,
  };
}

export function inferStackTriggerTargetType(effectText: string): 'spell' | 'ability' | 'spell_or_ability' | undefined {
  const parsed = parseStackTargetPhrase(effectText);
  if (!parsed) return undefined;
  const matchesAbilities = parsed.matchesActivatedAbilities || parsed.matchesTriggeredAbilities;
  if (parsed.matchesSpells && matchesAbilities) return 'spell_or_ability';
  if (parsed.matchesSpells) return 'spell';
  if (matchesAbilities) return 'ability';
  return undefined;
}

export function buildStackTriggerTargets(
  state: any,
  item: any,
  effectText: string,
  controllerId: string,
): StackTriggerTargetSpec | null {
  const parsed = parseStackTargetPhrase(effectText);
  if (!parsed) return null;

  const selfId = String(item?.id || '').trim();
  const stack = Array.isArray(state?.stack) ? state.stack : [];
  const validTargets: StackTriggerTarget[] = [];

  for (const entry of stack) {
    if (!entry) continue;
    const entryId = String(entry.id || '').trim();
    if (!entryId || (selfId && entryId === selfId)) continue;
    if (String(entry.type || '').toLowerCase() === 'mana_ability' || entry.isManaAbility === true) continue;

    const entryController = String(entry.controller || entry.controllerId || '').trim();
    if (parsed.controllerScope === 'opponent' && entryController && entryController === controllerId) continue;
    if (parsed.controllerScope === 'you' && entryController !== controllerId) continue;

    const isAbility = isStackAbilityItem(entry);
    const isSpell = isStackSpellItem(entry);

    let matches = false;
    if (isAbility) {
      const entryType = String(entry.type || '').toLowerCase();
      if (entryType === 'activated_ability' && parsed.matchesActivatedAbilities) matches = true;
      else if (entryType === 'triggered_ability' && parsed.matchesTriggeredAbilities) matches = true;
      else if (entryType === 'ability' && (parsed.matchesActivatedAbilities || parsed.matchesTriggeredAbilities)) matches = true;
    } else if (isSpell && parsed.matchesSpells) {
      if ((entry.canBeCountered === false || entry.cantBeCountered === true) && !parsed.ignoreCantBeCountered) {
        continue;
      }
      const typeLine = String(entry?.card?.type_line || '').toLowerCase();
      const excludedHit = parsed.spellTypesExcluded.some((t) => typeLine.includes(t));
      if (excludedHit) continue;
      if (parsed.spellTypesRequired.length > 0 && !parsed.spellTypesRequired.some((t) => typeLine.includes(t))) {
        continue;
      }
      const colors = readStackSpellColors(entry);
      if (parsed.excludedColors.some((c) => colors.includes(c))) continue;
      if (parsed.requiredColors.length > 0 && !parsed.requiredColors.some((c) => colors.includes(c))) continue;
      matches = true;
    }

    if (!matches) continue;
    const label = String(entry?.card?.name || entry?.sourceName || entry?.description || 'Spell or Ability');
    validTargets.push({
      id: entryId,
      label,
      name: label,
      description: String(entry?.card?.type_line || entry?.description || entry?.type || 'Stack object'),
      imageUrl: entry?.card?.image_uris?.small || entry?.card?.image_uris?.normal || entry?.sourceImage || entry?.imageUrl,
      type: 'stack',
      controller: entryController || undefined,
      isOpponent: Boolean(entryController) && entryController !== controllerId,
    });
  }

  return {
    validTargets,
    targetDescription: parsed.rawPhrase,
    minTargets: parsed.minTargets,
    maxTargets: Math.min(parsed.maxTargets, Math.max(parsed.minTargets, validTargets.length)),
  };
}

/**
 * Multi-target spells/abilities that target both a battlefield permanent (or player) and a
 * stack object (e.g. Repulsive Mutation, Brokers Confluence) need targetSpellId bound alongside
 * targetPermanentId so counter_spell / exile steps resolve the chosen stack object.
 */
export function enrichOracleIrTargetBindingWithStackTarget<T extends OracleIrTargetBinding>(
  state: any,
  targetIds: readonly unknown[] | undefined,
  binding: T,
): T {
  if (binding?.targetSpellId) return binding;
  const ids = normalizeOracleIrTargetIds(targetIds || []);
  if (ids.length === 0) return binding;
  const stack = Array.isArray(state?.stack) ? state.stack : [];
  if (stack.length === 0) return binding;
  const stackId = ids.find((id) => stack.some((entry: any) => String(entry?.id || '').trim() === id));
  if (!stackId) return binding;
  return {
    ...binding,
    targetSpellId: stackId,
    chosenObjectIds: binding.chosenObjectIds && binding.chosenObjectIds.length > 0 ? binding.chosenObjectIds : ids,
  };
}
