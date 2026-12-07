/**
 * Generic parse for "Reveal the cards in your/their library" and
 * "An opponent chooses from among them a TYPE, a TYPE, and a TYPE".
 */

export function parseRevealAllLibraryCardsClause(
  raw: string,
): { readonly whoText: 'you' | 'that player' } | null {
  const normalized = String(raw || '').trim().replace(/[.\s]+$/g, '');
  if (/^reveal the cards in your library$/i.test(normalized)) return { whoText: 'you' };
  if (/^reveal the cards in (?:their|his or her) library$/i.test(normalized)) return { whoText: 'that player' };
  return null;
}

export function parseChoosesFromAmongThemTypeListClause(
  raw: string,
): { readonly chooserText: string; readonly typePhrases: readonly string[] } | null {
  const normalized = String(raw || '')
    .trim()
    .replace(/\u2019/g, "'")
    .replace(/[.\s]+$/g, '');
  const match = normalized.match(
    /^(an opponent|target opponent|a player|target player|you|that player|that opponent) chooses? from among them (.+)$/i,
  );
  if (!match) return null;
  const rest = String(match[2] || '').trim();
  if (!rest) return null;
  const listed = rest
    .replace(/,?\s+and\s+(?=a(?:n)?\s)/gi, ', ')
    .split(/,\s+(?=a(?:n)?\s)/i)
    .map((part) => part.trim().replace(/,$/g, '').trim())
    .filter(Boolean);
  if (listed.length < 1) return null;
  return { chooserText: String(match[1] || '').trim(), typePhrases: listed };
}
