// server/src/rules-engine/targeting-handlers/targetingGraveyardCardClauseMatch.ts
// Graveyard-card target clause matchers used by parseTargetRequirements.
//
// "target <type> card(s) from/in <scope> graveyard(s)". The <type> words must
// stay inside one clause: they may not cross a sentence/semicolon boundary or
// a condition word (if / where / when / unless / return / "number of" /
// "equal to"). Without that guard, "Destroy target nonblack creature if its
// toughness is less than or equal to the number of cards in your graveyard"
// (Ghastly Demise) and "Destroy up to three target creatures ... If X is 10 or
// more, return all creature cards from your graveyard" (Finale of Eternity)
// were read as graveyard-card targets. A player noun or a player verb ends the
// clause too: "Target opponent loses 2 life for each creature card in their
// graveyard" (Liliana, Death Mage) and "Target player exiles all land cards from
// their graveyard" (Mudhole) target a player, not a graveyard card.

const CLAUSE_LOCAL_TYPE_WORDS =
  String.raw`((?:(?!\b(?:if|where|when(?:ever)?|unless|return|who|whose|number\s+of|equal\s+to|players?|opponents?|loses?|gains?|exiles?|sacrifices?|discards?|draws?|mills?|shuffles?|reveals?|searche?s?)\b)[^.;])+?)`;

const GRAVEYARD_CARD_TAIL =
  String.raw`\s+)?cards?(?:\s+and\s+all\s+other\s+cards\s+with\s+the\s+same\s+name\s+as\s+that\s+card)?((?:\s+with\s+mana\s+value\s+.+?)?)(?:\s+with\s+different\s+mana\s+values)?\s+(?:from|in)\s+(?:(your|a\s+single|a|any|an\s+opponent['’]?s?|that\s+player['’]?s?|their)\s+)?graveyards?`;

const ANY_GRAVEYARD_UP_TO_TARGET = new RegExp(
  String.raw`up\s+to\s+(\w+)\s+target\s+(?:` + CLAUSE_LOCAL_TYPE_WORDS + GRAVEYARD_CARD_TAIL,
  'i',
);

const ANY_GRAVEYARD_TARGET = new RegExp(
  String.raw`target\s+(?:` + CLAUSE_LOCAL_TYPE_WORDS + GRAVEYARD_CARD_TAIL,
  'i',
);

/** [1]=count word, [2]=type words, [3]=mana value clause, [4]=scope word. */
export function matchAnyGraveyardUpToTargetClause(text: string): RegExpMatchArray | null {
  return String(text || '').match(ANY_GRAVEYARD_UP_TO_TARGET);
}

/** [1]=type words, [2]=mana value clause, [3]=scope word. */
export function matchAnyGraveyardTargetClause(text: string): RegExpMatchArray | null {
  return String(text || '').match(ANY_GRAVEYARD_TARGET);
}

/** Matches "target [face-up] [type] exiled card(s)" (e.g. Pull from Eternity). */
export function matchExiledCardTargetClause(text: string): { targetType: string; description: string } | null {
  const fromExile = String(text || '').match(/\btarget\s+(?:(\w+)\s+)?card(?:s)?\s+with\s+flashback\s+you\s+own\s+from\s+exile\b/i);
  if (fromExile) return { targetType: 'exile_card_flashback_owned', description: 'target card with flashback you own from exile' };
  const m = String(text || '').match(/\btarget\s+(face-up\s+)?(?:exiled\s+card|card\s+in\s+exile)\b/i);
  if (!m) return null;
  if (/\bexiled\s+card\s+with\s+flashback\s+you\s+own\b/i.test(String(text || ''))) {
    return { targetType: 'exile_card_flashback_owned', description: 'target exiled card with flashback you own' };
  }
  const faceUp = Boolean(m[1]);
  return {
    targetType: faceUp ? 'exile_face_up_card' : 'exile_card',
    description: faceUp ? 'target face-up exiled card' : 'target exiled card',
  };
}

export type GraveyardCardTargetScope = 'your' | 'opponent' | 'any';

/** "your" stays yours. "an opponent's" is only opponents. "a" / "any" / omitted is every graveyard. */
export function normalizeGraveyardCardScope(rawScope: string | undefined): GraveyardCardTargetScope {
  const scope = String(rawScope || '').trim().toLowerCase();
  if (scope === 'your') return 'your';
  if (scope.includes('opponent')) return 'opponent';
  return 'any';
}

export function graveyardOwnerIdsForCardScope(
  scope: string | undefined,
  playerIds: readonly string[],
  casterId: string,
): string[] {
  const normalized = normalizeGraveyardCardScope(scope);
  const ids = playerIds.map((id) => String(id || '').trim()).filter(Boolean);
  const caster = String(casterId || '').trim();
  if (normalized === 'opponent') return ids.filter((id) => id !== caster);
  if (normalized === 'any') return ids;
  return caster ? [caster] : [];
}
