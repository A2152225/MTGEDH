/**
 * Adjective-qualified single targets the type matchers in parseTargetRequirements miss (CR 115.1, 601.2c):
 * "target tapped nonblack creature", "target nonbasic land an opponent controls", "target red permanent",
 * "target Aura attached to a land", "target face-down creature", "target blue or black creature with flying",
 * "target Island or Swamp", "target token you control", "target legendary permanent that's an artifact, creature,
 * or enchantment". The phrase is read word by word into a type list plus qualifiers, and the target pickers filter
 * permanents with permanentMatchesTargetQualifiers. A phrase with a word this reader doesn't know is left alone.
 *
 * Public entry symbols: parseTrailingTargetPhrase, parseQualifiedTargetPhrase, permanentMatchesTargetQualifiers, filterTargetsByQualifiers,
 * TargetQualifiers.
 */

import { isCreatureTypeWord } from '../../../../shared/src/creatureTypes.js';
import { isPermanentCurrentlyAttacking, isPermanentCurrentlyBlocking } from '../../state/modules/triggeredAbilityBattlefieldTargetMatch.js';

export type TargetQualifiers = {
  colorsAny?: string[];
  excludeColors?: string[];
  multicolored?: boolean;
  monocolored?: boolean;
  colorless?: boolean;
  token?: boolean;
  nontoken?: boolean;
  tapped?: boolean;
  untapped?: boolean;
  enchanted?: boolean;
  equipped?: boolean;
  faceDown?: boolean;
  attacking?: boolean;
  blocking?: boolean;
  /** Status words joined by "or" ("tapped or blocking"); any one is enough. */
  statusAny?: string[];
  blocked?: boolean;
  unblocked?: boolean;
  historic?: boolean;
  /** Type-line words, any of which must appear ("Island or Swamp", "Merfolk or Kithkin"). */
  typeWordsAny?: string[];
  /** Type-line words that must all appear ("legendary", "basic", "snow", "Aura"). */
  typeWordsAll?: string[];
  /** Type-line words that must not appear ("nonbasic", "non-Vampire"). */
  excludeTypeWords?: string[];
  /** "Human or artifact": card types that satisfy the phrase as an alternative to typeWordsAny (an OR, not an AND). */
  typeWordsOrCardTypes?: string[];
  /** "Aura attached to a land": the attached-to object's card type. */
  attachedToType?: string;
};

const CARD_TYPES = new Set(['creature', 'artifact', 'enchantment', 'land', 'planeswalker', 'battle', 'permanent']);
const COLORS: Record<string, string> = { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' };
const TYPE_LINE_WORDS = new Set(['aura', 'equipment', 'vehicle', 'saga', 'legendary', 'basic', 'snow', 'food', 'treasure', 'clue', 'incubator', 'gate', 'shrine']);
const FLAG_WORDS: Record<string, keyof TargetQualifiers> = {
  tapped: 'tapped', untapped: 'untapped', enchanted: 'enchanted', equipped: 'equipped', 'face-down': 'faceDown',
  multicolored: 'multicolored', monocolored: 'monocolored', colorless: 'colorless', token: 'token', nontoken: 'nontoken',
  attacking: 'attacking', blocking: 'blocking', blocked: 'blocked', unblocked: 'unblocked', historic: 'historic',
};
/** Words that mean the phrase is not a battlefield permanent target this reader should handle. */
const BAIL_WORDS = /^(?:card|cards|spell|spells|ability|abilities|player|players|opponent|opponents|commander|chosen|other|exiled|graveyard|type|named|x|it|that|this|of|a|an|the)$/;
const PHRASE_END = "(?=\\s+(?:you control|you don't control|you do not control|an opponent controls|that player controls|that's|that is|with|without|attached to|from|to|into|onto|on|in|gets?|gains?|becomes?|deals?|is|are|can't|and|until|blocking this|you own|face up|has|have|loses?|this)\\b|[.;:()]|$)";
const TARGET_PHRASE = new RegExp("\\btarget\\s+((?:[a-z][a-z'/-]*(?:,\\s*|\\s+))*?[a-z][a-z'/-]*)" + PHRASE_END, 'i');

function push(list: string[] | undefined, value: string): string[] {
  return Array.from(new Set([...(list || []), value]));
}

function readSuffix(rest: string, q: TargetQualifiers, types: string[]): { scope?: 'you' | 'opponent'; keyword?: string } | null {
  let tail = rest;
  let scope: 'you' | 'opponent' | undefined;
  let keyword: string | undefined;
  for (let guard = 0; guard < 4; guard += 1) {
    tail = tail.replace(/^\s*,?\s*/, '');
    let m: RegExpMatchArray | null;
    if ((m = tail.match(/^you control\b/))) { scope = 'you'; tail = tail.slice(m[0].length); continue; }
    if ((m = tail.match(/^(?:an opponent controls|you don't control|you do not control)\b/))) { scope = 'opponent'; tail = tail.slice(m[0].length); continue; }
    if ((m = tail.match(/^attached to (?:a|an) (creature|land|permanent|artifact)(?: you control)?\b/))) {
      q.attachedToType = m[1];
      tail = tail.slice(m[0].length);
      continue;
    }
    if ((m = tail.match(/^that's (?:an? )?([a-z]+(?:,? (?:or )?[a-z]+)*)/))) {
      const words = m[1].split(/,?\s+(?:or\s+)?/).filter((w) => w && w !== 'or');
      if (words.length > 0 && words.every((w) => w in COLORS)) {
        for (const w of words) q.colorsAny = push(q.colorsAny, w);
      } else if (words.length > 0 && words.every((w) => CARD_TYPES.has(w))) {
        types.splice(0, types.length, ...words);
      } else return null;
      tail = tail.slice(m[0].length);
      continue;
    }
    if ((m = tail.match(/^with (flying|reach|trample|haste|vigilance|deathtouch|lifelink|first strike|defender|menace|indestructible)\b/))) {
      keyword = m[1];
      tail = tail.slice(m[0].length);
      continue;
    }
    break;
  }
  return { scope, keyword };
}

/**
 * The single "target ..." in the text, read as qualifiers. Null when the text has more than one target, or a word
 * this reader doesn't know, so the caller's existing result stands.
 */
export function parseQualifiedTargetPhrase(lowerText: string): {
  needsTargets: true;
  targetTypes: string[];
  minTargets: number;
  maxTargets: number;
  targetDescription: string;
  targetControllerConstraint?: 'you' | 'opponent';
  targetFilterExcludeTypes?: string[];
  targetRestriction?: { type: 'tapped' | 'untapped' | 'has_keyword'; description: string; keyword?: string };
  targetQualifiers: TargetQualifiers;
} | null {
  const text = String(lowerText || '').toLowerCase().replace(/\u2019/g, "'").replace(/\([^()]*\)/g, ' ');
  if ((text.match(/\btarget\b/g) || []).length !== 1) return null;
  if (/\b(?:up to|any number of)\s+(?:[a-z0-9]+\s+)?target\b|\b(?:one|two|three|four|five|x)\s+target\b/.test(text)) return null;
  const match = text.match(TARGET_PHRASE);
  if (!match) return null;
  const phrase = match[1].trim();
  const tokens = phrase.split(/,\s*|\s+/).filter(Boolean);
  const q: TargetQualifiers = {};
  const types: string[] = [];
  const excludeTypes: string[] = [];
  const otherWords: string[] = [];
  let sawOr = false;
  let orPending = false;
  let sawNoun = false;
  let flagRun: (keyof TargetQualifiers)[] = [];
  for (const token of tokens) {
    const wasOr = orPending;
    const priorFlags = flagRun;
    orPending = false;
    flagRun = [];
    if (token === 'or' || token === 'and/or') { sawOr = true; orPending = true; flagRun = priorFlags; continue; }
    if (BAIL_WORDS.test(token)) return null;
    // "Forest, green enchantment, or green planeswalker": a qualifier after a noun starts a new union item with its
    // own qualifiers, which a single flat qualifier set can't express.
    if (sawNoun && token !== 'token' && token !== 'nontoken' && (token in COLORS || /^non-?/.test(token) || FLAG_WORDS[token])) return null;
    if (token in COLORS) { q.colorsAny = push(q.colorsAny, token); continue; }
    const non = token.match(/^non-?([a-z'-]+)$/);
    if (non) {
      const word = non[1];
      if (word in COLORS) q.excludeColors = push(q.excludeColors, word);
      else if (word === 'token') q.nontoken = true;
      else if (CARD_TYPES.has(word)) excludeTypes.push(word);
      else q.excludeTypeWords = push(q.excludeTypeWords, word);
      continue;
    }
    const flag = FLAG_WORDS[token];
    if (flag) {
      // "tapped or blocking", "attacking, blocking, or tapped": any listed status qualifies.
      if (wasOr && priorFlags.length > 0) {
        for (const pf of priorFlags) {
          delete (q as any)[pf];
          q.statusAny = push(q.statusAny, pf);
        }
        q.statusAny = push(q.statusAny, flag);
      } else if (!q.statusAny?.includes(flag)) (q as any)[flag] = true;
      flagRun = [...priorFlags, flag];
      continue;
    }
    if (CARD_TYPES.has(token)) { sawNoun = true; if (!types.includes(token)) types.push(token); continue; }
    if (CARD_TYPES.has(token.replace(/s$/, ''))) return null; // plural heads are counted or mass phrases
    if (!/^[a-z][a-z'-]+$/.test(token)) return null;
    sawNoun = true;
    otherWords.push(token);
  }
  if (otherWords.length > 0) {
    const typeLineAll = sawOr ? [] : otherWords.filter((w) => TYPE_LINE_WORDS.has(w));
    const anyWords = otherWords.filter((w) => !typeLineAll.includes(w));
    if (typeLineAll.length > 0) q.typeWordsAll = typeLineAll;
    if (anyWords.length > 0) {
      if (anyWords.length > 1 && !sawOr) return null; // "Human Soldier" style AND lists are rare; leave them
      q.typeWordsAny = anyWords;
    }
    // "Human or artifact": the subtype word and the card type are alternatives, so the type list moves into the
    // qualifier union and the target is matched as any permanent.
    if (sawOr && q.typeWordsAny && types.length > 0 && !types.includes('permanent')) {
      q.typeWordsOrCardTypes = types.splice(0, types.length);
    }
  }
  const suffix = readSuffix(text.slice((match.index || 0) + match[0].length), q, types);
  if (!suffix) return null;
  if (Object.keys(q).length + excludeTypes.length === 0 && !suffix.keyword) return null; // plain types are the type matchers' job
  const targetTypes = types.length > 0 ? types : ['permanent'];
  const restriction = q.tapped
    ? { type: 'tapped' as const, description: 'that is tapped' }
    : q.untapped
      ? { type: 'untapped' as const, description: 'that is untapped' }
      : suffix.keyword ? { type: 'has_keyword' as const, description: 'with ' + suffix.keyword, keyword: suffix.keyword } : undefined;
  return {
    needsTargets: true,
    targetTypes,
    minTargets: 1,
    maxTargets: 1,
    targetDescription: 'target ' + phrase + (suffix.scope === 'you' ? ' you control' : suffix.scope === 'opponent' ? ' an opponent controls' : ''),
    ...(suffix.scope ? { targetControllerConstraint: suffix.scope } : {}),
    ...(excludeTypes.length > 0 ? { targetFilterExcludeTypes: excludeTypes } : {}),
    ...(restriction ? { targetRestriction: restriction } : {}),
    targetQualifiers: q,
  };
}

function cardColors(card: any): string[] {
  if (Array.isArray(card?.colors)) {
    return card.colors.map((c: any) => {
      const s = String(c).trim();
      return s.length > 1 ? (COLORS[s.toLowerCase()] || s.toUpperCase()) : s.toUpperCase();
    });
  }
  const cost = String(card?.mana_cost || '').toUpperCase();
  return ['W', 'U', 'B', 'R', 'G'].filter((c) => cost.includes(c));
}

function hasAttachment(battlefield: readonly any[], permId: string, typeWord: string): boolean {
  return battlefield.some((other) => String(other?.attachedTo || '') === permId
    && String(other?.card?.type_line || '').toLowerCase().includes(typeWord));
}

export function permanentMatchesTargetQualifiers(perm: any, q: TargetQualifiers | undefined, battlefield: readonly any[] = []): boolean {
  if (!q) return true;
  const card = perm?.card || {};
  const typeLine = String(card.type_line || '').toLowerCase();
  const colors = cardColors(card);
  const permId = String(perm?.id || '');
  if (q.colorsAny && !q.colorsAny.some((c) => colors.includes(COLORS[c]))) return false;
  if (q.excludeColors && q.excludeColors.some((c) => colors.includes(COLORS[c]))) return false;
  if (q.multicolored && colors.length < 2) return false;
  if (q.monocolored && colors.length !== 1) return false;
  if (q.colorless && colors.length !== 0) return false;
  if (q.token && !perm?.isToken) return false;
  if (q.nontoken && perm?.isToken) return false;
  if (q.tapped && !perm?.tapped) return false;
  if (q.untapped && perm?.tapped) return false;
  if (q.faceDown && !(perm?.faceDown || perm?.isFaceDown)) return false;
  if (q.enchanted && !hasAttachment(battlefield, permId, 'aura')) return false;
  if (q.equipped && !hasAttachment(battlefield, permId, 'equipment')) return false;
  // Same combat-status reading as the other battlefield matchers: attacking/isAttacking, blocking/isBlocking, and an
  // attacker counts as blocked by a blockedBy list or the blocked/isBlocked flag (oracleIRExecutorDamageQualifiedMassRecipients).
  const attacking = isPermanentCurrentlyAttacking(perm);
  const blockingNow = isPermanentCurrentlyBlocking(perm);
  const blockedNow = (Array.isArray(perm?.blockedBy) && perm.blockedBy.length > 0) || perm?.blocked === true || perm?.isBlocked === true;
  if (q.attacking && !attacking) return false;
  if (q.blocking && !blockingNow) return false;
  if (q.statusAny && !q.statusAny.some((flag) => permanentMatchesTargetQualifiers(perm, { [flag]: true } as TargetQualifiers, battlefield))) return false;
  if (q.blocked && !(attacking && blockedNow)) return false;
  if (q.unblocked && (!attacking || blockedNow)) return false;
  if (q.historic && !/\b(?:artifact|legendary|saga)\b/.test(typeLine)) return false;
  const hasWord = (w: string) => new RegExp('\\b' + w.replace(/[^a-z'-]/g, '') + '\\b').test(typeLine);
  if (q.typeWordsAll && !q.typeWordsAll.every(hasWord)) return false;
  if (q.typeWordsAny && !q.typeWordsAny.some(hasWord) && !(q.typeWordsOrCardTypes || []).some(hasWord)) return false;
  if (q.excludeTypeWords && q.excludeTypeWords.some(hasWord)) return false;
  if (q.attachedToType) {
    const host = battlefield.find((other) => String(other?.id || '') === String(perm?.attachedTo || ''));
    const hostType = String(host?.card?.type_line || '').toLowerCase();
    if (!host || (q.attachedToType !== 'permanent' && !hostType.includes(q.attachedToType))) return false;
  }
  return true;
}

/** Drops battlefield entries that fail the qualifiers; players, stack items and cards in other zones are kept. */
export function filterTargetsByQualifiers<T extends { id: string }>(targets: T[], battlefield: readonly any[], targetReqs: any): T[] {
  const q: TargetQualifiers | undefined = targetReqs?.targetQualifiers;
  if (!q || !Array.isArray(targets)) return targets;
  return targets.filter((target) => {
    const perm = (battlefield || []).find((p) => String(p?.id || '') === String(target?.id));
    return !perm || permanentMatchesTargetQualifiers(perm, q, battlefield || []);
  });
}

/**
 * Last-resort single-target readers, in order: a creature type ("Target Villain you control", "target Dragon"),
 * then the qualified phrase above. Moved out of parseTargetRequirements so that file stays under the size cap.
 */
export function parseTrailingTargetPhrase(t: string): {
  needsTargets: true;
  targetTypes: string[];
  minTargets: number;
  maxTargets: number;
  targetDescription: string;
  targetControllerConstraint?: 'you' | 'opponent';
  targetFilterExcludeTypes?: string[];
  targetRestriction?: { type: 'tapped' | 'untapped' | 'has_keyword'; description: string; keyword?: string };
  targetQualifiers?: TargetQualifiers;
} | null {
  const creatureTypeTargetMatch = t.match(
    /target\s+([a-z][a-z0-9'-]*)(?:\s+creature)?(?:\s+(you\s+control|an\s+opponent\s+controls))?/i,
  );
  if (creatureTypeTargetMatch && isCreatureTypeWord(String(creatureTypeTargetMatch[1] || ''))) {
    const subtype = String(creatureTypeTargetMatch[1] || '').trim().toLowerCase();
    const scope = String(creatureTypeTargetMatch[2] || '').trim().toLowerCase();
    return {
      needsTargets: true,
      targetTypes: [subtype],
      minTargets: 1,
      maxTargets: 1,
      targetDescription: `target ${subtype}${scope ? ` ${scope}` : ''}`,
      ...(scope === 'you control' ? { targetControllerConstraint: 'you' as const } : {}),
      ...(scope === 'an opponent controls' ? { targetControllerConstraint: 'opponent' as const } : {}),
    };
  }
  return parseQualifiedTargetPhrase(t);
}
