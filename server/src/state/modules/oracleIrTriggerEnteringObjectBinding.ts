// Whether a trigger's entering creature (its intervening-if subject) joins the chosen objects the
// Oracle IR binds. "it deals damage … to any target": the entering creature is the damage source,
// not an implicit target. "target creature gains flying": the player chose the target and nothing
// refers back to the entering creature, so it is not a second chosen object (one target, not a
// choice between two). It always binds when the player chose that creature. Reminder text in
// parentheses ("… don't destroy it.") is not a reference to the entering creature.
// Public entry: shouldBindEnteringCreatureAsChosenObject.

const ENTERING_OBJECT_REFERENCE =
  /\b(?:it|its|itself|that (?:creature|permanent|equipment|artifact|enchantment|aura|land|planeswalker|token|battle|vehicle|saga)s?)\b/i;
const SEPARATE_ANY_TARGET = /\bto any target\b/i;
const DECLARES_TARGET = /\btarget\b/i;
// After a declared target, "return it" / "put it" and "its owner's" / "its controller's" refer back to that
// target ("exile up to one target creature you control, then return it to the battlefield under its owner's
// control"), not to the entering creature.
const TARGET_ANAPHORA = /\b(?:(?:return|put)s?\s+(?:it|them)\b|its\s+(?:owner|controller)(?:'s|s')?)/gi;

function referencesEnteringObject(text: string): boolean {
  const targetAt = text.search(DECLARES_TARGET);
  if (targetAt < 0) return ENTERING_OBJECT_REFERENCE.test(text);
  const afterTarget = text.slice(targetAt).replace(TARGET_ANAPHORA, ' ');
  return ENTERING_OBJECT_REFERENCE.test(text.slice(0, targetAt) + afterTarget);
}

export function shouldBindEnteringCreatureAsChosenObject(
  effectText: string,
  chosenTargetIds: readonly string[],
  enteringPermanentId: string,
): boolean {
  const text = String(effectText || '').replace(/\([^()]*\)/g, ' ');
  const enteringId = String(enteringPermanentId || '').trim();
  if (enteringId && chosenTargetIds.some((id) => id === enteringId)) return true;
  if (SEPARATE_ANY_TARGET.test(text)) return false;
  if (chosenTargetIds.length > 0 && !referencesEnteringObject(text)) return false;
  // A declared "target ..." clause with no pronoun is still waiting for its own target (Emeria, Mirko):
  // the intervening-if subject is the source, not what the player will choose.
  if (DECLARES_TARGET.test(text) && !referencesEnteringObject(text)) return false;
  return true;
}
