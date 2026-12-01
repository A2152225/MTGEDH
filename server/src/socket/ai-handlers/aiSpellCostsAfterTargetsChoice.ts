/**
 * socket/ai-handlers/aiSpellCostsAfterTargetsChoice.ts
 *
 * AI answers for a spell's additional-cost prompts that come after its targets are chosen
 * (CR 601.2c then 601.2h): steps flagged spellCostsAfterTargets carry lockedSpellTargets, and
 * graveyard-cast sacrifice steps carry targetsForCast. Paying a cost with one of the spell's own
 * targets is legal (CR 601.2h), but the spell then loses that target (a sacrificed target is gone,
 * a blighted one may die and the spell can fizzle, CR 608.2b). So the AI pays with other objects
 * when it has enough of them, and does not blight when the only creatures would kill a target.
 * Public entry symbols: readAILockedSpellTargets, aiCostOptionsAwayFromLockedTargets,
 * aiHasBlightCreatureSparingLockedTargets.
 */
import type { PlayerID } from "../../../../shared/src/types.js";
import { getPermanentCombatStats } from "./aiPermanentCombatStats.js";

const idsOf = (raw: unknown): string[] => (Array.isArray(raw) ? raw.map((id: any) => String(id ?? '')).filter(Boolean) : []);

/** The spell targets already chosen for this cost step (empty when the step is not a post-target cost). */
export function readAILockedSpellTargets(step: any): string[] {
  if (step?.spellCostsAfterTargets === true) return idsOf(step?.lockedSpellTargets);
  if (step?.graveyardCastSacrificeAsCost === true) return idsOf(step?.targetsForCast);
  return [];
}

/** Cost options without the spell's own targets, when enough other options remain to pay the cost. */
export function aiCostOptionsAwayFromLockedTargets<T>(step: any, options: T[]): T[] {
  const locked = new Set(readAILockedSpellTargets(step));
  if (locked.size === 0 || !Array.isArray(options)) return options;
  const others = options.filter((option: any) => !locked.has(String(option?.id ?? '')));
  const needed = Math.max(1, Number(step?.amount ?? step?.minTargets ?? step?.targetCount ?? 1) || 1);
  return others.length >= needed ? others : options;
}

/**
 * Blight N with locked targets: true when some creature can take the -1/-1 counters without being a
 * target that dies from them (a non-target, or a target with toughness above N).
 */
export function aiHasBlightCreatureSparingLockedTargets(game: any, playerId: PlayerID, step: any, creatures: any[]): boolean {
  const locked = new Set(readAILockedSpellTargets(step));
  if (locked.size === 0) return creatures.length > 0;
  const blightN = Math.max(1, Number(step?.spellAdditionalCostBlightN || 1) || 1);
  return creatures.some((permanent: any) => {
    if (String(permanent?.controller || '') !== String(playerId)) return false;
    if (!locked.has(String(permanent?.id || ''))) return true;
    return getPermanentCombatStats(permanent, game?.state).toughness > blightN;
  });
}
