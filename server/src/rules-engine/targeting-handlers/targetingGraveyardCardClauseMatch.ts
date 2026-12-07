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
// were read as graveyard-card targets.

const CLAUSE_LOCAL_TYPE_WORDS =
  String.raw`((?:(?!\b(?:if|where|when(?:ever)?|unless|return|number\s+of|equal\s+to)\b)[^.;])+?)`;

const GRAVEYARD_CARD_TAIL =
  String.raw`\s+)?cards?((?:\s+with\s+mana\s+value\s+.+?)?)\s+(?:from|in)\s+(?:(your|a|any|an\s+opponent['’]?s?)\s+)?graveyards?`;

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
