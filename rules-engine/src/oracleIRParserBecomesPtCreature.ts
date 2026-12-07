/**
 * "[Until end of turn,] X becomes a N/M <types> creature [with <keywords and/or "quoted abilities">]
 * [that's still a land] [until end of turn] [and loses <keywords> | and loses all abilities] [It's still a land.]"
 * (Xanthic Statue, Chimeric Sphere, Animate Land, Lifespark Spellbomb, The Mechanist, Genju of the Fens).
 * Returns null when the descriptor carries something the animate step cannot represent ("gains", unknown
 * ability words, ...), so the caller keeps the opaque grant instead of claiming a partial animation.
 */
import { parseAnimateAbilityList, parseAnimateTypeWords } from './oracleIRParserAnimateTypeText';

export interface BecomesPtCreatureParts {
  readonly targetText: string;
  readonly addTypes: string[];
  readonly colors: string[];
  readonly abilities: string[];
  readonly grantedAbilityTexts: string[];
  readonly removeAbilities: string[];
  readonly losesAllAbilities: boolean;
  readonly retainTypes: string[];
  readonly duration: 'static' | 'end_of_turn';
}

function capitalizeType(word: string): string {
  return word ? word.charAt(0).toUpperCase() + word.slice(1) : word;
}

const QUOTED = /["\u201c]([^"\u201d]+)["\u201d]/g;
const STILL_A = /\s*(?:(?:that|it)(?:'|\u2019)s|that is|it is)\s+still\s+an?\s+(land|artifact|enchantment)\.?$/i;

function quotedTexts(text: string): string[] {
  return Array.from(String(text || '').matchAll(QUOTED), (m) => String(m[1] || '').trim()).filter(Boolean);
}

/** `rawClause` (original casing) supplies the quoted ability texts when present. */
export function parseBecomesPtCreatureParts(subjectRaw: string, descriptorRaw: string, rawClause?: string): BecomesPtCreatureParts | null {
  let subject = String(subjectRaw || '').trim();
  let untilEndOfTurn = false;
  if (/^until end of turn,\s+/i.test(subject)) {
    untilEndOfTurn = true;
    subject = subject.replace(/^until end of turn,\s+/i, '').trim();
  }
  if (!subject) return null;

  let descriptor = String(descriptorRaw || '').trim().replace(/[.\s]+$/g, '');
  const retainTypes: string[] = [];
  const takeStillA = () => {
    const still = descriptor.match(STILL_A);
    if (!still) return;
    const type = capitalizeType(String(still[1] || '').toLowerCase());
    if (!retainTypes.includes(type)) retainTypes.push(type);
    descriptor = descriptor.slice(0, still.index).trim().replace(/[.\s]+$/g, '');
  };
  takeStillA();
  if (/\s+until end of turn$/i.test(descriptor)) {
    untilEndOfTurn = true;
    descriptor = descriptor.replace(/\s+until end of turn$/i, '').trim();
  }
  // "that's still a land": the animation adds types; it never removes Land (CR 205.1b).
  takeStillA();

  let losesAllAbilities = false;
  const removeAbilities: string[] = [];
  const loses = descriptor.match(/\s+and\s+loses\s+(.+)$/i);
  if (loses) {
    const lost = String(loses[1] || '').trim().toLowerCase();
    if (lost === 'all abilities') {
      losesAllAbilities = true;
    } else {
      const parts = lost.split(/\s*,\s*(?:and\s+)?|\s+and\s+/).map((part) => part.trim()).filter(Boolean);
      const keywords = parseAnimateAbilityList(lost);
      if (keywords.length === 0 || parts.length !== keywords.length) return null;
      removeAbilities.push(...keywords);
    }
    descriptor = descriptor.slice(0, loses.index).trim();
  }

  const unquoted = descriptor.replace(QUOTED, ' QUOTEDABILITY ');
  if (/["\u201c\u201d]|\bloses?\b|\bgains?\b/i.test(unquoted)) return null;
  const match = unquoted.match(/^(.*?)\bcreatures?(?:\s+with\s+(.+))?$/i);
  if (!match) return null;
  const typeText = String(match[1] || '').trim();
  const abilityText = String(match[2] || '').trim();
  if (/QUOTEDABILITY/.test(typeText)) return null;

  const descriptorQuotes = quotedTexts(descriptor);
  const rawQuotes = quotedTexts(String(rawClause || ''));
  const grantedAbilityTexts = rawQuotes.length === descriptorQuotes.length ? rawQuotes : descriptorQuotes;

  const keywordText = abilityText.replace(/QUOTEDABILITY/g, ' ');
  const abilities = keywordText.trim() ? parseAnimateAbilityList(keywordText) : [];
  if (abilityText) {
    const parts = abilityText.split(/\s*,\s*(?:and\s+)?|\s+and\s+/).map((part) => part.trim()).filter(Boolean);
    const quotedParts = parts.filter((part) => part === 'QUOTEDABILITY').length;
    if (quotedParts !== grantedAbilityTexts.length || parts.length !== abilities.length + quotedParts) return null;
  }

  const parsed = parseAnimateTypeWords(typeText);
  if (parsed.addTypes.some((word) => !/^[A-Za-z][A-Za-z'-]*$/.test(word))) return null;
  const addTypes = [...parsed.addTypes.map(capitalizeType), 'Creature']
    .filter((type, index, all) => all.findIndex((other) => other.toLowerCase() === type.toLowerCase()) === index);

  return {
    targetText: subject,
    addTypes,
    colors: parsed.colors,
    abilities,
    grantedAbilityTexts,
    removeAbilities,
    losesAllAbilities,
    retainTypes,
    duration: untilEndOfTurn ? 'end_of_turn' : 'static',
  };
}
