/**
 * server/src/state/modules/triggers/commaNameTransformEventSuffix.ts
 * "Whenever this creature enters or transforms into <Face name>, <effect>": a face name may itself
 * contain a comma ("Grub, Storied Matriarch"), so the timing clause must not end at the first comma.
 * The card's own names are matched literally. Any other "Name, Epithet" is recognised from the printed
 * text by its capitalised epithet, because the effect after the timing comma starts in lower case.
 * Public: entersOrEventSuffixForCard.
 */
import { buildCardNameRegexAlternatives } from './cardNameRegexAlternatives.js';
import { escapeCardNameForRegex } from './types.js';
import { ENTERS_OR_EVENT_SUFFIX } from './etb-detection-helpers.js';

const GENERIC_SUFFIX = 'transforms(?: into [^,]+)?';
const PRINTED_COMMA_NAME = /\btransforms into ([A-Z][^,.\n]*,\s*(?:(?:the|of|a|an)\s+)?[A-Z][^,.\n]*?)(?=,\s*[a-z])/g;

export function entersOrEventSuffixForCard(cardName: string, card: any, oracleText: string): string {
  if (!/transforms into/i.test(String(oracleText || ''))) return ENTERS_OR_EVENT_SUFFIX;
  const names = new Set<string>([String(cardName || '')]);
  const faces = card?.card_faces || card?.cardFaces || [];
  if (Array.isArray(faces)) for (const face of faces) if (face?.name) names.add(String(face.name));
  const alternatives = new Set<string>([...names].flatMap((n) => buildCardNameRegexAlternatives(n)).filter((alt) => alt.includes(',')));
  for (const match of String(oracleText).matchAll(PRINTED_COMMA_NAME)) alternatives.add(escapeCardNameForRegex(match[1].trim()));
  if (alternatives.size === 0) return ENTERS_OR_EVENT_SUFFIX;
  const literal = [...alternatives].sort((a, b) => b.length - a.length).map((alt) => alt + '(?=,)');
  return ENTERS_OR_EVENT_SUFFIX.replace(GENERIC_SUFFIX, () => 'transforms(?: into (?:' + [...literal, '[^,]+'].join('|') + '))?');
}
