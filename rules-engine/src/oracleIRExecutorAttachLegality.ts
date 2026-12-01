/**
 * Whether an Aura, Equipment or Fortification can legally be attached to a battlefield permanent.
 *
 * CR 701.3b: an attempt to attach something to an object it can't legally be attached to does nothing.
 * CR 303.4a: an Aura can only be attached to what its enchant ability allows (and CR 702.16 protection).
 * CR 301.5c: an Equipment can only equip a creature, and an Equipment that is also a creature can't
 * equip anything unless it has reconfigure. CR 301.6: a Fortification can only fortify a land.
 *
 * Only clear mismatches are refused. Enchant wording this module does not understand, and permanents
 * with no type line, are treated as legal so a missing parse never blocks an attach.
 *
 * Public entry symbols: canPermanentLegallyAttachTo, auraEnchantAllows.
 */
import { getExecutorTypeLineLower, hasExecutorClass, isExecutorCreature } from './oracleIRExecutorPermanentUtils';

const COLOR_CODES: Record<string, string> = { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' };
const CONTROLLER_SUFFIX = /\s+(you control|you don't control|you do not control|an opponent controls)$/;

function oracleTextLower(perm: any): string {
  return String(perm?.card?.oracle_text ?? perm?.oracle_text ?? '').toLowerCase().replace(/\u2019/g, "'");
}

function colorsOf(perm: any): string[] {
  const colors = perm?.card?.colors ?? perm?.colors;
  return Array.isArray(colors) ? colors.map((c: any) => String(c).toUpperCase()) : [];
}

function enchantRestriction(aura: any): string | null {
  const match = oracleTextLower(aura).match(/^enchant ([^\n(]+)/m);
  return match ? match[1].trim().replace(/[.\s]+$/, '') : null;
}

/** true / false for a word this module understands, null when it does not (treated as allowed). */
function wordMatches(target: any, word: string): boolean | null {
  if (!word) return null;
  if (word.startsWith('non') && word.length > 3) {
    const inner = wordMatches(target, word.replace(/^non-?/, ''));
    return inner === null ? null : !inner;
  }
  if (COLOR_CODES[word]) return colorsOf(target).includes(COLOR_CODES[word]);
  if (word === 'colorless') return colorsOf(target).length === 0;
  if (word === 'multicolored') return colorsOf(target).length > 1;
  if (word === 'monocolored') return colorsOf(target).length === 1;
  if (word === 'tapped') return target?.tapped === true;
  if (word === 'untapped') return target?.tapped !== true;
  if (word === 'token') return target?.isToken === true || target?.card?.isToken === true;
  if (word === 'permanent') return true;
  const typeLine = getExecutorTypeLineLower(target);
  if (!/^[a-z][a-z'-]*$/.test(word)) return null;
  const singular = word.endsWith('s') && !word.endsWith('ss') && word !== 'plains' ? word.slice(0, -1) : word;
  return hasExecutorClass(target, word) || hasExecutorClass(target, singular) || new RegExp(`\\b${singular}\\b`).test(typeLine);
}

/** Whether an Aura's enchant ability allows the target permanent; true when the wording is not understood. */
export function auraEnchantAllows(aura: any, target: any): boolean {
  const restriction = enchantRestriction(aura);
  if (!restriction) return true;
  const ctl = restriction.match(CONTROLLER_SUFFIX);
  const body = ctl ? restriction.slice(0, restriction.length - ctl[0].length) : restriction;
  if (ctl) {
    const sameController = String(target?.controller ?? '') === String(aura?.controller ?? '');
    if ((ctl[1] === 'you control') !== sameController) return false;
  }
  const alternatives = body.split(/,\s*(?:or\s+)?|\s+or\s+/).map((alt) => alt.trim()).filter(Boolean);
  if (alternatives.length === 0) return true;
  return alternatives.some((alt) => {
    // Auras that enchant players or cards are never legally attached to a battlefield permanent.
    if (/^(?:player|opponent)s?$/.test(alt) || /\bcards?\b/.test(alt)) return false;
    // Only the words before a qualifier clause ("creature with power 2 or less") are checked.
    const words = alt.split(/\s+(?:with|that|without|of)\b/)[0].split(/\s+/).filter((w) => w && w !== 'a' && w !== 'an');
    for (const word of words) {
      const matched = wordMatches(target, word);
      if (matched === false) return false;
    }
    return true;
  });
}

function protectionQualities(target: any): string[] {
  const out: string[] = [];
  for (const match of oracleTextLower(target).matchAll(/\bprotection from ([a-z ,]+?)(?=[.\n(]|$)/g)) {
    out.push(...match[1].split(/,\s*(?:and\s+)?(?:from\s+)?|\s+and\s+from\s+|\s+and\s+/).map((q) => q.trim()).filter(Boolean));
  }
  return out;
}

function protectedFrom(target: any, attachment: any): boolean {
  for (const quality of protectionQualities(target)) {
    if (quality === 'everything') return true;
    if (COLOR_CODES[quality] && colorsOf(attachment).includes(COLOR_CODES[quality])) return true;
    if (quality === 'multicolored' && colorsOf(attachment).length > 1) return true;
    const kind = quality.replace(/s$/, '');
    if (['artifact', 'enchantment', 'aura', 'equipment'].includes(kind) && hasExecutorClass(attachment, kind)) return true;
  }
  return false;
}

/** CR 701.3b: false when the attachment can't legally be attached to the target permanent. */
export function canPermanentLegallyAttachTo(attachment: any, target: any): boolean {
  if (!attachment || !target) return false;
  const attachmentId = String(attachment?.id ?? '').trim();
  if (attachmentId && attachmentId === String(target?.id ?? '').trim()) return false;
  const attachmentTypes = getExecutorTypeLineLower(attachment);
  const targetTypes = getExecutorTypeLineLower(target);
  if (!attachmentTypes || !targetTypes) return true;
  const isAura = /\baura\b/.test(attachmentTypes);
  const isEquipment = /\bequipment\b/.test(attachmentTypes);
  const isFortification = /\bfortification\b/.test(attachmentTypes);
  if (!isAura && !isEquipment && !isFortification) return true;
  if (protectedFrom(target, attachment)) return false;
  if (isAura) return auraEnchantAllows(attachment, target);
  if (isEquipment) {
    if (isExecutorCreature(attachment) && !/\breconfigure\b/.test(oracleTextLower(attachment))) return false;
    return isExecutorCreature(target);
  }
  return hasExecutorClass(target, 'land');
}
