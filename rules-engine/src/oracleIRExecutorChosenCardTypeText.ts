// rules-engine/src/oracleIRExecutorChosenCardTypeText.ts
//
// "Choose a permanent type" / "Choose creature or land" / "Choose hexproof or indestructible" (Creeping Renaissance,
// Winding Way, Abundant Harvest, Linvala, Shield of Sea Gate): the choice options, and the rewrite of the follow-up
// text once the choice is known ("all cards of the chosen type" -> "all creature cards", "gain that ability" ->
// "gain hexproof"), so the existing selectors run the effect.
//
// Public entry symbols: parseChosenTypeOrKeywordChoice, substituteChosenTypeOrKeywordInSteps

const PERMANENT_TYPES = ['artifact', 'battle', 'creature', 'enchantment', 'land', 'planeswalker'] as const;
const CARD_TYPES = [...PERMANENT_TYPES, 'instant', 'kindred', 'sorcery'] as const;
const KEYWORDS = [
  'deathtouch', 'defender', 'double strike', 'first strike', 'flying', 'haste', 'hexproof', 'indestructible',
  'lifelink', 'menace', 'reach', 'shroud', 'trample', 'vigilance',
] as const;

export type ChosenTypeOrKeywordChoice = { readonly kind: 'card_type' | 'keyword'; readonly options: readonly string[] };

function isTypeWord(word: string): boolean {
  const base = word.replace(/^non-?/, '');
  return (CARD_TYPES as readonly string[]).includes(base);
}

/** Options for a type or keyword choice step's text, or null when the text is not one. */
export function parseChosenTypeOrKeywordChoice(raw: unknown): ChosenTypeOrKeywordChoice | null {
  const text = String(raw || '').replace(/\u2019/g, "'").trim().replace(/\.$/, '').toLowerCase();
  if (/^choose a permanent type$/.test(text)) return { kind: 'card_type', options: [...PERMANENT_TYPES] };
  if (/^choose a card type$/.test(text)) return { kind: 'card_type', options: [...CARD_TYPES] };
  const listMatch = text.match(/^choose (.+?)$/);
  if (!listMatch) return null;
  const words = listMatch[1]!.split(/\s*,\s*(?:or\s+)?|\s+or\s+/).map((word) => word.trim()).filter(Boolean);
  if (words.length < 2) return null;
  if (words.every(isTypeWord)) return { kind: 'card_type', options: words };
  if (words.every((word) => (KEYWORDS as readonly string[]).includes(word))) return { kind: 'keyword', options: words };
  return null;
}

const TYPE_PHRASE = /\b(a|an|all|each|every)?(\s*)(cards?|permanents?|spells?) of the chosen (?:card |permanent )?(?:type|kind)\b/gi;
const KEYWORD_PHRASE = /\b(gains?|has|have) that ability\b/gi;

function substituteText(text: string, chosenType: string, chosenKeyword: string): string {
  let out = text;
  if (chosenType) {
    out = out.replace(TYPE_PHRASE, (_match, article: string | undefined, _space: string, noun: string) => {
      const lead = article
        ? (/^an?$/i.test(article) ? (/^[aeiou]/.test(chosenType) ? 'an' : 'a') : article) + ' '
        : '';
      return lead + chosenType + ' ' + noun;
    });
  }
  if (chosenKeyword) out = out.replace(KEYWORD_PHRASE, (_match, verb: string) => verb + ' ' + chosenKeyword);
  // A grant step's effectText list holds the bare phrase as a JSON string entry.
  if (chosenKeyword) out = out.replace(/"that ability"/gi, () => JSON.stringify(chosenKeyword));
  return out;
}

/** Rewrites "of the chosen type" / "that ability" text in the steps once the choice is bound in the selector context. */
export function substituteChosenTypeOrKeywordInSteps<T>(steps: readonly T[], selectorContext: unknown): readonly T[] {
  const sel = (selectorContext || {}) as { chosenCardType?: unknown; chosenKeyword?: unknown };
  const chosenType = String(sel.chosenCardType || '').trim().toLowerCase();
  const chosenKeyword = String(sel.chosenKeyword || '').trim().toLowerCase();
  if ((!chosenType && !chosenKeyword) || !Array.isArray(steps) || steps.length === 0) return steps;
  const json = JSON.stringify(steps);
  const rewritten = substituteText(json, chosenType, chosenKeyword);
  if (rewritten === json) return steps;
  const out = JSON.parse(rewritten) as any[];
  for (const step of out) {
    const texts = step && step.kind === 'grant_temporary_ability' && !step.abilities ? step.effectText : null;
    if (chosenKeyword && Array.isArray(texts) && texts.length === 1 && String(texts[0]).toLowerCase() === chosenKeyword) {
      step.abilities = [chosenKeyword];
      delete step.effectText;
    }
  }
  return out as T[];
}
